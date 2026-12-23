import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { capabilityAreaGroups, capabilityCatalogCsv, capabilityCoverage, catalogFilters, catalogSourcePages, catalogURL, coverageCounts, remainingCapabilitiesByArea, selectCapabilities } from '../public/catalog.js'
import { replyPerformanceCsv } from '../public/reply-performance.js'
import { openDatabase, seedDemo } from '../src/database.js'
import { buildServer } from '../src/server.js'

const origin = 'http://localhost:3000'

async function demoClient(t, dbPath = ':memory:', environment = {}) {
  const server = await buildServer({ APP_MODE: 'demo', APP_ORIGIN: origin, DB_PATH: dbPath, ...environment })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port

  async function call(path, { cookie, data, expected = 200, requestOrigin = origin } = {}) {
    const response = await fetch(base + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : {
        Origin: requestOrigin, 'Content-Type': 'application/json'
      }) },
      body: data === undefined ? undefined : JSON.stringify(data)
    })
    const json = await response.json()
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(json))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { response, json }
  }

  async function login(role, facility = 'meridian') {
    const { response } = await call('/auth/demo', { data: { role, facility } })
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie, /HttpOnly; SameSite=Lax/)
    return cookie.split(';')[0]
  }

  return { call, login, base }
}

test('referral lifecycle, tenancy, role restrictions, export and audit', async t => {
  const { call, login, base } = await demoClient(t)
  await call('/api/referrals', { expected: 401 })
  await call('/auth/demo', { data: { role: 'reviewer', facility: 'meridian' }, requestOrigin: 'https://external.invalid', expected: 403 })
  const [patient, reviewer, coordinator, auditor, outside] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor')
  ])
  const p = { cookie: patient }
  const r = { cookie: reviewer }
  const c = { cookie: coordinator }
  const a = { cookie: auditor }
  await call('/api/operations', { expected: 401 })
  await call('/api/operations', { ...p, expected: 403 })
  await call('/api/operations', { ...a, expected: 403 })
  const { pending } = (await call('/api/operations', c)).json
  assert.equal(pending.length, 3)
  assert.deepEqual(pending.map(row => row.updated), pending.map(row => row.updated).sort())
  assert.deepEqual(Object.keys(pending[0]).sort(), ['id', 'service', 'updated'])
  const { rows: oldest } = (await call('/api/referrals?status=submitted&sort=oldest', c)).json
  assert.deepEqual(oldest.slice(0, 3).map(row => row.id), pending.map(row => row.id))
  await call('/api/referrals?sort=unknown', { ...c, expected: 400 })
  for (const { id } of pending) {
    assert.equal((await call('/api/referrals/' + id, r)).json.status, 'submitted')
    await call('/api/referrals/' + id, { cookie: outside, expected: 404 })
  }
  const id = randomUUID()
  const path = '/api/referrals/' + id
  const form = { id, service: 'cardiology', reason: 'Synthetic follow-up' }
  await call('/api/referrals', { ...r, data: form, expected: 403 })
  await call('/api/referrals', { ...p, data: form, expected: 201 })
  await call('/api/referrals', { ...p, data: form, expected: 201 })
  assert.equal((await call('/api/referrals?q=' + id, r)).json.rows.length, 1)
  assert.equal((await call('/api/referrals?q=' + id, { cookie: outside })).json.rows.length, 0)

  await call(path, { cookie: outside, expected: 404 })
  await call(path, { ...a, expected: 403 })
  await call('/api/audit', { ...p, expected: 403 })
  await call(path + '/fhir', { ...r, data: {}, expected: 409 })
  await call(path + '/transition', { ...c, data: { action: 'approve', version: 1 }, expected: 403 })
  await call(path + '/transition', { ...c, data: { action: 'request_information', version: 1, request: 'Confirm preferred time' } })
  assert.equal((await call(path, p)).json.request, 'Confirm preferred time')
  assert.deepEqual((await call('/api/overview', p)).json.referralActions.needsInfo, { id, service: 'cardiology' })
  assert.equal((await call('/api/overview', r)).json.referralActions, undefined)
  const outsidePatient = { cookie: await login('patient', 'harbor') }
  assert.notEqual((await call('/api/overview', outsidePatient)).json.referralActions.needsInfo?.id, id)
  await call(path + '/transition', { ...p, data: { action: 'resubmit', version: 2, reason: 'Synthetic follow-up, morning preferred' } })
  assert.notEqual((await call('/api/overview', p)).json.referralActions.needsInfo?.id, id)
  await call('/api/referrals', { ...p, data: form, expected: 201 })
  await call('/api/referrals', { ...p, data: { ...form, reason: 'Different submission' }, expected: 409 })
  const { json: detail } = await call(path, r)
  assert.equal(detail.version, 3)
  const parallel = await Promise.allSettled([
    fetch(base + path + '/transition', { method: 'POST', headers: { Cookie: reviewer, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'approve', version: 3 }) }),
    fetch(base + path + '/transition', { method: 'POST', headers: { Cookie: reviewer, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'approve', version: 3 }) })
  ])
  assert.deepEqual(parallel.map(result => result.value?.status).sort(), [200, 409])
  await call(path + '/fhir', { ...p, data: {}, expected: 403 })
  const { response, json: resource } = await call(path + '/fhir', { ...r, data: {} })
  assert.match(response.headers.get('content-type'), /^application\/fhir\+json/)
  assert.deepEqual([resource.resourceType, resource.status, resource.intent], ['ServiceRequest', 'draft', 'proposal'])
  assert.equal(resource.subject.identifier.value, 'DEMO-meridian')
  assert.equal(resource.reasonCode[0].text, 'Synthetic follow-up, morning preferred')
  assert.equal((await call(path, p)).json.status, 'approved')

  const { json: events } = await call('/api/audit', a)
  const activity = events.rows.filter(event => event.referral === id).map(event => event.action)
  assert.deepEqual(activity, ['referral_viewed', 'fhir_exported', 'referral_approved', 'referral_viewed',
    'referral_resubmitted', 'referral_viewed', 'information_requested', 'referral_submitted'])
  assert.ok(!(await call('/api/audit', { cookie: outside })).json.rows.some(event => event.referral === id))
  await call('/api/signout', { ...p, data: {} })
  await call('/api/referrals', { ...p, expected: 401 })
})

test('the demo can rehearse a single unconfirmed referral delivery under current consent', async t => {
  const { call, login } = await demoClient(t)
  const patient = { cookie: await login('patient') }
  const reviewer = { cookie: await login('reviewer') }
  const coordinator = { cookie: await login('coordinator') }
  const id = randomUUID()
  const path = '/api/referrals/' + id
  await call('/api/referrals', { ...patient, data: { id, service: 'cardiology', reason: 'Synthetic follow-up' }, expected: 201 })
  await call(path + '/transition', { ...reviewer, data: { action: 'approve', version: 1 } })
  const exchange = path + '/exchange'
  const { recipient } = (await call(exchange, patient)).json
  const grant = { action: 'grant', recipient: recipient.key, confirm: true, version: 0 }
  const send = { action: 'send', recipient: recipient.key, confirm: true, version: 1 }
  const simulate = { ...send, simulateUnconfirmed: true }
  await call(exchange, { ...coordinator, data: simulate, expected: 403 })
  assert.equal((await call(exchange, { ...reviewer, data: simulate, expected: 409 })).json.error, 'exchange_consent_required')
  await call(exchange, { ...patient, data: grant })
  await call(exchange, { ...reviewer, data: { ...simulate, simulateUnconfirmed: 'true' }, expected: 400 })

  const first = (await call(exchange, { ...reviewer, data: simulate })).json
  assert.deepEqual([first.state, first.attempts, first.receipt, first.error], ['retryable', 1, null, 'delivery_unconfirmed'])
  await call('/api/exchange/summary', { ...patient, expected: 403 })
  await call('/api/exchange/summary', { cookie: await login('auditor'), expected: 403 })
  const summary = (await call('/api/exchange/summary', coordinator)).json
  assert.equal(new Date(summary.asOf).toISOString(), summary.asOf)
  assert.partialDeepStrictEqual(summary,
    { retryable: 1, retryableConsentGranted: 1, retryableConsentNeeded: 0, rejected: 0 })
  const queue = (filters, session = coordinator) => call('/api/exchange?' + new URLSearchParams(filters), session)
  const eligible = (await queue({ status: 'retryable', consent: 'granted', ref: id })).json.rows
  assert.deepEqual(eligible.map(row => [row.referral, row.consentState]), [[id, 'granted']])
  assert.deepEqual((await queue({ status: 'retryable', consent: 'needed', ref: id })).json.rows, [])
  assert.equal((await queue({ consent: 'unknown' }, { ...coordinator, expected: 400 })).json.error, 'invalid_filter')
  assert.deepEqual((await queue({ status: 'retryable', ref: '#' + id.slice(0, 8).toUpperCase() })).json.rows.map(row => row.referral), [id])
  assert.deepEqual((await queue({ ref: id.toUpperCase() })).json.rows.map(row => row.referral), [id])
  assert.deepEqual((await queue({ status: 'delivered', ref: id })).json.rows, [])
  assert.deepEqual((await queue({ status: 'retryable', ref: id, page: 2 })).json.rows, [])
  const unrelated = id.replace(/^./, digit => digit === 'a' ? 'b' : 'a')
  assert.deepEqual((await queue({ ref: unrelated })).json.rows, [])
  const otherFacility = { cookie: await login('reviewer', 'harbor') }
  assert.deepEqual((await queue({ ref: id }, otherFacility)).json.rows, [])
  for (const ref of ['#', '12345', '1234567%', id.slice(0, -1)]) {
    assert.equal((await queue({ ref }, { ...coordinator, expected: 400 })).json.error, 'invalid_filter')
  }
  assert.partialDeepStrictEqual((await call('/api/operations', reviewer)).json.exchange, { retryable: 1, retryableConsentGranted: 1, retryableConsentNeeded: 0, rejected: 0 })

  await call(exchange, { ...patient, data: { ...grant, action: 'withdraw', version: 1 } })
  assert.deepEqual((await queue({ status: 'retryable', consent: 'granted', ref: id })).json.rows, [])
  const blocked = (await queue({ status: 'retryable', consent: 'needed', ref: id })).json.rows
  assert.deepEqual(blocked.map(row => [row.referral, row.consentState]), [[id, 'withdrawn']])
  const refreshed = (await call('/api/exchange/summary', reviewer)).json
  assert.ok(refreshed.asOf >= summary.asOf)
  assert.partialDeepStrictEqual(refreshed,
    { retryable: 1, retryableConsentGranted: 0, retryableConsentNeeded: 1, rejected: 0 })
  assert.partialDeepStrictEqual((await call('/api/operations', reviewer)).json.exchange,
    { retryable: 1, retryableConsentGranted: 0, retryableConsentNeeded: 1, rejected: 0 })
  assert.partialDeepStrictEqual((await call('/api/operations', otherFacility)).json.exchange,
    { retryable: 0, retryableConsentGranted: 0, retryableConsentNeeded: 0, rejected: 0 })
  assert.equal((await call(exchange, { ...reviewer, data: send, expected: 409 })).json.error, 'exchange_consent_required')
  await call(exchange, { ...patient, data: { ...grant, version: 2 } })
  assert.deepEqual((await queue({ status: 'retryable', consent: 'needed', ref: id })).json.rows, [])
  assert.equal((await queue({ status: 'retryable', consent: 'granted', ref: id })).json.rows[0].consentState, 'granted')
  assert.partialDeepStrictEqual((await call('/api/operations', reviewer)).json.exchange,
    { retryable: 1, retryableConsentGranted: 1, retryableConsentNeeded: 0, rejected: 0 })
  const retry = (await call(exchange, { ...reviewer, data: { ...simulate, version: 3 } })).json
  assert.deepEqual([retry.state, retry.attempts, retry.receipt], ['delivered', 2, 'demo-' + id])
  assert.deepEqual((await call(exchange, { ...reviewer, data: { ...send, version: 3 } })).json, retry)
  assert.partialDeepStrictEqual((await call('/api/operations', reviewer)).json.exchange, { retryable: 0, retryableConsentGranted: 0, retryableConsentNeeded: 0, rejected: 0 })
  const { rows } = (await call('/api/audit?size=25&ref=' + id, reviewer)).json
  assert.deepEqual(rows.map(row => row.action).filter(action => action.startsWith('fhir_dispatch_')),
    ['fhir_dispatch_delivered', 'fhir_dispatch_started', 'fhir_dispatch_unconfirmed', 'fhir_dispatch_started'])
})

test('exchange summary and queue agree on the oldest unconfirmed update', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T12:00:00Z') })
  const directory = mkdtempSync(join(tmpdir(), 'careops-exchange-order-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'demo.sqlite')
  const { call, login } = await demoClient(t, path)
  const reviewer = { cookie: await login('reviewer') }
  const outside = { cookie: await login('reviewer', 'harbor') }
  const db = openDatabase(path, 'demo')
  t.after(() => db.close())
  const references = facility => db.prepare('SELECT id FROM referrals WHERE facility=? ORDER BY id')
    .all(facility).map(row => row.id)
  const refs = references('meridian')
  const otherRef = references('harbor')[0]
  const exchangeRecipient = async (id, viewer) => (await call('/api/referrals/' + id + '/exchange', viewer)).json.recipient.key
  const recipient = await exchangeRecipient(refs[0], reviewer)
  const otherRecipient = await exchangeRecipient(otherRef, outside)
  const insert = db.prepare(`INSERT INTO referral_deliveries(referral,recipient,state,attempts,started,updated)
    VALUES(?,?,?,1,?,?)`)
  const oldest = '2026-12-01T08:00:00.000Z'
  insert.run(refs[0], recipient, 'sending', Date.now() - 60000, oldest)
  insert.run(refs[1], recipient, 'retryable', Date.now() - 60000, oldest)
  for (let index = 2; index < 14; index++) {
    const updateHour = index === 12 ? 11 : index
    insert.run(refs[index], recipient, 'retryable', Date.now() - 60000,
      new Date(Date.parse(oldest) + updateHour * 3600000).toISOString())
  }
  insert.run(refs[14], recipient, 'rejected', Date.now() - 60000, '2026-11-28T08:00:00.000Z')
  insert.run(refs[15], recipient, 'delivered', Date.now() - 60000, '2026-11-27T08:00:00.000Z')
  insert.run(refs[16], recipient, 'sending', Date.now(), '2026-11-26T08:00:00.000Z')
  const otherOldest = '2026-11-25T08:00:00.000Z'
  insert.run(otherRef, otherRecipient, 'retryable', Date.now() - 60000, otherOldest)
  const queue = '/api/exchange?status=retryable'
  const firstPage = (await call(queue + '&sort=oldest', reviewer)).json
  assert.equal(firstPage.hasNext, true)
  assert.deepEqual(firstPage.rows.map(row => row.referral), refs.slice(0, 12))
  assert.equal(firstPage.rows[0].status, 'retryable')
  assert.deepEqual((await call(queue + '&sort=oldest&page=2', reviewer)).json.rows.map(row => row.referral),
    refs.slice(12, 14))
  const newest = [refs[13], refs[11], refs[12], ...refs.slice(2, 11).reverse()]
  assert.deepEqual((await call(queue, reviewer)).json.rows.map(row => row.referral), newest)
  await call(queue + '&sort=unexpected', { ...reviewer, expected: 400 })
  const summary = (await call('/api/exchange/summary', reviewer)).json
  assert.equal(summary.retryable, 14)
  assert.equal(summary.oldestUnconfirmedUpdate, firstPage.rows[0].updated)
  assert.equal(summary.oldestUnconfirmedUpdate, oldest)
  assert.equal((await call('/api/operations', reviewer)).json.exchange.oldestUnconfirmedUpdate, oldest)
  assert.equal((await call('/api/exchange/summary', outside)).json.oldestUnconfirmedUpdate, otherOldest)
  db.prepare("UPDATE referral_deliveries SET state='delivered' WHERE recipient=?").run(recipient)
  assert.equal((await call('/api/exchange/summary', reviewer)).json.oldestUnconfirmedUpdate, null)
})

test('clarification preserves the original reason and service correction history is staff-scoped', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T12:00:00Z') })
  const { call, login } = await demoClient(t)
  const [patient, coordinator, reviewer, outside] = await Promise.all([
    login('patient'), login('coordinator'), login('reviewer'), login('reviewer', 'harbor')
  ].map(async cookie => ({ cookie: await cookie })))
  const id = randomUUID()
  const path = '/api/referrals/' + id
  const send = (actor, data, expected = 200) => call(path + '/transition', { ...actor, data, expected })
  const form = { id, service: 'cardiology', reason: 'Synthetic referral reason' }
  await call('/api/referrals', { ...patient, data: form, expected: 201 })
  const correction = { action: 'correct_service', version: 1, service: 'neurology', rationale: 'Synthetic routing correction' }
  await send(patient, correction, 403)
  await send(outside, correction, 404)
  await send(coordinator, { ...correction, rationale: ' ' }, 400)
  await send(coordinator, correction)
  await send(reviewer, { action: 'approve', version: 1 }, 409)
  await call('/api/referrals', { ...patient, data: form, expected: 201 })
  const question = 'Confirm the preferred appointment time.'
  const reply = 'Morning is preferred.'
  await send(coordinator, { action: 'request_information', version: 2, request: question })
  const earlierFollowUp = { id: randomUUID(), text: 'Synthetic follow-up to the earlier request.', requestVersion: 3 }
  await call(path + '/messages', { ...coordinator, data: earlierFollowUp, expected: 201 })
  await send(patient, { action: 'resubmit', version: 3, response: ' ' }, 400)
  await send(patient, { action: 'resubmit', version: 3, reason: form.reason }, 400)
  await send(patient, { action: 'resubmit', version: 3, response: reply })
  await send(patient, { action: 'resubmit', version: 3, response: reply }, 409)
  const detail = (await call(path, reviewer)).json
  assert.equal(detail.reason, form.reason)
  assert.equal(detail.service, 'neurology')
  assert.deepEqual(detail.clarifications.map(row => [row.request, row.response]), [[question, reply]])
  assert.deepEqual(detail.serviceCorrections.map(row => [row.priorService, row.service, row.rationale]),
    [['cardiology', 'neurology', correction.rationale]])
  const patientDetail = (await call(path, patient)).json
  assert.deepEqual(patientDetail.clarifications, detail.clarifications)
  assert.equal(patientDetail.serviceCorrections, undefined)
  const queue = '/api/referrals?attention=clarification&q=' + id
  assert.deepEqual((await call(queue, reviewer)).json.rows.map(row => [row.id, row.clarificationReceived]),
    [[id, detail.clarifications[0].responded]])
  const firstSnapshot = (await call('/api/operations', coordinator)).json
  assert.equal(firstSnapshot.pendingClarifications, 1)
  assert.deepEqual(firstSnapshot.oldestPendingClarification, { id, service: 'neurology', responded: detail.clarifications[0].responded })
  assert.equal((await call('/api/operations', outside)).json.oldestPendingClarification, null)
  assert.deepEqual((await call(queue, outside)).json.rows, [])
  await call(queue, { ...patient, expected: 403 })
  await send(coordinator, { action: 'request_information', version: 4, request: 'Confirm preferred day.' })
  const awaitingPatient = '/api/referrals?status=needs_info&sort=oldest&q=' + id
  const waiting = (await call(awaitingPatient, reviewer)).json
  assert.equal(waiting.asOf, '2026-12-08T12:00:00.000Z')
  assert.deepEqual(waiting.rows.map(row => [row.id, row.updated, row.lastFollowUpAt]), [[id, waiting.asOf, null]])
  assert.deepEqual((await call(awaitingPatient, outside)).json.rows, [])
  assert.deepEqual((await call(queue, coordinator)).json.rows, [])
  assert.equal((await call('/api/operations', coordinator)).json.pendingClarifications, 0)
  const followUp = path + '/messages'
  const message = { id: randomUUID(), text: 'Synthetic follow-up to an open request.', requestVersion: 5 }
  const requestThread = (await call(followUp + '?followUp=1', coordinator)).json
  assert.deepEqual(requestThread.informationRequest, { text: 'Confirm preferred day.', sentAt: waiting.asOf, version: 5 })
  await call(followUp + '?followUp=1', { ...patient, expected: 403 })
  await call(followUp, { ...patient, data: message, expected: 403 })
  await call(followUp, { ...outside, data: message, expected: 404 })
  t.mock.timers.setTime(Date.parse('2026-12-08T12:01:00Z'))
  const sentFollowUp = (await call(followUp, { ...coordinator, data: message, expected: 201 })).json
  assert.equal(sentFollowUp.followUpSentAt, '2026-12-08T12:01:00.000Z')
  const generalMessage = { id: randomUUID(), text: 'Synthetic standalone conversation message.' }
  t.mock.timers.setTime(Date.parse('2026-12-08T12:02:00Z'))
  await call(followUp, { ...coordinator, data: generalMessage, expected: 201 })
  assert.deepEqual((await call(followUp, patient)).json.rows.map(row => row.id), [generalMessage.id, message.id, earlierFollowUp.id])
  const waitingAfterFollowUp = (await call(awaitingPatient, reviewer)).json.rows[0]
  assert.equal(waitingAfterFollowUp.lastFollowUpAt, sentFollowUp.followUpSentAt)
  assert.equal(waitingAfterFollowUp.updated, waiting.asOf)
  t.mock.timers.setTime(Date.parse('2026-12-08T12:03:00Z'))
  await send(patient, { action: 'resubmit', version: 5, response: 'Any weekday.' })
  assert.deepEqual((await call(awaitingPatient, reviewer)).json.rows, [])
  assert.equal((await call(followUp + '?followUp=1', coordinator)).json.informationRequest, undefined)
  assert.deepEqual((await call(followUp, { ...coordinator, data: message, expected: 201 })).json, sentFollowUp)
  const staleMessage = { ...message, id: randomUUID() }
  assert.equal((await call(followUp, { ...coordinator, data: staleMessage, expected: 409 })).json.error, 'information_request_changed')
  assert.deepEqual((await call(followUp, patient)).json.rows.map(row => row.id), [generalMessage.id, message.id, earlierFollowUp.id])
  const updated = (await call(path, reviewer)).json
  assert.deepEqual(updated.clarifications.map(row => row.response), ['Any weekday.', reply])
  assert.deepEqual((await call(queue, coordinator)).json.rows.map(row => row.clarificationReceived), [updated.clarifications[0].responded])
  t.mock.timers.setTime(Date.parse('2026-12-08T12:06:00Z'))
  const second = randomUUID()
  await call('/api/referrals', { ...patient, data: { ...form, id: second }, expected: 201 })
  const secondTransition = '/api/referrals/' + second + '/transition'
  await call(secondTransition, { ...coordinator, data: { action: 'request_information', version: 1, request: question } })
  await call(secondTransition, { ...patient, data: { action: 'resubmit', version: 2, response: reply } })
  const oldestQueue = '/api/referrals?attention=clarification&sort=oldest'
  const result = (await call(oldestQueue, reviewer)).json
  assert.equal(result.asOf, '2026-12-08T12:06:00.000Z')
  assert.deepEqual(result.rows.map(row => row.id), [id, second])
  const byService = (await call('/api/operations', reviewer)).json
  assert.equal(byService.oldestPendingClarification.id, id)
  assert.equal(byService.pendingClarifications, 2)
  assert.deepEqual(byService.clarificationsByService, [
    { service: 'neurology', pending: 1, pending24h: 0, oldestReplyAt: '2026-12-08T12:03:00.000Z' },
    { service: 'cardiology', pending: 1, pending24h: 0, oldestReplyAt: '2026-12-08T12:06:00.000Z' }
  ])
  assert.deepEqual((await call(oldestQueue + '&service=cardiology', reviewer)).json.rows.map(row => row.id), [second])
  assert.deepEqual((await call('/api/operations', outside)).json.clarificationsByService, [])
  t.mock.timers.setTime(Date.parse('2026-12-09T12:02:59.999Z'))
  reviewer.cookie = await login('reviewer')
  coordinator.cookie = await login('coordinator')
  patient.cookie = await login('patient')
  outside.cookie = await login('reviewer', 'harbor')
  const agedQueue = '/api/referrals?attention=clarification-24h&sort=oldest'
  assert.deepEqual((await call(agedQueue, reviewer)).json.rows, [])
  assert.equal((await call('/api/operations', reviewer)).json.pendingClarifications24h, 0)
  t.mock.timers.setTime(Date.parse('2026-12-09T12:03:00Z'))
  assert.deepEqual((await call(agedQueue, reviewer)).json.rows.map(row => row.id), [id])
  assert.deepEqual((await call(agedQueue + '&service=cardiology', reviewer)).json.rows, [])
  assert.deepEqual((await call(agedQueue, outside)).json.rows, [])
  await call(agedQueue, { ...patient, expected: 403 })
  const agedSnapshot = (await call('/api/operations', reviewer)).json
  assert.equal(agedSnapshot.pendingClarifications24h, 1)
  assert.deepEqual(agedSnapshot.clarificationsByService.map(row => [row.service, row.pending24h]), [['neurology', 1], ['cardiology', 0]])
  assert.deepEqual((await call(agedQueue + '&service=neurology', reviewer)).json.rows.map(row => row.id), [id])
  assert.equal(agedSnapshot.clarificationAsOf, '2026-12-09T12:03:00.000Z')
  const candidate = (await call(agedQueue, reviewer)).json.rows[0]
  const claim = { action: 'claim', queue: 'clarification-24h', version: candidate.ownershipVersion, referralVersion: candidate.version }
  const own = path + '/ownership'
  await call(own, { ...patient, data: claim, expected: 403 })
  await call(own, { ...outside, data: claim, expected: 404 })
  assert.equal((await call(own, { ...reviewer, data: { ...claim, referralVersion: 4 }, expected: 409 })).json.error, 'claim_referral_changed')
  assert.equal((await call('/api/referrals/' + second + '/ownership',
    { ...reviewer, data: { ...claim, referralVersion: 3 }, expected: 409 })).json.error, 'claim_clarification_resolved')
  assert.deepEqual((await call(own, { ...reviewer, data: claim })).json, { version: 1 })
  assert.equal((await call(own, { ...coordinator, data: claim, expected: 409 })).json.error, 'referral_already_claimed')
  assert.deepEqual((await call(agedQueue + '&ownership=mine', reviewer)).json.rows.map(row => row.id), [id])
  assert.deepEqual((await call(agedQueue + '&ownership=unassigned', coordinator)).json.rows, [])
  const secondOwnership = '/api/referrals/' + second + '/ownership'
  await call(secondOwnership, { ...coordinator, data: { version: 0, assignee: null, escalated: true } })
  assert.deepEqual((await call('/api/operations', reviewer)).json.clarificationOwnership, { mine: 1, unassigned: 1, escalated: 1 })
  assert.deepEqual((await call('/api/operations', coordinator)).json.clarificationOwnership, { mine: 0, unassigned: 1, escalated: 1 })
  assert.deepEqual((await call('/api/operations', outside)).json.clarificationOwnership, { mine: 0, unassigned: 0, escalated: 0 })
  const escalatedQueue = oldestQueue + '&ownership=escalated'
  assert.deepEqual((await call(escalatedQueue, reviewer)).json.rows.map(row => row.id), [second])
  assert.deepEqual((await call(escalatedQueue, outside)).json.rows, [])
  await send(reviewer, { action: 'approve', version: 6 })
  assert.equal((await call('/api/operations', reviewer)).json.pendingClarifications24h, 0)
  await send(reviewer, { ...correction, version: 7 }, 409)
  assert.deepEqual((await call(queue, reviewer)).json.rows, [])
  assert.equal((await call('/api/operations', reviewer)).json.oldestPendingClarification.id, second)
  await call(secondTransition, { ...reviewer, data: { action: 'approve', version: 3 } })
  assert.equal((await call(secondOwnership,
    { ...reviewer, data: { ...claim, queue: 'clarification', version: 1, referralVersion: 3 }, expected: 409 })).json.error, 'claim_clarification_resolved')
  const emptySnapshot = (await call('/api/operations', reviewer)).json
  assert.equal(emptySnapshot.pendingClarifications, 0)
  assert.equal(emptySnapshot.oldestPendingClarification, null)
  assert.deepEqual(emptySnapshot.clarificationOwnership, { mine: 0, unassigned: 0, escalated: 0 })
  assert.deepEqual(emptySnapshot.clarificationsByService, [])
  const audit = (await call('/api/audit?ref=' + id, reviewer)).json.rows
  assert.equal(audit.filter(row => row.action === 'referral_service_corrected').length, 1)
  assert.ok(!JSON.stringify(audit).includes(correction.rationale))
})

