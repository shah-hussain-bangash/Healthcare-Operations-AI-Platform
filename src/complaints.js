import { audit, transaction } from './database.js'
import { allow, HttpError, referralId } from './referrals.js'

const staff = ['coordinator', 'reviewer']
const categories = ['access', 'communication', 'care_experience', 'billing', 'other']
const statuses = ['received', 'in_review', 'resolved']
const channels = ['portal', 'phone', 'in_person']
const languages = ['en', 'ar', 'other', 'unknown']
const periods = [7, 30, 90]
const pageSize = 12

function scope(user) {
  return user.role === 'patient'
    ? ['facility=? AND patient=?', [user.facility, user.id]]
    : ['facility=?', [user.facility]]
}

function find(db, user, id) {
  const [where, args] = scope(user)
  const row = db.prepare(`SELECT id,category,description,status,resolution,created,updated,version,channel,language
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
  const channel = query.get('channel') || ''
  const language = query.get('language') || ''
  const period = Number(query.get('period') || 7)
  const page = Number(query.get('page') ?? 1)
  const isStaff = staff.includes(user.role)
  if ((status && !statuses.includes(status)) || (category && !categories.includes(category)) ||
      (channel && !channels.includes(channel)) || (language && !languages.includes(language)) ||
      !periods.includes(period) || (!isStaff && (channel || language || query.get('period'))) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')

  const [where, args] = scope(user)
  const counts = db.prepare(`SELECT status,COUNT(*) AS count FROM complaints WHERE ${where} GROUP BY status`).all(...args)
  const groups = db.prepare(`SELECT category,COUNT(*) AS count FROM complaints WHERE ${where} GROUP BY category`).all(...args)
  const filters = Object.entries({ status, category, channel, language }).filter(([, value]) => value)
  const rows = db.prepare(`SELECT id,category,status,created,updated,channel,language FROM complaints WHERE ${where}
    ${filters.map(([field]) => 'AND ' + field + '=?').join(' ')}
    ORDER BY updated DESC,id LIMIT ? OFFSET ?`).all(...args, ...filters.map(([, value]) => value), pageSize + 1, (page - 1) * pageSize)
  const result = { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize, counts, groups, categories, statuses, languages }
  if (isStaff) {
    const dimensions = Object.entries({ category, channel, language }).filter(([, value]) => value)
    const daily = db.prepare(`SELECT substr(created,1,10) AS day, channel, language, COUNT(*) AS count,
        created>=date('now',?) AS current
      FROM complaints WHERE facility=? AND created>=date('now',?) AND created<date('now','+1 day')
      ${dimensions.map(([field]) => 'AND ' + field + '=?').join(' ')}
      GROUP BY day,channel,language,current ORDER BY day,channel,language`)
      .all(`-${period - 1} days`, user.facility, `-${period * 2 - 1} days`, ...dimensions.map(([, value]) => value))
    const days = new Map()
    const breakdown = new Map()
    for (const { day, channel, language, count, current } of daily) {
      if (current) days.set(day, (days.get(day) ?? 0) + count)
      const key = channel + ':' + language
      if (!breakdown.has(key)) breakdown.set(key, { channel, language, count: 0, previous: 0 })
      breakdown.get(key)[current ? 'count' : 'previous'] += count
    }
    result.days = Array.from(days, ([day, count]) => ({ day, count }))
    result.breakdown = [...breakdown.values()].map(row => ({ ...row, change: row.count - row.previous }))
      .sort((left, right) => Math.abs(right.change) - Math.abs(left.change) ||
        left.channel.localeCompare(right.channel) || left.language.localeCompare(right.language))
    result.channels = channels
    result.periods = periods
  }
  return result
}

export function submitComplaint(db, user, input) {
  allow(user, 'patient', ...staff)
  const isPatient = user.role === 'patient'
  const { id, category, language = 'unknown', channel = 'portal', referral } = input
  if (!isPatient && channel === 'portal') throw new HttpError(403, 'forbidden')
  if (typeof id !== 'string' || !referralId.test(id) || !categories.includes(category) ||
      !languages.includes(language) || !(isPatient ? channel === 'portal' && referral === undefined
        : ['phone', 'in_person'].includes(channel) && typeof referral === 'string' && referralId.test(referral))) {
    throw new HttpError(400, 'invalid_input')
  }
  const description = text(input.description, 2000)
  return transaction(db, () => {
    const patient = isPatient ? user.id : db.prepare('SELECT patient FROM referrals WHERE id=? AND facility=?')
      .get(referral, user.facility)?.patient
    if (!patient) throw new HttpError(404, 'not_found')
    const prior = db.prepare(`SELECT facility,patient,submitted_category,description,channel,language,intake_actor
      FROM complaints WHERE id=?`).get(id)
    if (prior) {
      if (prior.facility !== user.facility || prior.patient !== patient || prior.submitted_category !== category ||
          prior.description !== description || prior.channel !== channel || prior.language !== language ||
          (prior.intake_actor ?? (isPatient ? user.id : null)) !== user.id) throw new HttpError(409, 'complaint_conflict')
      return { id }
    }
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO complaints (id,facility,patient,submitted_category,category,description,status,created,updated,version,
      channel,language,intake_actor) VALUES (?,?,?,?,?,?,'received',?,?,1,?,?,?)`)
      .run(id, user.facility, patient, category, category, description, now, now, channel, language, user.id)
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
