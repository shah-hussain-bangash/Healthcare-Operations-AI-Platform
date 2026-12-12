import { createHash, randomUUID } from 'node:crypto'
import { audit, services, transaction } from './database.js'
import { appointmentUnreadQuery } from './inbox.js'
import { allow, HttpError, pendingBookingMessages, referralId } from './referrals.js'

const staff = ['coordinator', 'reviewer']
const duration = 30 * 60000
const waitlistWeek = 7 * 86400000
const now = () => new Date().toISOString()
const pageSize = 12
const patientFree = `NOT EXISTS (SELECT 1 FROM appointments a JOIN referrals booked ON booked.id=a.referral
  JOIN appointment_slots reserved ON reserved.id=a.slot
  WHERE booked.facility=r.facility AND booked.patient=r.patient AND a.status='scheduled' AND reserved.starts=s.starts)`
const matchingSlotWhere = `WHERE s.facility=r.facility AND s.service=r.service AND s.is_open=1 AND s.starts>?
  AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot=s.id AND a.status='scheduled') AND ${patientFree}`
const matchingSlot = `EXISTS (SELECT 1 FROM appointment_slots s ${matchingSlotWhere})`

function page(query) {
  const value = Number(query.get('page') ?? 1)
  if (!Number.isSafeInteger(value) || value < 1 || value > 10000) throw new HttpError(400, 'invalid_filter')
  return (value - 1) * pageSize
}
function result(rows) {
  return { rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize }
}
function checkedId(value) {
  if (typeof value !== 'string' || !referralId.test(value)) throw new HttpError(400, 'invalid_input')
  return value
}
function approvedReferral(db, user, id) {
  const row = db.prepare('SELECT * FROM referrals WHERE id=? AND facility=?').get(checkedId(id), user.facility)
  if (!row || (user.role === 'patient' && row.patient !== user.id)) throw new HttpError(404, 'not_found')
  if (row.status !== 'approved') throw new HttpError(409, 'approval_required')
  return row
}
export function findReferralAppointment(db, user, id, referral) {
  const row = db.prepare(`SELECT a.*,s.starts FROM appointments a JOIN appointment_slots s ON s.id=a.slot
    WHERE a.id=? AND a.referral=? AND s.facility=?`).get(checkedId(id), referral, user.facility)
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

export function listAppointments(db, user, query) {
  allow(user, ...staff, 'patient', 'auditor')
  const patient = user.role === 'patient'
  const filter = query.get('reply') ?? ''
  const period = query.get('period') ?? ''
  const appointment = query.get('appointment') ?? ''
  if (!['', 'waiting', 'unread'].includes(filter) || !['', 'upcoming', 'history'].includes(period)) {
    throw new HttpError(400, 'invalid_filter')
  }
  if (filter || period || appointment) allow(user, 'patient')
  if (appointment) checkedId(appointment)
  const offset = page(query)
  const time = Date.now()
  const startsAfter = new Date(time).toISOString()
  const unread = patient ? appointmentUnreadQuery(user, time) : { sql: '', parameters: [] }
  const pending = `EXISTS (SELECT 1 ${pendingBookingMessages} AND context.appointment=a.id)`
  const upcoming = "a.status='scheduled' AND s.starts>?"
  const rows = db.prepare(unread.sql + `SELECT a.id,a.referral,a.status,s.starts,s.service
    ${patient ? `,${pending} AS awaitingReply,u.unreadReplies,u.unreadThrough` : ''}
    ${appointment ? `,(a.status='cancelled' AND r.status='approved' AND NOT EXISTS
      (SELECT 1 FROM appointments active WHERE active.referral=r.id AND active.status='scheduled')) AS canRebook` : ''}
    FROM appointments a JOIN appointment_slots s ON s.id=a.slot JOIN referrals r ON r.id=a.referral
    ${patient ? 'LEFT JOIN appointment_unread u ON u.appointment=a.id' : ''}
    WHERE s.facility=? ${patient ? 'AND r.patient=?' : ''}
    ${appointment ? 'AND a.id=?' : ''}
    ${filter === 'waiting' ? 'AND ' + pending : filter === 'unread' ? 'AND u.unreadReplies>0' : ''}
    ${period === 'upcoming' ? 'AND (' + upcoming + ')' : period === 'history' ? 'AND NOT (' + upcoming + ')' : ''}
    ORDER BY CASE WHEN ${upcoming} THEN s.starts END ASC NULLS LAST,
      s.starts DESC, a.id LIMIT ? OFFSET ?`)
    .all(...unread.parameters, user.facility, ...(patient ? [user.id] : []),
      ...(appointment ? [appointment] : []), ...(period ? [startsAfter] : []),
      startsAfter, pageSize + 1, offset)
  if (appointment && !rows.length) throw new HttpError(404, 'not_found')
  const list = result(rows)
  if (patient) {
    list.rows = list.rows.map(({ unreadReplies, unreadThrough, ...row }) =>
      unreadReplies ? { ...row, unreadReplies, unreadThrough } : row)
  }
  if (appointment) {
    list.related = db.prepare(`SELECT linked.id,s.starts,
        CASE WHEN linked.id=a.previous THEN 'previous' ELSE 'replacement' END AS relation
      FROM appointments a JOIN appointments linked ON linked.referral=a.referral
        AND (linked.id=a.previous OR linked.previous=a.id)
      JOIN appointment_slots s ON s.id=linked.slot AND s.facility=?
      WHERE a.id=? ORDER BY relation,linked.created,linked.id`).all(user.facility, appointment)
  }
  return list
}

export function appointmentCalendar(db, user, id, language) {
  allow(user, 'patient')
  const booking = db.prepare(`WITH RECURSIVE booking AS (
      SELECT a.id,a.previous,a.referral,a.status,a.created,s.starts
      FROM appointments a JOIN referrals r ON r.id=a.referral
      JOIN appointment_slots s ON s.id=a.slot AND s.facility=r.facility
      WHERE a.id=? AND r.facility=? AND r.patient=?
    ), history(id,previous,referral,revision) AS (
      SELECT id,previous,referral,0 FROM booking
      UNION ALL
      SELECT a.id,a.previous,a.referral,h.revision+1
      FROM appointments a JOIN history h ON a.id=h.previous AND a.referral=h.referral
    )
    SELECT booking.status,booking.created,booking.starts,history.id AS original,history.revision
    FROM booking CROSS JOIN history ORDER BY history.revision DESC LIMIT 1`).get(checkedId(id), user.facility, user.id)
  if (!booking) throw new HttpError(404, 'not_found')
  if (booking.status !== 'scheduled' || booking.starts <= now()) throw new HttpError(409, 'appointment_changed')

  const calendarTime = date => new Date(date).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const uid = createHash('sha256').update(booking.original).digest('base64url')
  const title = language === 'ar' ? 'موعد في CareOps' : 'CareOps appointment'
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CareOps//Appointments//EN', 'BEGIN:VEVENT',
    'UID:' + uid + '@careops.local', 'SEQUENCE:' + booking.revision, 'DTSTAMP:' + calendarTime(booking.created),
    'DTSTART:' + calendarTime(booking.starts), 'DTEND:' + calendarTime(Date.parse(booking.starts) + duration),
    'SUMMARY:' + title, 'CLASS:PRIVATE', 'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR', ''
  ].join('\r\n')
}