test('first follow-up queue excludes recent requests and stops repeat outreach', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T12:00:00.000Z') })
  const { call, login } = await demoClient(t)
  let patient = { cookie: await login('patient') }
  let staff = { cookie: await login('coordinator') }
  const id = randomUUID()
  const path = '/api/referrals/' + id
  const queue = '/api/referrals?attention=patient-followup&sort=oldest&q=' + id
  await call('/api/referrals', { ...patient, data: { id, service: 'cardiology', reason: 'Synthetic referral' }, expected: 201 })
  await call(path + '/transition', { ...staff, data: { action: 'request_information', version: 1, request: 'Synthetic request' } })
  t.mock.timers.setTime(Date.parse('2026-12-09T11:59:59.999Z'))
  staff = { cookie: await login('coordinator') }
  patient = { cookie: await login('patient') }
  const outside = { cookie: await login('coordinator', 'harbor') }
  assert.deepEqual((await call(queue, staff)).json.rows, [])
  t.mock.timers.setTime(Date.parse('2026-12-09T12:00:00Z'))
  const ready = (await call(queue, staff)).json
  assert.equal(ready.asOf, '2026-12-09T12:00:00.000Z')
  assert.deepEqual(ready.rows.map(row => row.id), [id])
  assert.deepEqual((await call(queue, outside)).json.rows, [])
  await call(queue, { ...patient, expected: 403 })
  const dashboard = '/api/operations'
  const before = (await call(dashboard, staff)).json.patientFollowUps
  const message = { id: randomUUID(), text: 'Synthetic follow-up', requestVersion: 2, firstFollowUpOnly: true }
  const sent = (await call(path + '/messages', { ...staff, data: message, expected: 201 })).json
  assert.deepEqual((await call(path + '/messages', { ...staff, data: message, expected: 201 })).json, sent)
  const duplicate = { ...message, id: randomUUID() }
  const rejected = await call(path + '/messages', { ...staff, data: duplicate, expected: 409 })
  assert.equal(rejected.json.error, 'information_request_already_followed_up')
  assert.deepEqual((await call(queue, staff)).json.rows, [])
  assert.equal((await call(dashboard, staff)).json.patientFollowUps, before - 1)
  assert.equal((await call(path, staff)).json.status, 'needs_info')
})

test('referral aging groups UTC receipt dates and links to the same facility-scoped queue', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T01:00:00Z') })
  const directory = mkdtempSync(join(tmpdir(), 'careops-aging-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'demo.sqlite')
  const { call, login } = await demoClient(t, path)
  const reviewer = { cookie: await login('reviewer') }
  const coordinator = { cookie: await login('coordinator') }
  const patient = { cookie: await login('patient') }
  const outside = { cookie: await login('reviewer', 'harbor') }
  const auditor = { cookie: await login('auditor') }
  const db = openDatabase(path, 'demo')
  t.after(() => db.close())
  // Shift seeded records outside the reporting period so the expected counts only include this scenario.
  db.prepare("UPDATE referrals SET created='2020-01-01T00:00:00.000Z'").run()
  async function referral(received, status = 'submitted', owner = patient) {
    const id = randomUUID()
    await call('/api/referrals', { ...owner, data: { id, service: 'cardiology', reason: 'Synthetic aging check' }, expected: 201 })
    db.prepare('UPDATE referrals SET created=?,status=? WHERE id=?').run(received, status, id)
    return id
  }
  const recent = await referral('2026-12-06T00:00:00.000Z')
  const recentLast = await referral('2026-12-08T00:59:59.999Z')
  const middle = await referral('2026-12-02T00:00:00.000Z')
  const middleLast = await referral('2026-12-05T23:59:59.999Z')
  const old = await referral('2026-12-01T23:59:59.999Z')
  await referral('2026-12-08T00:00:00.000Z', 'approved')
  await referral('2026-12-08T00:00:00.000Z', 'needs_info')
  await referral('2026-12-08T00:00:00.000Z', 'submitted', { cookie: await login('patient', 'harbor') })
  db.prepare('UPDATE referrals SET updated=? WHERE id=?').run('2026-12-08T00:59:00.000Z', recent)

  const aging = '/api/referrals/aging?receivedFrom=2026-11-29&receivedThrough=2026-12-08'
  const { buckets } = (await call(aging, reviewer)).json
  assert.deepEqual(buckets.map(bucket => [bucket.key, bucket.count]), [['recent', 2], ['midweek', 2], ['older', 1]])
  const expectedIds = { recent: [recent, recentLast], midweek: [middle, middleLast], older: [old] }
  for (const { key, receivedFrom, receivedThrough } of buckets) {
    const query = new URLSearchParams({ status: 'submitted', sort: 'receivedOldest', receivedFrom, receivedThrough })
    assert.deepEqual((await call('/api/referrals?' + query, reviewer)).json.rows.map(row => row.id), expectedIds[key])
  }
  assert.deepEqual((await call(aging, coordinator)).json.buckets, buckets)
  assert.deepEqual((await call(aging, outside)).json.buckets.map(bucket => bucket.count), [1, 0, 0])
  await call(aging, { ...patient, expected: 403 })
  await call(aging, { ...auditor, expected: 403 })
  for (const query of ['receivedFrom=2026-02-30', 'receivedFrom=2026-12-08&receivedThrough=2026-12-07']) {
    await call('/api/referrals/aging?' + query, { ...reviewer, expected: 400 })
    await call('/api/referrals?' + query, { ...reviewer, expected: 400 })
  }
})

test('referral turnaround calculates medians from recorded decisions and first bookings', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T01:00:00Z') })
  const directory = mkdtempSync(join(tmpdir(), 'careops-turnaround-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'demo.sqlite')
  const { call, login } = await demoClient(t, path)
  const patient = { cookie: await login('patient') }
  const reviewer = { cookie: await login('reviewer') }
  const outside = { cookie: await login('reviewer', 'harbor') }
  const db = openDatabase(path, 'demo')
  t.after(() => db.close())
  db.prepare("UPDATE referrals SET created='2020-01-01T00:00:00.000Z'").run()
  async function trackedReferral(created) {
    const id = randomUUID()
    await call('/api/referrals', { ...patient, data: { id, service: 'cardiology', reason: 'Synthetic timing check' }, expected: 201 })
    db.prepare('UPDATE referrals SET created=? WHERE id=?').run(created, id)
    return id
  }
  const first = await trackedReferral('2026-12-06T08:00:00.000Z')
  const second = await trackedReferral('2026-12-07T08:00:00.000Z')
  const third = await trackedReferral('2026-12-07T12:00:00.000Z')
  const fourth = await trackedReferral('2026-12-07T13:00:00.000Z')
  const event = db.prepare('INSERT INTO audit(facility,actor,action,referral,occurred) VALUES(?,?,?,?,?)')
  const recorded = (id, action, at, facility = 'meridian') =>
    event.run(facility, 'synthetic-actor', action, id, at + ':00.000Z')

  recorded(first, 'referral_viewed', '2026-12-06T08:01')
  recorded(first, 'information_requested', '2026-12-06T08:20')
  recorded(first, 'referral_approved', '2026-12-06T09:00')
  recorded(first, 'appointment_booked', '2026-12-06T10:00')
  recorded(first, 'appointment_booked', '2026-12-06T12:00')
  recorded(first, 'appointment_rescheduled', '2026-12-06T13:00')
  recorded(second, 'information_requested', '2026-12-07T07:59')
  recorded(second, 'information_requested', '2026-12-07T08:01', 'harbor')
  recorded(second, 'appointment_booked', '2026-12-07T08:40')
  recorded(second, 'referral_approved', '2026-12-07T08:40')
  recorded(second, 'appointment_booked', '2026-12-07T09:40', 'harbor')
  recorded(second, 'appointment_booked', '2026-12-07T11:40')
  recorded(third, 'information_requested', '2026-12-07T12:10')
  recorded(fourth, 'referral_viewed', '2026-12-07T13:01')
  recorded(fourth, 'appointment_booked', '2026-12-07T15:00')

  const endpoint = '/api/referrals/aging?receivedFrom=2026-12-06&receivedThrough=2026-12-07'
  assert.deepEqual((await call(endpoint, reviewer)).json.timing, {
    firstReview: { samples: 3, medianSeconds: 1200 },
    approvalToBooking: { samples: 2, medianSeconds: 7200 }
  })
  assert.deepEqual((await call(endpoint.replace('receivedFrom=2026-12-06', 'receivedFrom=2026-12-07'), reviewer)).json.timing, {
    firstReview: { samples: 2, medianSeconds: 1500 },
    approvalToBooking: { samples: 1, medianSeconds: 10800 }
  })
  assert.deepEqual((await call(endpoint, outside)).json.timing, {
    firstReview: { samples: 0, medianSeconds: null },
    approvalToBooking: { samples: 0, medianSeconds: null }
  })
})

test('audit reference filters retain facility scope and paginate matching events', async t => {
  const { call, login } = await demoClient(t)
  const patient = { cookie: await login('patient') }
  const reviewer = { cookie: await login('reviewer') }
  const auditor = { cookie: await login('auditor') }
  const otherAuditor = { cookie: await login('auditor', 'harbor') }
  const id = randomUUID()
  await call('/api/referrals', { ...patient, data: { id, service: 'cardiology', reason: 'Synthetic audit filter' }, expected: 201 })
  for (let index = 0; index < 12; index++) await call('/api/referrals/' + id, reviewer)
  const query = new URLSearchParams({ ref: '#' + id.slice(0, 8).toUpperCase(), size: '10' })
  const path = '/api/audit?'
  const first = (await call(path + query, auditor)).json
  assert.equal(first.rows.length, 10)
  assert.equal(first.next, first.rows.at(-1).id)
  query.set('before', first.next)
  const older = (await call(path + query, auditor)).json
  assert.equal(older.rows.length, 3)
  assert.equal(older.next, null)
  assert.ok([...first.rows, ...older.rows].every(event => event.referral === id))
  assert.ok(older.rows[0].id < first.next)
  const full = new URLSearchParams({ ref: id.toUpperCase(), size: '25' })
  assert.equal((await call(path + full, reviewer)).json.rows.length, 13)
  const other = (await call(path + full, otherAuditor)).json
  assert.deepEqual(other.rows, [])
  assert.equal(other.next, null)
  assert.ok(!other.actions.includes('referral_submitted'))
  const day = new Date().toISOString().slice(0, 10)
  full.set('from', day)
  full.set('through', day)
  full.set('action', 'referral_submitted')
  const matched = (await call(path + full, reviewer)).json
  assert.deepEqual(matched.rows.map(row => row.action), ['referral_submitted'])
  assert.ok(matched.actions.includes('referral_submitted'))
  full.delete('from')
  full.set('through', '2020-01-01')
  assert.deepEqual((await call(path + full, reviewer)).json.rows, [])
  await call(path + full, { ...patient, expected: 403 })
  for (const invalid of ['ref=abc', 'size=11', 'before=0', 'action=bad-value', 'from=2026-02-30',
    'from=2026-03-01&through=2026-02-01']) {
    await call(path + invalid, { ...auditor, expected: 400 })
  }
})

test('staff safety incident reports are scoped, classified, closed and audited', async t => {
  const { call, login } = await demoClient(t)
  const [patient, reviewer, coordinator, auditor, outside] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor')
  ].map(async item => ({ cookie: await item })))
  const path = '/api/incidents'
  const id = randomUUID()
  const item = path + '/' + id
  const report = { id, eventDate: '2024-06-15', location: 'Synthetic intake unit', description: 'Synthetic handoff near miss' }
  const post = (route, identity, data, expected = 200) => call(route, { ...identity, data, expected })
  await call(path, { expected: 401 })
  await post(path, patient, report, 403)
  await post(path, auditor, report, 403)
  await post(path, coordinator, { ...report, eventDate: '2024-02-30' }, 400)
  await post(path, coordinator, report, 201)
  await post(path, coordinator, report, 201)
  await post(path, coordinator, { ...report, location: 'Changed unit' }, 409)
  assert.deepEqual((await call(path, reviewer)).json.counts, [{ status: 'reported', count: 1 }])
  assert.equal((await call(path, reviewer)).json.rows[0].description, undefined)
  assert.equal((await call(item, coordinator)).json.eventDate, report.eventDate)
  await call(item, { ...outside, expected: 404 })
  await call(item, { ...patient, expected: 403 })
  await call(item, { ...auditor, expected: 403 })
  const reviewersReport = randomUUID()
  await post(path, reviewer, { ...report, id: reviewersReport }, 201)
  await call(path + '/' + reviewersReport, { ...coordinator, expected: 404 })
  assert.deepEqual((await call(path, coordinator)).json.rows.map(row => row.id), [id])

  const classify = { action: 'classify', category: 'handoff', impact: 'near_miss', version: 1 }
  const close = { action: 'close', followUp: 'Synthetic follow-up documented', version: 1 }
  await post(item, coordinator, classify, 403)
  await post(item, outside, classify, 404)
  await post(item, reviewer, close, 409)
  assert.equal((await post(item, reviewer, classify)).json.status, 'classified')
  assert.deepEqual((await call(path + '?impact=near_miss&status=classified', reviewer)).json.rows.map(row => row.id), [id])
  await post(item, reviewer, close, 409)
  await post(item, reviewer, { ...close, followUp: ' ', version: 2 }, 400)
  assert.equal((await post(item, reviewer, { ...close, version: 2 })).json.status, 'closed')
  await post(item, reviewer, { ...classify, version: 3 }, 409)
  const final = (await call(item, coordinator)).json
  assert.deepEqual([final.status, final.impact, final.followUp], ['closed', 'near_miss', close.followUp])
  assert.equal(final.categories, undefined)
  assert.deepEqual((await call(path, outside)).json.rows, [])
  const audit = (await call('/api/audit', auditor)).json.rows.filter(row => row.incident === id)
  assert.deepEqual(audit.filter(row => row.action !== 'incident_viewed').map(row => row.action),
    ['incident_follow_up_closed', 'incident_classification_saved', 'incident_submitted'])
  assert.ok(audit.every(row => row.referral === null && row.complaint === null))
  assert.ok(!JSON.stringify(audit).includes(report.description))
  assert.ok(!JSON.stringify(audit).includes(close.followUp))
})

