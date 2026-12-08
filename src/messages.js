import { audit, transaction } from './database.js'
import { allow, findReferral, HttpError, referralId } from './referrals.js'

const roles = ['patient', 'coordinator', 'reviewer']
const limit = 20

export function messageList(db, user, id, query) {
  allow(user, ...roles)
  const page = Number(query.get('page') ?? 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  return transaction(db, () => {
    const referral = findReferral(db, user, id)
    const rows = db.prepare(`SELECT m.id,m.text,m.created,
      CASE WHEN m.author=r.patient THEN 'patient' ELSE 'careTeam' END AS sender
      FROM referral_messages m JOIN referrals r ON r.id=m.referral
      WHERE m.referral=? ORDER BY m.created DESC,m.rowid DESC LIMIT ? OFFSET ?`)
      .all(id, limit + 1, (page - 1) * limit)
    const latest = page === 1 ? rows[0]?.sender : db.prepare(`SELECT CASE WHEN author=? THEN 'patient' ELSE 'careTeam' END AS sender
      FROM referral_messages WHERE referral=? ORDER BY created DESC,rowid DESC LIMIT 1`).get(referral.patient, id)?.sender
    audit(db, user, 'referral_messages_viewed', id)
    return { service: referral.service, rows: rows.slice(0, limit), hasNext: rows.length > limit, latestSender: latest ?? null }
  })
}

export function sendMessage(db, user, referral, input) {
  allow(user, ...roles)
  const { inReplyTo } = input
  if (inReplyTo !== undefined) {
    allow(user, 'coordinator', 'reviewer')
    if (typeof inReplyTo !== 'string' || !referralId.test(inReplyTo)) throw new HttpError(400, 'invalid_input')
  }
  if (typeof input.id !== 'string' || !referralId.test(input.id) ||
      typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1500) {
    throw new HttpError(400, 'invalid_input')
  }
  const message = input.text.trim()
  return transaction(db, () => {
    findReferral(db, user, referral)
    const previous = db.prepare('SELECT referral,author,text FROM referral_messages WHERE id=?').get(input.id)
    if (previous) {
      if (previous.referral !== referral || previous.author !== user.id || previous.text !== message) {
        throw new HttpError(409, 'message_conflict')
      }
      return { id: input.id }
    }
    if (inReplyTo !== undefined) {
      const latest = db.prepare(`SELECT id FROM referral_messages WHERE referral=?
        ORDER BY created DESC,rowid DESC LIMIT 1`).get(referral)
      if (latest?.id !== inReplyTo) throw new HttpError(409, 'message_thread_changed')
    }
    db.prepare('INSERT INTO referral_messages VALUES(?,?,?,?,?)')
      .run(input.id, referral, user.id, message, new Date().toISOString())
    audit(db, user, 'referral_message_sent', referral)
    return { id: input.id }
  })
}
