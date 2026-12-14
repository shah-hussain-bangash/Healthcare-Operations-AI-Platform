import { transaction } from './database.js'
import { allow, findReferral, HttpError, latestMessageJoin, referralId } from './referrals.js'

const day = 86400000
const defaultReminderHours = 48
const reminderWindows = [2, 24, defaultReminderHours]
const scheduleEvents = "'appointment_booked','appointment_rescheduled','appointment_cancelled'"
const isSchedulingUpdate = `kind IN (${scheduleEvents},'appointment_reminder')`
const activity = `
  WITH current_patient(facility,patient,since,now,soon,reminders) AS (VALUES(?,?,?,?,?,?)),
  patient_referrals AS (
    SELECT r.id,r.service,p.* FROM referrals r JOIN current_patient p
      ON r.facility=p.facility AND r.patient=p.patient
  ), events AS (
    SELECT 'audit:' || a.id AS id, r.id AS referral,r.service,a.action AS kind,a.occurred AS created,NULL AS starts,a.id AS auditId
    FROM patient_referrals r JOIN audit a ON a.referral=r.id AND a.facility=r.facility
    WHERE a.occurred>=r.since AND (
      a.action IN ('information_requested','referral_approved','fhir_dispatch_delivered',${scheduleEvents})
      OR (a.action='referral_message_sent' AND a.actor<>r.patient)
    )
    UNION ALL
    SELECT 'appointment:' || a.id, r.id,r.service,'appointment_reminder',r.now,s.starts,NULL
    FROM patient_referrals r JOIN appointments a ON a.referral=r.id
      JOIN appointment_slots s ON s.id=a.slot AND s.facility=r.facility
    WHERE r.reminders=1 AND a.status='scheduled' AND s.starts>=r.now AND s.starts<=r.soon
  ), inbox AS (
    SELECT e.*,m.read_at IS NOT NULL AS hasRead FROM events e
    LEFT JOIN patient_inbox_reads m ON m.event=e.id AND m.patient=(SELECT patient FROM current_patient)
  )
`

const bookingReplyJoins = `LEFT JOIN referral_message_appointments context
    ON kind='referral_message_sent' AND context.audit_event=inbox.auditId
  LEFT JOIN appointments booked ON booked.id=context.appointment AND booked.referral=inbox.referral
  LEFT JOIN appointment_slots slot ON slot.id=booked.slot`
const hasBookingReply = 'slot.starts IS NOT NULL'

function preferences(db, user) {
  const record = db.prepare(`SELECT appointment_reminders,appointment_reminder_hours
    FROM patient_inbox_preferences WHERE patient=?`).get(user.id)
  return {
    appointmentReminders: record ? Boolean(record.appointment_reminders) : true,
    appointmentReminderHours: record?.appointment_reminder_hours ?? defaultReminderHours
  }
}

function activityScope(user, settings, time) {
  return [
    user.facility, user.id,
    new Date(time - 90 * day).toISOString(), new Date(time).toISOString(),
    new Date(time + (settings.appointmentReminderHours ?? defaultReminderHours) * 3600000).toISOString(),
    Number(settings.appointmentReminders)
  ]
}

