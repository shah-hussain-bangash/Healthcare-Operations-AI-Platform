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
export const referralTimelineActions = [
  'referral_submitted', 'information_requested', 'referral_resubmitted', 'referral_approved', 'referral_service_corrected',
  'appointment_booked', 'appointment_rescheduled', 'appointment_cancelled',
  'appointment_waitlisted', 'appointment_waitlist_left', 'referral_message_sent',
  'sharing_granted', 'sharing_withdrawn', 'fhir_dispatch_delivered'
]
export const referralId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const careStaff = ['coordinator', 'reviewer']
const clarificationWaitHours = 24
const activeCareStaff = "active=1 AND role IN ('coordinator','reviewer')"
const ownershipJoin = `LEFT JOIN referral_ownership o ON o.referral=r.id
  LEFT JOIN users owner ON owner.id=o.assignee AND owner.facility=r.facility
    AND owner.active=1 AND owner.role IN ('coordinator','reviewer')`
// Match the thread's chronological ordering, including writes in the same millisecond.
export const latestMessageJoin = `JOIN referral_messages latest ON latest.rowid=(
  SELECT m.rowid FROM referral_messages m WHERE m.referral=r.id
  ORDER BY m.created DESC,m.rowid DESC LIMIT 1
)`
const latestClarificationJoin = `JOIN referral_clarifications clarification ON clarification.referral=r.id
  AND clarification.request_version=(SELECT MAX(c.request_version) FROM referral_clarifications c WHERE c.referral=r.id)`
const afterLastReply = '(last_reply.rowid IS NULL OR (m.created,m.rowid)>(last_reply.created,last_reply.rowid))'
// A follow-up deadline starts with the first patient message after the last team response.
const unansweredMessageJoin = `LEFT JOIN referral_messages last_reply ON last_reply.rowid=(
  SELECT m.rowid FROM referral_messages m WHERE m.referral=r.id AND m.author<>r.patient
  ORDER BY m.created DESC,m.rowid DESC LIMIT 1
)
JOIN referral_messages first_pending ON first_pending.rowid=(
  SELECT m.rowid FROM referral_messages m WHERE m.referral=r.id AND m.author=r.patient
    AND ${afterLastReply}
  ORDER BY m.created,m.rowid LIMIT 1
)`
const bookingHasNoReply = `NOT EXISTS (
  SELECT 1 FROM referral_messages reply
  JOIN referral_message_appointments reply_context ON reply_context.message=reply.id
  WHERE reply.referral=r.id AND reply.author<>r.patient
    AND reply_context.appointment=context.appointment AND (reply.created,reply.rowid)>(m.created,m.rowid)
)`
export const pendingBookingMessages = `FROM referral_messages m
  JOIN referral_message_appointments context ON context.message=m.id
  WHERE m.referral=r.id AND m.author=r.patient AND ${bookingHasNoReply}`
const pendingAppointmentQuestion = `EXISTS (SELECT 1 ${pendingBookingMessages})`
const pendingBookingsByReferral = `SELECT id,service,MIN(firstMessage) AS firstMessage,MAX(lastMessage) AS lastMessage,
    COUNT(*) AS pendingBookings,COUNT(CASE WHEN firstMessage<=? THEN 1 END) AS overdueBookings,
    COUNT(CASE WHEN firstMessage>? AND firstMessage<=? THEN 1 END) AS dueSoonBookings
  FROM (
    SELECT r.id,r.service,MIN(m.created) AS firstMessage,MAX(m.created) AS lastMessage
    FROM referrals r
    JOIN referral_messages m ON m.referral=r.id AND m.author=r.patient
    JOIN referral_message_appointments context ON context.message=m.id
    WHERE r.facility=? AND ${bookingHasNoReply}
    GROUP BY r.id,r.service,context.appointment
  )
  GROUP BY id,service`
const hour = 60 * 60 * 1000

function responseCutoff(hours, now = Date.now()) {
  return new Date(now - hours * hour).toISOString()
}

export function replyDeadline(waitingSince, responseHours, cutoff = responseCutoff(responseHours)) {
  return {
    replyDueAt: new Date(Date.parse(waitingSince) + responseHours * hour).toISOString(),
    replyOverdue: waitingSince <= cutoff
  }
}

export function appointmentReplyDeadline(waitingSince, responseHours, dueSoonHours, now) {
  const cutoff = responseCutoff(responseHours, now)
  const dueSoonCutoff = responseCutoff(responseHours - dueSoonHours, now)
  return { ...replyDeadline(waitingSince, responseHours, cutoff),
    replyDueSoon: waitingSince > cutoff && waitingSince <= dueSoonCutoff }
}

const ownershipFilter = { mine: 'owner.id=?', unassigned: 'owner.id IS NULL', escalated: 'o.escalated=1' }

