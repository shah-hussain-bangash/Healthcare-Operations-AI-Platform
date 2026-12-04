import { audit, transaction } from './database.js'
import { allow, HttpError, referralId } from './referrals.js'

const pageSize = 12

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'invalid_input')
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new HttpError(400, 'invalid_input')
  return value
}

function sample(db, user, id) {
  const row = db.prepare(`SELECT id,date_from AS dateFrom,date_through AS dateThrough,
    requested_size AS requestedSize,population,created FROM clinical_audit_samples WHERE facility=? AND id=?`)
    .get(user.facility, id)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

export function listAuditSamples(db, user, query) {
  allow(user, 'reviewer')
  const page = Number(query.get('page') ?? 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  const rows = db.prepare(`SELECT s.id,s.date_from AS dateFrom,s.date_through AS dateThrough,s.population,s.created,
    COUNT(i.incident) AS sampled, COUNT(i.finding) AS reviewed,
    SUM(CASE WHEN i.finding='follow_up' THEN 1 ELSE 0 END) AS followUp
    FROM clinical_audit_samples s JOIN clinical_audit_sample_items i ON i.sample=s.id
    WHERE s.facility=? GROUP BY s.id ORDER BY s.created DESC,s.id LIMIT ? OFFSET ?`)
    .all(user.facility, pageSize + 1, (page - 1) * pageSize)
  return { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize }
}

export function createAuditSample(db, user, input) {
  allow(user, 'reviewer')
  const { id, size } = input
  if (typeof id !== 'string' || !referralId.test(id) || !Number.isSafeInteger(size) || size < 1 || size > 25)
    throw new HttpError(400, 'invalid_input')
  const from = calendarDate(input.from)
  const through = calendarDate(input.through)
  if (from > through || through > new Date().toISOString().slice(0, 10)) throw new HttpError(400, 'invalid_input')
  return transaction(db, () => {
    const prior = db.prepare('SELECT * FROM clinical_audit_samples WHERE id=?').get(id)
    if (prior) {
      if (prior.facility !== user.facility || prior.creator !== user.id || prior.date_from !== from ||
          prior.date_through !== through || prior.requested_size !== size) throw new HttpError(409, 'audit_sample_conflict')
      return { id }
    }
    const eligible = "facility=? AND category IS NOT NULL AND event_date BETWEEN ? AND ?"
    const { population } = db.prepare(`SELECT COUNT(*) AS population FROM safety_incidents WHERE ${eligible}`)
      .get(user.facility, from, through)
    if (!population) throw new HttpError(409, 'audit_sample_no_cases')
    const selected = db.prepare(`SELECT id FROM safety_incidents WHERE ${eligible} ORDER BY random(),id LIMIT ?`)
      .all(user.facility, from, through, size)
    db.prepare(`INSERT INTO clinical_audit_samples(id,facility,creator,date_from,date_through,requested_size,population,created)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, user.facility, user.id, from, through, size, population, new Date().toISOString())
    const insert = db.prepare('INSERT INTO clinical_audit_sample_items(sample,incident,position) VALUES(?,?,?)')
    selected.forEach((item, index) => insert.run(id, item.id, index + 1))
    audit(db, user, 'audit_sample_created', null, null, null, null, null, id)
    return { id }
  })
}

export function readAuditSample(db, user, id) {
  allow(user, 'reviewer')
  const row = sample(db, user, id)
  const items = db.prepare(`SELECT i.incident,i.finding,i.notes,i.version,s.event_date AS eventDate,s.category,
    COUNT(a.id) AS actions, COUNT(CASE WHEN a.status='verified' THEN 1 END) AS verifiedActions
    FROM clinical_audit_sample_items i JOIN safety_incidents s ON s.id=i.incident AND s.facility=?
    LEFT JOIN corrective_actions a ON a.incident=i.incident
    WHERE i.sample=? GROUP BY i.incident ORDER BY i.position`).all(user.facility, id)
  return { ...row, items }
}

export function saveAuditFinding(db, user, id, incident, input) {
  allow(user, 'reviewer')
  const { finding, version } = input
  const notes = typeof input.notes === 'string' ? input.notes.trim() : null
  if (!['met', 'follow_up'].includes(finding) || notes === null || notes.length > 2000 ||
      (finding === 'follow_up' && !notes) || !Number.isSafeInteger(version) || version < 0)
    throw new HttpError(400, 'invalid_input')
  return transaction(db, () => {
    sample(db, user, id)
    const item = db.prepare('SELECT finding,notes,version FROM clinical_audit_sample_items WHERE sample=? AND incident=?').get(id, incident)
    if (!item) throw new HttpError(404, 'not_found')
    if (item.version !== version) throw new HttpError(409, 'audit_sample_conflict')
    if (item.finding === finding && item.notes === notes) return { incident, version }
    db.prepare('UPDATE clinical_audit_sample_items SET finding=?,notes=?,version=version+1 WHERE sample=? AND incident=?')
      .run(finding, notes, id, incident)
    audit(db, user, 'audit_sample_finding_saved', null, null, null, incident, null, id)
    return { incident, version: version + 1 }
  })
}