export function inbox(db, user, query) {
  allow(user, 'patient')
  const page = Number(query.get('page') ?? 1)
  const filter = query.get('filter') || 'all'
  if (!['all', 'unread', 'schedule', 'schedule-unread', 'appointment', 'appointment-unread'].includes(filter) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    throw new HttpError(400, 'invalid_filter')
  }
  const settings = preferences(db, user)
  const scope = activityScope(user, settings, Date.now())
  const counts = db.prepare(activity + `SELECT COUNT(*) AS unread,
      COUNT(CASE WHEN ${isSchedulingUpdate} THEN 1 END) AS unreadSchedulingUpdates,
      COUNT(CASE WHEN ${hasBookingReply} THEN 1 END) AS unreadAppointmentReplies,
      MAX(CASE WHEN ${hasBookingReply} THEN auditId END) AS appointmentRepliesThrough
    FROM inbox ${bookingReplyJoins} WHERE hasRead=0`).get(...scope)
  const bookingFilter = filter === 'appointment' || filter === 'appointment-unread'
  const conditions = []
  if (bookingFilter) conditions.push(hasBookingReply)
  if (filter === 'schedule' || filter === 'schedule-unread') conditions.push(isSchedulingUpdate)
  if (['unread', 'schedule-unread', 'appointment-unread'].includes(filter)) conditions.push('hasRead=0')
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''
  const rows = db.prepare(activity + `SELECT inbox.id,inbox.referral,inbox.service,kind,inbox.created,inbox.starts,hasRead,
      context.appointment,context.message,slot.starts AS appointmentStarts,
      changed.id AS changedAppointment,changed_slot.starts AS changedStarts
    FROM inbox ${bookingReplyJoins}
    LEFT JOIN appointment_audit_events change ON change.audit_event=inbox.auditId
    LEFT JOIN appointments changed ON changed.id=change.appointment AND changed.referral=inbox.referral
    LEFT JOIN appointment_slots changed_slot ON changed_slot.id=changed.slot
      AND changed_slot.facility=(SELECT facility FROM current_patient)
    ${where}
    ORDER BY (inbox.starts IS NULL),inbox.starts ASC,inbox.created DESC,
      ${bookingFilter ? 'inbox.auditId DESC,' : ''}inbox.id DESC LIMIT 13 OFFSET ?`)
    .all(...scope, (page - 1) * 12)
  const entries = rows.slice(0, 12).map(({ appointment, message, appointmentStarts, changedAppointment, changedStarts, ...row }) => {
    if (appointmentStarts) return { ...row, bookingReply: { appointment, message, starts: appointmentStarts } }
    if (row.kind === 'appointment_reminder') return { ...row, reminderAppointment: row.id.slice('appointment:'.length) }
    if (changedStarts) return { ...row, appointmentChange: { id: changedAppointment, starts: changedStarts } }
    return row
  })
  return { rows: entries, ...counts, hasNext: rows.length > 12, ...settings, appointmentReminderWindows: reminderWindows }
}

function patientConversationRows(db, user, status, limit, offset = 0) {
  const senderFilter = status === 'waiting' ? ' AND latest.author=r.patient'
    : status === 'replied' ? ' AND latest.author<>r.patient' : ''
  const settings = { appointmentReminders: false }
  return db.prepare(activity + `, unread_replies AS (
      SELECT referral, COUNT(*) AS unreadReplies, MAX(auditId) AS unreadThrough
      FROM inbox WHERE kind='referral_message_sent' AND hasRead=0 GROUP BY referral
    )
    SELECT r.id,r.service,latest.created,COALESCE(u.unreadReplies,0) AS unreadReplies,u.unreadThrough,
      CASE WHEN latest.author=r.patient THEN 'patient' ELSE 'careTeam' END AS sender
    FROM referrals r ${latestMessageJoin} LEFT JOIN unread_replies u ON u.referral=r.id
    WHERE r.facility=? AND r.patient=?${senderFilter}${status === 'unread' ? ' AND u.unreadReplies>0' : ''}
    ORDER BY latest.created DESC,latest.rowid DESC LIMIT ? OFFSET ?`)
    .all(...activityScope(user, settings, Date.now()), user.facility, user.id, limit, offset)
}

export function patientRecentConversations(db, user) {
  allow(user, 'patient')
  return patientConversationRows(db, user, '', 3)
}

export function patientConversations(db, user, query) {
  allow(user, 'patient')
  const status = query.get('status') ?? ''
  const page = Number(query.get('page') ?? 1)
  if (!['', 'waiting', 'replied', 'unread'].includes(status) || !Number.isInteger(page) || page < 1 || page > 10000) {
    throw new HttpError(400, 'invalid_filter')
  }
  const size = 12
  const rows = patientConversationRows(db, user, status, size + 1, (page - 1) * size)
  return { rows: rows.slice(0, size), page, status, hasNext: rows.length > size && page < 10000 }
}

export function appointmentUnreadQuery(user, time) {
  allow(user, 'patient')
  return {
    sql: activity + `, appointment_unread AS (
      SELECT context.appointment,COUNT(*) AS unreadReplies,MAX(auditId) AS unreadThrough
      FROM inbox JOIN referral_message_appointments context ON context.audit_event=inbox.auditId
      WHERE kind='referral_message_sent' AND hasRead=0 GROUP BY context.appointment
    )`,
    parameters: activityScope(user, { appointmentReminders: false }, time)
  }
}