function scope(user, prefix = '') {
  return user.role === 'patient'
    ? [`${prefix}facility=? AND ${prefix}patient=?`, [user.facility, user.id]]
    : [`${prefix}facility=?`, [user.facility]]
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

export const informationRequestFollowUps = `FROM referral_messages m
  JOIN referral_message_requests followup ON followup.message=m.id
  WHERE m.referral=r.id AND followup.request_version=r.version`

const patientFollowUpCriteria = `r.status='needs_info' AND r.updated<=? AND r.request<>''
  AND NOT EXISTS(SELECT 1 ${informationRequestFollowUps})`

export function patientFollowUpCount(db, user) {
  allow(user, ...careStaff)
  return db.prepare(`SELECT COUNT(*) AS total FROM referrals r WHERE r.facility=? AND ${patientFollowUpCriteria}`)
    .get(user.facility, responseCutoff(24)).total
}

const routingRecoveryWaitHours = 24
const routingReportPeriods = ['7', '30', '90']
const routingUnresolvedCriteria = `r.status<>'approved'
  AND NOT EXISTS (SELECT 1 FROM audit WHERE referral=r.id AND action IN ('referral_owner_assigned','referral_owner_recovered'))`
const routingRecoveryCriteria = `${routingUnresolvedCriteria}
  AND EXISTS (SELECT 1 FROM audit WHERE referral=r.id AND action='referral_routing_missed')`

function isRoutingRecoveryOpen(db, id) {
  return Boolean(db.prepare(`SELECT 1 FROM referrals r WHERE r.id=? AND ${routingRecoveryCriteria}`).get(id))
}

function configuredReferralRoute(db, facility, service) {
  return db.prepare(`SELECT rule.version,owner.id AS availableOwner,owner.name AS ownerName
    FROM referral_routing_rules rule
    LEFT JOIN users owner ON owner.id=rule.assignee AND owner.facility=rule.facility
      AND owner.active=1 AND owner.role IN ('coordinator','reviewer')
    WHERE rule.facility=? AND rule.service=? AND rule.assignee IS NOT NULL`).get(facility, service)
}

export function routingRecoveryCounts(db, user) {
  allow(user, ...careStaff)
  return db.prepare(`SELECT COUNT(*) AS routingRecovery,
    COUNT(CASE WHEN r.created<=? THEN 1 END) AS routingRecovery24h
    FROM referrals r WHERE r.facility=? AND ${routingRecoveryCriteria}`)
    .get(responseCutoff(routingRecoveryWaitHours), user.facility)
}

export function pendingClarificationSummary(db, user) {
  allow(user, ...careStaff)
  const now = Date.now()
  const rows = db.prepare(`WITH ranked AS (
    SELECT r.id,r.service,clarification.responded,
      COUNT(*) OVER (PARTITION BY r.service) AS pending,
      COUNT(CASE WHEN clarification.responded<=? THEN 1 END) OVER (PARTITION BY r.service) AS pending24h,
      COUNT(CASE WHEN owner.id=? THEN 1 END) OVER (PARTITION BY r.service) AS mine,
      COUNT(CASE WHEN owner.id IS NULL THEN 1 END) OVER (PARTITION BY r.service) AS unassigned,
      COUNT(CASE WHEN o.escalated=1 THEN 1 END) OVER (PARTITION BY r.service) AS escalated,
      ROW_NUMBER() OVER (PARTITION BY r.service ORDER BY clarification.responded,r.id) AS position
    FROM referrals r ${latestClarificationJoin} ${ownershipJoin}
    WHERE r.facility=? AND r.status='submitted'
  )
  SELECT id,service,responded,pending,pending24h,mine,unassigned,escalated FROM ranked WHERE position=1 ORDER BY responded,id`)
    .all(responseCutoff(clarificationWaitHours, now), user.id, user.facility)
  const oldest = rows[0]
  return {
    pendingClarifications: rows.reduce((sum, row) => sum + row.pending, 0),
    pendingClarifications24h: rows.reduce((sum, row) => sum + row.pending24h, 0),
    clarificationOwnership: {
      mine: rows.reduce((sum, row) => sum + row.mine, 0),
      unassigned: rows.reduce((sum, row) => sum + row.unassigned, 0),
      escalated: rows.reduce((sum, row) => sum + row.escalated, 0)
    },
    clarificationAsOf: new Date(now).toISOString(),
    oldestPendingClarification: oldest ? { id: oldest.id, service: oldest.service, responded: oldest.responded } : null,
    clarificationsByService: rows.map(({ service, pending, pending24h, responded }) => ({ service, pending, pending24h, oldestReplyAt: responded }))
  }
}

export function oldestPendingReferrals(db, user) {
  allow(user, 'coordinator', 'reviewer')
  return db.prepare(`SELECT id,service,updated FROM referrals WHERE facility=? AND status='submitted'
    ORDER BY updated ASC,id LIMIT 3`).all(user.facility)
}

export function referralOwnershipCounts(db, user) {
  allow(user, ...careStaff)
  return db.prepare(`SELECT COUNT(CASE WHEN owner.id=? THEN 1 END) AS mine,
    COUNT(CASE WHEN owner.id IS NULL THEN 1 END) AS unassigned,
    COUNT(CASE WHEN o.escalated=1 THEN 1 END) AS escalated
    FROM referrals r ${ownershipJoin} WHERE r.facility=?`).get(user.id, user.facility)
}

export function replyQueueCounts(db, user, responseHours, dueSoonHours) {
  allow(user, ...careStaff)
  const now = Date.now()
  const cutoff = responseCutoff(responseHours, now)
  const dueSoonCutoff = responseCutoff(responseHours - dueSoonHours, now)
  const services = db.prepare(`SELECT r.service,COUNT(*) AS waitingForReply,
    COUNT(CASE WHEN first_pending.created<=? THEN 1 END) AS overdueReplies,
    COUNT(CASE WHEN first_pending.created<=? AND ${ownershipFilter.mine} THEN 1 END) AS myOverdueReplies
    FROM referrals r ${ownershipJoin} ${latestMessageJoin} ${unansweredMessageJoin}
    WHERE r.facility=? AND latest.author=r.patient
    GROUP BY r.service ORDER BY overdueReplies DESC,r.service`).all(cutoff, cutoff, user.id, user.facility)

  const appointmentServices = db.prepare(`WITH appointment_work AS (
      SELECT booking_pending.*, CASE WHEN ${ownershipFilter.mine} THEN 'mine'
        WHEN ${ownershipFilter.unassigned} THEN 'unassigned' ELSE 'other' END AS assignment
      FROM (${pendingBookingsByReferral}) booking_pending
      JOIN referrals r ON r.id=booking_pending.id ${ownershipJoin}
    )
    SELECT service,assignment,COUNT(*) AS pending,COUNT(CASE WHEN overdueBookings>0 THEN 1 END) AS overdue,
      SUM(pendingBookings) AS pendingBookings,SUM(overdueBookings) AS overdueBookings,
      SUM(CASE WHEN overdueBookings=0 THEN dueSoonBookings ELSE 0 END) AS dueSoonBookings,
      COUNT(CASE WHEN firstMessage>? AND firstMessage<=? THEN 1 END) AS dueSoon,
      MIN(CASE WHEN firstMessage>? AND firstMessage<=? THEN firstMessage END) AS dueSoonSince,
      MIN(firstMessage) AS waitingSince
    FROM appointment_work GROUP BY service,assignment`)
    .all(user.id, cutoff, cutoff, dueSoonCutoff, user.facility, cutoff, dueSoonCutoff, cutoff, dueSoonCutoff)
  const byService = new Map()
  const assignedAppointmentQuestionsByService = []
  const unassignedAppointmentQuestionsByService = []
  let appointmentQuestionsDueSoon = 0
  for (const { assignment, waitingSince, dueSoonSince, ...counts } of appointmentServices) {
    const { dueSoon } = counts
    appointmentQuestionsDueSoon += dueSoon
    const { replyDueAt } = replyDeadline(waitingSince, responseHours, cutoff)
    const earliestDueSoonAt = dueSoonSince ? replyDeadline(dueSoonSince, responseHours, cutoff).replyDueAt : null
    const row = { ...counts, earliestReplyDueAt: replyDueAt, earliestDueSoonAt }
    if (assignment === 'mine') assignedAppointmentQuestionsByService.push(row)
    if (assignment === 'unassigned') unassignedAppointmentQuestionsByService.push(row)
    const service = byService.get(row.service) ?? {
      service: row.service, pending: 0, overdue: 0, pendingBookings: 0, overdueBookings: 0, dueSoon: 0, dueSoonBookings: 0,
      earliestReplyDueAt: replyDueAt, earliestDueSoonAt: null
    }
    service.pending += row.pending
    service.overdue += row.overdue
    service.pendingBookings += row.pendingBookings
    service.overdueBookings += row.overdueBookings
    service.dueSoon += dueSoon
    service.dueSoonBookings += row.dueSoonBookings
    if (replyDueAt < service.earliestReplyDueAt) service.earliestReplyDueAt = replyDueAt
    if (earliestDueSoonAt && (!service.earliestDueSoonAt || earliestDueSoonAt < service.earliestDueSoonAt)) {
      service.earliestDueSoonAt = earliestDueSoonAt
    }
    byService.set(row.service, service)
  }
  const byPriority = (left, right) => right.overdue - left.overdue || right.pending - left.pending || left.service.localeCompare(right.service)
  const appointmentQuestionsByService = [...byService.values()].sort(byPriority)
  assignedAppointmentQuestionsByService.sort(byPriority)
  unassignedAppointmentQuestionsByService.sort(byPriority)
  const summary = {
    waitingForReply: 0, appointmentQuestions: 0, overdueAppointmentQuestions: 0, appointmentQuestionsByService, appointmentQuestionsDueSoon,
    pendingAppointmentBookings: 0, overdueAppointmentBookings: 0,
    assignedAppointmentQuestionsByService, unassignedAppointmentQuestionsByService,
    appointmentQuestionsAsOf: new Date(now).toISOString(), responseHours, dueSoonHours,
    overdueReplies: 0, myOverdueReplies: 0, overdueByService: []
  }
  for (const row of appointmentQuestionsByService) {
    summary.appointmentQuestions += row.pending
    summary.overdueAppointmentQuestions += row.overdue
    summary.pendingAppointmentBookings += row.pendingBookings
    summary.overdueAppointmentBookings += row.overdueBookings
  }
  for (const row of services) {
    summary.waitingForReply += row.waitingForReply
    summary.overdueReplies += row.overdueReplies
    summary.myOverdueReplies += row.myOverdueReplies
    if (row.overdueReplies) summary.overdueByService.push({ service: row.service, count: row.overdueReplies })
  }
  return summary
}

export function replyPerformance(db, user, responseHours, query, { missedOnly = false } = {}) {
  allow(user, ...careStaff)
  const days = query.get('days') ?? '30'
  const service = query.get('service') || ''
  if (!['7', '30', '90'].includes(days) || (service && !services.includes(service))) throw new HttpError(400, 'invalid_filter')
  const periodDays = Number(days)
  const currentTime = new Date()
  const through = missedOnly ? query.get('through') : null
  const now = through === null ? currentTime : new Date(through)
  const page = missedOnly ? Number(query.get('page') ?? '1') : 1
  if (!Number.isFinite(now.valueOf()) || (through !== null && (through.length !== 24 || now.toISOString() !== through || now > currentTime)) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  start.setUTCDate(start.getUTCDate() - periodDays + 1)
  const dayMilliseconds = 24 * hour
  const windowOffset = periodDays * dayMilliseconds
  const previousStart = new Date(start.valueOf() - windowOffset)
  const previousThrough = new Date(now.valueOf() - windowOffset)

  // The first team message after a run of patient messages closes one response episode.
  const elapsedReplies = `
    WITH replies AS MATERIALIZED (
      SELECT m.referral,r.patient,r.service,m.created,m.rowid AS replyRow,m.created>=? AS currentPeriod
      FROM referrals r JOIN referral_messages m ON m.referral=r.id
      WHERE r.facility=? AND m.author<>r.patient AND m.created BETWEEN ? AND ?
        AND (m.created<=? OR m.created>=?) ${service ? 'AND r.service=?' : ''}
        AND r.patient=(
          SELECT p.author FROM referral_messages p WHERE p.referral=r.id
            AND (p.created,p.rowid)<(m.created,m.rowid)
          ORDER BY p.created DESC,p.rowid DESC LIMIT 1
        )
    ), elapsed AS (
      SELECT m.currentPeriod,m.service,m.referral,m.replyRow,m.created AS repliedAt,first_pending.created AS patientMessageAt,
        substr(m.created,1,10) AS replyDay,
        ROUND(unixepoch(m.created,'subsec')*1000)-ROUND(unixepoch(first_pending.created,'subsec')*1000) AS milliseconds
      FROM replies m
      LEFT JOIN referral_messages previous_reply ON previous_reply.rowid=(
        SELECT p.rowid FROM referral_messages p WHERE p.referral=m.referral AND p.author<>m.patient
          AND (p.created,p.rowid)<(m.created,m.replyRow)
        ORDER BY p.created DESC,p.rowid DESC LIMIT 1
      )
      JOIN referral_messages first_pending ON first_pending.rowid=(
        SELECT p.rowid FROM referral_messages p WHERE p.referral=m.referral AND p.author=m.patient
          AND (p.created,p.rowid)<(m.created,m.replyRow)
          AND (previous_reply.rowid IS NULL OR (p.created,p.rowid)>(previous_reply.created,previous_reply.rowid))
        ORDER BY p.created,p.rowid LIMIT 1
      )
    )`
  const parameters = [start.toISOString(), user.facility, (missedOnly ? start : previousStart).toISOString(), now.toISOString(),
    previousThrough.toISOString(), start.toISOString(), ...(service ? [service] : [])]
  const target = responseHours * hour
  if (missedOnly) {
    const pageSize = 12
    const rows = db.prepare(`${elapsedReplies}
      SELECT referral,service,patientMessageAt,repliedAt,milliseconds/1000 AS seconds
      FROM elapsed WHERE currentPeriod=1 AND milliseconds>?
      ORDER BY milliseconds DESC,repliedAt DESC,replyRow DESC LIMIT ? OFFSET ?`)
      .all(...parameters, target, pageSize + 1, (page - 1) * pageSize)
    return { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize, throughUtc: now.toISOString(), responseHours }
  }

  const metrics = db.prepare(`${elapsedReplies}, cohorts AS (
      SELECT currentPeriod,NULL AS service,milliseconds FROM elapsed
      UNION ALL
      SELECT currentPeriod,service,milliseconds FROM elapsed WHERE currentPeriod=1
    ), ranked AS (
      SELECT currentPeriod,service,milliseconds,
        ROW_NUMBER() OVER (PARTITION BY currentPeriod,service ORDER BY milliseconds) AS position,
        COUNT(*) OVER (PARTITION BY currentPeriod,service) AS samples
      FROM cohorts
    ), metrics AS (
      SELECT currentPeriod,service,NULL AS replyDay,COUNT(*) AS answered,
        COUNT(CASE WHEN milliseconds<=? THEN 1 END) AS withinTarget,
        AVG(CASE WHEN position IN ((samples+1)/2,(samples+2)/2) THEN milliseconds END)/1000 AS medianSeconds
      FROM ranked GROUP BY currentPeriod,service
      UNION ALL
      SELECT 1,NULL,replyDay,COUNT(*),COUNT(CASE WHEN milliseconds<=? THEN 1 END),NULL
      FROM elapsed WHERE currentPeriod=1 GROUP BY replyDay
    )
    SELECT * FROM metrics ORDER BY (answered-withinTarget) DESC,medianSeconds DESC,service`)
    .all(...parameters, target, target)

  const totals = currentPeriod => {
    const row = metrics.find(item => item.service === null && item.replyDay === null && item.currentPeriod === currentPeriod)
    return { answered: row?.answered ?? 0, withinTarget: row?.withinTarget ?? 0, medianSeconds: row?.medianSeconds ?? null }
  }
  const byService = metrics.filter(row => row.service !== null)
    .map(({ service, answered, withinTarget, medianSeconds }) => ({ service, answered, withinTarget, medianSeconds }))
  const byDay = new Map(metrics.filter(row => row.replyDay).map(row => [row.replyDay, row]))
  const dateAt = offset => new Date(start.valueOf() + offset * dayMilliseconds).toISOString().slice(0, 10)
  const bucketDays = periodDays === 7 ? 1 : 7
  const trend = []
  for (let offset = 0; offset < periodDays; offset += bucketDays) {
    const end = Math.min(periodDays, offset + bucketDays)
    const bucket = { from: dateAt(offset), through: dateAt(end - 1), withinTarget: 0, missedTarget: 0 }
    for (let day = offset; day < end; day++) {
      const row = byDay.get(dateAt(day))
      if (!row) continue
      bucket.withinTarget += row.withinTarget
      bucket.missedTarget += row.answered - row.withinTarget
    }
    trend.push(bucket)
  }
  return {
    ...totals(1), responseHours, periodDays, fromUtc: start.toISOString(), throughUtc: now.toISOString(),
    previous: { ...totals(0), fromUtc: previousStart.toISOString(), throughUtc: previousThrough.toISOString() },
    ...(service ? { service } : {}), byService, trend
  }
}

function receivedRange(query, fromKey = 'receivedFrom', throughKey = 'receivedThrough') {
  const from = query.get(fromKey) || ''
  const through = query.get(throughKey) || ''
  for (const value of [from, through].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'invalid_filter')
    const parsed = new Date(value)
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new HttpError(400, 'invalid_filter')
    }
  }
  if (from && through && from > through) throw new HttpError(400, 'invalid_filter')
  return { from, through }
}