test('clinical audit samples retain membership, findings and linked action counts', async t => {
  const { call, login, base } = await demoClient(t)
  const [reviewer, coordinator, patient, auditor, outside] = await Promise.all([
    login('reviewer'), login('coordinator'), login('patient'), login('auditor'), login('reviewer', 'harbor')
  ].map(async item => ({ cookie: await item })))
  const path = '/api/audit-samples'
  async function report({ eventDate = '2024-06-15', classified = true, user = reviewer } = {}) {
    const id = randomUUID()
    await call('/api/incidents', { ...user, expected: 201,
      data: { id, eventDate, location: 'Synthetic unit', description: 'Synthetic audit case' } })
    if (classified) await call('/api/incidents/' + id, { ...user,
      data: { action: 'classify', category: 'handoff', impact: 'near_miss', version: 1 } })
    return id
  }
  const eligible = [await report(), await report(), await report()]
  await report({ classified: false })
  await report({ eventDate: '2024-06-01' })
  await report({ user: outside })
  const id = randomUUID()
  const detail = path + '/' + id
  const data = { id, from: '2024-06-15', through: '2024-06-15', size: 2 }
  await call(path, { expected: 401 })
  for (const user of [coordinator, patient, auditor]) {
    await call(path, { ...user, expected: 403 })
    await call(path, { ...user, data, expected: 403 })
  }
  await call(path, { ...reviewer, data: { ...data, from: '2024-06-16', through: '2024-06-16' }, expected: 409 })
  await call(path, { ...reviewer, data: { ...data, from: '2024-02-30' }, expected: 400 })
  await call(path, { ...reviewer, data: { ...data, size: 26 }, expected: 400 })
  await call(path, { ...reviewer, data, expected: 201 })
  const original = (await call(detail, reviewer)).json
  assert.equal(original.population, eligible.length)
  assert.equal(original.items.length, 2)
  assert.ok(original.items.every(item => eligible.includes(item.incident) && item.version === 0))
  await report()
  await call(path, { ...reviewer, data, expected: 201 })
  await call(path, { ...reviewer, data: { ...data, size: 3 }, expected: 409 })
  assert.deepEqual((await call(detail, reviewer)).json, original)
  await call(detail, { ...outside, expected: 404 })
  assert.deepEqual((await call(path, outside)).json.rows, [])

  const incident = original.items[0].incident
  const findingPath = detail + '/' + incident
  const evidence = { finding: 'follow_up', notes: 'Synthetic improvement finding', version: 0 }
  await call(findingPath, { ...outside, data: evidence, expected: 404 })
  await call(findingPath, { ...coordinator, data: evidence, expected: 403 })
  await call(findingPath, { ...reviewer, data: { ...evidence, notes: '' }, expected: 400 })
  await call(detail + '/' + randomUUID(), { ...reviewer, data: evidence, expected: 404 })
  assert.equal((await call(findingPath, { ...reviewer, data: evidence })).json.version, 1)
  await call(findingPath, { ...reviewer, data: evidence, expected: 409 })
  const { assignees } = (await call('/api/incidents/' + incident + '/action-options', reviewer)).json
  await call('/api/corrective-actions', { ...reviewer, expected: 201,
    data: { id: randomUUID(), incident, assignee: assignees[0].id, dueDate: '2025-06-01', description: 'Synthetic action' } })
  const saved = (await call(detail, reviewer)).json
  assert.deepEqual([saved.items[0].finding, saved.items[0].actions, saved.items[0].verifiedActions], ['follow_up', 1, 0])
  const [summary] = (await call(path, reviewer)).json.rows
  assert.deepEqual([summary.sampled, summary.reviewed, summary.followUp], [2, 1, 1])
  const audit = (await call('/api/audit', auditor)).json.rows.filter(row => row.auditSample === id)
  assert.deepEqual(audit.map(row => row.action), ['audit_sample_finding_saved', 'audit_sample_created'])
  assert.ok(!JSON.stringify(audit).includes(evidence.notes))

  const quality = '/api/quality-measures'
  const reportWindow = 'from=2024-06-15&through=2024-06-15&measure=incidentClassification'
  await call(quality, { expected: 401 })
  for (const user of [coordinator, patient, auditor]) {
    await call(quality, { ...user, expected: 403 })
    await call(quality + '/evidence?' + reportWindow, { ...user, expected: 403 })
  }
  await call(quality + '?from=2024-02-30', { ...reviewer, expected: 400 })
  await call(quality + '?from=2024-06-16&through=2024-06-15', { ...reviewer, expected: 400 })
  await call(quality + '?measure=unknown', { ...reviewer, expected: 400 })
  const localQuality = (await call(quality + '?' + reportWindow, reviewer)).json
  assert.deepEqual(localQuality.results, [
    { key: 'incidentClassification', numerator: 4, denominator: 5 },
    { key: 'actionVerification', numerator: 0, denominator: 0 },
    { key: 'auditCaseReview', numerator: 0, denominator: 0 }
  ])
  assert.deepEqual(localQuality.evidence.rows.map(row => row.met), [0, 1, 1, 1, 1])
  assert.ok(localQuality.evidence.rows.every(row => row.cohortDate === '2024-06-15'))
  assert.equal((await call(quality + '?' + reportWindow + '&page=2', reviewer)).json.evidence.rows.length, 0)
  assert.deepEqual((await call(quality + '?' + reportWindow, outside)).json.results[0],
    { key: 'incidentClassification', numerator: 1, denominator: 1 })
  const generated = new URLSearchParams({
    from: original.created.slice(0, 10), through: original.created.slice(0, 10), measure: 'auditCaseReview'
  })
  const sampleQuality = (await call(quality + '?' + generated, reviewer)).json
  assert.deepEqual(sampleQuality.results[2], { key: 'auditCaseReview', numerator: 1, denominator: 2 })
  assert.ok(sampleQuality.evidence.rows.every(row => row.record === id))
  const response = await fetch(base + quality + '/evidence?' + generated, { headers: { Cookie: reviewer.cookie } })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.match(response.headers.get('content-disposition'), /^attachment/)
  const exported = await response.json()
  assert.deepEqual(exported.rows, sampleQuality.evidence.rows)
  assert.deepEqual([exported.numerator, exported.denominator, exported.basis], [1, 2, 'current_state'])
  assert.deepEqual([exported.facility, exported.dateBasis], ['meridian', 'sample_creation_date'])
  assert.ok(!JSON.stringify(exported).includes(evidence.notes))
})

test('corrective actions require active owners, staff evidence, and in-facility reviewer verification', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-corrective-ownership-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'actions.sqlite')
  const { call, login } = await demoClient(t, file)
  const setOwnerActive = (id, active) => {
    const db = openDatabase(file, 'demo')
    try { db.prepare('UPDATE users SET active=? WHERE id=?').run(Number(active), id) }
    finally { db.close() }
  }
  const [reviewer, coordinator, patient, auditor, outside] = await Promise.all([
    login('reviewer'), login('coordinator'), login('patient'), login('auditor'), login('reviewer', 'harbor')
  ].map(async item => ({ cookie: await item })))
  const post = (route, identity, data, expected = 200) => call(route, { ...identity, data, expected })
  const incident = randomUUID()
  const report = '/api/incidents/' + incident
  const path = '/api/corrective-actions'
  const id = randomUUID()
  const detail = path + '/' + id
  await post('/api/incidents', reviewer, { id: incident, eventDate: '2024-06-15', location: 'Synthetic unit',
    description: 'Synthetic report only reviewers can read' }, 201)
  await call(report + '/action-options', { ...reviewer, expected: 409 })
  await post(report, reviewer, { action: 'classify', category: 'handoff', impact: 'near_miss', version: 1 })
  const { assignees } = (await call(report + '/action-options', reviewer)).json
  const assigned = assignees.find(row => row.role === 'coordinator').id
  const reviewerId = assignees.find(row => row.role === 'reviewer').id
  const data = { id, incident, assignee: assigned, dueDate: '2025-06-01', description: 'Synthetic action' }
  await call(report + '/action-options', { ...outside, expected: 404 })
  await call(report + '/action-options', { ...coordinator, expected: 403 })
  await post(path, coordinator, data, 403)
  await post(path, outside, data, 404)
  await post(path, reviewer, { ...data, assignee: 'harbor-reviewer' }, 409)
  await post(path, reviewer, { ...data, dueDate: '2025-02-30' }, 400)
  await post(path, reviewer, data, 201)
  await post(path, reviewer, data, 201)
  await call(path, { ...auditor, expected: 403 })
  await call(path, { ...patient, expected: 403 })
  await call(detail, { ...outside, expected: 404 })
  await call(report, { ...coordinator, expected: 404 })
  assert.ok((await call(detail, coordinator)).json.canSubmit)
  assert.equal((await call(detail, reviewer)).json.canSubmit, false)
  assert.equal((await call(path + '?status=overdue&incident=' + incident, reviewer)).json.rows[0].id, id)
  assert.deepEqual((await call(path + '?incident=' + incident, outside)).json.rows, [])
  const unassigned = path + '?status=unassigned'
  await call(unassigned, { ...coordinator, expected: 403 })
  assert.equal((await call('/api/operations', coordinator)).json.unassignedCorrective, undefined)
  assert.deepEqual((await call(unassigned, reviewer)).json.rows, [])
  setOwnerActive(assigned, false)
  assert.equal((await call('/api/operations', reviewer)).json.unassignedCorrective, 1)
  assert.equal((await call('/api/operations', outside)).json.unassignedCorrective, 0)
  assert.deepEqual((await call(unassigned, reviewer)).json.rows.map(row => [row.id, row.needsOwner]), [[id, 1]])
  const reassign = { action: 'reassign', assignee: reviewerId, dueDate: data.dueDate, version: 1 }
  await post(detail, reviewer, reassign)
  assert.deepEqual((await call(unassigned, reviewer)).json.rows, [])
  setOwnerActive(assigned, true)
  await call(detail, { ...coordinator, expected: 404 })
  await post(detail, reviewer, { ...reassign, assignee: assigned, version: 2 })
  const work = { action: 'submit', evidence: 'Synthetic completion evidence', version: 3 }
  await post(detail, reviewer, work, 403)
  await post(detail, coordinator, { ...work, version: 1 }, 409)
  await post(detail, coordinator, { ...work, evidence: ' ' }, 400)
  assert.equal((await post(detail, coordinator, work)).json.status, 'submitted')
  await post(detail, coordinator, { action: 'verify', version: 4 }, 403)
  const sendBack = { action: 'return', version: 4, reviewNote: 'Synthetic request for more evidence' }
  assert.equal((await post(detail, reviewer, sendBack)).json.status, 'open')
  assert.equal((await call(detail, coordinator)).json.reviewNote, sendBack.reviewNote)
  await post(detail, coordinator, { ...work, version: 5 })
  assert.equal((await post(detail, reviewer, { action: 'verify', version: 6 })).json.status, 'verified')
  await post(detail, coordinator, { ...work, version: 7 }, 409)
  assert.deepEqual((await call(path + '?status=overdue', reviewer)).json.rows, [])
  const audit = (await call('/api/audit', auditor)).json.rows.filter(row => row.correctiveAction === id)
  assert.deepEqual(audit.filter(row => row.action !== 'corrective_action_viewed').map(row => row.action), [
    'corrective_action_verified', 'corrective_action_submitted', 'corrective_action_returned',
    'corrective_action_submitted', 'corrective_action_reassigned', 'corrective_action_reassigned', 'corrective_action_created'
  ])
  assert.ok(audit.every(row => row.incident === incident))
  assert.ok(!JSON.stringify(audit).includes(work.evidence))
  const quality = (await call('/api/quality-measures?from=2025-06-01&through=2025-06-01&measure=actionVerification', reviewer)).json
  assert.deepEqual(quality.results[1], { key: 'actionVerification', numerator: 1, denominator: 1 })
  assert.deepEqual(quality.evidence.rows, [{ reference: id, record: id, cohortDate: '2025-06-01', met: 1 }])
})

test('safety patterns group recent classified reports and keep matching reports facility-scoped', async t => {
  const { call, login } = await demoClient(t)
  const [reviewer, coordinator, patient, auditor, outside] = await Promise.all([
    login('reviewer'), login('coordinator'), login('patient'), login('auditor'), login('reviewer', 'harbor')
  ].map(async item => ({ cookie: await item })))
  const path = '/api/incident-patterns'
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const day = daysAgo => new Date(today.valueOf() - daysAgo * 86400000).toISOString().slice(0, 10)
  async function report({ identity = reviewer, location = 'Synthetic Unit', category = 'handoff',
    impact = 'near_miss', daysAgo = 0 } = {}) {
    const id = randomUUID()
    await call('/api/incidents', { ...identity, expected: 201,
      data: { id, location, description: 'Synthetic safety check', eventDate: day(daysAgo) } })
    if (impact) await call('/api/incidents/' + id, { ...identity, data: { action: 'classify', category, impact, version: 1 } })
    return id
  }
  const first = await report()
  const second = await report({ location: '  synthetic   UNIT  ', daysAgo: 29 })
  const harm = await report({ impact: 'harm', daysAgo: 1 })
  await report({ daysAgo: 30 })
  const unclassified = await report({ impact: null })
  await report({ category: 'medication' })
  await report({ location: 'Different unit' })
  await report({ location: 'Second unit', impact: 'no_harm' })
  await report({ location: 'second unit', impact: 'harm' })
  const other = await report({ identity: outside })
  await report({ identity: outside })
  await call(path, { expected: 401 })
  for (const identity of [coordinator, patient, auditor]) await call(path, { ...identity, expected: 403 })
  await call(path + '?kind=invalid', { ...reviewer, expected: 400 })
  const { rows, hasNext } = (await call(path, reviewer)).json
  assert.equal(hasNext, false)
  assert.deepEqual(rows.map(row => [row.reports, row.nearMisses]), [[3, 2], [2, 0]])
  assert.deepEqual(rows[0], { id: first, category: 'handoff', location: 'Synthetic Unit', latest: day(0), reports: 3, nearMisses: 2 })
  assert.deepEqual((await call(path + '?kind=near_miss', reviewer)).json.rows, [rows[0]])
  assert.deepEqual((await call(path, outside)).json.rows.map(row => row.reports), [2])
  const matches = '/api/incidents?pattern=' + first
  const detail = (await call(matches, reviewer)).json
  assert.deepEqual(detail.pattern, { category: 'handoff', location: 'Synthetic Unit' })
  assert.deepEqual(detail.rows.map(row => row.id).sort(), [first, second, harm].sort())
  assert.ok(detail.rows.every(row => row.description === undefined))
  assert.equal((await call(matches + '&impact=near_miss', reviewer)).json.rows.length, 2)
  await call(matches, { ...coordinator, expected: 403 })
  await call(matches, { ...outside, expected: 404 })
  await call('/api/incidents?pattern=' + other, { ...reviewer, expected: 404 })
  await call('/api/incidents?pattern=' + unclassified, { ...reviewer, expected: 404 })
})

test('patients can track classified complaints through a facility-scoped resolution', async t => {
  const { call, login } = await demoClient(t)
  const [patient, reviewer, coordinator, auditor, other, otherPatient] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor'), login('patient', 'harbor')
  ].map(async item => ({ cookie: await item })))
  const path = '/api/complaints'
  const id = randomUUID()
  const item = path + '/' + id
  const data = { id, category: 'access', description: 'Synthetic complaint about instructions' }
  await call(path, { expected: 401 })
  await call(path, { ...reviewer, data, expected: 403 })
  await call(path, { ...patient, data, expected: 201 })
  await call(path, { ...patient, data, expected: 201 })
  await call(path, { ...patient, data: { ...data, description: 'Conflicting submission' }, expected: 409 })
  assert.deepEqual((await call(path, patient)).json.counts, [{ status: 'received', count: 1 }])
  assert.equal((await call(path, patient)).json.days, undefined)
  assert.deepEqual((await call(path, reviewer)).json.days.map(day => day.count), [1])
  assert.equal((await call(path, patient)).json.rows[0].description, undefined)
  assert.equal((await call(path, other)).json.rows.length, 0)
  assert.deepEqual((await call(path, other)).json.days, [])
  await call(item, { ...other, expected: 404 })
  await call(item, { ...otherPatient, expected: 404 })
  await call(path, { ...auditor, expected: 403 })

  const review = { action: 'review', category: 'communication', version: 1 }
  const resolve = { action: 'resolve', category: 'communication', resolution: 'Synthetic response about clearer instructions', version: 1 }
  await call(item, { ...patient, data: review, expected: 403 })
  await call(item, { ...other, data: review, expected: 404 })
  await call(item, { ...reviewer, data: resolve, expected: 409 })
  assert.equal((await call(item, { ...coordinator, data: review })).json.status, 'in_review')
  assert.equal((await call(item, patient)).json.status, 'in_review')
  assert.deepEqual((await call(path + '?status=in_review&category=communication', reviewer)).json.groups,
    [{ category: 'communication', count: 1 }])
  await call(path, { ...patient, data, expected: 201 })
  await call(item, { ...reviewer, data: resolve, expected: 409 })
  await call(item, { ...reviewer, data: { ...resolve, version: 2, resolution: '' }, expected: 400 })
  assert.equal((await call(item, { ...reviewer, data: { ...resolve, version: 2 } })).json.status, 'resolved')
  const final = (await call(item, patient)).json
  assert.equal(final.resolution, resolve.resolution)
  assert.equal(final.status, 'resolved')
  assert.equal(final.categories, undefined)
  await call(item, { ...coordinator, data: { ...review, version: 3 }, expected: 409 })
  assert.equal((await call(path + '?status=in_review', patient)).json.rows.length, 0)
  const audit = (await call('/api/audit', auditor)).json.rows.filter(row => row.complaint === id)
  assert.deepEqual(audit.filter(row => row.action !== 'complaint_viewed').map(row => row.action),
    ['complaint_resolution_recorded', 'complaint_review_started', 'complaint_submitted'])
  assert.ok(audit.every(row => row.referral === null))
  assert.ok(!JSON.stringify(audit).includes(data.description))
  assert.ok(!JSON.stringify(audit).includes(resolve.resolution))
})

test('complaint trends compare intake channels and languages without crossing facility boundaries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-complaint-trends-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'trends.sqlite')
  const { call, login } = await demoClient(t, file)
  const [patient, staff, outside, unrelatedPatient] = await Promise.all([
    login('patient'), login('coordinator'), login('coordinator', 'harbor'), login('patient', 'harbor')
  ].map(async cookie => ({ cookie: await cookie })))
  const referral = randomUUID()
  await call('/api/referrals', { ...patient, expected: 201,
    data: { id: referral, service: 'cardiology', reason: 'Synthetic referral' } })
  const path = '/api/complaints'
  const phone = { id: randomUUID(), category: 'access', channel: 'phone', language: 'ar',
    description: 'Synthetic phone feedback', referral }
  await call(path, { ...outside, data: phone, expected: 404 })
  await call(path, { ...patient, data: phone, expected: 400 })
  await call(path, { ...staff, data: { ...phone, language: 'invalid' }, expected: 400 })
  await call(path, { ...staff, data: phone, expected: 201 })
  await call(path, { ...staff, data: phone, expected: 201 })
  const earlier = { ...phone, id: randomUUID(), channel: 'in_person', language: 'en' }
  await call(path, { ...staff, data: earlier, expected: 201 })
  const portal = { id: randomUUID(), category: 'access', language: 'en', description: 'Synthetic portal feedback' }
  await call(path, { ...patient, data: portal, expected: 201 })
  const db = openDatabase(file, 'demo')
  try {
    db.prepare("UPDATE complaints SET created=strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days') WHERE id=?").run(earlier.id)
  } finally { db.close() }
  const list = (await call(path, staff)).json
  assert.deepEqual(list.breakdown, [
    { channel: 'in_person', language: 'en', count: 0, previous: 1, change: -1 },
    { channel: 'phone', language: 'ar', count: 1, previous: 0, change: 1 },
    { channel: 'portal', language: 'en', count: 1, previous: 0, change: 1 }
  ])
  const filtered = (await call(path + '?channel=phone&language=ar&period=30', staff)).json
  assert.deepEqual(filtered.rows.map(row => row.id), [phone.id])
  assert.deepEqual(filtered.breakdown, [list.breakdown[1]])
  assert.equal((await call(path + '?period=30', staff)).json.breakdown.find(row => row.channel === 'in_person').count, 1)
  assert.deepEqual((await call(path, outside)).json.breakdown, [])
  assert.equal((await call(path, patient)).json.breakdown, undefined)
  assert.equal((await call(path + '/' + phone.id, patient)).json.language, 'ar')
  await call(path + '/' + phone.id, { ...unrelatedPatient, expected: 404 })
  await call(path + '?period=500', { ...staff, expected: 400 })
})