export function schedulingSnapshot(db, user) {
  allow(user, ...staff)
  const current = Date.now()
  const startsAfter = new Date(current).toISOString()
  const through = new Date(current + 48 * 3600000).toISOString()
  const { upcoming } = db.prepare(`SELECT COUNT(*) AS upcoming
    FROM appointment_slots s JOIN appointments a ON a.slot=s.id AND a.status='scheduled'
    WHERE s.facility=? AND s.starts>? AND s.starts<=?`).get(user.facility, startsAfter, through)
  const waitlistByService = db.prepare(`WITH entries AS (
    SELECT r.service,w.joined,${matchingSlot} AS hasMatch
    FROM appointment_waitlist w JOIN referrals r ON r.id=w.referral WHERE r.facility=?
    )
    SELECT service,COUNT(*) AS total,SUM(hasMatch) AS matching,
      MIN(CASE WHEN NOT hasMatch THEN joined END) AS oldestWaiting,
      COUNT(CASE WHEN NOT hasMatch AND joined<=? THEN 1 END) AS waitingWeek
    FROM entries GROUP BY service ORDER BY matching DESC,total DESC,service`)
    .all(startsAfter, user.facility, new Date(current - waitlistWeek).toISOString())
  const waiting = waitlistByService.reduce((sum, row) => sum + row.total, 0)
  const matching = waitlistByService.reduce((sum, row) => sum + row.matching, 0)
  return { upcoming, waiting, matching, waitlistByService, asOf: startsAfter }
}