function addReceivedRange(constraints, parameters, { from, through }) {
  if (from) { constraints.push('r.created >= ?'); parameters.push(`${from}T00:00:00.000Z`) }
  if (through) { constraints.push('r.created <= ?'); parameters.push(`${through}T23:59:59.999Z`) }
}

function referralTiming(db, facility, range) {
  const constraints = ['r.facility=?']
  const parameters = [facility]
  addReceivedRange(constraints, parameters, range)
  const rows = db.prepare(`
    WITH milestones AS MATERIALIZED (
      SELECT r.id,r.facility,r.created,
        (SELECT a.occurred FROM audit a WHERE a.referral=r.id AND a.facility=r.facility
          AND a.action IN ('information_requested','referral_approved') AND a.occurred>=r.created
          ORDER BY a.occurred,a.id LIMIT 1) AS firstReview,
        (SELECT a.id FROM audit a WHERE a.referral=r.id AND a.facility=r.facility
          AND a.action='referral_approved' AND a.occurred>=r.created
          ORDER BY a.occurred,a.id LIMIT 1) AS approvalId
      FROM referrals r WHERE ${constraints.join(' AND ')}
    ), measurements AS (
      SELECT 'firstReview' AS metric, unixepoch(firstReview,'subsec')-unixepoch(created,'subsec') AS seconds
      FROM milestones WHERE firstReview IS NOT NULL
      UNION ALL
      SELECT 'approvalToBooking',
        (SELECT unixepoch(b.occurred,'subsec') FROM audit b WHERE b.referral=m.id AND b.facility=m.facility
          AND b.action='appointment_booked' AND b.occurred>=a.occurred AND b.id>a.id
          ORDER BY b.occurred,b.id LIMIT 1)-unixepoch(a.occurred,'subsec')
      FROM milestones m JOIN audit a ON a.id=m.approvalId
    ), ranked AS (
      SELECT metric,seconds,
        ROW_NUMBER() OVER (PARTITION BY metric ORDER BY seconds) AS position,
        COUNT(*) OVER (PARTITION BY metric) AS samples
      FROM measurements WHERE seconds>=0
    )
    SELECT metric,COUNT(*) AS samples,
      AVG(CASE WHEN position IN ((samples+1)/2,(samples+2)/2) THEN seconds END) AS medianSeconds
    FROM ranked GROUP BY metric`).all(...parameters)

  const timing = {
    firstReview: { samples: 0, medianSeconds: null },
    approvalToBooking: { samples: 0, medianSeconds: null }
  }
  for (const { metric, samples, medianSeconds } of rows) timing[metric] = { samples, medianSeconds }
  return timing
}

