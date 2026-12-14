import { findReferralAppointment } from './appointments.js'
import { audit, transaction } from './database.js'
import { allow, appointmentReplyDeadline, findReferral, HttpError, informationRequestFollowUps, pendingBookingMessages, referralId } from './referrals.js'

const roles = ['patient', 'coordinator', 'reviewer']
const limit = 20

export function messageList(db, user, id, query, responseHours, dueSoonHours) {
  allow(user, ...roles)
  const followUp = query.get('followUp') === '1'
  if (followUp) allow(user, 'coordinator', 'reviewer')
  const page = Number(query.get('page') ?? 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  return transaction(db, () => {
    const referral = findReferral(db, user, id)
    const appointmentId = query.get('appointment')
    const selected = appointmentId === null ? null : findReferralAppointment(db, user, appointmentId, id)
    const message = query.get('message')
    let messagePage = page
    if (message !== null) {
      if (!selected || !referralId.test(message)) throw new HttpError(400, 'invalid_filter')
      const target = db.prepare(`SELECT m.created,m.rowid AS position
        FROM referral_messages m JOIN referral_message_appointments context ON context.message=m.id
        WHERE m.id=? AND m.referral=? AND context.appointment=? AND m.author<>?`)
        .get(message, id, selected.id, referral.patient)
      if (!target) throw new HttpError(404, 'not_found')
      const { newer } = db.prepare(`SELECT COUNT(*) AS newer FROM referral_messages m
        JOIN referral_message_appointments context ON context.message=m.id
        WHERE m.referral=? AND context.appointment=? AND (m.created,m.rowid)>(?,?)`)
        .get(id, selected.id, target.created, target.position)
      messagePage = Math.floor(newer / limit) + 1
    }
    const appointmentFilter = selected ? ' AND context.appointment=?' : ''
    const scope = selected ? [id, selected.id] : [id]
    const rows = db.prepare(`SELECT m.id,m.text,m.created,context.appointment,slot.starts,
      question.id AS questionId,question.text AS questionText,question.created AS questionCreated,
      CASE WHEN m.author=r.patient THEN 'patient' ELSE 'careTeam' END AS sender
      FROM referral_messages m JOIN referrals r ON r.id=m.referral
      LEFT JOIN referral_message_appointments context ON context.message=m.id
      LEFT JOIN appointments booked ON booked.id=context.appointment
      LEFT JOIN appointment_slots slot ON slot.id=booked.slot
      LEFT JOIN referral_messages question ON question.id=context.reply_to_question
        AND question.referral=m.referral AND question.author=r.patient
      WHERE m.referral=?${appointmentFilter} ORDER BY m.created DESC,m.rowid DESC LIMIT ? OFFSET ?`)
      .all(...scope, limit + 1, (messagePage - 1) * limit)
    const latest = messagePage === 1 ? rows[0]?.sender : db.prepare(`SELECT CASE WHEN m.author=? THEN 'patient' ELSE 'careTeam' END AS sender
      FROM referral_messages m LEFT JOIN referral_message_appointments context ON context.message=m.id
      WHERE m.referral=?${appointmentFilter} ORDER BY m.created DESC,m.rowid DESC LIMIT 1`).get(referral.patient, ...scope)?.sender
    const now = Date.now()
    const pendingAppointments = !selected && page === 1 && user.role !== 'patient'
      ? db.prepare(`SELECT a.id,s.starts,a.status,
          latest_question.id AS questionId,latest_question.text AS questionText,latest_question.created AS questionCreated,
          (SELECT MIN(m.created) ${pendingBookingMessages} AND context.appointment=a.id) AS waitingSince
          FROM appointments a
          JOIN appointment_slots s ON s.id=a.slot JOIN referrals r ON r.id=a.referral
          JOIN referral_messages latest_question ON latest_question.rowid=(
            SELECT m.rowid ${pendingBookingMessages} AND context.appointment=a.id
            ORDER BY m.created DESC,m.rowid DESC LIMIT 1)
          WHERE r.id=? ORDER BY latest_question.created DESC,latest_question.rowid DESC`).all(id)
        .map(({ questionId, questionText, questionCreated, ...row }) => ({
          ...row, ...appointmentReplyDeadline(row.waitingSince, responseHours, dueSoonHours, now),
          question: { id: questionId, text: questionText, created: questionCreated }
        }))
      : []
    const latestBooking = pendingAppointments[0]
    audit(db, user, 'referral_messages_viewed', id)
    return {
      service: referral.service,
      ...(followUp && referral.status === 'needs_info' && referral.request ? {
        informationRequest: { text: referral.request, sentAt: referral.updated, version: referral.version }
      } : {}),
      rows: rows.slice(0, limit).map(({ appointment, starts, questionId, questionText, questionCreated, ...row }) => ({
        ...row,
        ...(appointment ? { appointment: { id: appointment, starts } } : {}),
        ...(questionId ? { question: { id: questionId, text: questionText, created: questionCreated } } : {})
      })),
      hasNext: rows.length > limit, latestSender: latest ?? null,
      ...(message !== null ? { page: messagePage } : {}),
      ...(latestBooking ? {
        pendingAppointment: { id: latestBooking.id, starts: latestBooking.starts }, pendingAppointments
      } : {}),
      ...(selected ? { appointment: { id: selected.id, starts: selected.starts } } : {})
    }
  })
}

export function sendMessage(db, user, referral, input) {
  allow(user, ...roles)
  const { inReplyTo, appointment, question, requestVersion, firstFollowUpOnly } = input
  if (firstFollowUpOnly !== undefined && (firstFollowUpOnly !== true || requestVersion === undefined)) {
    throw new HttpError(400, 'invalid_input')
  }
  if (requestVersion !== undefined) {
    allow(user, 'coordinator', 'reviewer')
    if (!Number.isSafeInteger(requestVersion) || requestVersion < 1 ||
        inReplyTo !== undefined || appointment !== undefined || question !== undefined) {
      throw new HttpError(400, 'invalid_input')
    }
  }
  if (inReplyTo !== undefined || question !== undefined) {
    allow(user, 'coordinator', 'reviewer')
    if (typeof inReplyTo !== 'string' || !referralId.test(inReplyTo) ||
        (question !== undefined && (appointment === undefined || typeof question !== 'string' || !referralId.test(question)))) {
      throw new HttpError(400, 'invalid_input')
    }
  }
  if (typeof input.id !== 'string' || !referralId.test(input.id) ||
      typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1500) {
    throw new HttpError(400, 'invalid_input')
  }
  const message = input.text.trim()
  return transaction(db, () => {
    const current = findReferral(db, user, referral)
    if (appointment !== undefined) findReferralAppointment(db, user, appointment, referral)
    const result = followUpSentAt => ({
      id: input.id,
      ...(followUpSentAt ? { followUpSentAt } : {}),
      ...(question !== undefined ? db.prepare(`SELECT (
        SELECT COUNT(DISTINCT context.appointment) ${pendingBookingMessages}
      ) AS pendingBookingCount FROM referrals r WHERE r.id=?`).get(referral) : {})
    })
    const previous = db.prepare(`SELECT m.referral,m.author,m.text,m.created,context.appointment,context.reply_to_question,
      followup.request_version FROM referral_messages m
      LEFT JOIN referral_message_appointments context ON context.message=m.id
      LEFT JOIN referral_message_requests followup ON followup.message=m.id
      WHERE m.id=?`).get(input.id)
    if (previous) {
      if (previous.referral !== referral || previous.author !== user.id || previous.text !== message ||
          previous.appointment !== (appointment ?? null) || previous.reply_to_question !== (question ?? null) ||
          (previous.request_version !== null && previous.request_version !== requestVersion)) {
        throw new HttpError(409, 'message_conflict')
      }
      return result(previous.request_version === null ? undefined : previous.created)
    }
    if (requestVersion !== undefined && (current.status !== 'needs_info' || !current.request || current.version !== requestVersion)) {
      throw new HttpError(409, 'information_request_changed')
    }
    if (firstFollowUpOnly && db.prepare(`SELECT 1 FROM referrals r
      WHERE r.id=? AND EXISTS (SELECT 1 ${informationRequestFollowUps})`).get(referral)) {
      throw new HttpError(409, 'information_request_already_followed_up')
    }
    if (inReplyTo !== undefined) {
      const latest = db.prepare(`SELECT id FROM referral_messages WHERE referral=?
        ORDER BY created DESC,rowid DESC LIMIT 1`).get(referral)
      if (latest?.id !== inReplyTo) throw new HttpError(409, 'message_thread_changed')
    }
    if (question !== undefined) {
      const latestQuestion = db.prepare(`SELECT (
          SELECT m.id ${pendingBookingMessages} AND context.appointment=?
          ORDER BY m.created DESC,m.rowid DESC LIMIT 1
        ) AS id FROM referrals r WHERE r.id=?`).get(appointment, referral)
      if (latestQuestion?.id !== question) throw new HttpError(409, 'message_thread_changed')
    }
    const now = new Date().toISOString()
    db.prepare('INSERT INTO referral_messages VALUES(?,?,?,?,?)')
      .run(input.id, referral, user.id, message, now)
    if (requestVersion !== undefined) {
      db.prepare('INSERT INTO referral_message_requests(message,request_version) VALUES(?,?)').run(input.id, requestVersion)
    }
    const event = audit(db, user, 'referral_message_sent', referral)
    if (appointment !== undefined) {
      db.prepare(`INSERT INTO referral_message_appointments(message,appointment,audit_event,reply_to_question) VALUES(?,?,?,?)`)
        .run(input.id, appointment, event, question ?? null)
    }
    return result(requestVersion === undefined ? undefined : now)
  })
}