test('referral routing scopes rules to a facility and assigns only new referrals to active staff', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T12:00:00.000Z') })
  const directory = mkdtempSync(join(tmpdir(), 'careops-routing-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'careops.sqlite')
  const { call, login } = await demoClient(t, path)
  const reviewer = { cookie: await login('reviewer') }
  const coordinator = { cookie: await login('coordinator') }
  const patient = { cookie: await login('patient') }
  const otherReviewer = { cookie: await login('reviewer', 'harbor') }
  const otherPatient = { cookie: await login('patient', 'harbor') }
  const endpoint = '/api/referral-routing'
  const report = async (identity, days) =>
    (await call(endpoint + '/report' + (days ? '?days=' + days : ''), identity)).json
  const summary = async identity => (await call(endpoint + '/summary', identity)).json
  const service = 'cardiology'
  const initial = (await call(endpoint + '?service=' + service, reviewer)).json
  assert.equal(initial.version, 0)
  const owner = initial.eligibleStaff.find(row => row.role === 'coordinator')
  const rule = { service, assignee: owner.id, version: 0 }
  await call(endpoint + '?service=' + service, { ...patient, expected: 403 })
  await call(endpoint + '/summary', { ...patient, expected: 403 })
  await call(endpoint + '/summary', { ...coordinator, expected: 403 })
  await call(endpoint + '/report', { ...coordinator, expected: 403 })
  await call(endpoint + '/report', { ...patient, expected: 403 })
  assert.deepEqual((await report(reviewer)).rows, [])
  assert.ok((await summary(reviewer)).rows.every(row => row.status === 'unassigned' && row.owner === null))
  await call(endpoint, { ...coordinator, data: rule, expected: 403 })
  await call(endpoint, { ...otherReviewer, data: rule, expected: 409 })

  async function submitReferral(identity, destination = service) {
    const data = { id: randomUUID(), service: destination, reason: 'Synthetic routing verification' }
    await call('/api/referrals', { ...identity, data, expected: 201 })
    return data
  }
  const ownership = async (record, identity = reviewer) =>
    (await call('/api/referrals/' + record.id, identity)).json.ownership
  const preexisting = await submitReferral(patient)
  await call(endpoint, { ...reviewer, data: rule })
  assert.deepEqual((await summary(reviewer)).rows.find(row => row.service === service), {
    service, owner: { name: owner.name, role: owner.role }, status: 'active', missed: 0, missed24h: 0, oldest: null
  })
  assert.ok((await summary(otherReviewer)).rows.every(row => row.status === 'unassigned'))
  assert.equal((await call('/api/operations', coordinator)).json.unavailableRoutingOwners, undefined)
  assert.equal((await call(endpoint, { ...reviewer, data: rule, expected: 409 })).json.error, 'referral_routing_changed')
  assert.equal((await ownership(preexisting)).assignee, null)
  const routed = await submitReferral(patient)
  assert.deepEqual(await ownership(routed), { assignee: owner.id, escalated: 0, version: 1 })
  const assigned = (await call('/api/referrals?ownership=mine&q=' + routed.id, coordinator)).json
  assert.equal(assigned.rows[0].id, routed.id)
  assert.equal((await ownership(await submitReferral(otherPatient), otherReviewer)).assignee, null)
  assert.equal((await ownership(await submitReferral(patient, 'neurology'))).assignee, null)

  const stored = openDatabase(path, 'demo')
  try { stored.prepare('UPDATE users SET active=0 WHERE id=?').run(owner.id) } finally { stored.close() }
  const missed = await submitReferral(patient)
  const missedApproval = await submitReferral(patient)
  const history = openDatabase(path, 'demo')
  try {
    const setReceipt = history.prepare('UPDATE referrals SET created=? WHERE id=?')
    setReceipt.run('2026-12-07T12:00:00.000Z', missed.id)
    setReceipt.run('2026-12-07T12:00:00.001Z', missedApproval.id)
  } finally { history.close() }
  assert.equal((await ownership(missed)).assignee, null)
  assert.equal((await call('/api/referrals/' + missed.id, reviewer)).json.routingRecovery, undefined)
  await call('/api/referrals/' + missed.id + '/ownership', {
    ...reviewer, data: { action: 'recover_default', version: 0, referralVersion: 1, ruleVersion: 1 }, expected: 409
  })
  const recovery = '/api/referrals?attention=routing-missed'
  const recoveryRows = async identity => (await call(recovery + '&sort=receivedOldest', identity)).json.rows.map(row => row.id)
  assert.deepEqual(new Set(await recoveryRows(reviewer)), new Set([missed.id, missedApproval.id]))
  assert.deepEqual(await recoveryRows(otherReviewer), [])
  await call(recovery, { ...patient, expected: 403 })
  assert.equal((await call('/api/operations', reviewer)).json.routingRecovery, 2)
  const initialSnapshot = await summary(reviewer)
  const initialMissed = initialSnapshot.rows.find(row => row.service === service)
  assert.equal(initialMissed.missed, 2)
  assert.equal(initialMissed.missed24h, 1)
  const agedUrl = '/api/referrals?attention=routing-missed-24h&service=cardiology'
  await call(agedUrl, { ...patient, expected: 403 })
  assert.deepEqual((await call(agedUrl, reviewer)).json.rows.map(row => row.id), [missed.id])
  assert.deepEqual((await call(agedUrl, otherReviewer)).json.rows, [])
  assert.equal((await call('/api/operations', reviewer)).json.routingRecovery24h, 1)
  assert.equal((await call('/api/operations', otherReviewer)).json.routingRecovery24h, 0)
  assert.equal(new Date(initialSnapshot.asOf).toISOString(), initialSnapshot.asOf)
  const firstQueued = (await call(recovery + '&service=cardiology&sort=receivedOldest', reviewer)).json.rows[0]
  assert.deepEqual(initialMissed.oldest, { id: firstQueued.id, receivedAt: firstQueued.created })
  assert.ok((await summary(otherReviewer)).rows.every(row => row.missed === 0))
  const correctedReferral = '/api/referrals/' + missedApproval.id + '/transition'
  await call(correctedReferral, {
    ...reviewer, data: { action: 'correct_service', version: 1, service: 'neurology', rationale: 'Synthetic routing coverage' }
  })
  const firstReport = await report(reviewer)
  assert.equal(firstReport.periodDays, 30)
  const weekly = await report(reviewer, '7')
  assert.equal(weekly.periodDays, 7)
  assert.equal(weekly.from, '2026-12-01T12:00:00.000Z')
  assert.deepEqual(weekly.rows, firstReport.rows)
  await call(endpoint + '/report?days=31', { ...reviewer, expected: 400 })
  assert.equal(firstReport.from, '2026-11-08T12:00:00.000Z')
  assert.equal(firstReport.previousFrom, '2026-10-09T12:00:00.000Z')
  assert.deepEqual(firstReport.previousRows, [])
  assert.equal(firstReport.asOf, '2026-12-08T12:00:00.000Z')
  assert.deepEqual(firstReport.rows, [{ service, routed: 1, missed: 2, open: 2 }])
  const linkedQueue = (intakeService = service, asOf = firstReport.asOf) =>
    recovery + '&' + new URLSearchParams({ routingDays: '30', routingAsOf: asOf, intakeService })
  const scopedRows = async (url, identity = reviewer) => (await call(url, identity)).json.rows.map(row => row.id)
  const linked = await call(linkedQueue(), reviewer)
  assert.deepEqual(linked.json.routingWindow, { service, from: firstReport.from, asOf: firstReport.asOf })
  assert.deepEqual(new Set(linked.json.rows.map(row => row.id)), new Set([missed.id, missedApproval.id]))
  assert.deepEqual(await scopedRows(linkedQueue('neurology')), [])
  assert.deepEqual(await scopedRows(linkedQueue(service, firstReport.from)), [])
  assert.deepEqual(await scopedRows(linkedQueue(), otherReviewer), [])
  await call(linkedQueue(), { cookie: await login('coordinator', 'harbor'), expected: 403 })
  await call(linkedQueue(service, 'invalid'), { ...reviewer, expected: 400 })
  await call(recovery + '&intakeService=cardiology', { ...reviewer, expected: 400 })
  const byService = async selected => (await call(endpoint + '/report?days=30&service=' + selected, reviewer)).json
  assert.deepEqual((await byService('cardiology')).rows, firstReport.rows)
  assert.deepEqual((await byService('neurology')).rows, [])
  await call(endpoint + '/report?service=unknown', { ...reviewer, expected: 400 })
  assert.deepEqual((await report(otherReviewer)).rows, [])
  const correctedMissed = (await summary(reviewer)).rows
  assert.equal(correctedMissed.find(row => row.service === service).missed, 1)
  assert.equal(correctedMissed.find(row => row.service === 'neurology').missed, 1)
  const serviceRecovery = async service => (await call(recovery + '&service=' + service, reviewer)).json.rows.map(row => row.id)
  assert.deepEqual(await serviceRecovery('cardiology'), [missed.id])
  assert.deepEqual(await serviceRecovery('neurology'), [missedApproval.id])
  await call(correctedReferral, { ...reviewer, data: { action: 'approve', version: 2 } })
  assert.deepEqual(await scopedRows(linkedQueue()), [missed.id])
  assert.deepEqual(await serviceRecovery('neurology'), [])
  assert.deepEqual((await report(reviewer)).rows, [{ service, routed: 1, missed: 2, open: 1 }])
  assert.deepEqual(await recoveryRows(reviewer), [missed.id])
  const unavailable = await summary(reviewer)
  assert.equal(unavailable.unavailable, 1)
  const missedCreated = (await call('/api/referrals/' + missed.id, reviewer)).json.created
  assert.deepEqual(unavailable.rows.find(row => row.service === service), {
    service, owner: null, status: 'unavailable', missed: 1, missed24h: 1, oldest: { id: missed.id, receivedAt: missedCreated }
  })
  assert.equal((await call('/api/operations', reviewer)).json.unavailableRoutingOwners, 1)
  assert.equal((await call('/api/operations', otherReviewer)).json.unavailableRoutingOwners, 0)
  const latest = (await call(endpoint + '?service=' + service, reviewer)).json
  assert.ok(!latest.eligibleStaff.some(staff => staff.id === owner.id))
  const replacement = latest.eligibleStaff.find(staff => staff.role === 'reviewer')
  await call(endpoint, { ...reviewer, data: { service, assignee: replacement.id, version: 1 } })
  const repaired = await summary(reviewer)
  assert.equal(repaired.unavailable, 0)
  assert.equal(repaired.rows.find(row => row.service === service).missed, 1)
  assert.deepEqual(await recoveryRows(reviewer), [missed.id])
  await call('/api/referrals', { ...patient, data: missed, expected: 201 })
  assert.deepEqual(await recoveryRows(reviewer), [missed.id])
  const missedEvents = (await call('/api/audit?ref=' + missed.id, reviewer)).json.rows
  assert.equal(missedEvents.filter(event => event.action === 'referral_routing_missed').length, 1)
  const missedOwner = '/api/referrals/' + missed.id + '/ownership'
  const recover = { action: 'recover_default', version: 0, referralVersion: 1, ruleVersion: 2 }
  const proposal = (await call('/api/referrals/' + missed.id, reviewer)).json.routingRecovery
  assert.deepEqual(proposal, { owner: replacement.name, ruleVersion: 2 })
  assert.equal((await call('/api/referrals/' + missed.id, patient)).json.routingRecovery, undefined)
  await call(missedOwner, { ...patient, data: recover, expected: 403 })
  await call(missedOwner, { ...otherReviewer, data: recover, expected: 404 })
  await call('/api/referrals/' + preexisting.id + '/ownership', { ...reviewer, data: recover, expected: 409 })
  assert.equal((await call(missedOwner, { ...reviewer, data: { ...recover, ruleVersion: 1 }, expected: 409 })).json.error,
    'routing_recovery_changed')
  assert.equal((await call(missedOwner, { ...reviewer, data: { ...recover, referralVersion: 2 }, expected: 409 })).json.error,
    'routing_recovery_changed')
  await call(missedOwner, { ...reviewer, data: { assignee: null, escalated: true, version: 0 } })
  assert.equal((await call(missedOwner, { ...reviewer, data: recover, expected: 409 })).json.error, 'ownership_conflict')
  await call(missedOwner, { ...reviewer, data: { ...recover, version: 1 } })
  assert.deepEqual(await ownership(missed), { assignee: replacement.id, escalated: 1, version: 2 })
  await call(missedOwner, { ...reviewer, data: { ...recover, version: 2 }, expected: 409 })
  const recoveryAudit = (await call('/api/audit?ref=' + missed.id + '&action=referral_owner_recovered', reviewer)).json.rows
  assert.equal(recoveryAudit.length, 1)
  assert.deepEqual(await recoveryRows(reviewer), [])
  assert.deepEqual(await scopedRows(linkedQueue()), [])
  assert.equal((await call('/api/operations', reviewer)).json.routingRecovery, 0)
  assert.equal((await call('/api/operations', reviewer)).json.routingRecovery24h, 0)
  assert.deepEqual((await call(agedUrl, reviewer)).json.rows, [])
  assert.ok((await summary(reviewer)).rows.every(row => row.missed === 0 && row.missed24h === 0 && row.oldest === null))
  await call(missedOwner, { ...reviewer, data: { assignee: null, escalated: false, version: 2 } })
  assert.deepEqual(await recoveryRows(reviewer), [])
  await call('/api/referrals', { ...patient, data: routed, expected: 201 })
  assert.equal((await ownership(routed)).assignee, null)
  const reassignedIntake = await submitReferral(patient)
  assert.equal((await ownership(reassignedIntake)).assignee, replacement.id)
  await call(endpoint, { ...reviewer, data: { service, assignee: null, version: 2 } })
  assert.equal((await ownership(await submitReferral(patient))).assignee, null)
  assert.equal((await ownership(reassignedIntake)).assignee, replacement.id)
  const events = (await call('/api/audit?ref=' + routed.id, reviewer)).json.rows
  assert.deepEqual(events.map(row => row.action), ['referral_viewed', 'referral_viewed', 'referral_owner_routed', 'referral_submitted'])
  assert.equal(events.find(row => row.action === 'referral_owner_routed').actor, 'referral-routing')
  const final = [{ service, routed: 2, missed: 2, open: 0 }]
  assert.deepEqual((await report(reviewer)).rows, final)
  t.mock.timers.setTime(Date.parse('2027-01-07T12:00:00.000Z'))
  const renewed = { cookie: await login('reviewer') }
  const atCutoff = await report(renewed)
  assert.deepEqual(atCutoff.rows, final)
  assert.deepEqual(atCutoff.previousRows, [])
  assert.deepEqual((await report(renewed, '7')).rows, [])
  const quarter = await report(renewed, '90')
  assert.equal(quarter.periodDays, 90)
  assert.deepEqual(quarter.rows, final)
  t.mock.timers.setTime(Date.parse('2027-01-07T12:00:00.001Z'))
  const previousPeriod = await report(renewed)
  assert.deepEqual(previousPeriod.rows, [])
  assert.deepEqual(previousPeriod.previousRows, [{ service, routed: 2, missed: 2 }])
  const filtered = (await call(endpoint + '/report?service=cardiology', renewed)).json
  assert.equal(filtered.service, 'cardiology')
  assert.deepEqual(filtered.previousRows, previousPeriod.previousRows)
  assert.deepEqual((await call(endpoint + '/report?service=neurology', renewed)).json.previousRows, [])
})

test('staff can claim a routing miss once, with the selected queue scope enforced', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T12:00:00.000Z') })
  const directory = mkdtempSync(join(tmpdir(), 'careops-routing-claim-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'demo.sqlite')
  const { call, login } = await demoClient(t, path)
  const reviewer = { cookie: await login('reviewer') }
  const coordinator = { cookie: await login('coordinator') }
  const patient = { cookie: await login('patient') }
  const outside = { cookie: await login('reviewer', 'harbor') }
  const service = 'cardiology'
  const route = '/api/referral-routing'
  const { eligibleStaff } = (await call(route + '?service=' + service, reviewer)).json
  const defaultOwner = eligibleStaff.find(staff => staff.role === 'coordinator')
  await call(route, { ...reviewer, data: { service, assignee: defaultOwner.id, version: 0 } })
  const db = openDatabase(path, 'demo')
  const setActive = db.prepare('UPDATE users SET active=? WHERE id=?')
  const old = randomUUID()
  const recent = randomUUID()
  try {
    setActive.run(0, defaultOwner.id)
    for (const id of [old, recent]) {
      await call('/api/referrals', { ...patient, expected: 201, data: { id, service, reason: 'Synthetic routing claim' } })
    }
    db.prepare('UPDATE referrals SET created=? WHERE id=?').run('2026-12-07T12:00:00.000Z', old)
    setActive.run(1, defaultOwner.id)
  } finally { db.close() }
  const claim = { action: 'claim', queue: 'routing-missed-24h', version: 0, referralVersion: 1 }
  const ownershipPath = id => '/api/referrals/' + id + '/ownership'
  const claimOld = (identity, data = claim, expected = 200) =>
    call(ownershipPath(old), { ...identity, data, expected })
  await claimOld(patient, claim, 403)
  await claimOld(outside, claim, 404)
  assert.equal((await claimOld(reviewer, { ...claim, referralVersion: 2 }, 409)).json.error, 'claim_referral_changed')
  assert.equal((await call(ownershipPath(recent), { ...reviewer, data: claim, expected: 409 })).json.error, 'claim_routing_resolved')
  await claimOld(reviewer)
  assert.equal((await claimOld(coordinator, claim, 409)).json.error, 'referral_already_claimed')
  assert.equal((await claimOld(reviewer)).json.version, 1)
  const assigned = (await call('/api/audit?ref=' + old + '&action=referral_owner_assigned', reviewer)).json.rows
  assert.equal(assigned.length, 1)
  assert.deepEqual((await call('/api/referrals?attention=routing-missed-24h', reviewer)).json.rows, [])
  await call(ownershipPath(recent), { ...coordinator, data: { ...claim, queue: 'routing-missed' } })
  assert.deepEqual((await call('/api/referrals?attention=routing-missed', coordinator)).json.rows, [])
  assert.equal((await call('/api/referrals?ownership=mine&q=' + recent, coordinator)).json.rows[0].id, recent)
})

test('referral ownership is facility-scoped, persisted, versioned and auditable', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'careops-ownership-'))
  const path = join(directory, 'careops.sqlite')
  const { call, login } = await demoClient(t, path).catch(error => {
    rmSync(directory, { recursive: true, force: true })
    throw error
  })
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const [p, r, c, a, other] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor')
  ].map(async value => ({ cookie: await value })))
  const id = randomUUID()
  const detail = '/api/referrals/' + id
  const ownership = detail + '/ownership'
  const list = (identity, state) => call('/api/referrals?' + new URLSearchParams({ q: id, ownership: state }), identity)
  await call('/api/referrals', { ...p, data: { id, service: 'cardiology', reason: 'Synthetic ownership check' }, expected: 201 })
  const initial = (await call(detail, r)).json
  assert.deepEqual(initial.ownership, { assignee: null, escalated: 0, version: 0 })
  assert.deepEqual(initial.eligibleStaff.map(row => row.role).sort(), ['coordinator', 'reviewer'])
  const assignee = initial.eligibleStaff.find(row => row.role === 'coordinator')
  const initialCounts = (await call('/api/operations', c)).json.ownership
  assert.equal((await list(r, 'unassigned')).json.rows[0].id, id)
  const assign = { assignee: assignee.id, escalated: true, version: 0 }
  await call(ownership, { ...p, data: assign, expected: 403 })
  await call(ownership, { ...a, data: assign, expected: 403 })
  await call(ownership, { ...other, data: assign, expected: 404 })
  await call(ownership, { ...r, data: { ...assign, assignee: 'harbor-reviewer' }, expected: 409 })
  await call(ownership, { ...r, data: { ...assign, escalated: 'true' }, expected: 400 })
  assert.equal((await call(ownership, { ...r, data: assign })).json.version, 1)
  assert.equal((await call(ownership, { ...c, data: { ...assign, escalated: false }, expected: 409 })).json.error, 'ownership_conflict')
  assert.equal((await list(r, 'unassigned')).json.rows.length, 0)
  assert.equal((await list(r, 'mine')).json.rows.length, 0)
  assert.equal((await list(c, 'mine')).json.rows[0].owner, assignee.name)
  assert.equal((await list(c, 'escalated')).json.rows[0].escalated, 1)
  assert.equal((await list(other, 'escalated')).json.rows.length, 0)
  assert.deepEqual((await call('/api/operations', c)).json.ownership, {
    mine: initialCounts.mine + 1, unassigned: initialCounts.unassigned - 1, escalated: initialCounts.escalated + 1
  })

  const patientDetail = (await call(detail, p)).json
  assert.equal(patientDetail.ownership, undefined)
  assert.equal(patientDetail.eligibleStaff, undefined)
  assert.equal((await list(p, '')).json.rows[0].owner, undefined)
  await call('/api/referrals?ownership=escalated', { ...p, expected: 403 })
  await call('/api/referrals?ownership=mine', { ...a, expected: 403 })

  const reopened = openDatabase(path, 'demo')
  try {
    assert.deepEqual({ ...reopened.prepare('SELECT assignee,escalated,version FROM referral_ownership WHERE referral=?').get(id) },
      { assignee: assignee.id, escalated: 1, version: 1 })
    reopened.prepare('UPDATE users SET active=0 WHERE id=?').run(assignee.id)
  } finally { reopened.close() }
  assert.equal((await list(r, 'unassigned')).json.rows[0].id, id)
  assert.equal((await call(detail, r)).json.ownership.assignee, null)
  assert.equal((await call(ownership, { ...r, data: { ...assign, version: 1 }, expected: 409 })).json.error, 'owner_unavailable')

  const resolve = { assignee: null, escalated: false, version: 1 }
  assert.equal((await call(ownership, { ...r, data: resolve })).json.version, 2)
  assert.equal((await call(ownership, { ...r, data: { ...resolve, version: 2 } })).json.version, 2)
  assert.equal((await list(r, 'escalated')).json.rows.length, 0)
  const events = (await call('/api/audit', a)).json.rows.filter(row => row.referral === id).map(row => row.action)
  assert.deepEqual(events.filter(action => /referral_owner|referral_escalat/.test(action)), [
    'referral_escalation_resolved', 'referral_owner_cleared', 'referral_escalated', 'referral_owner_assigned'
  ])
})