export function referralAging(db, user, query) {
  allow(user, ...careStaff)
  const { from, through } = receivedRange(query)
  const now = new Date()
  const utcDay = offset => {
    const day = new Date(now)
    day.setUTCDate(day.getUTCDate() + offset)
    return day.toISOString().slice(0, 10)
  }
  const constraints = ["r.facility=?", "r.status='submitted'"]
  const parameters = [user.facility]
  const today = utcDay(0)
  const end = through && through < today ? through : today
  addReceivedRange(constraints, parameters, { from, through: end })
  const rows = db.prepare(`
    SELECT CASE WHEN r.created >= ? THEN 'recent'
                WHEN r.created >= ? THEN 'midweek' ELSE 'older' END AS bucket,
           COUNT(*) AS count
    FROM referrals r WHERE ${constraints.join(' AND ')}
    GROUP BY bucket`).all(`${utcDay(-2)}T00:00:00.000Z`, `${utcDay(-6)}T00:00:00.000Z`, ...parameters)
  const counts = new Map(rows.map(row => [row.bucket, row.count]))
  const windows = [
    ['recent', utcDay(-2), today],
    ['midweek', utcDay(-6), utcDay(-3)],
    ['older', '', utcDay(-7)]
  ]
  const buckets = windows.map(([key, start, finish]) => {
    const receivedFrom = from > start ? from : start
    const receivedThrough = end < finish ? end : finish
    return { key, count: counts.get(key) ?? 0, receivedFrom, receivedThrough }
  })
  return { buckets, timing: referralTiming(db, user.facility, { from, through: end }) }
}

