import { transaction } from './database.js'
import { allow, HttpError } from './referrals.js'

const day = 86400000
const activity = `
  WITH current_patient(facility,patient,since,now,soon,reminders) AS (VALUES(?,?,?,?,?,?)),
  patient_referrals AS (
    SELECT r.id,r.service,p.* FROM referrals r JOIN current_patient p
      ON r.facility=p.facility AND r.patient=p.patient
  ), events AS (
    SELECT 'audit:' || a.id AS id, r.id AS referral,r.service,a.action AS kind,a.occurred AS created,NULL AS starts
    FROM patient_referrals r JOIN audit a ON a.referral=r.id AND a.facility=r.facility
    WHERE a.occurred>=r.since AND (
      a.action IN ('information_requested','referral_approved','fhir_dispatch_delivered',
        'appointment_booked','appointment_rescheduled','appointment_cancelled')
      OR (a.action='referral_message_sent' AND a.actor<>r.patient)
    )
    UNION ALL
    SELECT 'appointment:' || a.id, r.id,r.service,'appointment_reminder',r.now,s.starts
    FROM patient_referrals r JOIN appointments a ON a.referral=r.id
      JOIN appointment_slots s ON s.id=a.slot AND s.facility=r.facility
    WHERE r.reminders=1 AND a.status='scheduled' AND s.starts>=r.now AND s.starts<=r.soon
  ), inbox AS (
    SELECT e.*,m.read_at IS NOT NULL AS hasRead FROM events e
    LEFT JOIN patient_inbox_reads m ON m.event=e.id AND m.patient=(SELECT patient FROM current_patient)
  )
`

function preferences(db, user) {
  const record = db.prepare('SELECT appointment_reminders FROM patient_inbox_preferences WHERE patient=?').get(user.id)
  return { appointmentReminders: record ? Boolean(record.appointment_reminders) : true }
}

function activityScope(user, settings, time) {
  return [
    user.facility, user.id,
    new Date(time - 90 * day).toISOString(), new Date(time).toISOString(),
    new Date(time + 2 * day).toISOString(), Number(settings.appointmentReminders)
  ]
}

export function inbox(db, user, query) {
  allow(user, 'patient')
  const page = Number(query.get('page') ?? 1)
  const filter = query.get('filter') || 'all'
  if (!['all', 'unread'].includes(filter) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    throw new HttpError(400, 'invalid_filter')
  }
  const settings = preferences(db, user)
  const scope = activityScope(user, settings, Date.now())
  const unread = db.prepare(activity + 'SELECT COUNT(*) AS count FROM inbox WHERE hasRead=0').get(...scope).count
  const rows = db.prepare(activity + `SELECT * FROM inbox ${filter === 'unread' ? 'WHERE hasRead=0' : ''}
    ORDER BY (starts IS NULL),starts ASC,created DESC,id DESC LIMIT 13 OFFSET ?`).all(...scope, (page - 1) * 12)
  return { rows: rows.slice(0, 12), unread, hasNext: rows.length > 12, ...settings }
}

export function updateInbox(db, user, input) {
  allow(user, 'patient')
  if (input.action === 'preferences') {
    if (typeof input.appointmentReminders !== 'boolean') throw new HttpError(400, 'invalid_input')
    db.prepare(`INSERT INTO patient_inbox_preferences VALUES(?,?)
      ON CONFLICT(patient) DO UPDATE SET appointment_reminders=excluded.appointment_reminders`)
      .run(user.id, Number(input.appointmentReminders))
    return preferences(db, user)
  }
  if (!['read', 'read_all'].includes(input.action) ||
      (input.action === 'read' && (typeof input.id !== 'string' || input.id.length > 60))) {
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
    } else {
      db.prepare(activity + 'INSERT OR IGNORE INTO patient_inbox_reads SELECT ?,id,? FROM inbox WHERE hasRead=0')
        .run(...scope, user.id, readAt)
    }
    return { ok: true }
  })
}
