import { audit, transaction } from './database.js'
import { allow, HttpError, referralId } from './referrals.js'

const staff = ['coordinator', 'reviewer']
const categories = ['access', 'communication', 'care_experience', 'billing', 'other']
const statuses = ['received', 'in_review', 'resolved']
const pageSize = 12

function scope(user) {
  return user.role === 'patient'
    ? ['facility=? AND patient=?', [user.facility, user.id]]
    : ['facility=?', [user.facility]]
}

function find(db, user, id) {
  const [where, args] = scope(user)
  const row = db.prepare(`SELECT id,category,description,status,resolution,created,updated,version
    FROM complaints WHERE ${where} AND id=?`).get(...args, id)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

function record(db, user, action, id) {
  audit(db, user, action, null, null, id)
}

function text(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new HttpError(400, 'invalid_input')
  return value.trim()
}

export function listComplaints(db, user, query) {
  allow(user, 'patient', ...staff)
  const status = query.get('status') || ''
  const category = query.get('category') || ''
  const page = Number(query.get('page') ?? 1)
  if ((status && !statuses.includes(status)) || (category && !categories.includes(category)) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')

  const [where, args] = scope(user)
  const counts = db.prepare(`SELECT status,COUNT(*) AS count FROM complaints WHERE ${where} GROUP BY status`).all(...args)
  const groups = db.prepare(`SELECT category,COUNT(*) AS count FROM complaints WHERE ${where} GROUP BY category`).all(...args)
  const rows = db.prepare(`SELECT id,category,status,created,updated FROM complaints WHERE ${where}
    ${status ? 'AND status=?' : ''} ${category ? 'AND category=?' : ''}
    ORDER BY updated DESC,id LIMIT ? OFFSET ?`).all(...args, ...(status ? [status] : []),
    ...(category ? [category] : []), pageSize + 1, (page - 1) * pageSize)
  const result = { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize, counts, groups, categories, statuses }
  if (staff.includes(user.role)) {
    result.days = db.prepare(`SELECT substr(created,1,10) AS day,COUNT(*) AS count FROM complaints
      WHERE facility=? AND created>=date('now','-6 days') GROUP BY day ORDER BY day`).all(user.facility)
  }
  return result
}

export function submitComplaint(db, user, input) {
  allow(user, 'patient')
  const { id, category } = input
  if (typeof id !== 'string' || !referralId.test(id) || !categories.includes(category)) throw new HttpError(400, 'invalid_input')
  const description = text(input.description, 2000)
  return transaction(db, () => {
    const prior = db.prepare('SELECT facility,patient,submitted_category,description FROM complaints WHERE id=?').get(id)
    if (prior) {
      if (prior.facility !== user.facility || prior.patient !== user.id || prior.submitted_category !== category ||
          prior.description !== description) throw new HttpError(409, 'complaint_conflict')
      return { id }
    }
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO complaints (id,facility,patient,submitted_category,category,description,status,created,updated,version)
      VALUES (?,?,?,?,?,?,'received',?,?,1)`).run(id, user.facility, user.id, category, category, description, now, now)
    record(db, user, 'complaint_submitted', id)
    return { id }
  })
}

export function readComplaint(db, user, id) {
  allow(user, 'patient', ...staff)
  return transaction(db, () => {
    const row = find(db, user, id)
    record(db, user, 'complaint_viewed', id)
    return staff.includes(user.role) ? { ...row, categories } : row
  })
}

export function changeComplaint(db, user, id, input) {
  allow(user, ...staff)
  const { action, version, category } = input
  if (!['review', 'resolve'].includes(action) || !categories.includes(category) ||
      !Number.isSafeInteger(version) || version < 1) throw new HttpError(400, 'invalid_input')
  if (action === 'resolve' && (typeof input.resolution !== 'string' || !input.resolution.trim())) {
    throw new HttpError(400, 'complaint_response_required')
  }
  const resolution = action === 'resolve' ? text(input.resolution, 2000) : null
  return transaction(db, () => {
    const row = find(db, user, id)
    if (version !== row.version) throw new HttpError(409, 'complaint_conflict')
    if (row.status === 'resolved' || (action === 'resolve' && row.status !== 'in_review')) {
      throw new HttpError(409, 'complaint_transition')
    }
    const status = action === 'review' ? 'in_review' : 'resolved'
    if (status === row.status && category === row.category) return { id, status, version }
    db.prepare('UPDATE complaints SET category=?,status=?,resolution=?,updated=?,version=version+1 WHERE id=?')
      .run(category, status, resolution, new Date().toISOString(), id)
    const event = action === 'resolve' ? 'complaint_resolution_recorded'
      : row.status === 'received' ? 'complaint_review_started' : 'complaint_classified'
    record(db, user, event, id)
    return { id, status, version: version + 1 }
  })
}