export function queue(db, user, query, responseHours, dueSoonHours) {
  const status = query.get('status') || ''
  const service = query.get('service') || ''
  const search = (query.get('q') || '').trim().toLowerCase()
  const ownership = query.get('ownership') || ''
  const attention = query.get('attention') || ''
  const patientFollowUp = attention === 'patient-followup'
  const routingRecovery24h = attention === 'routing-missed-24h'
  const routingRecovery = attention === 'routing-missed' || routingRecovery24h
  const routingDays = query.get('routingDays') || ''
  const routingAsOf = query.get('routingAsOf') || ''
  const intakeService = query.get('intakeService') || ''
  const reportScope = Boolean(routingDays || routingAsOf || intakeService)
  const clarification24h = attention === 'clarification-24h'
  const clarificationOnly = attention === 'clarification' || clarification24h
  const overdueOnly = attention === 'overdue' || attention === 'appointment-overdue'
  const dueSoonOnly = attention === 'appointment-due-soon'
  const appointmentOnly = attention === 'appointment' || attention === 'appointment-overdue' || dueSoonOnly
  const awaitingReply = attention === 'reply' || overdueOnly || appointmentOnly
  const staff = careStaff.includes(user.role)
  const sort = query.get('sort') || 'newest'
  const page = Number(query.get('page') ?? 1)
  if ((status && !statuses.includes(status)) || (service && !services.includes(service)) ||
      (attention && !awaitingReply && !clarificationOnly && !patientFollowUp && !routingRecovery) || !['newest', 'oldest', 'receivedOldest'].includes(sort) || (ownership && !Object.hasOwn(ownershipFilter, ownership)) ||
      (search && !/^[a-f0-9-]{1,36}$/.test(search)) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    throw new HttpError(400, 'invalid_filter')
  }

  if (ownership || awaitingReply || clarificationOnly || patientFollowUp || routingRecovery) allow(user, ...careStaff)
  const [where, parameters] = scope(user, 'r.')
  const constraints = [where]
  addReceivedRange(constraints, parameters, receivedRange(query))
  if (status) { constraints.push('r.status=?'); parameters.push(status) }
  if (service) { constraints.push('r.service=?'); parameters.push(service) }
  if (search) { constraints.push('r.id LIKE ?'); parameters.push(search + '%') }
  if (ownership) constraints.push(ownershipFilter[ownership])
  if (routingRecovery) constraints.push(reportScope ? routingUnresolvedCriteria : routingRecoveryCriteria)
  if (ownership === 'mine') parameters.push(user.id)
  const now = Date.now()
  let routingWindow
  if (reportScope) {
    allow(user, 'reviewer')
    const end = new Date(routingAsOf)
    if (attention !== 'routing-missed' || !routingReportPeriods.includes(routingDays) || !services.includes(intakeService) ||
        !Number.isFinite(end.valueOf()) || end.valueOf() > now || end.toISOString() !== routingAsOf ||
        !/^\d{4}-/.test(routingAsOf)) throw new HttpError(400, 'invalid_filter')
    const from = responseCutoff(Number(routingDays) * 24, end.valueOf())
    routingWindow = { from, asOf: routingAsOf, service: intakeService }
    constraints.push(`EXISTS (SELECT 1 FROM audit intake WHERE intake.facility=r.facility AND intake.referral=r.id
      AND intake.action='referral_routing_missed' AND intake.service=? AND intake.occurred BETWEEN ? AND ?)`)
    parameters.push(intakeService, from, routingAsOf)
  }
  if (routingRecovery24h) {
    constraints.push('r.created<=?')
    parameters.push(responseCutoff(routingRecoveryWaitHours, now))
  }
  if (patientFollowUp) {
    constraints.push(patientFollowUpCriteria)
    parameters.push(responseCutoff(24, now))
  }
  const cutoff = awaitingReply ? responseCutoff(responseHours, now) : null
  const dueSoonCutoff = appointmentOnly ? responseCutoff(responseHours - dueSoonHours, now) : null
  if (awaitingReply && !appointmentOnly) constraints.push('latest.author=r.patient')
  if (clarificationOnly) constraints.push("r.status='submitted'")
  if (clarification24h) {
    constraints.push('clarification.responded<=?')
    parameters.push(responseCutoff(clarificationWaitHours, now))
  }
  const updated = appointmentOnly ? 'booking_pending.firstMessage' : awaitingReply ? 'first_pending.created'
    : clarificationOnly ? 'clarification.responded' : 'r.updated'
  if (overdueOnly) {
    constraints.push(updated + '<=?')
    parameters.push(cutoff)
  }
  if (dueSoonOnly) {
    constraints.push('booking_pending.firstMessage>? AND booking_pending.firstMessage<=?')
    parameters.push(cutoff, dueSoonCutoff)
  }
  const filter = constraints.join(' AND ')
  const lastPatientMessage = appointmentOnly ? 'booking_pending.lastMessage' : 'latest.created'
  const replyJoins = appointmentOnly
    ? `JOIN (${pendingBookingsByReferral}) booking_pending ON booking_pending.id=r.id`
    : awaitingReply ? latestMessageJoin + ' ' + unansweredMessageJoin
      : clarificationOnly ? latestClarificationJoin : ''
  if (appointmentOnly) parameters.unshift(cutoff, cutoff, dueSoonCutoff, user.facility)
  const order = sort === 'receivedOldest' ? 'r.created ASC' : updated + (sort === 'oldest' ? ' ASC' : ' DESC')
  const waitingForPatient = patientFollowUp || (staff && status === 'needs_info' && !attention)
  const rows = db.prepare(`SELECT r.id,r.service,r.status,r.created,r.updated,r.version
    ${staff ? ',owner.name AS owner,COALESCE(o.escalated,0) AS escalated' : ''}
    ${clarificationOnly ? ',clarification.responded AS clarificationReceived' : ''}
    ${waitingForPatient ? `,(SELECT m.created ${informationRequestFollowUps}
      ORDER BY m.created DESC,m.id DESC LIMIT 1) AS lastFollowUpAt` : ''}
    ${clarificationOnly || awaitingReply || routingRecovery ? ',COALESCE(o.version,0) AS ownershipVersion' : ''}
    ${awaitingReply ? `,${lastPatientMessage} AS lastPatientMessage,${updated} AS waitingSince,
      ${appointmentOnly ? '1' : pendingAppointmentQuestion} AS appointmentQuestion
      ${appointmentOnly ? ',booking_pending.pendingBookings' : ''}${dueSoonOnly ? ',booking_pending.dueSoonBookings' : ''}` : ''}
    FROM referrals r ${staff ? ownershipJoin : ''}
    ${replyJoins} WHERE ${filter}
    ORDER BY ${order},r.id LIMIT 13 OFFSET ?`).all(...parameters, (page - 1) * 12)
  const pageRows = rows.slice(0, 12)
  if (awaitingReply) {
    for (const row of pageRows) {
      Object.assign(row, replyDeadline(row.waitingSince, responseHours, cutoff))
    }
  }
  return { rows: pageRows, hasNext: rows.length > 12, ...(awaitingReply ? { responseHours } : {}),
    ...(routingWindow ? { routingWindow } : {}),
    ...(dueSoonOnly ? { dueSoonHours } : {}),
    ...(clarificationOnly || waitingForPatient ? { asOf: new Date(now).toISOString() } : {}) }
}