test('only one staff member can claim an unanswered referral and its escalation is preserved', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-claim-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'claim.sqlite')
  const { call, login, base } = await demoClient(t, file)
  const [patient, reviewer, coordinator, auditor, outside] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor')
  ].map(async cookie => ({ cookie: await cookie })))
  const id = randomUUID()
  const detail = '/api/referrals/' + id
  const ownership = detail + '/ownership'
  const claim = { action: 'claim', version: 0 }
  await call('/api/referrals', { ...patient, data: { id, service: 'cardiology', reason: 'Synthetic referral' }, expected: 201 })
  await call(ownership, { ...patient, data: claim, expected: 403 })
  await call(ownership, { ...auditor, data: claim, expected: 403 })
  await call(ownership, { ...outside, data: claim, expected: 404 })
  await call(ownership, { ...reviewer, data: { action: 'claim' }, expected: 400 })
  assert.equal((await call(ownership, { ...reviewer, data: claim, expected: 409 })).json.error, 'claim_reply_resolved')
  await call(detail + '/messages', { ...patient, data: { id: randomUUID(), text: 'Synthetic question' }, expected: 201 })
  await call(ownership, { ...reviewer, data: { version: 0, assignee: null, escalated: true } })

  const inbox = '/api/referrals?attention=reply&q=' + id
  const candidate = (await call(inbox, reviewer)).json.rows[0]
  assert.equal(candidate.ownershipVersion, 1)
  assert.equal(candidate.owner, null)
  const attempt = { action: 'claim', version: candidate.ownershipVersion }
  const staff = [reviewer, coordinator]
  const results = await Promise.all(staff.map(({ cookie }) => fetch(base + ownership, {
    method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(attempt)
  })))
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409])
  assert.deepEqual(await results.find(response => response.status === 409).json(), { error: 'referral_already_claimed' })
  assert.deepEqual(await results.find(response => response.status === 200).json(), { version: 2 })
  const winner = staff[results.findIndex(response => response.status === 200)]
  assert.deepEqual((await call(ownership, { ...winner, data: attempt })).json, { version: 2 })
  const owned = (await call(inbox + '&ownership=mine', winner)).json.rows[0]
  assert.equal(owned.id, id)
  assert.equal(owned.escalated, 1)
  assert.equal(owned.ownershipVersion, 2)
  assert.deepEqual((await call(inbox + '&ownership=unassigned', reviewer)).json.rows, [])
  const audit = (await call('/api/audit?ref=' + id, auditor)).json.rows
  assert.equal(audit.filter(row => row.action === 'referral_owner_assigned').length, 1)

  const current = (await call(detail, reviewer)).json
  const formerOwner = current.eligibleStaff.find(user => user.role === 'coordinator')
  const moved = (await call(ownership, { ...reviewer,
    data: { version: 2, assignee: formerOwner.id, escalated: true } })).json
  const db = openDatabase(file, 'demo')
  try { db.prepare('UPDATE users SET active=0 WHERE id=?').run(formerOwner.id) }
  finally { db.close() }
  assert.equal((await call(inbox + '&ownership=unassigned', reviewer)).json.rows[0].owner, null)
  const reclaimed = (await call(ownership, { ...reviewer, data: { action: 'claim', version: moved.version } })).json
  assert.equal(reclaimed.version, moved.version + 1)
  const release = (await call(ownership, { ...reviewer,
    data: { version: reclaimed.version, assignee: null, escalated: true } })).json
  assert.equal((await call(ownership, { ...reviewer, data: { action: 'claim', version: reclaimed.version }, expected: 409 })).json.error,
    'ownership_conflict')
  await call(detail + '/messages', { ...reviewer, data: { id: randomUUID(), text: 'Synthetic response' }, expected: 201 })
  assert.equal((await call(ownership, { ...reviewer, data: { action: 'claim', version: release.version }, expected: 409 })).json.error,
    'claim_reply_resolved')
})

test('approved referrals can book, reschedule, cancel and fill recovered slots through the waitlist', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'careops-appointment-deadlines-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'demo.sqlite')
  const { call, login, base } = await demoClient(t, file, { PATIENT_REPLY_TARGET_HOURS: '2', PATIENT_REPLY_DUE_SOON_HOURS: '1' })
  const patient = { cookie: await login('patient') }
  const reviewer = { cookie: await login('reviewer') }
  const coordinator = { cookie: await login('coordinator') }
  const auditor = { cookie: await login('auditor') }
  const other = { cookie: await login('coordinator', 'harbor') }
  const slots = '/api/appointment-slots'
  const appointments = '/api/appointments'
  const waitlist = '/api/appointment-waitlist'

  const createReferral = async service => {
    const id = randomUUID()
    await call('/api/referrals', { ...patient, data: { id, service, reason: 'Synthetic scheduling check' }, expected: 201 })
    return id
  }
  const approve = referral => call('/api/referrals/' + referral + '/transition', {
    ...reviewer, data: { action: 'approve', version: 1 }
  })
  const createSlot = (service, starts, expected = 200) => call(slots, {
    ...coordinator, expected, data: { action: 'create', service, starts }
  })
  const first = await createReferral('cardiology')
  const second = await createReferral('cardiology')
  const third = await createReferral('neurology')
  await call(slots + '?referral=' + first, { ...patient, expected: 409 })
  await Promise.all([first, second, third].map(approve))

  const start = new Date(Date.now() + 86400000)
  start.setUTCHours(6, 0, 0, 0)
  const later = new Date(start.valueOf() + 1800000)
  const firstSlot = (await createSlot('cardiology', start.toISOString())).json.id
  const laterSlot = (await createSlot('cardiology', later.toISOString())).json.id
  const wrongService = (await createSlot('neurology', start.toISOString())).json.id
  assert.equal((await createSlot('cardiology', start.toISOString(), 409)).json.error, 'slot_exists')
  await call(slots, { ...patient, data: { action: 'close', id: firstSlot }, expected: 403 })
  await call(slots, { ...other, data: { action: 'close', id: firstSlot }, expected: 404 })
  await call(slots, { ...auditor, expected: 403 })
  await call(slots + '?referral=' + first, { ...other, expected: 404 })

  const post = (path, identity, data, expected = 200) => call(path, { ...identity, data, expected })
  const appointment = { id: randomUUID(), action: 'book', referral: first, slot: firstSlot }
  const competing = { id: randomUUID(), action: 'book', referral: second, slot: firstSlot }
  assert.equal((await post(appointments, coordinator, appointment, 409)).json.error, 'waitlist_required')
  await post(appointments, patient, appointment)
  await post(appointments, patient, appointment)
  assert.deepEqual((await call(appointments + '?period=upcoming', patient)).json.rows.map(row => row.id), [appointment.id])
  assert.deepEqual((await call(appointments + '?period=history', patient)).json.rows, [])
  await call(appointments + '?period=unknown', { ...patient, expected: 400 })
  await call(appointments + '?period=upcoming', { ...reviewer, expected: 403 })
  const calendarPath = id => appointments + '/' + id + '/calendar'
  const calendar = await fetch(base + calendarPath(appointment.id), { headers: { Cookie: patient.cookie } })
  assert.equal(calendar.status, 200)
  assert.equal(calendar.headers.get('content-type'), 'text/calendar; charset=utf-8')
  assert.equal(calendar.headers.get('content-disposition'), 'attachment; filename="careops-appointment.ics"')
  const calendarLines = (await calendar.text()).split('\r\n')
  const calendarStamp = date => date.toISOString().replace(/[-:]/g, '').replace('.000Z', 'Z')
  assert.ok(calendarLines.includes('DTSTART:' + calendarStamp(start)))
  assert.ok(calendarLines.includes('DTEND:' + calendarStamp(later)))
  assert.ok(calendarLines.includes('SEQUENCE:0'))
  assert.ok(calendarLines.includes('CLASS:PRIVATE'))
  assert.equal(calendarLines.join('').includes(first), false)
  assert.equal(calendarLines.join('').includes(appointment.id), false)
  await call(calendarPath(appointment.id), { expected: 401 })
  await call(calendarPath(appointment.id), { ...reviewer, expected: 403 })
  await call(calendarPath(appointment.id), { cookie: await login('patient', 'harbor'), expected: 404 })
  assert.equal((await post(appointments, patient, competing, 409)).json.error, 'slot_unavailable')
  assert.equal((await post(appointments, patient, {
    id: randomUUID(), action: 'book', referral: third, slot: wrongService
  }, 409)).json.error, 'appointment_overlap')

  const alternatives = (await call(slots + '?referral=' + third, patient)).json.rows
  for (const slot of alternatives) await post(slots, coordinator, { action: 'close', id: slot.id })
  await post(waitlist, patient, { action: 'join', referral: third })
  const waitingReferral = (await call('/api/referrals/' + third, patient)).json
  assert.equal(waitingReferral.waitlisted, true)
  assert.equal(waitingReferral.appointment, null)
  assert.equal((await call('/api/referrals/' + third, coordinator)).json.waitlisted, undefined)
  assert.deepEqual((await call(waitlist + '?availability=waiting-week', coordinator)).json.rows, [])
  const waitingFixture = openDatabase(file, 'demo')
  try {
    waitingFixture.prepare('UPDATE appointment_waitlist SET joined=? WHERE referral=?')
      .run(new Date(Date.now() - 8 * 86400000).toISOString(), third)
  } finally { waitingFixture.close() }
  const blocked = (await call(waitlist, coordinator)).json.rows.find(row => row.referral === third)
  assert.equal(blocked.waitHours, 8 * 24)
  assert.equal(blocked.nextStart, null)
  const waitingActions = (await call('/api/overview', patient)).json.referralActions
  assert.equal(waitingActions.waitlistReady, null)
  assert.equal(waitingActions.waitlistWaiting, true)
  assert.deepEqual((await call('/api/operations', coordinator)).json.scheduling.waitlistByService,
    [{ service: 'neurology', total: 1, matching: 0, oldestWaiting: blocked.joined, waitingWeek: 1 }])
  assert.deepEqual((await call(waitlist + '?availability=waiting-week&service=neurology', coordinator)).json.rows.map(row => row.referral), [third])
  assert.deepEqual((await call(waitlist + '?availability=waiting-week', other)).json.rows, [])
  const selectedWaitlist = waitlist + '?referral=' + third
  assert.deepEqual((await call(waitlist + '?availability=waiting', patient)).json.rows.map(row => row.referral), [third])
  assert.deepEqual((await call(waitlist + '?availability=open', reviewer)).json.rows, [])
  await call(waitlist + '?availability=unknown', { ...patient, expected: 400 })
  assert.deepEqual((await call(selectedWaitlist, patient)).json.rows.map(row => row.referral), [third])
  assert.deepEqual((await call(waitlist + '?referral=' + second, patient)).json.rows, [])
  assert.deepEqual((await call(selectedWaitlist, { cookie: await login('patient', 'harbor') })).json.rows, [])
  await call(selectedWaitlist, { ...coordinator, expected: 403 })
  await call(waitlist + '?referral=invalid', { ...patient, expected: 400 })
  assert.equal(blocked.available, 0)
  assert.ok(!(await call(slots + '?referral=' + third, patient)).json.rows.some(row => row.id === wrongService))
  await post(waitlist, patient, { action: 'join', referral: second })
  assert.deepEqual((await call(waitlist + '?sort=earliest', coordinator)).json.rows.map(row => row.referral), [second, third])
  assert.deepEqual((await call(waitlist + '?sort=earliest&availability=open&service=cardiology', coordinator)).json.rows.map(row => row.referral),
    [second])
  await call(waitlist + '?sort=invalid', { ...patient, expected: 400 })
  for (const slot of alternatives) await post(slots, coordinator, { action: 'reopen', id: slot.id })
  assert.deepEqual((await call(waitlist + '?availability=waiting-week', coordinator)).json.rows, [])
  assert.deepEqual((await call(waitlist + '?sort=earliest', coordinator)).json.rows.map(row => [row.referral, row.nextStart]),
    [[second, later.toISOString()], [third, alternatives[0].starts]])
  await post(waitlist, patient, { action: 'leave', referral: second })
  await post(waitlist, patient, { action: 'leave', referral: third })
  assert.deepEqual((await call(selectedWaitlist, patient)).json.rows, [])

  const move = { id: randomUUID(), action: 'reschedule', referral: first, slot: laterSlot, previous: appointment.id }
  await post(slots, coordinator, { action: 'close', id: laterSlot })
  await post(appointments, patient, move, 409)
  assert.equal((await call(appointments, patient)).json.rows[0].status, 'scheduled')
  await post(slots, coordinator, { action: 'reopen', id: laterSlot })
  await post(appointments, patient, move)
  await post(appointments, patient, move)
  assert.deepEqual((await call(appointments + '?period=upcoming', patient)).json.rows.map(row => row.id), [move.id])
  assert.deepEqual((await call(appointments + '?period=history', patient)).json.rows.map(row => row.id), [appointment.id])
  await call(calendarPath(appointment.id), { ...patient, expected: 409 })
  const revisedCalendar = await fetch(base + calendarPath(move.id) + '?lang=ar', { headers: { Cookie: patient.cookie } })
  assert.equal(revisedCalendar.status, 200)
  const revisedLines = (await revisedCalendar.text()).split('\r\n')
  assert.ok(revisedLines.includes(calendarLines.find(line => line.startsWith('UID:'))))
  assert.ok(revisedLines.includes('SEQUENCE:1'))
  assert.ok(revisedLines.includes('DTSTART:' + calendarStamp(later)))
  assert.ok(revisedLines.includes('SUMMARY:موعد في CareOps'))
  await post(appointments, patient, { action: 'cancel', referral: first, id: appointment.id }, 409)
  await post(appointments, other, { action: 'cancel', referral: first, id: move.id }, 404)
  await post(appointments, patient, { action: 'cancel', referral: first, id: move.id })
  assert.deepEqual((await call(appointments + '?period=upcoming', patient)).json.rows, [])
  assert.deepEqual(new Set((await call(appointments + '?period=history', patient)).json.rows.map(row => row.id)),
    new Set([appointment.id, move.id]))
  await call(calendarPath(move.id), { ...patient, expected: 409 })

  await post(waitlist, patient, { action: 'join', referral: second })
  await post(waitlist, patient, { action: 'join', referral: second })
  const checkedWaitlist = (await call(waitlist, coordinator)).json
  assert.equal(new Date(checkedWaitlist.asOf).toISOString(), checkedWaitlist.asOf)
  const waiting = checkedWaitlist.rows
  assert.equal(waiting[0].waitHours, 0)
  assert.deepEqual((await call(waitlist + '?availability=open', coordinator)).json.rows.map(row => row.referral), [second])
  assert.deepEqual((await call(waitlist + '?availability=open&service=cardiology', coordinator)).json.rows.map(row => row.referral), [second])
  const referenceFilter = 'ref=' + encodeURIComponent('#' + second.slice(0, 8).toUpperCase())
  assert.deepEqual((await call(waitlist + '?availability=open&service=cardiology&' + referenceFilter, coordinator)).json.rows.map(row => row.referral), [second])
  assert.deepEqual((await call(waitlist + '?ref=' + second, patient)).json.rows.map(row => row.referral), [second])
  assert.deepEqual((await call(waitlist + '?' + referenceFilter, other)).json.rows, [])
  await call(waitlist + '?ref=%25', { ...coordinator, expected: 400 })
  assert.deepEqual((await call(waitlist + '?availability=open&service=neurology', coordinator)).json.rows, [])
  await call(waitlist + '?service=unknown', { ...coordinator, expected: 400 })
  assert.deepEqual((await call(waitlist + '?availability=open', other)).json.rows, [])
  assert.deepEqual((await call(waitlist + '?availability=waiting', patient)).json.rows, [])
  assert.deepEqual((await call('/api/overview', patient)).json.referralActions.waitlistReady,
    { id: second, service: 'cardiology', nextStart: start.toISOString() })
  assert.equal((await call('/api/overview', { cookie: await login('patient', 'harbor') })).json.referralActions.waitlistReady, null)
  assert.deepEqual(waiting.map(({ referral, available, nextStart }) => [referral, available, nextStart]),
    [[second, 1, start.toISOString()]])
  const { asOf, ...scheduling } = (await call('/api/operations', coordinator)).json.scheduling
  assert.equal(new Date(asOf).toISOString(), asOf)
  assert.deepEqual(scheduling,
    { upcoming: 0, waiting: 1, matching: 1, waitlistByService: [{ service: 'cardiology', total: 1, matching: 1, oldestWaiting: null, waitingWeek: 0 }] })
  assert.partialDeepStrictEqual((await call('/api/operations', other)).json.scheduling,
    { upcoming: 0, waiting: 0, matching: 0, waitlistByService: [] })
  assert.equal((await call(waitlist, other)).json.rows.length, 0)
  await post(appointments, coordinator, competing)
  const pastSlot = openDatabase(file, 'demo')
  try {
    const past = new Date(Date.now() - 3600000).toISOString()
    pastSlot.prepare('UPDATE appointment_slots SET starts=? WHERE id=?').run(past, competing.slot)
    const referral = (await call('/api/referrals/' + second, patient)).json
    assert.equal(referral.appointment, null)
    assert.deepEqual(referral.pastAppointment, { id: competing.id, starts: past })
  } finally {
    pastSlot.prepare('UPDATE appointment_slots SET starts=? WHERE id=?').run(start.toISOString(), competing.slot)
    pastSlot.close()
  }
  assert.partialDeepStrictEqual((await call('/api/operations', reviewer)).json.scheduling,
    { upcoming: 1, waiting: 0, matching: 0, waitlistByService: [] })
  const { bookable, waitlistReady, waitlistWaiting } = (await call('/api/overview', patient)).json.referralActions
  assert.equal(waitlistReady, null)
  assert.equal(waitlistWaiting, false)
  assert.ok(bookable)
  assert.notEqual(bookable.id, second)
  assert.ok((await call(slots + '?referral=' + bookable.id, patient)).json.rows.length)
  assert.equal((await call(waitlist, patient)).json.rows.length, 0)
  assert.equal((await call(appointments, other)).json.rows.length, 0)

  const history = (await call(appointments, auditor)).json.rows
  assert.deepEqual(history.map(row => row.status), ['scheduled', 'cancelled', 'rescheduled'])
  const activity = (await call('/api/audit', auditor)).json.rows.map(row => row.action)
  for (const action of ['appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_waitlisted']) {
    assert.ok(activity.includes(action), action)
  }
  assert.equal(activity.filter(action => action === 'appointment_booked').length, 2)

  const messages = '/api/referrals/' + first + '/messages'
  const selected = '?appointment=' + appointment.id
  const context = { id: appointment.id, starts: start.toISOString() }
  assert.deepEqual((await call(messages + selected, patient)).json.appointment, context)
  await call(messages + selected, { ...other, expected: 404 })
  await call(messages + '?appointment=' + competing.id, { ...patient, expected: 404 })
  await call(messages + '?appointment=invalid', { ...patient, expected: 400 })
  const question = { id: randomUUID(), text: 'Where was my original appointment?', appointment: appointment.id }
  await post(messages, patient, { ...question, appointment: competing.id }, 404)
  await post(messages, patient, question, 201)
  await post(messages, patient, question, 201)
  assert.equal((await post(messages, patient, { ...question, appointment: move.id }, 409)).json.error, 'message_conflict')
  assert.equal((await post(messages, patient, { ...question, appointment: undefined }, 409)).json.error, 'message_conflict')
  const thread = (await call(messages, reviewer)).json
  assert.equal(thread.rows.length, 1)
  assert.deepEqual(thread.rows[0].appointment, context)
  const earlierQuestion = new Date(Date.now() - 3 * 3600_000).toISOString()
  const db = openDatabase(file, 'demo')
  try { db.prepare('UPDATE referral_messages SET created=? WHERE id=?').run(earlierQuestion, question.id) }
  finally { db.close() }


  const appointmentQueue = '/api/referrals?attention=appointment'
  const generalQueue = '/api/referrals?attention=reply'
  const followUp = { id: randomUUID(), text: 'Is there a check-in desk?' }
  await post(messages, patient, followUp, 201)
  await post('/api/referrals/' + second + '/messages', patient, { id: randomUUID(), text: 'Referral follow-up' }, 201)
  await call(appointmentQueue, { ...patient, expected: 403 })
  await call(appointmentQueue, { ...auditor, expected: 403 })
  assert.deepEqual((await call(appointmentQueue, other)).json.rows, [])
  const operations = async actor => (await call('/api/operations', actor)).json
  assert.equal((await operations(other)).appointmentQuestions, 0)
  assert.equal((await operations(reviewer)).appointmentQuestions, 1)
  assert.equal((await operations(reviewer)).waitingForReply, 2)
  const pending = (await call(appointmentQueue, reviewer)).json.rows
  assert.deepEqual(pending.map(row => row.id), [first])
  assert.equal(pending[0].appointmentQuestion, 1)
  assert.equal((await call(generalQueue, reviewer)).json.rows.find(row => row.id === second).appointmentQuestion, 0)
  const initialRescheduledQuestion = { id: randomUUID(), text: 'Can you confirm the new entrance?', appointment: move.id }
  await post(messages, patient, initialRescheduledQuestion, 201)
  const outsideWindow = (await call(messages, reviewer)).json.pendingAppointments.find(row => row.id === move.id)
  assert.equal(outsideWindow.replyDueSoon, false)
  const timingDb = openDatabase(file, 'demo')
  try {
    const withinWindow = new Date(Date.now() - 90 * 60_000).toISOString()
    timingDb.prepare('UPDATE referral_messages SET created=? WHERE id=?').run(withinWindow, initialRescheduledQuestion.id)
  } finally {
    timingDb.close()
  }
  const secondQuestion = { id: randomUUID(), text: 'Where is the rescheduled appointment?', appointment: move.id }
  await post(messages, patient, secondQuestion, 201)
  const staffThread = (await call(messages, reviewer)).json
  assert.equal(staffThread.pendingAppointment.id, move.id)
  assert.deepEqual(staffThread.pendingAppointments.map(({ id, status }) => [id, status]),
    [[move.id, 'cancelled'], [appointment.id, 'rescheduled']])
  assert.equal((await call(appointmentQueue, reviewer)).json.rows[0].pendingBookings, 2)
  const overdueAppointments = '/api/referrals?attention=appointment-overdue'
  const dueSoonAppointments = '/api/referrals?attention=appointment-due-soon&sort=oldest'
  assert.equal((await operations(reviewer)).overdueAppointmentQuestions, 1)
  assert.equal((await operations(reviewer)).appointmentQuestionsDueSoon, 0)
  assert.deepEqual((await call(dueSoonAppointments, reviewer)).json.rows, [])
  assert.equal((await operations(other)).overdueAppointmentQuestions, 0)
  await call(overdueAppointments, { ...patient, expected: 403 })
  await call(overdueAppointments, { ...auditor, expected: 403 })
  assert.deepEqual((await call(overdueAppointments, other)).json.rows, [])
  assert.deepEqual((await call(overdueAppointments + '&service=neurology', reviewer)).json.rows, [])
  const overdueBooking = (await call(overdueAppointments + '&service=cardiology&sort=oldest', reviewer)).json.rows[0]
  assert.equal(overdueBooking.id, first)
  assert.equal(overdueBooking.waitingSince, earlierQuestion)
  assert.equal(overdueBooking.replyDueAt, new Date(Date.parse(earlierQuestion) + 2 * 3600_000).toISOString())
  assert.equal(overdueBooking.replyOverdue, true)
  const appointmentSnapshot = await operations(reviewer)
  assert.deepEqual(appointmentSnapshot.appointmentQuestionsByService,
    [{ service: 'cardiology', pending: 1, overdue: 1, pendingBookings: 2, overdueBookings: 1, earliestReplyDueAt: overdueBooking.replyDueAt, dueSoon: 0, dueSoonBookings: 0, earliestDueSoonAt: null }])
  assert.equal(appointmentSnapshot.pendingAppointmentBookings, 2)
  assert.deepEqual(appointmentSnapshot.assignedAppointmentQuestionsByService, [])
  assert.deepEqual(appointmentSnapshot.unassignedAppointmentQuestionsByService, appointmentSnapshot.appointmentQuestionsByService)
  assert.deepEqual((await call(overdueAppointments + '&ownership=unassigned', reviewer)).json.rows.map(row => row.id), [first])


  assert.equal(appointmentSnapshot.overdueAppointmentBookings, 1)
  assert.equal(appointmentSnapshot.responseHours, 2)
  assert.equal(appointmentSnapshot.dueSoonHours, 1)
  assert.equal((await call(dueSoonAppointments, reviewer)).json.dueSoonHours, 1)
  assert.ok(Date.parse(appointmentSnapshot.appointmentQuestionsAsOf) >= Date.parse(overdueBooking.replyDueAt))
  assert.deepEqual((await operations(other)).appointmentQuestionsByService, [])

  const bookingDeadlines = new Map(staffThread.pendingAppointments.map(booking => [booking.id, booking]))
  assert.equal(bookingDeadlines.get(appointment.id).waitingSince, overdueBooking.waitingSince)
  assert.equal(bookingDeadlines.get(appointment.id).replyDueAt, overdueBooking.replyDueAt)
  assert.equal(bookingDeadlines.get(appointment.id).replyOverdue, true)
  assert.equal(bookingDeadlines.get(appointment.id).replyDueSoon, false)
  assert.deepEqual(bookingDeadlines.get(appointment.id).question, {
    id: question.id, text: question.text, created: earlierQuestion
  })
  assert.equal(bookingDeadlines.get(move.id).question.id, secondQuestion.id)
  assert.equal(bookingDeadlines.get(move.id).question.text, secondQuestion.text)

  assert.equal(bookingDeadlines.get(move.id).replyOverdue, false)
  assert.equal(bookingDeadlines.get(move.id).replyDueSoon, true)
  assert.equal(bookingDeadlines.get(move.id).replyDueAt,
    new Date(Date.parse(bookingDeadlines.get(move.id).waitingSince) + 2 * 3600_000).toISOString())


  const replyStatus = async actor => Object.fromEntries((await call(appointments, actor)).json.rows
    .map(row => [row.id, row.awaitingReply]))
  assert.equal((await replyStatus(patient))[appointment.id], 1)
  assert.equal((await replyStatus(patient))[move.id], 1)
  assert.equal((await replyStatus(patient))[competing.id], 0)
  assert.equal((await replyStatus(reviewer))[appointment.id], undefined)
  const appointmentFilter = async (actor, filter) => (await call(appointments + '?reply=' + filter, actor)).json.rows
  const awaiting = await appointmentFilter(patient, 'waiting')
  assert.deepEqual(new Set(awaiting.map(row => row.id)), new Set([appointment.id, move.id]))
  assert.deepEqual((await call(appointments + '?period=upcoming&reply=waiting', patient)).json.rows, [])
  assert.deepEqual(new Set((await call(appointments + '?period=history&reply=waiting', patient)).json.rows.map(row => row.id)),
    new Set([appointment.id, move.id]))
  assert.deepEqual(await appointmentFilter(patient, 'unread'), [])
  await call(appointments + '?reply=waiting', { ...reviewer, expected: 403 })
  await call(appointments + '?reply=unknown', { ...patient, expected: 400 })


  assert.equal((await call(messages, patient)).json.pendingAppointments, undefined)
  const reply = { id: randomUUID(), text: 'Check in at reception.', inReplyTo: staffThread.rows[0].id,
    appointment: appointment.id, question: question.id }
  await post(messages, patient, reply, 403)
  await post(messages, reviewer, { ...reply, appointment: undefined }, 400)
  assert.equal((await post(messages, reviewer, { ...reply, question: secondQuestion.id }, 409)).json.error, 'message_thread_changed')
  const firstReplyResult = { id: reply.id, pendingBookingCount: 1 }
  assert.deepEqual((await post(messages, reviewer, reply, 201)).json, firstReplyResult)
  assert.deepEqual((await post(messages, reviewer, reply, 201)).json, firstReplyResult)
  assert.equal((await post(messages, reviewer, { ...reply, question: undefined }, 409)).json.error, 'message_conflict')
  const bookingThread = (await call(messages + selected, patient)).json
  assert.deepEqual(bookingThread.rows.map(row => row.id), [reply.id, question.id])
  assert.deepEqual(bookingThread.rows[0].question, { id: question.id, text: question.text, created: earlierQuestion })
  assert.equal(bookingThread.rows[1].question, undefined)
  const notificationThread = (await call(messages + selected + '&message=' + reply.id, patient)).json
  assert.deepEqual(notificationThread.rows.find(row => row.id === reply.id).question, bookingThread.rows[0].question)

  assert.equal(bookingThread.latestSender, 'careTeam')
  assert.equal((await call(messages + selected + '&page=2', patient)).json.latestSender, 'careTeam')
  const anotherBooking = (await call(messages + '?appointment=' + move.id, patient)).json
  assert.deepEqual(anotherBooking.rows.map(row => row.id), [secondQuestion.id, initialRescheduledQuestion.id])
  assert.equal(anotherBooking.latestSender, 'patient')
  assert.equal((await operations(reviewer)).appointmentQuestions, 1)
  const stillPending = (await call(appointmentQueue, reviewer)).json.rows[0]
  assert.equal(stillPending.pendingBookings, 1)
  assert.equal(stillPending.replyOverdue, false)
  assert.equal((await operations(reviewer)).appointmentQuestionsDueSoon, 1)
  assert.equal((await operations(other)).appointmentQuestionsDueSoon, 0)
  assert.deepEqual((await call(dueSoonAppointments + '&ownership=unassigned&service=cardiology', reviewer)).json.rows,
    [{ ...stillPending, dueSoonBookings: 1 }])
  assert.deepEqual((await call(dueSoonAppointments + '&service=neurology', reviewer)).json.rows, [])
  assert.deepEqual((await call(dueSoonAppointments, other)).json.rows, [])
  await call(dueSoonAppointments, { ...patient, expected: 403 })
  await call(dueSoonAppointments, { ...auditor, expected: 403 })
  assert.deepEqual((await operations(reviewer)).appointmentQuestionsByService,
    [{ service: 'cardiology', pending: 1, overdue: 0, pendingBookings: 1, overdueBookings: 0, earliestReplyDueAt: stillPending.replyDueAt, dueSoon: 1, dueSoonBookings: 1, earliestDueSoonAt: stillPending.replyDueAt }])

  assert.equal((await operations(reviewer)).overdueAppointmentQuestions, 0)
  assert.deepEqual((await call(overdueAppointments, reviewer)).json.rows, [])

  assert.equal((await replyStatus(patient))[appointment.id], 0)
  assert.equal((await replyStatus(patient))[move.id], 1)
  assert.deepEqual((await appointmentFilter(patient, 'waiting')).map(row => row.id), [move.id])
  assert.deepEqual((await appointmentFilter(patient, 'unread')).map(row => row.id), [appointment.id])


  assert.equal(stillPending.lastPatientMessage, anotherBooking.rows[0].created)
  assert.equal(stillPending.waitingSince, anotherBooking.rows[1].created)
  assert.equal((await call(generalQueue, reviewer)).json.rows.some(row => row.id === first), false)
  await post('/api/referrals/' + first + '/ownership', reviewer, { action: 'claim', version: stillPending.ownershipVersion })
  const assigned = await operations(reviewer)
  assert.deepEqual(assigned.assignedAppointmentQuestionsByService,
    [{ service: 'cardiology', pending: 1, overdue: 0, pendingBookings: 1, overdueBookings: 0, earliestReplyDueAt: stillPending.replyDueAt, dueSoon: 1, dueSoonBookings: 1, earliestDueSoonAt: stillPending.replyDueAt }])
  assert.deepEqual(assigned.appointmentQuestionsByService, assigned.assignedAppointmentQuestionsByService)
  assert.deepEqual(assigned.unassignedAppointmentQuestionsByService, [])
  assert.deepEqual((await call(appointmentQueue + '&ownership=unassigned', coordinator)).json.rows, [])
  const ownershipDb = openDatabase(file, 'demo')
  try {
    ownershipDb.prepare('UPDATE users SET active=0 WHERE id=?').run('meridian-reviewer')
    const inactiveOwner = await operations(coordinator)
    assert.deepEqual(inactiveOwner.unassignedAppointmentQuestionsByService, assigned.assignedAppointmentQuestionsByService)
    assert.deepEqual((await call(appointmentQueue + '&ownership=unassigned', coordinator)).json.rows.map(row => row.id), [first])
  } finally {
    ownershipDb.prepare('UPDATE users SET active=1 WHERE id=?').run('meridian-reviewer')
    ownershipDb.close()
  }

  assert.deepEqual((await call(appointmentQueue + '&ownership=mine&service=cardiology', reviewer)).json.rows.map(row => row.id), [first])
  assert.deepEqual((await operations(coordinator)).assignedAppointmentQuestionsByService, [])
  assert.deepEqual((await operations(other)).assignedAppointmentQuestionsByService, [])

  const generalAnswer = { id: randomUUID(), text: 'General guidance for your referral.' }
  await post(messages, reviewer, generalAnswer, 201)
  assert.equal((await call(appointmentQueue, reviewer)).json.rows[0].pendingBookings, 1)
  assert.equal((await replyStatus(patient))[move.id], 1)

  const remaining = (await call(messages, reviewer)).json.pendingAppointments
  assert.deepEqual(remaining.map(row => row.id), [move.id])
  assert.equal(remaining[0].replyDueAt, bookingDeadlines.get(move.id).replyDueAt)
  const finalReply = { id: randomUUID(), text: 'Check in at the new desk.', appointment: move.id,
    inReplyTo: generalAnswer.id, question: remaining[0].question.id }
  assert.deepEqual((await post(messages, reviewer, finalReply, 201)).json, { id: finalReply.id, pendingBookingCount: 0 })
  assert.deepEqual((await post(messages, reviewer, reply, 201)).json, { id: reply.id, pendingBookingCount: 0 })
  assert.equal((await operations(reviewer)).appointmentQuestions, 0)
  assert.deepEqual((await operations(reviewer)).appointmentQuestionsByService, [])

  assert.deepEqual((await call(appointmentQueue, reviewer)).json.rows, [])
  const answeredBooking = (await call(appointments, patient)).json.rows.find(row => row.id === move.id)
  assert.equal(answeredBooking.awaitingReply, 0)
  assert.deepEqual(await appointmentFilter(patient, 'waiting'), [])
  assert.equal((await appointmentFilter(patient, 'unread')).length, 2)


  await post('/api/inbox', patient, { action: 'read', id: 'audit:' + answeredBooking.unreadThrough })
  await post(messages, patient, { id: randomUUID(), text: 'General referral question' }, 201)
  assert.deepEqual((await call(appointmentQueue, reviewer)).json.rows, [])
  assert.equal((await call(generalQueue, reviewer)).json.rows.find(row => row.id === first).appointmentQuestion, 0)
  assert.equal((await call(messages, reviewer)).json.pendingAppointment, undefined)
  assert.equal((await call(messages + selected, patient)).json.latestSender, 'careTeam')

  const bookingSummary = async id => (await call(appointments, patient)).json.rows.find(row => row.id === id)
  const unreadBooking = await bookingSummary(appointment.id)
  assert.equal(unreadBooking.unreadReplies, 1)
  assert.equal((await bookingSummary(move.id)).unreadReplies, undefined)
  await post(messages, reviewer, { id: randomUUID(), text: 'A later answer for the original booking', appointment: appointment.id }, 201)
  await post(messages, reviewer, { id: randomUUID(), text: 'An answer for the rescheduled booking', appointment: move.id }, 201)
  const markBookingRead = { action: 'read_replies', referral: first, appointment: appointment.id, through: unreadBooking.unreadThrough }
  await post('/api/inbox', other, markBookingRead, 403)
  await post('/api/inbox', { cookie: await login('patient', 'harbor') }, markBookingRead, 404)
  await post('/api/inbox', patient, { ...markBookingRead, appointment: competing.id }, 404)
  await post('/api/inbox', patient, markBookingRead)
  assert.equal((await bookingSummary(appointment.id)).unreadReplies, 1)
  assert.equal((await bookingSummary(move.id)).unreadReplies, 1)
  const conversations = (await call('/api/conversations?status=unread', patient)).json.rows
  assert.equal(conversations.find(row => row.id === first).unreadReplies, 3)
  const rescheduled = await bookingSummary(move.id)
  const inboxEntries = (await call('/api/inbox?filter=unread', patient)).json.rows
  const rescheduledNotice = inboxEntries.find(row => row.id === 'audit:' + rescheduled.unreadThrough)
  assert.equal(rescheduledNotice.bookingReply.appointment, move.id)
  assert.equal(rescheduledNotice.bookingReply.starts, (await bookingSummary(move.id)).starts)
  assert.equal(Object.hasOwn(rescheduledNotice, 'text'), false)
  const target = '/api/referrals/' + first + '/messages?appointment=' + move.id + '&message=' + rescheduledNotice.bookingReply.message
  const opened = (await call(target, patient)).json
  assert.equal(opened.page, 1)
  assert.equal(opened.rows[0].id, rescheduledNotice.bookingReply.message)
  await call(target, { ...other, expected: 404 })
  await call(messages + selected + '&message=' + rescheduledNotice.bookingReply.message, { ...patient, expected: 404 })
  await post('/api/inbox', patient, { action: 'read', id: rescheduledNotice.id })
  assert.equal((await bookingSummary(move.id)).unreadReplies, undefined)
  assert.equal((await bookingSummary(appointment.id)).unreadReplies, 1)
  const olderQuestion = { id: randomUUID(), text: 'Original booking follow-up', appointment: appointment.id }
  await post(messages, patient, olderQuestion, 201)
  for (let index = 0; index < 20; index++) {
    await post(messages, reviewer, { id: randomUUID(), text: 'Later booking message ' + index, appointment: move.id }, 201)
  }
  const staffPreview = (await call(messages, reviewer)).json
  assert.ok(staffPreview.rows.every(row => row.id !== olderQuestion.id))
  assert.deepEqual(staffPreview.pendingAppointments.map(booking => [booking.id, booking.question.id, booking.question.text]),
    [[appointment.id, olderQuestion.id, olderQuestion.text]])
  assert.equal((await call(messages, patient)).json.pendingAppointments, undefined)

  const olderReply = (await call(target, patient)).json
  assert.equal(olderReply.page, 2)
  assert.equal(olderReply.rows[0].id, rescheduledNotice.bookingReply.message)

  const appointmentInbox = '/api/inbox?filter=appointment'
  await call(appointmentInbox, { ...reviewer, expected: 403 })
  const harborPatient = { cookie: await login('patient', 'harbor') }
  assert.deepEqual((await call(appointmentInbox, harborPatient)).json.rows, [])
  assert.deepEqual(await appointmentFilter(harborPatient, 'unread'), [])

  const newest = (await call(appointmentInbox, patient)).json
  const older = (await call(appointmentInbox + '&page=2', patient)).json
  const rows = [...newest.rows, ...older.rows]
  assert.equal(newest.hasNext, true)
  assert.equal(older.hasNext, false)
  assert.equal(newest.rows.length, 12)
  assert.equal(rows.length, 24)
  assert.equal(new Set(rows.map(row => row.id)).size, 24)
  assert.ok(rows.every(row => row.bookingReply && row.kind === 'referral_message_sent'))
  assert.equal(rows.find(row => row.id === rescheduledNotice.id).hasRead, 1)
  assert.ok(rows.some(row => row.hasRead === 0))
  assert.equal(newest.unreadAppointmentReplies, 21)
  assert.equal(older.unreadAppointmentReplies, 21)
  assert.ok(newest.unread > newest.unreadAppointmentReplies)
  const unreadAppointmentInbox = '/api/inbox?filter=appointment-unread'
  assert.deepEqual((await call(unreadAppointmentInbox, harborPatient)).json.rows, [])
  const unreadPage = (await call(unreadAppointmentInbox, patient)).json
  const unreadOlder = (await call(unreadAppointmentInbox + '&page=2', patient)).json
  const unreadRows = [...unreadPage.rows, ...unreadOlder.rows]
  assert.equal(unreadPage.hasNext, true)
  assert.equal(unreadOlder.hasNext, false)
  assert.deepEqual(unreadRows.map(row => row.id), rows.filter(row => !row.hasRead).map(row => row.id))

  const readAllReplies = { action: 'read_appointment_replies', through: newest.appointmentRepliesThrough }
  await post('/api/inbox', reviewer, readAllReplies, 403)
  await post('/api/inbox', patient, { ...readAllReplies, through: 0 }, 400)
  await post(messages, reviewer, { id: randomUUID(), text: 'New appointment reply', appointment: move.id }, 201)
  await post(messages, reviewer, { id: randomUUID(), text: 'General referral reply' }, 201)
  await post('/api/inbox', harborPatient, readAllReplies)
  assert.equal((await call(appointmentInbox, patient)).json.unreadAppointmentReplies, 22)
  await post('/api/inbox', patient, readAllReplies)
  await post('/api/inbox', patient, readAllReplies)
  const afterBulkRead = (await call(appointmentInbox, patient)).json
  assert.equal(afterBulkRead.unreadAppointmentReplies, 1)
  const remainingNotices = (await call(unreadAppointmentInbox, patient)).json.rows
  assert.equal(remainingNotices.length, 1)
  assert.equal(remainingNotices[0].id, 'audit:' + afterBulkRead.appointmentRepliesThrough)
  assert.equal(remainingNotices[0].bookingReply.appointment, move.id)

  assert.equal(afterBulkRead.unread, newest.unread - newest.unreadAppointmentReplies + 2)
  assert.ok(afterBulkRead.appointmentRepliesThrough > newest.appointmentRepliesThrough)
  assert.equal((await bookingSummary(move.id)).unreadReplies, 1)
  assert.equal((await bookingSummary(appointment.id)).unreadReplies, undefined)
})

