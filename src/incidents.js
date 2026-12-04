import { audit, transaction } from './database.js'
import { allow, HttpError, referralId } from './referrals.js'

const staff = ['coordinator', 'reviewer']
const statuses = ['reported', 'classified', 'closed']
const categories = ['medication', 'falls', 'equipment', 'handoff', 'other']
const impacts = ['near_miss', 'no_harm', 'harm', 'undetermined']
const pageSize = 12
const recentWindow = "event_date BETWEEN date('now','-29 days') AND date('now')"

function scope(user) {
  return user.role === 'reviewer'
    ? ['facility=?', [user.facility]]
    : ['facility=? AND reporter=?', [user.facility, user.id]]
}

function find(db, user, id) {
  const [where, args] = scope(user)
  const row = db.prepare(`SELECT id,category,impact,status,description,location,event_date AS eventDate,follow_up AS followUp,created,updated,version
    FROM safety_incidents WHERE ${where} AND id=?`).get(...args, id)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

function record(db, user, action, id) {
  audit(db, user, action, null, null, null, id)
}

function reportText(value, limit = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new HttpError(400, 'invalid_input')
  return value.trim()
}

function incidentPage(query) {
  const page = Number(query.get('page') ?? 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  return page
}

export function listIncidentPatterns(db, user, query) {
  allow(user, 'reviewer')
  const page = incidentPage(query)
  const kind = query.get('kind') || ''
  if (kind && kind !== 'near_miss') throw new HttpError(400, 'invalid_filter')
  const rows = db.prepare(`WITH ranked AS (
      SELECT id,category,location,event_date AS latest,
        COUNT(*) OVER same_pattern AS reports,
        SUM(impact='near_miss') OVER same_pattern AS nearMisses,
        ROW_NUMBER() OVER (same_pattern ORDER BY event_date DESC,id) AS position
      FROM safety_incidents
      WHERE facility=? AND category IS NOT NULL AND ${recentWindow}
      WINDOW same_pattern AS (PARTITION BY category,incident_location_key(location))
    )
    SELECT id,category,location,latest,reports,nearMisses FROM ranked
    WHERE position=1 AND reports>=2 ${kind ? 'AND nearMisses>=2' : ''}
    ORDER BY reports DESC,latest DESC,id LIMIT ? OFFSET ?`)
    .all(user.facility, pageSize + 1, (page - 1) * pageSize)
  return { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize }
}

export function listIncidents(db, user, query) {
  allow(user, ...staff)
  const status = query.get('status') || ''
  const impact = query.get('impact') || ''
  const page = incidentPage(query)
  const patternId = query.get('pattern') || ''
  if ((status && !statuses.includes(status)) || (impact && !impacts.includes(impact)) ||
      (patternId && !referralId.test(patternId))) throw new HttpError(400, 'invalid_filter')
  let [where, args] = scope(user)
  let pattern
  if (patternId) {
    allow(user, 'reviewer')
    const anchor = find(db, user, patternId)
    if (!anchor.category) throw new HttpError(404, 'not_found')
    pattern = { category: anchor.category, location: anchor.location }
    where += ` AND category=? AND incident_location_key(location)=incident_location_key(?) AND ${recentWindow}`
    args = [...args, pattern.category, pattern.location]
  }
  const counts = db.prepare(`SELECT status,COUNT(*) AS count FROM safety_incidents WHERE ${where} GROUP BY status`).all(...args)
  const rows = db.prepare(`SELECT id,category,impact,status,event_date AS eventDate,updated FROM safety_incidents WHERE ${where}
    ${status ? 'AND status=?' : ''} ${impact ? 'AND impact=?' : ''}
    ORDER BY updated DESC,id LIMIT ? OFFSET ?`).all(...args, ...(status ? [status] : []),
    ...(impact ? [impact] : []), pageSize + 1, (page - 1) * pageSize)
  return { rows: rows.slice(0, pageSize), counts, hasNext: rows.length > pageSize, statuses, impacts, pattern }
}

export function submitIncident(db, user, input) {
  allow(user, ...staff)
  const { id, eventDate } = input
  if (typeof id !== 'string' || !referralId.test(id)) throw new HttpError(400, 'invalid_input')
  const date = typeof eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(eventDate) ? Date.parse(eventDate) : NaN
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== eventDate || date > Date.now() + 86400000)
    throw new HttpError(400, 'invalid_input')
  const description = reportText(input.description)
  const location = reportText(input.location, 120)
  return transaction(db, () => {
    const prior = db.prepare('SELECT facility,reporter,description,location,event_date FROM safety_incidents WHERE id=?').get(id)
    if (prior) {
      if (prior.facility !== user.facility || prior.reporter !== user.id || prior.description !== description ||
          prior.location !== location || prior.event_date !== eventDate)
        throw new HttpError(409, 'incident_conflict')
      return { id }
    }
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO safety_incidents(id,facility,reporter,description,location,event_date,status,created,updated,version)
      VALUES(?,?,?,?,?,?,'reported',?,?,1)`).run(id, user.facility, user.id, description, location, eventDate, now, now)
    record(db, user, 'incident_submitted', id)
    return { id }
  })
}

export function readIncident(db, user, id) {
  allow(user, ...staff)
  return transaction(db, () => {
    const row = find(db, user, id)
    record(db, user, 'incident_viewed', id)
    return user.role === 'reviewer' ? { ...row, categories, impacts } : row
  })
}

export function changeIncident(db, user, id, input) {
  allow(user, 'reviewer')
  const { action, version } = input
  if (!['classify', 'close'].includes(action) || !Number.isSafeInteger(version) || version < 1)
    throw new HttpError(400, 'invalid_input')
  if (action === 'classify' && (!categories.includes(input.category) || !impacts.includes(input.impact)))
    throw new HttpError(400, 'invalid_input')
  const followUp = action === 'close' ? reportText(input.followUp) : null
  return transaction(db, () => {
    const row = find(db, user, id)
    if (version !== row.version) throw new HttpError(409, 'incident_conflict')
    if (row.status === 'closed' || (action === 'close' && row.status !== 'classified'))
      throw new HttpError(409, 'incident_transition')
    const status = action === 'classify' ? 'classified' : 'closed'
    const category = status === 'classified' ? input.category : row.category
    const impact = status === 'classified' ? input.impact : row.impact
    if (status === row.status && category === row.category && impact === row.impact) return { id, status, version }
    db.prepare('UPDATE safety_incidents SET category=?,impact=?,status=?,follow_up=?,updated=?,version=version+1 WHERE id=?')
      .run(category, impact, status, followUp, new Date().toISOString(), id)
    record(db, user, action === 'classify' ? 'incident_classification_saved' : 'incident_follow_up_closed', id)
    return { id, status, version: version + 1 }
  })
}