export function patientReferralActions(db, user) {
  allow(user, 'patient')
  const startsAfter = now()
  const needsInfo = db.prepare(`SELECT id,service FROM referrals
    WHERE facility=? AND patient=? AND status='needs_info' ORDER BY updated DESC,id LIMIT 1`)
    .get(user.facility, user.id) ?? null
  const bookable = db.prepare(`SELECT r.id,r.service FROM referrals r
    WHERE r.facility=? AND r.patient=? AND r.status='approved'
    AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.referral=r.id AND a.status='scheduled')
    AND ${matchingSlot}
    ORDER BY r.updated ASC,r.id LIMIT 1`).get(user.facility, user.id, startsAfter) ?? null
  const waitlistEntry = db.prepare(`WITH waiting AS (
    SELECT r.id,r.service,w.joined,
      (SELECT MIN(s.starts) FROM appointment_slots s ${matchingSlotWhere}) AS nextStart
    FROM appointment_waitlist w JOIN referrals r ON r.id=w.referral
    WHERE r.facility=? AND r.patient=? AND r.status='approved'
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.referral=r.id AND a.status='scheduled')
    )
    SELECT id,service,nextStart FROM waiting
    ORDER BY nextStart IS NULL,joined,id LIMIT 1`).get(startsAfter, user.facility, user.id)
  return { needsInfo, bookable, waitlistReady: waitlistEntry?.nextStart ? waitlistEntry : null,
    waitlistWaiting: Boolean(waitlistEntry && !waitlistEntry.nextStart) }
}

export function listSlots(db, user, query) {
  allow(user, ...staff, 'patient')
  const referral = query.get('referral')
  if (!referral) allow(user, ...staff)
  const parameters = [user.facility, now()]
  let filter = ''
  if (referral) {
    const row = approvedReferral(db, user, referral)
    filter = `AND s.service=? AND s.is_open=1 AND a.id IS NULL
      AND NOT EXISTS (SELECT 1 FROM appointments busy JOIN appointment_slots reserved ON reserved.id=busy.slot
        JOIN referrals booked ON booked.id=busy.referral
        WHERE booked.facility=s.facility AND booked.patient=? AND busy.status='scheduled' AND reserved.starts=s.starts)`
    parameters.push(row.service, row.patient)
  }
  const rows = db.prepare(`SELECT s.id,s.service,s.starts,s.is_open,a.id IS NOT NULL AS occupied
    FROM appointment_slots s LEFT JOIN appointments a ON a.slot=s.id AND a.status='scheduled'
    WHERE s.facility=? AND s.starts>? ${filter}
    ORDER BY s.starts,s.service,s.id LIMIT ? OFFSET ?`).all(...parameters, pageSize + 1, page(query))
  return result(rows)
}