export function getReferral(db, user, id) {
  allow(user, 'coordinator', 'reviewer', 'patient')
  return transaction(db, () => {
    const { service, reason, status, request, created, updated, version } = findReferral(db, user, id)
    audit(db, user, 'referral_viewed', id)
    const timeline = db.prepare(`SELECT action,occurred FROM audit WHERE facility=? AND referral=?
      AND action IN (${referralTimelineActions.map(() => '?').join(',')})
      ORDER BY id DESC LIMIT 20`).all(user.facility, id, ...referralTimelineActions)
    // Seeded and older records may have a creation timestamp without a matching audit event.
    if (!timeline.some(event => event.action === 'referral_submitted')) {
      timeline.push({ action: 'referral_created', occurred: created })
    }
    const clarifications = db.prepare(`SELECT request,response,responded FROM referral_clarifications
      WHERE referral=? ORDER BY request_version DESC LIMIT 20`).all(id)
    const detail = { id, service, reason, status, request, created, updated, version, timeline, clarifications }
    if (user.role === 'patient' && status === 'approved') {
      const activeAppointment = db.prepare(`SELECT a.id,s.starts FROM appointments a
        JOIN appointment_slots s ON s.id=a.slot WHERE a.referral=? AND a.status='scheduled'`).get(id)
      detail.appointment = activeAppointment?.starts > new Date().toISOString() ? activeAppointment : null
      if (activeAppointment && !detail.appointment) detail.pastAppointment = activeAppointment
      detail.waitlisted = Boolean(db.prepare('SELECT 1 FROM appointment_waitlist WHERE referral=?').get(id))
    }
    if (careStaff.includes(user.role)) {
      detail.serviceCorrections = db.prepare(`SELECT prior_service AS priorService,service,rationale,corrected
        FROM referral_service_corrections WHERE referral=? ORDER BY version DESC LIMIT 20`).all(id)
      if (status === 'submitted') {
        const paused = db.prepare('SELECT service FROM facility_services WHERE facility=? AND intake_open=0')
          .all(user.facility).map(entry => entry.service)
        detail.correctionServices = services.filter(candidate => candidate !== service && !paused.includes(candidate))
      }
      detail.ownership = db.prepare(`SELECT owner.id AS assignee,COALESCE(o.escalated,0) AS escalated,
        COALESCE(o.version,0) AS version FROM referrals r ${ownershipJoin} WHERE r.id=?`).get(id)
      detail.eligibleStaff = eligibleReferralStaff(db, user.facility)
      if (!detail.ownership.assignee && isRoutingRecoveryOpen(db, id)) {
        const rule = configuredReferralRoute(db, user.facility, service)
        if (rule?.availableOwner) detail.routingRecovery = { owner: rule.ownerName, ruleVersion: rule.version }
      }
    }
    return detail
  })
}

function eligibleReferralStaff(db, facility) {
  return db.prepare(`SELECT id,name,role FROM users WHERE facility=? AND ${activeCareStaff}
    ORDER BY name COLLATE NOCASE,id`).all(facility)
}

export function readReferralRouting(db, user, service) {
  allow(user, 'reviewer')
  if (!services.includes(service)) throw new HttpError(400, 'invalid_input')
  const rule = db.prepare('SELECT assignee,version FROM referral_routing_rules WHERE facility=? AND service=?')
    .get(user.facility, service) ?? { assignee: null, version: 0 }
  return { ...rule, eligibleStaff: eligibleReferralStaff(db, user.facility) }
}

function facilityRoutingRules(db, facility) {
  return db.prepare(`SELECT rule.service, rule.assignee, owner.name, owner.role
    FROM referral_routing_rules rule
    LEFT JOIN users owner ON owner.id=rule.assignee AND owner.facility=rule.facility
      AND owner.active=1 AND owner.role IN ('coordinator','reviewer')
    WHERE rule.facility=?`).all(facility)
}

export function unavailableRoutingOwnerCount(db, user) {
  allow(user, 'reviewer')
  return facilityRoutingRules(db, user.facility).filter(rule => rule.assignee && !rule.role).length
}

export function referralRoutingSummary(db, user) {
  allow(user, 'reviewer')
  const now = Date.now()
  const byService = new Map(facilityRoutingRules(db, user.facility).map(rule => [rule.service, rule]))
  const missed = db.prepare(`WITH ranked AS (
    SELECT r.service,r.id,r.created,COUNT(*) OVER (PARTITION BY r.service) AS count,
      COUNT(CASE WHEN r.created<=? THEN 1 END) OVER (PARTITION BY r.service) AS missed24h,
      ROW_NUMBER() OVER (PARTITION BY r.service ORDER BY r.created,r.id) AS position
    FROM referrals r WHERE r.facility=? AND ${routingRecoveryCriteria}
  )
  SELECT service,id,created,count,missed24h FROM ranked WHERE position=1`)
    .all(responseCutoff(routingRecoveryWaitHours, now), user.facility)
  const missedByService = new Map(missed.map(row => [row.service, row]))
  const rows = services.map(service => {
    const rule = byService.get(service)
    const owner = rule?.role ? { name: rule.name, role: rule.role } : null
    const waiting = missedByService.get(service)
    return { service, owner, status: owner ? 'active' : rule?.assignee ? 'unavailable' : 'unassigned',
      missed: waiting?.count ?? 0, missed24h: waiting?.missed24h ?? 0, oldest: waiting ? { id: waiting.id, receivedAt: waiting.created } : null }
  })
  return { rows, unavailable: rows.filter(row => row.status === 'unavailable').length, asOf: new Date(now).toISOString() }
}

