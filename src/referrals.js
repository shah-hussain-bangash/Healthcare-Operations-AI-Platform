import { createHash } from 'node:crypto'
import { audit, services, transaction } from './database.js'

export class HttpError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}

export function allow(user, ...roles) {
  if (!roles.includes(user.role)) throw new HttpError(403, 'forbidden')
}

function requiredText(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new HttpError(400, 'invalid_input')
  }
  return value.trim()
}

const statuses = ['submitted', 'needs_info', 'approved']
export const referralId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const summary = 'id, service, status, created, updated, version'

function scope(user) {
  return user.role === 'patient'
    ? ['facility=? AND patient=?', [user.facility, user.id]]
    : ['facility=?', [user.facility]]
}

export function findReferral(db, user, id) {
  const [where, parameters] = scope(user)
  const row = db.prepare(`SELECT * FROM referrals WHERE ${where} AND id=?`).get(...parameters, id)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

export function overview(db, user) {
  const [where, parameters] = scope(user)
  const counts = db.prepare(`SELECT status, COUNT(*) AS count FROM referrals WHERE ${where} GROUP BY status`).all(...parameters)
  const byService = db.prepare(`SELECT service, COUNT(*) AS count FROM referrals WHERE ${where} GROUP BY service ORDER BY count DESC, service`).all(...parameters)
  const days = db.prepare(`SELECT substr(created,1,10) AS day, COUNT(*) AS count FROM referrals
    WHERE ${where} AND created >= date('now','-6 days') GROUP BY day ORDER BY day`).all(...parameters)
  return { counts, byService, days }
}

export function oldestPendingReferrals(db, user) {
  allow(user, 'coordinator', 'reviewer')
  return db.prepare(`SELECT id,service,updated FROM referrals WHERE facility=? AND status='submitted'
    ORDER BY updated ASC,id LIMIT 3`).all(user.facility)
}

export function queue(db, user, query) {
  const [where, parameters] = scope(user)
  const status = query.get('status') || ''
  const service = query.get('service') || ''
  const search = (query.get('q') || '').trim().toLowerCase()
  const sort = query.get('sort') || 'newest'
  const page = Number(query.get('page') ?? 1)
  if ((status && !statuses.includes(status)) || (service && !services.includes(service)) ||
      !['newest', 'oldest'].includes(sort) ||
      (search && !/^[a-f0-9-]{1,36}$/.test(search)) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    throw new HttpError(400, 'invalid_filter')
  }

  const constraints = [where]
  if (status) { constraints.push('status=?'); parameters.push(status) }
  if (service) { constraints.push('service=?'); parameters.push(service) }
  if (search) { constraints.push('id LIKE ?'); parameters.push(search + '%') }
  const filter = constraints.join(' AND ')
  const direction = sort === 'oldest' ? 'ASC' : 'DESC'
  const rows = db.prepare(`SELECT ${summary} FROM referrals WHERE ${filter}
    ORDER BY updated ${direction},id LIMIT 13 OFFSET ?`).all(...parameters, (page - 1) * 12)
  return { rows: rows.slice(0, 12), hasNext: rows.length > 12 }
}

export function getReferral(db, user, id) {
  allow(user, 'coordinator', 'reviewer', 'patient')
  return transaction(db, () => {
    const { service, reason, status, request, created, updated, version } = findReferral(db, user, id)
    audit(db, user, 'referral_viewed', id)
    return { id, service, reason, status, request, created, updated, version }
  })
}

export function submit(db, user, input) {
  allow(user, 'patient')
  if (typeof input.id !== 'string' || !referralId.test(input.id) || !services.includes(input.service)) {
    throw new HttpError(400, 'invalid_input')
  }

  const reason = requiredText(input.reason, 1200)
  const fingerprint = createHash('sha256').update(JSON.stringify([input.service, reason])).digest('hex')
  return transaction(db, () => {
    const existing = db.prepare(`SELECT r.patient, r.facility, r.service, r.reason, r.version, s.fingerprint
      FROM referrals r LEFT JOIN referral_submissions s ON s.referral=r.id WHERE r.id=?`).get(input.id)
    if (existing) {
      if (existing.patient !== user.id || existing.facility !== user.facility) throw new HttpError(409, 'conflict')
      const matches = existing.fingerprint === fingerprint ||
        (!existing.fingerprint && existing.version === 1 && existing.service === input.service && existing.reason === reason)
      if (!matches) throw new HttpError(409, 'conflict')
      return { id: input.id }
    }
    const directoryEntry = db.prepare('SELECT intake_open FROM facility_services WHERE facility=? AND service=?')
      .get(user.facility, input.service)
    if (directoryEntry?.intake_open === 0) throw new HttpError(409, 'service_closed')
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO referrals(id,facility,patient,service,reason,status,updated,created)
      VALUES(?,?,?,?,?,'submitted',?,?)`).run(input.id, user.facility, user.id, input.service, reason, now, now)
    db.prepare('INSERT INTO referral_submissions VALUES(?,?)').run(input.id, fingerprint)
    audit(db, user, 'referral_submitted', input.id)
    return { id: input.id }
  })
}

export function transition(db, user, id, input) {
  if (input.action === 'resubmit') allow(user, 'patient')
  else if (input.action === 'request_information') allow(user, 'coordinator', 'reviewer')
  else if (input.action === 'approve') allow(user, 'reviewer')
  else throw new HttpError(400, 'invalid_input')

  return transaction(db, () => {
    const row = findReferral(db, user, id)
    const expected = input.action === 'resubmit' ? 'needs_info' : 'submitted'
    if (row.version !== input.version || row.status !== expected) throw new HttpError(409, 'conflict')
    const status = input.action === 'approve' ? 'approved' : input.action === 'resubmit' ? 'submitted' : 'needs_info'
    const reason = input.action === 'resubmit' ? requiredText(input.reason, 1200) : row.reason
    const request = input.action === 'request_information' ? requiredText(input.request, 500) : ''
    db.prepare('UPDATE referrals SET status=?, reason=?, request=?, updated=?, version=version+1 WHERE id=?')
      .run(status, reason, request, new Date().toISOString(), id)
    audit(db, user, input.action === 'approve' ? 'referral_approved'
      : input.action === 'resubmit' ? 'referral_resubmitted' : 'information_requested', id)
    return { id, status }
  })
}

export function serviceRequest(db, row) {
  if (row.status !== 'approved') throw new HttpError(409, 'approval_required')
  const identity = db.prepare(`SELECT u.patient_identifier, f.patient_system FROM users u
    JOIN facilities f ON f.id=u.facility WHERE u.id=? AND u.facility=?`).get(row.patient, row.facility)
  if (!identity?.patient_identifier) throw new HttpError(409, 'patient_mapping_required')
  return {
    resourceType: 'ServiceRequest',
    id: row.id,
    status: 'draft',
    intent: 'proposal',
    code: { text: row.service },
    subject: { type: 'Patient', identifier: { system: identity.patient_system, value: identity.patient_identifier } },
    authoredOn: row.created,
    reasonCode: [{ text: row.reason }]
  }
}

export function exportReferral(db, user, id) {
  allow(user, 'reviewer')
  return transaction(db, () => {
    const resource = serviceRequest(db, findReferral(db, user, id))
    audit(db, user, 'fhir_exported', id)
    return resource
  })
}

export function auditFeed(db, user, before) {
  allow(user, 'auditor', 'reviewer')
  if (before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) {
    throw new HttpError(400, 'invalid_filter')
  }
  const rows = db.prepare(`SELECT a.id, a.action, a.referral, a.service, a.occurred, COALESCE(u.name, a.actor) AS actor
    FROM audit a LEFT JOIN users u ON u.id=a.actor AND u.facility=a.facility
    WHERE a.facility=? AND a.id < ? ORDER BY a.id DESC LIMIT 26`)
    .all(user.facility, before === null ? Number.MAX_SAFE_INTEGER : Number(before))
  return { rows: rows.slice(0, 25), next: rows.length > 25 ? rows[24].id : null }
}