export function updateInbox(db, user, input) {
  allow(user, 'patient')
  if (input.action === 'preferences') {
    const { appointmentReminders, appointmentReminderHours } = input
    if ((appointmentReminders === undefined && appointmentReminderHours === undefined) ||
        (appointmentReminders !== undefined && typeof appointmentReminders !== 'boolean') ||
        (appointmentReminderHours !== undefined && !reminderWindows.includes(appointmentReminderHours))) {
      throw new HttpError(400, 'invalid_input')
    }
    db.prepare(`INSERT INTO patient_inbox_preferences(patient,appointment_reminders,appointment_reminder_hours)
      VALUES(:patient,COALESCE(:enabled,1),COALESCE(:hours,:defaultHours))
      ON CONFLICT(patient) DO UPDATE SET
        appointment_reminders=COALESCE(:enabled,appointment_reminders),
        appointment_reminder_hours=COALESCE(:hours,appointment_reminder_hours)`)
      .run({ patient: user.id, enabled: appointmentReminders === undefined ? null : Number(appointmentReminders),
        hours: appointmentReminderHours ?? null, defaultHours: defaultReminderHours })
    return preferences(db, user)
  }
  const validThrough = Number.isSafeInteger(input.through) && input.through > 0
  if (!['read', 'read_all', 'read_replies', 'read_appointment_replies', 'read_scheduling_updates'].includes(input.action) ||
      (input.action === 'read_appointment_replies' && !validThrough) ||
      (input.action === 'read' && (typeof input.id !== 'string' || input.id.length > 60)) ||
      (input.action === 'read_replies' && (
        typeof input.referral !== 'string' || !referralId.test(input.referral) ||
        !validThrough ||
        (input.appointment !== undefined && (typeof input.appointment !== 'string' || !referralId.test(input.appointment)))))) {
    throw new HttpError(400, 'invalid_input')
  }

  return transaction(db, () => {
    const time = Date.now()
    const scope = activityScope(user, preferences(db, user), time)
    const readAt = new Date(time).toISOString()
    if (input.action === 'read') {
      const found = db.prepare(activity + 'SELECT id FROM inbox WHERE id=?').get(...scope, input.id)
      if (!found) throw new HttpError(404, 'not_found')
      db.prepare('INSERT OR IGNORE INTO patient_inbox_reads VALUES(?,?,?)').run(user.id, found.id, readAt)
    } else if (input.action === 'read_replies') {
      findReferral(db, user, input.referral)
      const booking = input.appointment
      if (booking && !db.prepare('SELECT 1 FROM appointments WHERE id=? AND referral=?').get(booking, input.referral)) {
        throw new HttpError(404, 'not_found')
      }
      const bookingFilter = booking ? `AND EXISTS (SELECT 1 FROM referral_message_appointments context
        WHERE context.audit_event=inbox.auditId AND context.appointment=?)` : ''
      // Use the latest event shown in the list so arrivals after rendering stay unread.
      db.prepare(activity + `INSERT OR IGNORE INTO patient_inbox_reads SELECT ?,id,? FROM inbox
        WHERE hasRead=0 AND referral=? AND kind='referral_message_sent' AND auditId<=? ${bookingFilter}`)
        .run(...scope, user.id, readAt, input.referral, input.through, ...(booking ? [booking] : []))
    } else if (input.action === 'read_appointment_replies') {
      db.prepare(activity + `INSERT OR IGNORE INTO patient_inbox_reads SELECT ?,inbox.id,?
        FROM inbox ${bookingReplyJoins} WHERE hasRead=0 AND ${hasBookingReply} AND auditId<=?`)
        .run(...scope, user.id, readAt, input.through)
    } else {
      const category = input.action === 'read_scheduling_updates' ? ` AND ${isSchedulingUpdate}` : ''
      db.prepare(activity + `INSERT OR IGNORE INTO patient_inbox_reads SELECT ?,id,? FROM inbox WHERE hasRead=0${category}`)
        .run(...scope, user.id, readAt)
    }
    return { ok: true }
  })
}