export function referralRoutingReport(db, user, query) {
  allow(user, 'reviewer')
  const days = query.get('days') ?? '30'
  const service = query.get('service') || ''
  if (!routingReportPeriods.includes(days) || (service && !services.includes(service))) {
    throw new HttpError(400, 'invalid_filter')
  }
  const periodDays = Number(days)
  const now = Date.now()
  const from = responseCutoff(periodDays * 24, now)
  const previousFrom = responseCutoff(periodDays * 48, now)
  const asOf = new Date(now).toISOString()
  const periods = db.prepare(`SELECT intake.service, intake.occurred>=? AS current,
      COUNT(CASE WHEN intake.action='referral_owner_routed' THEN 1 END) AS routed,
      COUNT(CASE WHEN intake.action='referral_routing_missed' THEN 1 END) AS missed,
      COUNT(CASE WHEN intake.occurred>=? AND intake.action='referral_routing_missed'
        AND ${routingUnresolvedCriteria} THEN 1 END) AS open
    FROM audit intake JOIN referrals r ON r.id=intake.referral AND r.facility=intake.facility
    WHERE intake.facility=? AND intake.action IN ('referral_owner_routed','referral_routing_missed')
      AND intake.occurred BETWEEN ? AND ?
      ${service ? 'AND intake.service=?' : ''}
    GROUP BY intake.service,current ORDER BY current DESC,open DESC,missed DESC,intake.service`)
    .all(from, from, user.facility, previousFrom, asOf, ...(service ? [service] : []))
  const rows = periods.filter(row => row.current).map(({ service, routed, missed, open }) => ({ service, routed, missed, open }))
  const previousRows = periods.filter(row => !row.current).map(({ service, routed, missed }) => ({ service, routed, missed }))
  return { periodDays, service, from, asOf, previousFrom, rows, previousRows }
}

export function changeReferralRouting(db, user, { service, assignee, version }) {
  allow(user, 'reviewer')
  if (!services.includes(service) || !Number.isSafeInteger(version) || version < 0 ||
      !(assignee === null || (typeof assignee === 'string' && assignee.length > 0 && assignee.length <= 128))) {
    throw new HttpError(400, 'invalid_input')
  }
  return transaction(db, () => {
    const current = db.prepare('SELECT assignee,version FROM referral_routing_rules WHERE facility=? AND service=?')
      .get(user.facility, service) ?? { assignee: null, version: 0 }
    if (current.version !== version) throw new HttpError(409, 'referral_routing_changed')
    if (assignee && !db.prepare(`SELECT 1 FROM users WHERE id=? AND facility=? AND ${activeCareStaff}`).get(assignee, user.facility)) {
      throw new HttpError(409, 'owner_unavailable')
    }
    if (current.assignee === assignee) return { version }
    db.prepare(`INSERT INTO referral_routing_rules(facility,service,assignee,version) VALUES(?,?,?,?)
      ON CONFLICT(facility,service) DO UPDATE SET assignee=excluded.assignee,version=excluded.version`)
      .run(user.facility, service, assignee, version + 1)
    audit(db, user, assignee ? 'referral_routing_saved' : 'referral_routing_cleared', null, service)
    return { version: version + 1 }
  })
}

export function changeReferralOwnership(db, user, id, input) {
  allow(user, ...careStaff)
  const { version, queue, referralVersion, ruleVersion } = input
  const claiming = input.action === 'claim'
  const recovering = input.action === 'recover_default'
  const clarification = claiming && ['clarification', 'clarification-24h'].includes(queue)
  const routing = claiming && ['routing-missed', 'routing-missed-24h'].includes(queue)
  if (!Number.isSafeInteger(version) || version < 0 ||
      (claiming && queue !== undefined && !clarification && !routing) ||
      ((clarification || recovering || routing) && (!Number.isSafeInteger(referralVersion) || referralVersion < 1)) ||
      (recovering && (!Number.isSafeInteger(ruleVersion) || ruleVersion < 1)) ||
      (!claiming && !recovering && (!(input.assignee === null ||
        (typeof input.assignee === 'string' && input.assignee.length > 0 && input.assignee.length <= 128)) ||
        typeof input.escalated !== 'boolean'))) {
    throw new HttpError(400, 'invalid_input')
  }
  return transaction(db, () => {
    const referral = findReferral(db, user, id)
    const current = db.prepare(`SELECT o.assignee,owner.id AS activeAssignee,
        COALESCE(o.escalated,0) AS escalated,COALESCE(o.version,0) AS version
      FROM referrals r ${ownershipJoin} WHERE r.id=?`).get(id)
    if (claiming && current.activeAssignee) {
      if (current.activeAssignee === user.id) return { version: current.version }
      throw new HttpError(409, 'referral_already_claimed')
    }
    if (current.version !== version) throw new HttpError(409, 'ownership_conflict')
    let assignee = claiming ? user.id : input.assignee
    if (recovering) {
      if (current.activeAssignee || referral.version !== referralVersion || !isRoutingRecoveryOpen(db, id)) {
        throw new HttpError(409, 'routing_recovery_changed')
      }
      const rule = configuredReferralRoute(db, user.facility, referral.service)
      if (!rule?.availableOwner || rule.version !== ruleVersion) throw new HttpError(409, 'routing_recovery_changed')
      assignee = rule.availableOwner
    }
    if (clarification) {
      const latest = db.prepare(`SELECT clarification.responded FROM referrals r ${latestClarificationJoin}
        WHERE r.id=?`).get(id)
      if (referral.status !== 'submitted' || !latest || (queue === 'clarification-24h' &&
          latest.responded > responseCutoff(clarificationWaitHours))) {
        throw new HttpError(409, 'claim_clarification_resolved')
      }
      if (referral.version !== referralVersion) throw new HttpError(409, 'claim_referral_changed')
    }
    if (routing) {
      if (!isRoutingRecoveryOpen(db, id) ||
          (queue === 'routing-missed-24h' && referral.created > responseCutoff(routingRecoveryWaitHours))) {
        throw new HttpError(409, 'claim_routing_resolved')
      }
      if (referral.version !== referralVersion) throw new HttpError(409, 'claim_referral_changed')
    }
    if (claiming && !clarification && !routing && !db.prepare(`SELECT 1 FROM referrals r ${latestMessageJoin}
      WHERE r.id=? AND (latest.author=r.patient OR ${pendingAppointmentQuestion})`).get(id)) {
      throw new HttpError(409, 'claim_reply_resolved')
    }
    if (!recovering && assignee && !db.prepare(`SELECT 1 FROM users WHERE id=? AND facility=? AND ${activeCareStaff}`).get(assignee, user.facility)) {
      throw new HttpError(409, 'owner_unavailable')
    }
    const escalation = claiming || recovering ? current.escalated : Number(input.escalated)
    if (current.assignee === assignee && current.escalated === escalation) return { version }
    db.prepare(`INSERT INTO referral_ownership(referral,assignee,escalated,version) VALUES(?,?,?,?)
      ON CONFLICT(referral) DO UPDATE SET assignee=excluded.assignee,escalated=excluded.escalated,version=excluded.version`)
      .run(id, assignee, escalation, version + 1)
    if (recovering) audit(db, user, 'referral_owner_recovered', id, referral.service)
    else if (current.assignee !== assignee) audit(db, user, assignee ? 'referral_owner_assigned' : 'referral_owner_cleared', id)
    if (current.escalated !== escalation) audit(db, user, escalation ? 'referral_escalated' : 'referral_escalation_resolved', id)
    return { version: version + 1 }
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
    const rule = configuredReferralRoute(db, user.facility, input.service)
    if (rule) {
      if (rule.availableOwner) {
        db.prepare('INSERT INTO referral_ownership(referral,assignee,escalated,version) VALUES(?,?,0,1)')
          .run(input.id, rule.availableOwner)
      }
      audit(db, { facility: user.facility, id: 'referral-routing' },
        rule.availableOwner ? 'referral_owner_routed' : 'referral_routing_missed', input.id, input.service)
    }
    return { id: input.id }
  })
}