export function changeSlot(db, user, input) {
  allow(user, ...staff)
  return transaction(db, () => {
    if (input.action === 'create') {
      const starts = typeof input.starts === 'string' ? Date.parse(input.starts) : NaN
      if (!services.includes(input.service) || !Number.isFinite(starts) || starts % duration !== 0 ||
          new Date(starts).toISOString() !== input.starts || starts <= Date.now() || starts > Date.now() + 365 * 86400000) throw new HttpError(400, 'slot_time_invalid')
      const id = randomUUID()
      const created = db.prepare('INSERT OR IGNORE INTO appointment_slots(id,facility,service,starts) VALUES(?,?,?,?)')
        .run(id, user.facility, input.service, new Date(starts).toISOString())
      if (!created.changes) throw new HttpError(409, 'slot_exists')
      audit(db, user, 'appointment_slot_created')
      return { id }
    }
    if (input.action !== 'close' && input.action !== 'reopen') throw new HttpError(400, 'invalid_input')
    const id = checkedId(input.id)
    const slot = db.prepare('SELECT * FROM appointment_slots WHERE id=? AND facility=?').get(id, user.facility)
    if (!slot) throw new HttpError(404, 'not_found')
    if (slot.starts <= now() || db.prepare("SELECT 1 FROM appointments WHERE slot=? AND status='scheduled'").get(id)) {
      throw new HttpError(409, 'slot_unavailable')
    }
    const open = input.action === 'reopen' ? 1 : 0
    if (slot.is_open !== open) {
      db.prepare('UPDATE appointment_slots SET is_open=? WHERE id=?').run(open, id)
      audit(db, user, open ? 'appointment_slot_opened' : 'appointment_slot_closed')
    }
    return { id }
  })
}

function recordAppointmentChange(db, user, action, referral, appointment) {
  const event = audit(db, user, action, referral)
  db.prepare('INSERT INTO appointment_audit_events(audit_event,appointment) VALUES(?,?)').run(event, appointment)
}

export function changeAppointment(db, user, input) {
  allow(user, ...staff, 'patient')
  return transaction(db, () => {
    const referral = approvedReferral(db, user, input.referral)
    if (input.action === 'cancel') {
      const old = findReferralAppointment(db, user, input.id, referral.id)
      if (old.status === 'cancelled') return { id: old.id }
      if (old.status !== 'scheduled' || old.starts <= now()) throw new HttpError(409, 'appointment_changed')
      db.prepare("UPDATE appointments SET status='cancelled' WHERE id=?").run(old.id)
      recordAppointmentChange(db, user, 'appointment_cancelled', referral.id, old.id)
      return { id: old.id }
    }

    if (!['book', 'reschedule'].includes(input.action)) throw new HttpError(400, 'invalid_input')
    const id = checkedId(input.id)
    const slot = checkedId(input.slot)
    const previous = input.action === 'reschedule' ? checkedId(input.previous) : null
    const replay = db.prepare('SELECT referral,slot,previous FROM appointments WHERE id=?').get(id)
    if (replay) {
      if (replay.referral !== referral.id || replay.slot !== slot || replay.previous !== previous) {
        throw new HttpError(409, 'appointment_changed')
      }
      return { id }
    }
    if (previous) {
      const old = findReferralAppointment(db, user, previous, referral.id)
      if (old.status !== 'scheduled' || old.starts <= now() || old.slot === slot) throw new HttpError(409, 'appointment_changed')
      db.prepare("UPDATE appointments SET status='rescheduled' WHERE id=?").run(previous)
    } else {
      if (user.role !== 'patient' && !db.prepare('SELECT 1 FROM appointment_waitlist WHERE referral=?').get(referral.id)) {
        throw new HttpError(409, 'waitlist_required')
      }
      if (db.prepare("SELECT 1 FROM appointments WHERE referral=? AND status='scheduled'").get(referral.id)) {
        throw new HttpError(409, 'appointment_exists')
      }
    }
    const available = db.prepare(`SELECT s.starts FROM appointment_slots s WHERE s.id=? AND s.facility=? AND s.service=?
      AND s.is_open=1 AND s.starts>? AND NOT EXISTS
      (SELECT 1 FROM appointments a WHERE a.slot=s.id AND a.status='scheduled')`)
      .get(slot, user.facility, referral.service, now())
    if (!available) throw new HttpError(409, 'slot_unavailable')
    const overlap = db.prepare(`SELECT 1 FROM appointments a JOIN appointment_slots s ON s.id=a.slot
      JOIN referrals r ON r.id=a.referral WHERE r.facility=? AND r.patient=? AND a.status='scheduled' AND s.starts=?`)
      .get(referral.facility, referral.patient, available.starts)
    if (overlap) throw new HttpError(409, 'appointment_overlap')
    db.prepare("INSERT INTO appointments VALUES(?,?,?,?,'scheduled',?)").run(id, slot, referral.id, previous, now())
    db.prepare('DELETE FROM appointment_waitlist WHERE referral=?').run(referral.id)
    recordAppointmentChange(db, user, previous ? 'appointment_rescheduled' : 'appointment_booked', referral.id, id)
    return { id }
  })
}

