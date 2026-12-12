import { audit, transaction } from './database.js'
import { allow, HttpError, referralId } from './referrals.js'

const staff = ['reviewer', 'coordinator']
const statuses = ['open', 'submitted', 'verified']
const pageSize = 12
const activeStaff = "active=1 AND role IN ('reviewer','coordinator')"
const joins = 'FROM corrective_actions a JOIN safety_incidents i ON i.id=a.incident JOIN users u ON u.id=a.assignee'
// Submitted tasks await verification. Open tasks owned by unavailable staff need reassignment.
const ownerMissing = "a.status='open' AND (u.active<>1 OR u.role NOT IN ('coordinator','reviewer') OR u.facility<>i.facility)"
const summary = 'a.id,a.incident,a.status,a.due_date AS dueDate,u.name AS assigneeName,a.updated'

function scope(user) {
  return user.role === 'reviewer' ? ['i.facility=?', [user.facility]] : ['i.facility=? AND a.assignee=?', [user.facility, user.id]]
}

function find(db, user, id) {
  const [where, args] = scope(user)
  const row = db.prepare(`SELECT ${summary}, a.assignee, a.description, a.evidence, a.review_note AS reviewNote,
    a.version, u.active AS assigneeActive ${joins} WHERE ${where} AND a.id=?`).get(...args, id)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

function incident(db, user, id) {
  const row = db.prepare('SELECT status FROM safety_incidents WHERE id=? AND facility=?').get(id, user.facility)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

function roster(db, user) {
  return db.prepare(`SELECT id,name,role FROM users WHERE facility=? AND ${activeStaff} ORDER BY name,id`).all(user.facility)
}

function text(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) throw new HttpError(400, 'invalid_input')
  return value.trim()
}

function assignment(db, user, input) {
  const { assignee, dueDate } = input
  const date = typeof dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? Date.parse(dueDate) : NaN
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== dueDate ||
      typeof assignee !== 'string' || !assignee.length || assignee.length > 128) throw new HttpError(400, 'invalid_input')
  if (!db.prepare(`SELECT 1 FROM users WHERE facility=? AND id=? AND ${activeStaff}`).get(user.facility, assignee))
    throw new HttpError(409, 'owner_unavailable')
  return { assignee, dueDate }
}

function record(db, user, event, row) {
  audit(db, user, event, null, null, null, row.incident, row.id)
}

export function listCorrectiveActions(db, user, query) {
  allow(user, ...staff)
  const incidentId = query.get('incident') || ''
  const status = query.get('status') || ''
  if (status === 'unassigned') allow(user, 'reviewer')
  const page = Number(query.get('page') ?? 1)
  if ((incidentId && !referralId.test(incidentId)) || (status && !statuses.includes(status) && !['overdue', 'unassigned'].includes(status)) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  const [where, args] = scope(user)
  const filteredScope = where + (incidentId ? ' AND i.id=?' : '')
  if (incidentId) args.push(incidentId)
  const counts = db.prepare(`SELECT a.status, COUNT(*) AS count FROM corrective_actions a
    JOIN safety_incidents i ON i.id=a.incident WHERE ${filteredScope} GROUP BY a.status`).all(...args)
  const overdue = "a.status<>'verified' AND a.due_date<date('now')"
  const rows = db.prepare(`SELECT ${summary}, (${overdue}) AS overdue, (${ownerMissing}) AS needsOwner ${joins} WHERE ${filteredScope}
    ${status === 'overdue' ? 'AND ' + overdue : ''}
    ${status === 'unassigned' ? 'AND ' + ownerMissing : ''}
    ${statuses.includes(status) ? 'AND a.status=?' : ''}
    ORDER BY overdue DESC,a.due_date,a.id LIMIT ? OFFSET ?`).all(...args, ...(statuses.includes(status) ? [status] : []),
    pageSize + 1, (page - 1) * pageSize)
  return { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize, counts, statuses }
}

export function unassignedCorrectiveActions(db, user) {
  allow(user, 'reviewer')
  return db.prepare(`SELECT COUNT(*) AS count ${joins} WHERE i.facility=? AND ${ownerMissing}`)
    .get(user.facility).count
}

export function correctiveActionOptions(db, user, id) {
  allow(user, 'reviewer')
  if (incident(db, user, id).status === 'reported') throw new HttpError(409, 'action_classification_required')
  return { assignees: roster(db, user) }
}

export function createCorrectiveAction(db, user, input) {
  allow(user, 'reviewer')
  const { id, incident: incidentId } = input
  if (typeof id !== 'string' || !referralId.test(id) || typeof incidentId !== 'string' || !referralId.test(incidentId))
    throw new HttpError(400, 'invalid_input')
  const description = text(input.description)
  return transaction(db, () => {
    if (incident(db, user, incidentId).status === 'reported') throw new HttpError(409, 'action_classification_required')
    const { assignee, dueDate } = assignment(db, user, input)
    const prior = db.prepare('SELECT incident,assignee,description,due_date FROM corrective_actions WHERE id=?').get(id)
    if (prior) {
      if (prior.incident !== incidentId || prior.assignee !== assignee || prior.description !== description || prior.due_date !== dueDate)
        throw new HttpError(409, 'corrective_action_conflict')
      return { id }
    }
    db.prepare(`INSERT INTO corrective_actions(id,incident,assignee,description,due_date,status,updated,version)
      VALUES(?,?,?,?,?,'open',?,1)`).run(id, incidentId, assignee, description, dueDate, new Date().toISOString())
    record(db, user, 'corrective_action_created', { id, incident: incidentId })
    return { id }
  })
}

export function readCorrectiveAction(db, user, id) {
  allow(user, ...staff)
  return transaction(db, () => {
    const row = find(db, user, id)
    record(db, user, 'corrective_action_viewed', row)
    return { ...row, canSubmit: row.assignee === user.id && row.status === 'open',
      assignees: user.role === 'reviewer' && row.status === 'open' ? roster(db, user) : undefined }
  })
}

const transitions = {
  submit: ['open', 'submitted', 'corrective_action_submitted'],
  verify: ['submitted', 'verified', 'corrective_action_verified'],
  return: ['submitted', 'open', 'corrective_action_returned'],
  reassign: ['open', 'open', 'corrective_action_reassigned']
}

export function changeCorrectiveAction(db, user, id, input) {
  allow(user, ...staff)
  const { action, version } = input
  if (!Object.hasOwn(transitions, action) || !Number.isSafeInteger(version) || version < 1)
    throw new HttpError(400, 'invalid_input')
  if (action !== 'submit') allow(user, 'reviewer')
  const [expected, status, event] = transitions[action]
  return transaction(db, () => {
    const row = find(db, user, id)
    if (action === 'submit' && row.assignee !== user.id) throw new HttpError(403, 'forbidden')
    if (row.version !== version) throw new HttpError(409, 'corrective_action_conflict')
    if (row.status !== expected) throw new HttpError(409, 'corrective_action_transition')
    const { assignee, dueDate } = action === 'reassign' ? assignment(db, user, input) : row
    if (action === 'reassign' && assignee === row.assignee && dueDate === row.dueDate) return { id, status, version }
    const evidence = action === 'submit' ? text(input.evidence) : row.evidence
    const reviewNote = action === 'return' ? text(input.reviewNote) : row.reviewNote
    db.prepare(`UPDATE corrective_actions SET status=?,assignee=?,due_date=?,evidence=?,review_note=?,updated=?,version=version+1
      WHERE id=?`).run(status, assignee, dueDate, evidence, reviewNote, new Date().toISOString(), id)
    record(db, user, event, row)
    return { id, status, version: version + 1 }
  })
}
