import { audit } from './database.js'
import { allow, findReferral, HttpError, referralTimelineActions } from './referrals.js'

const statuses = new Set(['submitted', 'needs_info', 'approved'])
const maxFacts = 20
const maxHighlights = 4
const maxResponseBytes = 32768

const recordedGroups = [
  ['referral_submitted', 'information_requested', 'referral_resubmitted', 'referral_approved'],
  ['appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_waitlisted', 'appointment_waitlist_left'],
  ['sharing_granted', 'sharing_withdrawn'], ['fhir_dispatch_delivered']
]

export function recordedHandoverEvents(actions) {
  return recordedGroups.map(group => actions.findIndex(action => group.includes(action)) + 1)
    .filter(Boolean).sort((a, b) => a - b)
}

export function handoverConfiguration(env) {
  if (!env.AI_HANDOVER_URL && !env.AI_HANDOVER_MODEL) return null
  const url = new URL(env.AI_HANDOVER_URL ?? '')
  const model = env.AI_HANDOVER_MODEL?.trim()
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/v1/chat/completions' || url.username || url.password || url.search || url.hash ||
      !model || !/^[a-zA-Z0-9._:/-]{1,120}$/.test(model)) {
    throw new Error('Handover requires a loopback chat completions URL and local model name')
  }
  return { url, model, busy: false }
}

function snapshot(db, user, id) {
  allow(user, 'reviewer', 'coordinator')
  const { status } = findReferral(db, user, id)
  const events = db.prepare(`SELECT id,action,occurred FROM audit WHERE facility=? AND referral=?
    AND action IN (${referralTimelineActions.map(() => '?').join(',')}) ORDER BY id DESC LIMIT ?`)
    .all(user.facility, id, ...referralTimelineActions, maxFacts)
  return { status, events }
}

async function readModelResponse(response) {
  if (!response.ok || !response.body) throw new Error('Provider request failed')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > maxResponseBytes) throw new Error('Oversized provider response')
      chunks.push(part.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return JSON.parse(Buffer.concat(chunks))
}

export async function selectHandover(config, status, actions) {
  if (!statuses.has(status) || actions.length > maxFacts || actions.some(action => !referralTimelineActions.includes(action))) {
    throw new Error('Invalid handover evidence')
  }
  if (!actions.length) return []
  if (config.busy) throw new HttpError(503, 'handover_busy')
  config.busy = true
  try {
    const response = await fetch(config.url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        model: config.model, stream: false, temperature: 0, max_tokens: 96,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'handover_highlights', strict: true,
            schema: {
              type: 'object', additionalProperties: false, required: ['highlights'],
              properties: { highlights: { type: 'array', maxItems: maxHighlights, items: { type: 'integer' } } }
            }
          }
        },
        messages: [{
          role: 'system',
          content: 'Select up to four operational event numbers for a referral handover. Array positions start at 1, newest first. Prefer latest scheduling, review and response events; include a consent change or delivery if relevant. Avoid repeating the same event type. Use fewer items when appropriate. No prose, diagnosis, advice or invented events. Return {"highlights": []} if none are useful.'
        }, {
          role: 'user',
          // The provider receives fixed enum values only. No notes, identity, facility, identifiers or timestamps.
          content: JSON.stringify({ status, events: actions.map((action, index) => [index + 1, action]) })
        }]
      })
    })
    const payload = await readModelResponse(response)
    const result = JSON.parse(payload.choices[0].message.content)
    const items = result?.highlights
    if (!Array.isArray(items) || Object.keys(result).length !== 1 || items.length > maxHighlights ||
        items.some(item => !Number.isInteger(item) || item < 1 || item > actions.length) ||
        new Set(items).size !== items.length) throw new Error('Invalid model selections')
    return items
  } catch {
    throw new HttpError(503, 'handover_unavailable')
  } finally {
    config.busy = false
  }
}

export async function draftHandover(db, authorize, id, config) {
  const user = authorize()
  const evidence = snapshot(db, user, id)
  if (!config) throw new HttpError(503, 'handover_unavailable')
  const highlights = await selectHandover(config, evidence.status, evidence.events.map(event => event.action))
  const current = authorize()
  if (current.id !== user.id || current.facility !== user.facility) throw new HttpError(403, 'forbidden')
  const latest = snapshot(db, current, id)
  if (latest.status !== evidence.status || latest.events.length !== evidence.events.length ||
      latest.events.some((event, index) => event.id !== evidence.events[index].id)) {
    throw new HttpError(409, 'handover_changed')
  }
  audit(db, current, 'handover_draft_requested', id)
  return {
    highlights, recorded: recordedHandoverEvents(latest.events.map(event => event.action)), status: latest.status,
    sources: latest.events.map(({ action, occurred }, index) => ({ number: index + 1, action, occurred }))
  }
}