test('referral threads persist messages and restrict access to the patient and facility care team', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'careops-patient-conversations-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const database = join(directory, 'demo.sqlite')
  const { call, login } = await demoClient(t, database)
  const patient = { cookie: await login('patient') }
  const clinician = { cookie: await login('reviewer') }
  const coordinator = { cookie: await login('coordinator') }
  const auditor = { cookie: await login('auditor') }
  const outside = { cookie: await login('reviewer', 'harbor') }
  const referral = randomUUID()
  const path = '/api/referrals/' + referral + '/messages'
  const conversations = async actor => (await call('/api/overview', actor)).json.recentConversations
  const overviewRows = async actor => (await conversations(actor)).map(({ id, service, sender }) => ({ id, service, sender }))
  assert.deepEqual(await conversations(patient), [])
  assert.equal(await conversations(clinician), undefined)
  const list = '/api/conversations'
  const listConversations = async (actor, query = '') => (await call(list + query, actor)).json
  assert.deepEqual(await listConversations(patient), { rows: [], page: 1, status: '', hasNext: false })
  await call(list, { expected: 401 })
  await call(list, { ...clinician, expected: 403 })
  await call(list + '?status=other', { ...patient, expected: 400 })
  await call(list + '?page=1.5', { ...patient, expected: 400 })
  await call('/api/referrals', { ...patient, data: { id: referral, service: 'general', reason: 'Synthetic follow-up' }, expected: 201 })
  await call(path, { ...outside, expected: 404 })
  await call(path, { ...auditor, expected: 403 })
  const question = { id: randomUUID(), text: 'Can my care team confirm the location?' }
  const answer = { id: randomUUID(), text: 'Please use the outpatient entrance.' }
  const inbox = '/api/referrals?attention=reply&sort=oldest&q=' + referral
  assert.deepEqual((await call(inbox, coordinator)).json.rows, [])
  await call(inbox, { ...patient, expected: 403 })
  await call(inbox, { ...auditor, expected: 403 })
  await call('/api/referrals?attention=other', { ...coordinator, expected: 400 })
  await call(path, { ...patient, data: { id: randomUUID(), text: '   ' }, expected: 400 })
  await call(path, { ...patient, data: question, expected: 201 })
  await call(path, { ...patient, data: question, expected: 201 })
  assert.deepEqual(await overviewRows(patient), [{ id: referral, service: 'general', sender: 'patient' }])
  assert.ok(!(await conversations(patient))[0].text)
  const outsidePatient = { cookie: await login('patient', 'harbor') }
  assert.deepEqual(await conversations(outsidePatient), [])
  await call(path, { ...coordinator, data: question, expected: 409 })
  await call(path, { ...outside, data: answer, expected: 404 })
  const pending = (await call(inbox + '&ownership=unassigned', coordinator)).json.rows
  assert.deepEqual(pending.map(row => row.id), [referral])
  assert.equal(pending[0].owner, null)
  assert.ok(Number.isFinite(Date.parse(pending[0].lastPatientMessage)))
  assert.ok(!JSON.stringify(pending).includes(question.text))
  assert.deepEqual((await call(inbox, outside)).json.rows, [])
  assert.equal((await call('/api/operations', outside)).json.waitingForReply, 0)
  assert.equal((await call('/api/operations', coordinator)).json.waitingForReply, 1)
  const detail = (await call('/api/referrals/' + referral, coordinator)).json
  const assignee = detail.eligibleStaff.find(user => user.role === 'coordinator').id
  await call('/api/referrals/' + referral + '/ownership', { ...coordinator, data: { assignee, escalated: false, version: 0 } })
  assert.deepEqual((await call(inbox + '&ownership=unassigned', coordinator)).json.rows, [])
  assert.deepEqual((await call(inbox + '&ownership=mine', coordinator)).json.rows.map(row => row.id), [referral])
  assert.equal((await call(path, { ...clinician, data: { ...answer, inReplyTo: randomUUID() }, expected: 409 })).json.error,
    'message_thread_changed')
  await call(path, { ...clinician, data: { ...answer, inReplyTo: question.id }, expected: 201 })
  assert.deepEqual((await call(inbox, coordinator)).json.rows, [])
  assert.equal((await call('/api/operations', coordinator)).json.waitingForReply, 0)
  const thread = (await call(path, patient)).json
  assert.equal(thread.latestSender, 'careTeam')
  assert.deepEqual(await overviewRows(patient), [{ id: referral, service: 'general', sender: 'careTeam' }])
  assert.deepEqual((await listConversations(patient, '?status=waiting')).rows, [])
  const replied = await listConversations(patient, '?status=replied')
  assert.deepEqual(replied.rows.map(row => row.id), [referral])
  assert.deepEqual(Object.keys(replied.rows[0]).sort(), ['created', 'id', 'sender', 'service', 'unreadReplies', 'unreadThrough'])
  assert.equal(replied.rows[0].unreadReplies, 1)
  assert.deepEqual(thread.rows.map(({ text, sender }) => [text, sender]), [[answer.text, 'careTeam'], [question.text, 'patient']])
  assert.deepEqual((await call(path, coordinator)).json.rows, thread.rows)
  const events = (await call('/api/audit', auditor)).json.rows.filter(event => event.referral === referral)
  assert.equal(events.filter(event => event.action === 'referral_message_sent').length, 2)
  assert.equal(events.filter(event => event.action === 'referral_messages_viewed').length, 2)
  assert.ok(!JSON.stringify(events).includes(answer.text))
  await call(path, { ...patient, data: { id: randomUUID(), text: 'Does the entrance have a ramp?' }, expected: 201 })
  await call(path, { ...clinician, data: { ...answer, inReplyTo: question.id }, expected: 201 })
  assert.deepEqual((await call(inbox, coordinator)).json.rows.map(row => row.id), [referral])
  assert.equal((await call(path + '?page=2', patient)).json.latestSender, 'patient')

  const byRecency = []
  const db = openDatabase(database, 'demo')
  try {
    const timestamp = new Date(Date.now() + 1000).toISOString()
    const addReferral = db.prepare(`INSERT INTO referrals(id,facility,patient,service,reason,status,updated,created)
      VALUES(?,'meridian',?,'general','Synthetic referral','submitted',?,?)`)
    const addMessage = db.prepare('INSERT INTO referral_messages VALUES(?,?,?,?,?)')
    for (let index = 0; index < 13; index++) {
      const id = randomUUID()
      addReferral.run(id, 'meridian-patient', timestamp, timestamp)
      addMessage.run(randomUUID(), id, 'meridian-patient', 'Synthetic message', timestamp)
      byRecency.unshift(id)
    }
    db.prepare(`INSERT INTO users(id,issuer,subject,facility,name,role)
      VALUES('other-patient','synthetic','other-patient','meridian','Other Patient','patient')`).run()
    const other = randomUUID()
    addReferral.run(other, 'other-patient', timestamp, timestamp)
    addMessage.run(randomUUID(), other, 'other-patient', 'Synthetic private message', timestamp)
  } finally { db.close() }
  assert.deepEqual((await conversations(patient)).map(row => row.id), byRecency.slice(0, 3))
  const firstPage = await listConversations(patient)
  const secondPage = await listConversations(patient, '?status=waiting&page=2')
  assert.equal(firstPage.hasNext, true)
  assert.equal(secondPage.hasNext, false)
  assert.deepEqual(firstPage.rows.map(row => row.id), byRecency.slice(0, 12))
  assert.deepEqual(secondPage.rows.map(row => row.id), [...byRecency.slice(12), referral])
  assert.deepEqual((await listConversations(outsidePatient)).rows, [])
  assert.deepEqual((await listConversations(patient, '?status=replied')).rows, [])

  const unread = (await listConversations(patient, '?status=unread')).rows[0]
  assert.equal(unread.sender, 'patient')
  assert.equal(unread.unreadReplies, 1)
  const markReplies = { action: 'read_replies', referral, through: unread.unreadThrough }
  await call('/api/inbox', { ...outsidePatient, data: markReplies, expected: 404 })
  await call('/api/inbox', { ...clinician, data: markReplies, expected: 403 })
  await call(path, { ...clinician, data: { id: randomUUID(), text: 'Yes, the entrance has a ramp.' }, expected: 201 })
  await call('/api/inbox', { ...patient, data: markReplies })
  await call('/api/inbox', { ...patient, data: markReplies })
  const remaining = (await listConversations(patient, '?status=unread')).rows
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].unreadReplies, 1)
  assert.ok(remaining[0].unreadThrough > unread.unreadThrough)
  const notifications = (await call('/api/inbox?filter=unread', patient)).json.rows
  const messageEvents = notifications.filter(row => row.referral === referral && row.kind === 'referral_message_sent')
  assert.equal(messageEvents.length, 1)
  assert.equal(messageEvents[0].id, 'audit:' + remaining[0].unreadThrough)
  await call('/api/inbox', { ...patient, data: { action: 'read', id: messageEvents[0].id } })
  assert.deepEqual((await listConversations(patient, '?status=unread')).rows, [])

})