export function waitlist(db, user, query) {
  allow(user, ...staff, 'patient')
  const availability = query.get('availability') ?? ''
  const service = query.get('service') ?? ''
  const sort = query.get('sort') ?? ''
  const search = (query.get('ref') ?? '').trim().toLowerCase()
  const reference = search.replace(/^#/, '')
  if (!['', 'open', 'waiting', 'waiting-week'].includes(availability) || (service && !services.includes(service)) ||
      !['', 'earliest'].includes(sort) || (search && !/^[a-f0-9]{8}$/.test(reference) && !referralId.test(reference))) {
    throw new HttpError(400, 'invalid_filter')
  }
  const referral = query.get('referral')
  if (referral !== null) {
    allow(user, 'patient')
    checkedId(referral)
  }
  const patient = user.role === 'patient' ? [user.id] : []
  const current = Date.now()
  const asOf = new Date(current).toISOString()
  const filters = {
    open: 'WHERE nextStart IS NOT NULL',
    waiting: 'WHERE nextStart IS NULL',
    'waiting-week': 'WHERE nextStart IS NULL AND joined<=?'
  }
  const rows = db.prepare(`WITH entries AS (
    SELECT r.id AS referral,r.service,w.joined,
    (SELECT MIN(s.starts) FROM appointment_slots s ${matchingSlotWhere}) AS nextStart
    FROM appointment_waitlist w JOIN referrals r ON r.id=w.referral
    WHERE r.facility=? ${patient.length ? 'AND r.patient=?' : ''}
    ${referral ? 'AND r.id=?' : ''}
    ${service ? 'AND r.service=?' : ''}
    ${reference ? 'AND r.id LIKE ?' : ''}
    ) SELECT * FROM entries
    ${filters[availability] ?? ''}
    ORDER BY ${sort === 'earliest' ? 'nextStart ASC NULLS LAST,' : ''}joined,referral LIMIT ? OFFSET ?`)
    .all(asOf, user.facility, ...patient, ...(referral ? [referral] : []), ...(service ? [service] : []),
      ...(reference ? [reference + '%'] : []),
      ...(availability === 'waiting-week' ? [new Date(current - waitlistWeek).toISOString()] : []), pageSize + 1, page(query))
  return {
    ...result(rows.map(row => ({
      ...row, available: Number(row.nextStart !== null),
      waitHours: Math.max(0, Math.floor((current - Date.parse(row.joined)) / 3600000))
    }))),
    asOf
  }
}

export function changeWaitlist(db, user, input) {
  allow(user, 'patient')
  return transaction(db, () => {
    const referral = approvedReferral(db, user, input.referral)
    if (input.action === 'join') {
      if (db.prepare("SELECT 1 FROM appointments WHERE referral=? AND status='scheduled'").get(referral.id)) {
        throw new HttpError(409, 'appointment_exists')
      }
      const added = db.prepare('INSERT OR IGNORE INTO appointment_waitlist VALUES(?,?)').run(referral.id, now())
      if (added.changes) audit(db, user, 'appointment_waitlisted', referral.id)
    } else if (input.action === 'leave') {
      const removed = db.prepare('DELETE FROM appointment_waitlist WHERE referral=?').run(referral.id)
      if (removed.changes) audit(db, user, 'appointment_waitlist_left', referral.id)
    } else throw new HttpError(400, 'invalid_input')
    return { id: referral.id }
  })
}