export function transition(db, user, id, input) {
  if (input.action === 'resubmit') allow(user, 'patient')
  else if (['request_information', 'correct_service'].includes(input.action)) allow(user, ...careStaff)
  else if (input.action === 'approve') allow(user, 'reviewer')
  else throw new HttpError(400, 'invalid_input')

  return transaction(db, () => {
    const row = findReferral(db, user, id)
    const expected = input.action === 'resubmit' ? 'needs_info' : 'submitted'
    if (row.version !== input.version || row.status !== expected) throw new HttpError(409, 'conflict')
    if (input.action === 'correct_service') {
      const { service } = input
      if (!services.includes(service) || service === row.service) throw new HttpError(400, 'invalid_input')
      const rationale = requiredText(input.rationale, 500)
      const intake = db.prepare('SELECT intake_open FROM facility_services WHERE facility=? AND service=?')
        .get(user.facility, service)
      if (intake?.intake_open === 0) throw new HttpError(409, 'service_closed')
      const corrected = new Date().toISOString()
      db.prepare('UPDATE referrals SET service=?,updated=?,version=version+1 WHERE id=?').run(service, corrected, id)
      db.prepare('INSERT INTO referral_service_corrections VALUES(?,?,?,?,?,?)')
        .run(id, row.version + 1, row.service, service, rationale, corrected)
      audit(db, user, 'referral_service_corrected', id)
      return { id, status: row.status }
    }
    const status = input.action === 'approve' ? 'approved' : input.action === 'resubmit' ? 'submitted' : 'needs_info'
    const now = new Date().toISOString()
    let reason = row.reason
    if (input.action === 'resubmit') {
      const response = requiredText(input.response === undefined ? input.reason : input.response, 1200)
      // Older clients submit an edited reason. Current clients send a separate reply.
      if (input.response === undefined) {
        if (response === row.reason) throw new HttpError(400, 'clarification_required')
        reason = response
      }
      db.prepare('INSERT INTO referral_clarifications VALUES(?,?,?,?,?)').run(id, row.version, row.request, response, now)
    }
    const request = input.action === 'request_information' ? requiredText(input.request, 500) : ''
    db.prepare('UPDATE referrals SET status=?, reason=?, request=?, updated=?, version=version+1 WHERE id=?')
      .run(status, reason, request, now, id)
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

export function auditFeed(db, user, query) {
  allow(user, 'auditor', 'reviewer')
  const before = query.get('before')
  const size = query.get('size') ?? '25'
  const reference = (query.get('ref') ?? '').trim().replace(/^#/, '').toLowerCase()
  const action = query.get('action') || ''
  const { from, through } = receivedRange(query, 'from', 'through')
  if ((action && !/^[a-z][a-z0-9_]{0,79}$/.test(action)) ||
      (before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) ||
      !['10', '25'].includes(size) ||
      (reference && !/^[a-f0-9]{8}(?:-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})?$/.test(reference))) {
    throw new HttpError(400, 'invalid_filter')
  }
  const limit = Number(size)
  const parameters = [user.facility, before === null ? Number.MAX_SAFE_INTEGER : Number(before)]
  if (reference) parameters.push(reference + '%')
  if (action) parameters.push(action)
  if (from) parameters.push(from + 'T00:00:00.000Z')
  if (through) parameters.push(through + 'T23:59:59.999Z')
  const rows = db.prepare(`SELECT a.id,a.action,a.referral,a.service,a.complaint,a.incident,a.corrective_action AS correctiveAction,a.audit_sample AS auditSample,
    a.directory_provider AS directoryProvider,a.occurred,COALESCE(u.name,a.actor) AS actor
    FROM audit a LEFT JOIN users u ON u.id=a.actor AND u.facility=a.facility
    WHERE a.facility=? AND a.id < ?
      ${reference ? 'AND COALESCE(a.audit_sample,a.corrective_action,a.referral,a.complaint,a.incident,a.directory_provider) LIKE ?' : ''}
      ${action ? 'AND a.action=?' : ''}
      ${from ? 'AND a.occurred>=?' : ''}
      ${through ? 'AND a.occurred<=?' : ''}
    ORDER BY a.id DESC LIMIT ?`)
    .all(...parameters, limit + 1)
  const actions = db.prepare('SELECT DISTINCT action FROM audit WHERE facility=? ORDER BY action')
    .all(user.facility).map(row => row.action)
  return { rows: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1].id : null, actions }
}