test('reply performance counts first staff replies by UTC reply date and applies the configured target', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-reply-performance-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'demo.sqlite')
  const { call, login } = await demoClient(t, file, { PATIENT_REPLY_TARGET_HOURS: '2' })
  const [patient, reviewer, auditor, outside, outsidePatient] = await Promise.all([
    login('patient'), login('reviewer'), login('auditor'), login('reviewer', 'harbor'), login('patient', 'harbor')
  ].map(async cookie => ({ cookie: await cookie })))
  const endpoint = '/api/referrals/reply-performance'
  const noReplies = { answered: 0, withinTarget: 0, medianSeconds: null }
  const empty = { ...noReplies, responseHours: 2, periodDays: 30, previous: noReplies, byService: [] }
  function reportTotals(report) {
    const { fromUtc, throughUtc, previous, trend, ...metrics } = report
    const { fromUtc: previousStart, throughUtc: previousEnd, ...previousTotals } = previous
    const offset = report.periodDays * 86_400_000
    assert.equal(Date.parse(fromUtc) - Date.parse(previousStart), offset)
    assert.equal(Date.parse(throughUtc) - Date.parse(previousEnd), offset)
    assert.equal(fromUtc.slice(10), 'T00:00:00.000Z')
    assert.ok(fromUtc <= throughUtc)
    const step = report.periodDays === 7 ? 1 : 7
    const dateAt = day => new Date(Date.parse(fromUtc) + day * 86_400_000).toISOString().slice(0, 10)
    assert.equal(trend.length, Math.ceil(report.periodDays / step))
    for (const [index, bucket] of trend.entries()) {
      assert.equal(bucket.from, dateAt(index * step))
      assert.equal(bucket.through, dateAt(Math.min(report.periodDays, (index + 1) * step) - 1))
    }
    assert.equal(trend.reduce((sum, bucket) => sum + bucket.withinTarget, 0), report.withinTarget)
    assert.equal(trend.reduce((sum, bucket) => sum + bucket.missedTarget, 0), report.answered - report.withinTarget)
    return { ...metrics, previous: previousTotals }
  }
  const emptyReport = (await call(endpoint, reviewer)).json
  assert.deepEqual(reportTotals(emptyReport), empty)
  const emptyCsv = replyPerformanceCsv(emptyReport).trimEnd().split('\r\n')
  assert.equal(emptyCsv.length, 3)
  assert.equal(emptyCsv[1].endsWith(',2,0,,0,0,'), true)
  await call(endpoint, { ...patient, expected: 403 })
  await call(endpoint, { ...auditor, expected: 403 })
  for (const days of ['', '0', '31', '07']) {
    await call(endpoint + '?days=' + days, { ...reviewer, expected: 400 })
  }

  const make = async (actor, service = 'cardiology') => {
    const id = randomUUID()
    await call('/api/referrals', { ...actor, data: { id, service, reason: 'Synthetic referral' }, expected: 201 })
    return id
  }
  const id = await make(patient)
  const proactive = await make(patient, 'neurology')
  const harbor = await make(outsidePatient)
  const now = Date.now()
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  start.setUTCDate(start.getUTCDate() - 29)
  const hour = 3_600_000
  const db = openDatabase(file, 'demo')
  const message = (referral, author, when) => db.prepare('INSERT INTO referral_messages VALUES(?,?,?,?,?)')
    .run(randomUUID(), referral, author, 'Synthetic message', new Date(when).toISOString())
  try {
    const patientId = 'meridian-patient'
    const staffId = 'meridian-reviewer'
    message(id, patientId, +start - 27 * hour)
    message(id, staffId, +start - 26 * hour)
    message(id, patientId, +start - 2 * hour)
    message(id, staffId, +start)
    message(id, staffId, +start + hour)
    message(id, patientId, now - 10 * hour)
    message(id, patientId, now - 10 * hour)
    message(id, staffId, now - 10 * hour)
    message(id, patientId, now - 8 * hour)
    message(id, patientId, now - 6 * hour)
    message(id, staffId, now - 5 * hour)
    message(id, patientId, now - 4 * hour)
    message(proactive, patientId, now - (8 * 24 + 4) * hour)
    message(proactive, staffId, now - 8 * 24 * hour)
    message(proactive, staffId, now - 4 * hour)
    message(proactive, patientId, now - 3 * hour)
    message(proactive, staffId, now - 2 * hour)
    message(harbor, 'harbor-patient', now - 4 * hour)
    message(harbor, 'harbor-reviewer', now - 3 * hour)
  } finally { db.close() }

  const neurology = { service: 'neurology', answered: 1, withinTarget: 1, medianSeconds: 3600 }
  const baseline = {
    answered: 5, withinTarget: 3, medianSeconds: 7200, responseHours: 2, periodDays: 30,
    previous: { answered: 1, withinTarget: 1, medianSeconds: 3600 },
    byService: [{ service: 'neurology', answered: 2, withinTarget: 1, medianSeconds: 9000 },
      { service: 'cardiology', answered: 3, withinTarget: 2, medianSeconds: 7200 }]
  }
  const report = (await call(endpoint, reviewer)).json
  assert.deepEqual(reportTotals(report), baseline)
  assert.deepEqual(reportTotals((await call(endpoint + '?days=30', reviewer)).json), baseline)
  assert.deepEqual(replyPerformanceCsv(report).trimEnd().split('\r\n'), [
    'period,scope,service,window_days,from_utc,through_utc,target_hours,replies_measured,median_reply_seconds,within_target,missed_target,within_target_percent',
    `current,facility,,30,${report.fromUtc},${report.throughUtc},2,5,7200,3,2,60.0`,
    `previous,facility,,30,${report.previous.fromUtc},${report.previous.throughUtc},2,1,3600,1,0,100.0`,
    `current,service,neurology,30,${report.fromUtc},${report.throughUtc},2,2,9000,1,1,50.0`,
    `current,service,cardiology,30,${report.fromUtc},${report.throughUtc},2,3,7200,2,1,66.7`
  ])
  const week = (await call(endpoint + '?days=7', reviewer)).json
  assert.deepEqual(reportTotals(week), {
    answered: 3, withinTarget: 2, medianSeconds: 3600, responseHours: 2, periodDays: 7,
    previous: { answered: 1, withinTarget: 0, medianSeconds: 14400 },
    byService: [{ service: 'cardiology', answered: 2, withinTarget: 1, medianSeconds: 5400 }, neurology]
  })
  const dayOf = hours => new Date(now - hours * hour).toISOString().slice(0, 10)
  assert.deepEqual(week.trend.map(({ from, withinTarget, missedTarget }) => [withinTarget, missedTarget]),
    week.trend.map(({ from }) => [Number(from === dayOf(10)) + Number(from === dayOf(2)), Number(from === dayOf(5))]))

  await call(endpoint + '?service=unknown', { ...reviewer, expected: 400 })
  const focused = (await call(endpoint + '?days=7&service=neurology', reviewer)).json
  assert.deepEqual(reportTotals(focused), {
    ...neurology, responseHours: 2, periodDays: 7,
    previous: { answered: 1, withinTarget: 0, medianSeconds: 14400 }, byService: [neurology]
  })
  assert.deepEqual(replyPerformanceCsv(focused).trimEnd().split('\r\n').slice(1), [
    `current,service,neurology,7,${focused.fromUtc},${focused.throughUtc},2,1,3600,1,0,100.0`,
    `previous,service,neurology,7,${focused.previous.fromUtc},${focused.previous.throughUtc},2,1,14400,0,1,0.0`
  ])
  const none = (await call(endpoint + '?days=7&service=orthopedics', reviewer)).json
  assert.deepEqual(reportTotals(none), {
    ...noReplies, service: 'orthopedics', responseHours: 2, periodDays: 7, previous: noReplies, byService: []
  })
  assert.deepEqual(reportTotals((await call(endpoint + '?days=90', reviewer)).json), {
    answered: 6, withinTarget: 4, medianSeconds: 5400, responseHours: 2, periodDays: 90,
    previous: noReplies,
    byService: [{ service: 'neurology', answered: 2, withinTarget: 1, medianSeconds: 9000 },
      { service: 'cardiology', answered: 4, withinTarget: 3, medianSeconds: 5400 }]
  })
  assert.deepEqual(reportTotals((await call(endpoint, outside)).json), {
    answered: 1, withinTarget: 1, medianSeconds: 3600, responseHours: 2, periodDays: 30,
    previous: noReplies,
    byService: [{ ...neurology, service: 'cardiology' }]
  })
  const missedEndpoint = '/api/referrals/missed-replies'
  const missed = (await call(missedEndpoint + '?through=' + report.throughUtc, reviewer)).json
  assert.equal(missed.throughUtc, report.throughUtc)
  assert.equal(missed.hasNext, false)
  assert.equal(missed.rows.length, report.answered - report.withinTarget)
  assert.deepEqual(missed.rows, [
    { referral: proactive, service: 'neurology', patientMessageAt: new Date(now - (8 * 24 + 4) * hour).toISOString(),
      repliedAt: new Date(now - 8 * 24 * hour).toISOString(), seconds: 14400 },
    { referral: id, service: 'cardiology', patientMessageAt: new Date(now - 8 * hour).toISOString(),
      repliedAt: new Date(now - 5 * hour).toISOString(), seconds: 10800 }
  ])
  assert.deepEqual((await call(missedEndpoint + '?days=7&service=cardiology', reviewer)).json.rows, [missed.rows[1]])
  assert.deepEqual((await call(missedEndpoint + '?days=7&service=neurology', reviewer)).json.rows, [])
  assert.deepEqual((await call(missedEndpoint, outside)).json.rows, [])
  await call(missedEndpoint, { ...patient, expected: 403 })
  await call(missedEndpoint, { ...auditor, expected: 403 })
  for (const search of ['page=0', 'page=1.5', 'through=2020-01-01', 'through=2999-01-01T00:00:00.000Z']) {
    await call(missedEndpoint + '?' + search, { ...reviewer, expected: 400 })
  }

  const additional = await make(patient, 'orthopedics')
  const history = openDatabase(file, 'demo')
  try {
    const insert = history.prepare('INSERT INTO referral_messages VALUES(?,?,?,?,?)')
    for (let index = 0; index < 13; index++) {
      const end = now - (112 - index * 8) * hour
      insert.run(randomUUID(), additional, 'meridian-patient', 'Synthetic message', new Date(end - 3 * hour).toISOString())
      insert.run(randomUUID(), additional, 'meridian-reviewer', 'Synthetic reply', new Date(end).toISOString())
    }
  } finally { history.close() }
  const filtered = missedEndpoint + '?service=orthopedics&through=' + report.throughUtc
  const first = (await call(filtered, reviewer)).json
  const second = (await call(filtered + '&page=2', reviewer)).json
  assert.equal(first.rows.length, 12)
  assert.equal(first.hasNext, true)
  assert.equal(second.rows.length, 1)
  assert.equal(second.hasNext, false)
  assert.ok(first.rows.at(-1).repliedAt > second.rows[0].repliedAt)

})

test('reply deadlines use the first unanswered message and stay within the facility', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-reply-deadlines-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'demo.sqlite')
  const { call, login } = await demoClient(t, file, { PATIENT_REPLY_TARGET_HOURS: '2' })
  const [patient, reviewer, coordinator, auditor, outside] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor')
  ].map(async cookie => ({ cookie: await cookie })))

  const start = Date.now()
  const timestamp = minutes => new Date(start - minutes * 60_000).toISOString()
  const create = async service => {
    const id = randomUUID()
    await call('/api/referrals', { ...patient, data: { id, service, reason: 'Synthetic intake' }, expected: 201 })
    return id
  }
  const send = async (id, actor, minutes) => {
    const message = { id: randomUUID(), text: 'Synthetic message' }
    await call('/api/referrals/' + id + '/messages', { ...actor, data: message, expected: 201 })
    const db = openDatabase(file, 'demo')
    try { db.prepare('UPDATE referral_messages SET created=? WHERE id=?').run(timestamp(minutes), message.id) }
    finally { db.close() }
  }
  const overdue = await create('cardiology')
  const onTime = await create('neurology')
  await send(overdue, patient, 240)
  await send(overdue, reviewer, 200)
  await send(overdue, patient, 160)
  await send(overdue, patient, 10)
  await send(onTime, patient, 60)
  await call('/api/referrals/' + onTime + '/ownership', { ...reviewer, data: { action: 'claim', version: 0 } })

  const query = '/api/referrals?sort=oldest&attention='
  const pending = (await call(query + 'reply', reviewer)).json
  assert.equal(pending.responseHours, 2)
  assert.deepEqual(pending.rows.map(row => [row.id, row.waitingSince, row.lastPatientMessage, row.replyDueAt, row.replyOverdue]), [
    [overdue, timestamp(160), timestamp(10), timestamp(40), true],
    [onTime, timestamp(60), timestamp(60), timestamp(-60), false]
  ])
  assert.deepEqual((await call(query + 'overdue', reviewer)).json.rows.map(row => row.id), [overdue])
  assert.deepEqual((await call(query + 'overdue&ownership=mine', reviewer)).json.rows, [])
  const counts = async actor => {
    const { waitingForReply, overdueReplies, myOverdueReplies, overdueByService } = (await call('/api/operations', actor)).json
    return { waitingForReply, overdueReplies, myOverdueReplies, overdueByService }
  }
  assert.deepEqual(await counts(reviewer), {
    waitingForReply: 2, overdueReplies: 1, myOverdueReplies: 0, overdueByService: [{ service: 'cardiology', count: 1 }]
  })
  assert.deepEqual(await counts(outside), { waitingForReply: 0, overdueReplies: 0, myOverdueReplies: 0, overdueByService: [] })
  assert.deepEqual((await call(query + 'overdue', outside)).json.rows, [])
  assert.deepEqual((await call(query + 'overdue&service=cardiology', reviewer)).json.rows.map(row => row.id), [overdue])
  assert.deepEqual((await call(query + 'overdue&service=neurology', reviewer)).json.rows, [])
  await call(query + 'overdue', { ...patient, expected: 403 })
  await call(query + 'overdue', { ...auditor, expected: 403 })
  await call('/api/referrals/' + overdue + '/ownership', { ...reviewer, data: { action: 'claim', version: 0 } })
  const myOverdue = query + 'overdue&ownership=mine'
  assert.equal((await counts(reviewer)).myOverdueReplies, 1)
  assert.deepEqual((await call(myOverdue, reviewer)).json.rows.map(row => row.id), [overdue])
  assert.equal((await counts(coordinator)).myOverdueReplies, 0)
  assert.deepEqual((await call(myOverdue, coordinator)).json.rows, [])

  const detail = (await call('/api/referrals/' + overdue, reviewer)).json
  const assignee = detail.eligibleStaff.find(row => row.role === 'coordinator')
  await call('/api/referrals/' + overdue + '/ownership', { ...reviewer,
    data: { assignee: assignee.id, escalated: false, version: detail.ownership.version } })
  assert.equal((await counts(reviewer)).myOverdueReplies, 0)
  assert.deepEqual((await call(myOverdue, reviewer)).json.rows, [])
  assert.equal((await counts(coordinator)).myOverdueReplies, 1)
  assert.deepEqual((await call(myOverdue, coordinator)).json.rows.map(row => row.id), [overdue])
  await send(overdue, reviewer, 10)
  assert.deepEqual(await counts(reviewer), { waitingForReply: 1, overdueReplies: 0, myOverdueReplies: 0, overdueByService: [] })
  assert.equal((await counts(coordinator)).myOverdueReplies, 0)
  assert.deepEqual((await call(myOverdue, coordinator)).json.rows, [])
  await send(overdue, patient, 10)
  assert.deepEqual(await counts(reviewer), { waitingForReply: 2, overdueReplies: 0, myOverdueReplies: 0, overdueByService: [] })
  const restarted = (await call(query + 'reply&q=' + overdue, reviewer)).json.rows[0]
  assert.equal(restarted.waitingSince, timestamp(10))
  assert.equal(restarted.replyDueAt, timestamp(-110))
  await send(onTime, patient, 200)
  assert.deepEqual((await counts(reviewer)).overdueByService, [{ service: 'neurology', count: 1 }])
  assert.deepEqual((await call(query + 'overdue&service=neurology', reviewer)).json.rows.map(row => row.id), [onTime])
  assert.deepEqual((await call(query + 'overdue&service=cardiology', reviewer)).json.rows, [])

  await assert.rejects(buildServer({ APP_MODE: 'demo', PATIENT_REPLY_TARGET_HOURS: '169' }), /PATIENT_REPLY_TARGET_HOURS/)
  for (const invalidWindow of ['0', '1.5', '169']) {
    await assert.rejects(buildServer({ APP_MODE: 'demo', PATIENT_REPLY_DUE_SOON_HOURS: invalidWindow }), /PATIENT_REPLY_DUE_SOON_HOURS/)
  }
})

test('facility service settings scope discovery and prevent only new submissions when paused', async t => {
  const { call, login } = await demoClient(t)
  const patient = { cookie: await login('patient') }
  const staff = { cookie: await login('coordinator') }
  const auditor = { cookie: await login('auditor') }
  const outside = { cookie: await login('patient', 'harbor') }
  const service = 'cardiology'
  const directory = '/api/directory'
  const readCardiology = async identity => (await call(directory, identity)).json.profiles.find(row => row.service === service)
  const first = { id: randomUUID(), service, reason: 'Synthetic referral for existing intake' }
  const second = { ...first, id: randomUUID() }
  await call('/api/referrals', { ...patient, data: first, expected: 201 })
  const original = await readCardiology(staff)
  const harbor = await readCardiology(outside)
  const paused = {
    ...original, intakeOpen: false, locationEn: '  Reception B  ', locationAr: 'الاستقبال ب',
    accessEn: 'Step-free access from the east entrance.'
  }
  await call(directory, { ...patient, data: paused, expected: 403 })
  await call(directory, { ...auditor, data: paused, expected: 403 })
  await call(directory, { ...staff, data: { ...paused, locationEn: 'x'.repeat(121) }, expected: 400 })
  const saved = (await call(directory, { ...staff, data: paused })).json
  assert.equal(saved.version, original.version + 1)
  assert.equal((await call(directory, { ...staff, data: paused, expected: 409 })).json.error, 'service_changed')
  const published = await readCardiology(patient)
  assert.equal(published.locationEn, 'Reception B')
  assert.equal(published.locationAr, 'الاستقبال ب')
  assert.equal(published.intakeOpen, false)
  assert.deepEqual(await readCardiology(outside), harbor)

  assert.equal((await call('/api/referrals/' + first.id, patient)).json.status, 'submitted')
  await call('/api/referrals', { ...patient, data: first, expected: 201 })
  assert.equal((await call('/api/referrals', { ...patient, data: second, expected: 409 })).json.error, 'service_closed')
  await call('/api/referrals', { ...outside, data: { ...first, id: randomUUID() }, expected: 201 })
  await call(directory, { ...staff, data: { ...published, intakeOpen: true } })
  await call('/api/referrals', { ...patient, data: second, expected: 201 })

  const events = (await call('/api/audit', auditor)).json.rows.filter(row => row.service === service)
  assert.deepEqual(events.map(row => row.action), [
    'service_intake_opened', 'service_directory_updated', 'service_intake_paused', 'service_directory_updated'
  ])
  assert.ok(!JSON.stringify(events).includes(published.locationEn))
})

test('provider directory publishes only within a facility and audits changes by profile reference', async t => {
  const { call, login } = await demoClient(t)
  const staff = { cookie: await login('coordinator') }
  const patient = { cookie: await login('patient') }
  const auditor = { cookie: await login('auditor') }
  const outside = { cookie: await login('coordinator', 'harbor') }
  const route = '/api/directory/providers'
  const providers = async user => (await call(route, user)).json.providers
  const draft = { id: randomUUID(), service: 'cardiology', nameEn: 'Synthetic Provider', nameAr: 'مقدم رعاية',
    roleEn: 'Specialist', roleAr: 'اختصاصي', published: false, version: 0 }
  await call(route, { ...patient, data: draft, expected: 403 })
  await call(route, { ...auditor, data: draft, expected: 403 })
  await call(route, { ...staff, data: { ...draft, nameEn: ' ', nameAr: '' }, expected: 400 })
  const created = (await call(route, { ...staff, data: draft })).json
  assert.equal(created.version, 1)
  assert.deepEqual((await call(route, { ...staff, data: draft })).json, created)
  assert.equal((await providers(staff))[0].published, false)
  assert.deepEqual(await providers(patient), [])
  assert.deepEqual(await providers(auditor), [])
  assert.deepEqual(await providers(outside), [])
  await call(route, { ...outside, data: { ...draft, version: 1, published: true }, expected: 404 })
  await call(route, { ...outside, data: { ...draft, published: true }, expected: 409 })
  const publication = { ...draft, version: 1, published: true, service: 'neurology' }
  const updated = (await call(route, { ...staff, data: publication })).json
  assert.equal(updated.version, 2)
  assert.equal((await providers(patient))[0].nameAr, draft.nameAr)
  assert.equal((await providers(patient))[0].service, 'neurology')
  await call(route, { ...staff, data: { ...publication, nameEn: 'Different name' }, expected: 409 })
  await call(route, { ...staff, data: { ...publication, version: 2, published: false } })
  assert.deepEqual(await providers(patient), [])
  const events = (await call('/api/audit?ref=' + draft.id, auditor)).json.rows
  assert.deepEqual(events.map(row => row.action), [
    'directory_provider_unpublished', 'directory_provider_updated', 'directory_provider_published',
    'directory_provider_updated', 'directory_provider_updated'
  ])
  assert.ok(events.every(row => row.directoryProvider === draft.id))
  assert.ok(!JSON.stringify(events).includes(draft.nameEn))
})

test('patient inbox scopes events and follows reminder preferences and appointment changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-inbox-preferences-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'inbox.sqlite')
  const legacy = openDatabase(file, 'demo')
  try {
    seedDemo(legacy)
    legacy.exec(`ALTER TABLE patient_inbox_preferences DROP COLUMN appointment_reminder_hours;
      DROP TABLE appointment_audit_events;
      INSERT INTO patient_inbox_preferences VALUES('meridian-patient', 0);
      INSERT INTO audit(facility,actor,action,referral,occurred)
        SELECT facility,patient,'appointment_booked',id,created
        FROM referrals WHERE patient='meridian-patient' AND status='approved' LIMIT 1;`)
  } finally { legacy.close() }
  const { call, login } = await demoClient(t, file)
  const patient = { cookie: await login('patient') }
  const staff = { cookie: await login('reviewer') }
  const outside = { cookie: await login('patient', 'harbor') }
  const path = '/api/inbox'
  const get = async (identity = patient, query = '') => (await call(path + query, identity)).json
  const id = randomUUID()
  const referral = '/api/referrals/' + id
  const migrated = await get()
  assert.equal(migrated.appointmentReminders, false)
  assert.equal(migrated.appointmentReminderHours, 48)
  assert.deepEqual(migrated.appointmentReminderWindows, [2, 24, 48])
  const earlierBooking = migrated.rows.find(row => row.kind === 'appointment_booked')
  assert.ok(earlierBooking)
  assert.equal(earlierBooking.appointmentChange, undefined)
  await call(path, { ...staff, expected: 403 })
  await call(path, { ...staff, data: { action: 'preferences', appointmentReminderHours: 24 }, expected: 403 })
  await call('/api/referrals', { ...patient, data: { id, service: 'general', reason: 'Synthetic inbox test' }, expected: 201 })
  await call(referral + '/transition', { ...staff, data: { action: 'request_information', version: 1, request: 'Which day works?' } })
  await call(referral + '/transition', { ...patient, data: { action: 'resubmit', version: 2, reason: 'Synthetic date confirmed' } })
  await call(referral + '/transition', { ...staff, data: { action: 'approve', version: 3 } })
  await call(referral + '/messages', { ...patient, data: { id: randomUUID(), text: 'Patient-authored synthetic note' }, expected: 201 })
  await call(referral + '/messages', { ...staff, data: { id: randomUUID(), text: 'Staff-authored synthetic reply' }, expected: 201 })
  const recent = (await get()).rows.filter(row => row.referral === id)
  assert.deepEqual(recent.map(row => row.kind).sort(), ['information_requested', 'referral_approved', 'referral_message_sent'])
  assert.equal(JSON.stringify(recent).includes('synthetic reply'), false)
  assert.equal((await get(outside)).rows.some(row => row.referral === id), false)
  await call(path, { ...outside, data: { action: 'read', id: recent[0].id }, expected: 404 })
  await call(path, { ...patient, data: { action: 'read', id: recent[0].id } })
  await call(path, { ...patient, data: { action: 'read', id: recent[0].id } })
  assert.equal((await get(patient, '?filter=unread')).rows.some(row => row.id === recent[0].id), false)
  assert.equal((await get()).rows.find(row => row.id === recent[0].id).hasRead, 1)
  await call(path, { ...patient, data: { action: 'read_all' } })
  assert.equal((await get()).unread, 0)

  const start = new Date(Math.ceil(Date.now() / 1800000) * 1800000 + 4 * 3600000).toISOString()
  const slot = (await call('/api/appointment-slots', { ...staff, data: { action: 'create', service: 'general', starts: start } })).json.id
  const appointment = randomUUID()
  await call('/api/appointments', { ...patient, data: { action: 'book', id: appointment, referral: id, slot } })
  assert.equal((await get()).rows.some(row => row.kind === 'appointment_reminder'), false)
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminders: true } })
  let state = await get()
  assert.equal(state.rows[0].kind, 'appointment_reminder')
  assert.equal(state.rows[0].starts, start)
  assert.equal(state.rows[0].reminderAppointment, appointment)
  const scheduling = await get(patient, '?filter=schedule')
  assert.deepEqual(scheduling.rows.map(row => row.kind), ['appointment_reminder', 'appointment_booked', 'appointment_booked'])
  assert.equal(scheduling.unreadSchedulingUpdates, 2)
  assert.deepEqual((await get(patient, '?filter=schedule-unread')).rows.map(row => row.kind),
    ['appointment_reminder', 'appointment_booked'])
  assert.deepEqual((await get(outside, '?filter=schedule')).rows, [])
  assert.deepEqual(state.rows.find(row => row.kind === 'appointment_booked').appointmentChange, { id: appointment, starts: start })
  const appointmentDetails = '/api/appointments?appointment=' + appointment
  assert.deepEqual((await call(appointmentDetails, patient)).json.rows.map(row => [row.id, row.starts]), [[appointment, start]])
  await call(appointmentDetails, { ...outside, expected: 404 })
  await call(appointmentDetails, { ...staff, expected: 403 })
  await call('/api/appointments?appointment=invalid', { ...patient, expected: 400 })
  assert.equal(state.unread, 2)
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminderHours: '2' }, expected: 400 })
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminderHours: 12 }, expected: 400 })
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminderHours: 2 } })
  state = await get()
  assert.equal(state.appointmentReminders, true)
  assert.equal(state.appointmentReminderHours, 2)
  assert.equal(state.rows.some(row => row.kind === 'appointment_reminder'), false)
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminders: false } })
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminderHours: 24 } })
  state = await get()
  assert.equal(state.rows.some(row => row.kind === 'appointment_reminder'), false)
  assert.equal(state.appointmentReminders, false)
  assert.equal(state.appointmentReminderHours, 24)
  assert.equal((await get(outside)).appointmentReminders, true)
  assert.equal((await get(outside)).appointmentReminderHours, 48)
  await call(path, { ...patient, data: { action: 'preferences', appointmentReminders: true } })
  assert.equal((await get()).rows[0].kind, 'appointment_reminder')
  assert.equal((await get()).appointmentReminderHours, 24)
  await call(referral + '/messages', { ...staff, data: { id: randomUUID(), text: 'Unrelated referral update' }, expected: 201 })
  const readScheduling = { action: 'read_scheduling_updates' }
  await call(path, { ...staff, data: readScheduling, expected: 403 })
  await call(path, { ...outside, data: readScheduling })
  assert.equal((await get()).unreadSchedulingUpdates, 2)
  await call(path, { ...patient, data: readScheduling })
  await call(path, { ...patient, data: readScheduling })
  const afterBulkRead = await get(patient, '?filter=schedule')
  assert.equal(afterBulkRead.unreadSchedulingUpdates, 0)
  assert.ok(afterBulkRead.rows.every(row => row.hasRead === 1))
  assert.deepEqual((await get(patient, '?filter=schedule-unread')).rows, [])
  assert.deepEqual((await get(patient, '?filter=unread')).rows.map(row => row.kind), ['referral_message_sent'])
  const revisedStart = new Date(Date.parse(start) + 3600000).toISOString()
  const revisedSlot = (await call('/api/appointment-slots', {
    ...staff, data: { action: 'create', service: 'general', starts: revisedStart }
  })).json.id
  const revised = randomUUID()
  await call('/api/appointments', { ...patient, data: { action: 'reschedule', id: revised, previous: appointment, referral: id, slot: revisedSlot } })
  const originalDetails = (await call(appointmentDetails, patient)).json
  assert.equal(originalDetails.rows[0].status, 'rescheduled')
  assert.deepEqual(originalDetails.related, [{ id: revised, starts: revisedStart, relation: 'replacement' }])
  const revisedDetails = '/api/appointments?appointment=' + revised
  assert.deepEqual((await call(revisedDetails, patient)).json.related, [{ id: appointment, starts: start, relation: 'previous' }])
  await call(revisedDetails, { ...outside, expected: 404 })
  await call('/api/appointments', { ...patient, data: { action: 'cancel', id: revised, referral: id } })
  await call('/api/appointments', { ...patient, data: { action: 'cancel', id: revised, referral: id } })
  const cancelled = (await call(revisedDetails, patient)).json.rows[0]
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.canRebook, 1)
  const filtered = await get(patient, '?filter=schedule')
  const updates = filtered.rows
  assert.deepEqual([...new Set(updates.map(row => row.kind))].sort(), ['appointment_booked', 'appointment_cancelled', 'appointment_rescheduled'])
  assert.equal(filtered.unreadSchedulingUpdates, 2)
  assert.deepEqual((await get(patient, '?filter=schedule-unread')).rows.map(row => row.kind).sort(),
    ['appointment_cancelled', 'appointment_rescheduled'])
  assert.equal(updates.some(row => row.kind === 'appointment_reminder'), false)
  assert.deepEqual(updates.find(row => row.kind === 'appointment_booked').appointmentChange, { id: appointment, starts: start })
  assert.deepEqual(updates.find(row => row.kind === 'appointment_rescheduled').appointmentChange, { id: revised, starts: revisedStart })
  assert.deepEqual(updates.filter(row => row.kind === 'appointment_cancelled').map(row => row.appointmentChange),
    [{ id: revised, starts: revisedStart }])
  assert.equal((await get(outside)).rows.some(row => row.referral === id), false)
  await call('/api/appointments', { ...patient, data: { action: 'book', id: randomUUID(), referral: id, slot } })
  assert.equal((await call(revisedDetails, patient)).json.rows[0].canRebook, 0)
})

test('legacy audit rows remain readable after the service directory migration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-directory-'))
  try {
    const file = join(dir, 'data.sqlite')
    const previous = openDatabase(file, 'production')
    previous.exec(`ALTER TABLE audit DROP COLUMN service;
      INSERT INTO facilities VALUES('central','Central Clinic','https://clinic.example.org/patient-id');
      INSERT INTO audit(facility,actor,action,occurred) VALUES('central','previous-user','signed_in','2030-01-01T00:00:00.000Z');`)
    previous.close()
    const upgraded = openDatabase(file, 'production')
    try {
      const priorEvent = upgraded.prepare('SELECT action,service FROM audit').get()
      assert.equal(priorEvent.action, 'signed_in')
      assert.equal(priorEvent.service, null)
    } finally { upgraded.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('demo database cannot be opened in production mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-mode-'))
  try {
    const file = join(dir, 'data.sqlite')
    openDatabase(file, 'demo').close()
    assert.throws(() => openDatabase(file, 'production'), /different application mode/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('capability inventory preserves all 490 numbered entries', () => {
  const entries = JSON.parse(readFileSync(new URL('../public/capabilities.json', import.meta.url)))
  assert.deepEqual(entries.map(entry => entry.id), Array.from({ length: 490 }, (_, i) => i + 1))
  assert.equal(entries[19].title, 'Referral Intake from Portals, Documents, and Connected Systems')
  assert.equal(entries[489].title, 'AI Evaluation Coverage Mapping Against Clinical Eligibility Criteria')
  const pages = catalogSourcePages(entries)
  assert.deepEqual(pages, Array.from({ length: 10 }, (_, index) =>
    ({ page: index + 1, first: index * 49 + 1, last: (index + 1) * 49 })))
  assert.deepEqual(coverageCounts(entries), { supported: 14, partial: 18, planned: 458 })
  const search = query => selectCapabilities(entries, catalogFilters(new URLSearchParams(query)))
  const areas = capabilityAreaGroups(entries)
  assert.equal(areas.size, 12)
  const areaIds = Array.from(areas.values()).flat().map(entry => entry.id).sort((left, right) => left - right)
  assert.deepEqual(areaIds, entries.map(entry => entry.id))
  for (const [area, group] of areas) {
    assert.ok(group.length > 0)
    assert.deepEqual(search('area=' + area), group)
  }
  assert.deepEqual(search('area=patientAccess&coverage=supported').map(entry => entry.id), [17, 22, 23, 27, 28])
  assert.deepEqual(search('area=aiGovernance&q=%23490').map(entry => entry.id), [490])
  assert.deepEqual(search('area=healthCare&coverage=supported').map(entry => entry.id), [2, 17, 22, 23, 27, 28, 115, 116, 117, 118, 119, 141, 268, 427])
  assert.equal(catalogURL({ area: 'patientAccess', coverage: 'partial' }), '#capabilities?area=patientAccess&coverage=partial')
  assert.equal(catalogFilters(new URLSearchParams()).size, 'all')
  assert.equal(search('').length, 490)
  assert.equal(catalogURL({ size: 'all' }), '#capabilities')
  assert.equal(catalogURL({ size: '24', page: 2 }), '#capabilities?size=24&page=2')
  const entryLink = catalogURL({ q: '#٤٩٠', size: 'all' })
  assert.deepEqual(search(entryLink.split('?')[1]).map(entry => entry.id), [490])
  assert.deepEqual(search('coverage=supported').map(entry => entry.id), [2, 17, 22, 23, 27, 28, 115, 116, 117, 118, 119, 141, 268, 427])
  assert.deepEqual(coverageCounts(search('coverage=remaining')), { supported: 0, partial: 18, planned: 458 })
  const remainingAreas = remainingCapabilitiesByArea(entries)
  assert.equal(remainingAreas.length, 12)
  assert.deepEqual(remainingAreas[0], { area: 'facilityOperations', partial: 2, planned: 66, remaining: 68 })
  assert.equal(remainingAreas.reduce((sum, area) => sum + area.remaining, 0), 476)
  for (const row of remainingAreas) {
    const matches = search('coverage=remaining&area=' + row.area)
    assert.deepEqual({ ...coverageCounts(matches), remaining: matches.length },
      { supported: 0, partial: row.partial, planned: row.planned, remaining: row.remaining })
  }
  assert.deepEqual(search('coverage=remaining&area=patientAccess'),
    areas.get('patientAccess').filter(entry => capabilityCoverage(entry.id).status !== 'supported'))
  assert.deepEqual(search('coverage=remaining&source=10&q=%23490').map(entry => entry.id), [490])
  const report = capabilityCatalogCsv(search('coverage=remaining&source=10&q=%23490'), area => area)
  assert.equal(report, 'requirement_id,title,area,coverage,source_page\r\n' +
    '490,"AI Evaluation Coverage Mapping Against Clinical Eligibility Criteria","aiGovernance",planned,10\r\n')
  assert.equal(capabilityCatalogCsv([{ id: 490, title: '="Name, with a comma"', page: 10 }], () => 'حوكمة الذكاء الاصطناعي')
    .split('\r\n')[1], `490,"'=""Name, with a comma""","حوكمة الذكاء الاصطناعي",planned,10`)
  assert.deepEqual(search('coverage=remaining&q=%2327'), [])
  assert.equal(catalogURL({ coverage: 'remaining', size: '24', page: 2 }), '#capabilities?coverage=remaining&size=24&page=2')
  assert.equal(search('source=10&coverage=planned').length, 49)
  assert.deepEqual(search('area=qualityPublicHealth&coverage=supported&q=%23427').map(entry => entry.id), [427])
  assert.equal(search('q=ArabIC').some(entry => entry.id === 11), true)
  assert.deepEqual(capabilityCoverage(27), { status: 'supported', detail: 'capAppointments', route: 'appointments' })
  assert.deepEqual(capabilityCoverage(490), { status: 'planned', detail: 'capPlanned', route: undefined })
})

test('dedicated sign-in links serve the portal and its WebP photo assets', async t => {
  const { base } = await demoClient(t)
  const urls = ['/', '/signin', '/signin?workspace=patient']
  const pages = await Promise.all(urls.map(path => fetch(base + path)))
  for (const page of pages) {
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type'), /^text\/html/)
    assert.equal(page.headers.get('cache-control'), 'no-store')
  }
  const [root, staffPage, patientPage] = await Promise.all(pages.map(page => page.text()))
  assert.equal(staffPage, root)
  assert.equal(patientPage, root)
  for (const name of ['clinical-team', 'consultation']) {
    const response = await fetch(base + '/images/' + name + '.webp')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/webp')
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP')
  }
})

test('the capability source PDF is available to signed-in staff', async t => {
  const { login, base } = await demoClient(t)
  const path = base + '/api/capabilities/source'
  const auditor = await login('auditor')
  const patient = await login('patient')
  assert.equal((await fetch(path)).status, 401)
  assert.equal((await fetch(path, { headers: { Cookie: patient } })).status, 403)
  const response = await fetch(path, { headers: { Cookie: auditor } })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(
    new URL('../docs/healthcare-ai-capabilities-490.pdf', import.meta.url)))
})
