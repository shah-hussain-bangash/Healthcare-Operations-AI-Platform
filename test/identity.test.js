import assert from 'node:assert/strict'
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { test } from 'node:test'
import { backup, DatabaseSync } from 'node:sqlite'
import { buildServer } from '../src/server.js'
import { recoverDatabase } from '../src/recovery.js'

const appOrigin = 'https://portal.example.org'
const clientId = 'careops-test'
const clientSecret = 'synthetic-client-secret'
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const cookiePair = header => header.split(';')[0]
function basicCredentials(header = '') {
  if (!header.startsWith('Basic ')) return []
  return Buffer.from(header.slice(6), 'base64').toString('utf8').split(':')
    .map(value => decodeURIComponent(value.replaceAll('+', ' ')))
}

async function listen(server, t) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.listening ? new Promise(resolve => server.close(resolve)) : undefined)
  return server.address().port
}

test('patient-to-staff referral journey across OIDC, booking, messaging, FHIR, and SQLite recovery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'careops-oidc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' })
  const key = readFileSync(keyPath)
  const certificate = readFileSync(certPath, 'utf8')
  const signingKey = createPrivateKey(key)
  const jwk = { ...createPublicKey(signingKey).export({ format: 'jwk' }), kid: 'local', alg: 'RS256', use: 'sig' }
  const roots = getCACertificates()
  setDefaultCACertificates([...roots, certificate])
  t.after(() => setDefaultCACertificates(roots))

  const authorizations = new Map()
  let issuer
  let tokenRequests = 0
  let beforeMetadata = null
  let conditionalSupported = false
  let metadataRequests = 0
  const outbound = []
  const resources = new Map()
  let acceptFirstDelivery
  let finishFirstDelivery
  const firstDeliveryReceived = new Promise(resolve => { acceptFirstDelivery = resolve })
  const firstDeliveryAllowed = new Promise(resolve => { finishFirstDelivery = resolve })
  const provider = createServer({ key, cert: certificate }, async (req, res) => {
    const json = (value, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.url === '/.well-known/openid-configuration') {
      return json({
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/keys', response_types_supported: ['code'], subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'], token_endpoint_auth_methods_supported: ['client_secret_basic'],
        code_challenge_methods_supported: ['S256']
      })
    }
    if (req.url === '/keys') return json({ keys: [jwk] })
    if (req.url === '/redirect/metadata') {
      res.writeHead(302, { Location: '/fhir/metadata' })
      return res.end()
    }
    if (req.url === '/fhir/metadata' && req.headers.authorization === 'Bearer test-fhir-token') {
      assert.equal(req.method, 'GET')
      metadataRequests++

      beforeMetadata?.()
      return json({
        resourceType: 'CapabilityStatement', fhirVersion: '4.0.1',
        rest: [{ mode: 'server', resource: [{ type: 'ServiceRequest', conditionalCreate: conditionalSupported,
          interaction: [{ code: 'create' }] }] }]
      })
    }
    if (req.url === '/fhir/ServiceRequest' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      const resource = JSON.parse(body)
      const conditional = new URLSearchParams(req.headers['if-none-exist']).get('identifier')
      outbound.push({ resource, conditional, authorization: req.headers.authorization })
      const alreadyCreated = resources.has(conditional)
      resources.set(conditional, resource)
      if (!alreadyCreated) {
        acceptFirstDelivery()
        await firstDeliveryAllowed
        res.writeHead(201, { 'Content-Type': 'application/fhir+json' })
      } else {
        res.writeHead(200, { 'Location': issuer + '/fhir/ServiceRequest/received-1/_history/1' })
      }
      return res.end()
    }
    const [username, password] = basicCredentials(req.headers.authorization)
    if (req.url !== '/token' || req.method !== 'POST' || username !== clientId || password !== clientSecret) {
      return json({ error: 'invalid_client' }, 401)
    }
    tokenRequests++
    let body = ''
    for await (const chunk of req) body += chunk
    const params = new URLSearchParams(body)
    const code = params.get('code')
    const flow = authorizations.get(code)
    authorizations.delete(code)
    const challenge = createHash('sha256').update(params.get('code_verifier') ?? '').digest('base64url')
    if (!flow || flow.challenge !== challenge || params.get('redirect_uri') !== appOrigin + '/auth/callback') {
      return json({ error: 'invalid_grant' }, 400)
    }
    const now = Math.floor(Date.now() / 1000)
    const claims = encode({ iss: issuer, sub: flow.subject, aud: clientId, nonce: flow.nonce, iat: now, exp: now + 300 })
    const input = encode({ alg: 'RS256', kid: 'local' }) + '.' + claims
    const signature = flow.brokenSignature ? Buffer.alloc(256) : sign('RSA-SHA256', Buffer.from(input), signingKey)
    return json({ access_token: 'mock-access', token_type: 'Bearer', id_token: input + '.' + signature.toString('base64url') })
  })
  issuer = 'https://127.0.0.1:' + await listen(provider, t)
  const env = {
    ...process.env, APP_MODE: 'production', APP_ORIGIN: appOrigin, DB_PATH: join(dir, 'app.sqlite'),
    OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret,
    FHIR_EXCHANGE_BASE_URL: issuer + '/fhir', FHIR_EXCHANGE_FACILITY: 'central',
    FHIR_EXCHANGE_RECIPIENT: 'Synthetic receiving clinic', FHIR_EXCHANGE_TOKEN: 'test-fhir-token',
    PATIENT_IDENTIFIER: 'SYNTHETIC-PATIENT'
  }
  const provisionAt = (database, ...args) => execFileSync(process.execPath, ['src/provision.js', ...args],
    { env: { ...env, DB_PATH: database }, stdio: 'ignore' })
  const provision = (...args) => provisionAt(env.DB_PATH, ...args)
  provision('facility', 'central', 'Central Clinic', 'https://example.org/ids')
  provision('user', 'central', 'reviewer', 'staff-subject', 'Example Reviewer')
  provision('user', 'central', 'reviewer', 'recovery-subject', 'Recovery Reviewer')
  provision('user', 'central', 'patient', 'patient-subject', 'Example Patient')
  execFileSync(process.execPath, ['src/provision.js', 'user', 'central', 'patient', 'second-patient-subject', 'Second Patient'],
    { env: { ...env, PATIENT_IDENTIFIER: 'SECOND-SYNTHETIC-PATIENT' }, stdio: 'ignore' })
  provision('user', 'central', 'coordinator', 'coordinator-subject', 'Example Coordinator')
  provision('facility', 'outside', 'Other Clinic', 'https://outside.example.org/ids')
  provision('user', 'outside', 'reviewer', 'outside-subject', 'Other Reviewer')
  const server = await buildServer(env)
  let base = 'http://127.0.0.1:' + await listen(server, t)

  async function begin(code, subject, brokenSignature = false, accept = 'text/html') {
    const start = await fetch(base + '/auth/start', { method: 'POST', headers: { Origin: appOrigin, Accept: accept }, redirect: 'manual' })
    const expectsJson = accept === 'application/json'
    assert.equal(start.status, expectsJson ? 200 : 303)
    assert.match(start.headers.get('set-cookie'), /^__Host-health_oidc=.*HttpOnly; SameSite=Lax; Max-Age=300; Secure/)
    const target = new URL(expectsJson ? (await start.json()).authorizationUrl : start.headers.get('location'))
    assert.equal(target.origin, issuer)
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256')
    const state = target.searchParams.get('state')
    const nonce = target.searchParams.get('nonce')
    const challenge = target.searchParams.get('code_challenge')
    assert.ok(state && nonce && challenge)
    authorizations.set(code, { subject, nonce, challenge, brokenSignature })
    const cookie = cookiePair(start.headers.get('set-cookie'))
    return (callbackState = state) => fetch(base + '/auth/callback?' + new URLSearchParams({ code, state: callbackState }),
      { headers: { Cookie: cookie }, redirect: 'manual' })
  }

  const wrongState = await begin('wrong-state', 'staff-subject')
  assert.equal((await wrongState('wrong')).headers.get('location'), '/signin?signin=failed')
  assert.equal(tokenRequests, 0)
  assert.equal((await wrongState()).headers.get('location'), '/signin?signin=expired')
  const invalidSignature = await begin('bad-signature', 'staff-subject', true)
  assert.equal((await invalidSignature()).headers.get('location'), '/signin?signin=failed')
  const unknown = await begin('unknown-user', 'unprovisioned-subject')
  assert.equal((await unknown()).headers.get('location'), '/signin?signin=access')
  const finish = await begin('success', 'staff-subject', false, 'application/json')
  const completed = await finish()
  assert.equal(completed.headers.get('location'), '/')
  const session = completed.headers.getSetCookie().find(value => value.startsWith('__Host-health_session='))
  assert.match(session, /HttpOnly; SameSite=Lax; Max-Age=28800; Secure/)
  const cookie = { Cookie: cookiePair(session) }
  const profile = await (await fetch(base + '/api/session', { headers: cookie })).json()
  assert.equal(profile.demo, false)
  assert.equal(profile.user.facilityName, 'Central Clinic')
  assert.equal(profile.user.role, 'reviewer')
  assert.equal((await fetch(base + '/auth/demo', { method: 'POST', headers: { Origin: appOrigin } })).status, 404)
  async function signIn(subject) {
    const callback = await begin(randomUUID(), subject)
    const signedIn = await callback()
    assert.equal(signedIn.headers.get('location'), '/')
    return { Cookie: cookiePair(signedIn.headers.getSetCookie().find(value => value.startsWith('__Host-health_session='))) }
  }
  const patientCookie = await signIn('patient-subject')
  const coordinator = await signIn('coordinator-subject')
  const secondPatient = await signIn('second-patient-subject')
  const outside = await signIn('outside-subject')
  const db = new DatabaseSync(env.DB_PATH)
  t.after(() => db.close())
  async function api(path, headers, input, expected = 200) {
    const response = await fetch(base + '/api' + path, input === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, Origin: appOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    })
    const payload = await response.json()
    assert.equal(response.status, expected, JSON.stringify(payload))
    return payload
  }
  const id = randomUUID()
  const directory = await api('/directory', patientCookie)
  const service = directory.profiles.find(profile => profile.service === 'general' && profile.intakeOpen).service
  const submission = { id, service, reason: 'Synthetic follow-up information' }
  await api('/referrals', patientCookie, submission, 201)
  await api('/referrals', patientCookie, submission, 201)
  assert.equal((await api('/referrals?q=' + id, cookie)).rows.length, 1)
  await api('/referrals/' + id, secondPatient, undefined, 404)
  await api('/referrals/' + id, outside, undefined, 404)
  const path = '/referrals/' + id + '/exchange'
  const initial = await api(path, patientCookie)
  assert.equal(initial.consent.state, 'not_granted')
  assert.equal(initial.recipient.demo, false)
  assert.equal(initial.recipient.name, 'Synthetic receiving clinic')
  assert.equal(JSON.stringify(initial).includes(env.FHIR_EXCHANGE_TOKEN), false)
  const recipient = initial.recipient.key
  const runPreflight = promisify(execFile)
  const preflight = (args = [], overrides = {}) => runPreflight(process.execPath, ['src/fhir-preflight.js', ...args], {
    env: { ...env, NODE_EXTRA_CA_CERTS: certPath, ...overrides }
  })
  const inspected = JSON.parse((await preflight()).stdout)
  assert.equal(inspected.receiverKey, recipient)
  assert.equal(inspected.identifierSystem, appOrigin + '/fhir/referrals')
  assert.equal(inspected.metadata, 'unchecked')
  assert.equal(JSON.stringify(inspected).includes(env.FHIR_EXCHANGE_TOKEN), false)
  assert.equal(metadataRequests, 0)
  await assert.rejects(preflight(['--metadata', '--expect-receiver', recipient], {
    FHIR_EXCHANGE_RECIPIENT: 'Different clinic'
  }), error => error.stdout === '' && error.stderr.includes('receiver_identity_changed'))
  assert.equal(metadataRequests, 0)
  await assert.rejects(preflight(['--metadata'], {
    FHIR_EXCHANGE_BASE_URL: issuer + '/redirect'
  }), error => error.stdout === '' && error.stderr.includes('exchange_recipient_unavailable'))
  assert.equal(metadataRequests, 0)
  await assert.rejects(preflight(['--metadata']), error =>
    error.stdout === '' && error.stderr.includes('exchange_incompatible'))
  conditionalSupported = true
  const checked = JSON.parse((await preflight(['--metadata', '--expect-receiver', recipient])).stdout)
  assert.deepEqual(checked, { ...inspected, metadata: 'conditional_create_advertised' })
  assert.equal(metadataRequests, 2)
  assert.equal(outbound.length, 0)
  conditionalSupported = false
  const send = { action: 'send', recipient, version: 1, confirm: true }
  assert.equal((await api(path, cookie, send, 409)).error, 'exchange_consent_required')
  const grant = { action: 'grant', recipient, version: 0, confirm: true }
  await api(path, cookie, grant, 403)
  await api(path, patientCookie, { ...grant, confirm: false }, 400)
  await api(path, patientCookie, { ...grant, recipient: 'unknown' }, 409)
  const referral = '/referrals/' + id
  const transition = referral + '/transition'
  await api(transition, coordinator, { action: 'approve', version: 1 }, 403)
  await api(transition, coordinator, { action: 'request_information', version: 1, request: 'Confirm a preferred time' })
  assert.equal((await api(referral, patientCookie)).request, 'Confirm a preferred time')
  await api(transition, patientCookie, { action: 'resubmit', version: 1, reason: 'Synthetic response' }, 409)
  await api(transition, patientCookie, { action: 'resubmit', version: 2, reason: 'Synthetic response' })
  await api(transition, cookie, { action: 'approve', version: 3 })

  const future = new Date(Date.now() + 2 * 86400000)
  future.setUTCHours(8, 0, 0, 0)
  const { id: slot } = await api('/appointment-slots', coordinator, { action: 'create', service, starts: future.toISOString() })
  await api('/appointment-slots?referral=' + id, secondPatient, undefined, 404)
  assert.ok((await api('/appointment-slots?referral=' + id, patientCookie)).rows.some(row => row.id === slot))
  const booking = { id: randomUUID(), action: 'book', referral: id, slot }
  await api('/appointments', patientCookie, booking)
  await api('/appointments', patientCookie, booking)
  assert.equal((await api('/appointments', patientCookie)).rows.length, 1)
  assert.deepEqual((await api(referral, patientCookie)).appointment, { id: booking.id, starts: future.toISOString() })
  assert.equal((await api('/appointments', outside)).rows.length, 0)
  const message = { id: randomUUID(), text: 'Synthetic appointment follow-up' }
  await api(referral + '/messages', coordinator, message, 201)
  assert.equal((await api(referral + '/messages', patientCookie)).rows[0].text, message.text)
  await api(referral + '/messages', secondPatient, undefined, 404)
  await api(path, outside, undefined, 404)
  assert.equal((await api(path, patientCookie, grant)).state, 'granted')
  assert.deepEqual((await api(referral, patientCookie)).sharing, { consent: 'granted', delivery: 'unsent' })
  assert.equal((await api(referral, cookie)).sharing, undefined)
  assert.equal((await api(path, cookie, { ...send, simulateUnconfirmed: true }, 400)).error, 'invalid_input')
  assert.equal((await api(path, cookie)).delivery.attempts, 0)

  assert.equal((await api(path, cookie, send, 502)).error, 'exchange_incompatible')
  assert.equal(outbound.length, 0)
  conditionalSupported = true
  const expiring = await signIn('staff-subject')
  beforeMetadata = () => {
    const digest = createHash('sha256').update(expiring.Cookie.split('=')[1]).digest('hex')
    db.prepare('UPDATE sessions SET expires=0 WHERE digest=?').run(digest)
  }
  await api(path, expiring, send, 401)
  beforeMetadata = null
  assert.equal(outbound.length, 0)
  await api(referral, expiring, undefined, 401)
  const pending = api(path, cookie, send)
  try {
    await Promise.race([firstDeliveryReceived, pending.then(() => { throw new Error('Outbound request did not arrive') })])
    assert.equal((await api(path, cookie, send, 409)).error, 'exchange_in_progress')
    assert.equal((await api('/exchange?status=sending', cookie)).rows[0].referral, id)
    assert.partialDeepStrictEqual((await api('/operations', cookie)).exchange, { retryable: 0, retryableConsentGranted: 0, retryableConsentNeeded: 0, rejected: 0 })
    await api('/exchange', patientCookie, undefined, 403)
    const withdrawn = await api(path, patientCookie, { action: 'withdraw', recipient, version: 1, confirm: true })
    assert.equal(withdrawn.version, 2)
  } finally {
    finishFirstDelivery()
  }
  assert.equal((await pending).state, 'retryable')
  assert.equal((await api('/exchange?status=retryable', cookie)).rows[0].referral, id)
  assert.partialDeepStrictEqual((await api('/operations', cookie)).exchange, { retryable: 1, retryableConsentGranted: 0, retryableConsentNeeded: 1, rejected: 0 })
  await api(path, cookie, send, 409)
  assert.equal(outbound.length, 1)
  // Capture a live rollback point after the receiver has accepted the first delivery.
  const abandonedLogin = await begin('restore-abandoned-login', 'staff-subject')
  const checkpoint = join(dir, 'checkpoint.sqlite')
  const started = performance.now()
  await recoverDatabase('backup', env.DB_PATH, checkpoint)
  t.diagnostic('Synthetic online checkpoint verified in ' + Math.round(performance.now() - started) + ' ms')
  await api(path, patientCookie, { ...grant, version: 2 })
  const sent = await api(path, cookie, { ...send, version: 3 })
  assert.equal(sent.state, 'delivered')
  assert.equal(sent.receipt, 'received-1')
  assert.equal(sent.attempts, 2)
  assert.equal((await api(path, cookie, { ...send, version: 3 })).attempts, 2)
  assert.equal(outbound.length, 2)
  assert.equal(resources.size, 1)
  assert.deepEqual(outbound[0], outbound[1])
  assert.equal(outbound[0].authorization, 'Bearer test-fhir-token')
  assert.equal(outbound[0].conditional, appOrigin + '/fhir/referrals|' + id)
  assert.equal(outbound[0].resource.resourceType, 'ServiceRequest')
  assert.equal(outbound[0].resource.status, 'active')
  assert.equal(outbound[0].resource.subject.identifier.value, 'SYNTHETIC-PATIENT')
  assert.deepEqual(outbound[0].resource.identifier, [{ system: appOrigin + '/fhir/referrals', value: id }])
  await api(path, patientCookie, { action: 'withdraw', recipient, version: 3, confirm: true })
  const final = await api(path, patientCookie)
  assert.equal(final.consent.state, 'withdrawn')
  assert.equal(final.delivery.state, 'delivered')
  assert.deepEqual((await api(referral, patientCookie)).sharing, { consent: 'withdrawn', delivery: 'delivered' })
  assert.equal((await api('/exchange?status=delivered', cookie)).rows[0].attempts, 2)
  assert.deepEqual((await api('/exchange?status=rejected', cookie)).rows, [])
  assert.partialDeepStrictEqual((await api('/operations', cookie)).exchange, { retryable: 0, retryableConsentGranted: 0, retryableConsentNeeded: 0, rejected: 0 })
  const audit = await api('/audit', cookie)
  assert.equal(audit.rows.filter(row => row.action === 'fhir_dispatch_started').length, 2)
  assert.equal(audit.rows.filter(row => row.action === 'fhir_dispatch_delivered').length, 1)
  assert.equal(JSON.stringify(audit).includes('SYNTHETIC-PATIENT'), false)
  const view = await api(referral, patientCookie)
  assert.deepEqual(view.timeline.map(event => event.action), [
    'sharing_withdrawn', 'fhir_dispatch_delivered', 'sharing_granted', 'sharing_withdrawn', 'sharing_granted',
    'referral_message_sent', 'appointment_booked', 'referral_approved', 'referral_resubmitted',
    'information_requested', 'referral_submitted'
  ])
  assert.ok(view.timeline.every(event => Object.keys(event).sort().join(',') === 'action,occurred'))

  // Copy a running WAL database through SQLite's snapshot API, then open the copy independently.
  const snapshot = join(dir, 'backup.sqlite')
  await backup(db, snapshot)
  const restored = new DatabaseSync(snapshot, { readOnly: true })
  try {
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), [])
    for (const table of ['referrals', 'appointments', 'referral_messages', 'referral_sharing_consent',
      'referral_deliveries', 'audit']) {
      const rows = database => database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
      assert.ok(rows(db).length > 0, table)
      assert.deepEqual(rows(restored), rows(db), table)
    }
  } finally {
    restored.close()
  }
  provision('disable', 'staff-subject')
  assert.equal((await fetch(base + '/api/referrals', { headers: cookie })).status, 401)
  provision('disable', 'second-patient-subject')
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))

  const recoveredPath = join(dir, 'recovered.sqlite')
  const restoreStarted = performance.now()
  await recoverDatabase('restore', checkpoint, recoveredPath)
  // Account disables after the checkpoint must be reapplied from trusted identity records.
  provisionAt(recoveredPath, 'disable', 'second-patient-subject')
  provisionAt(recoveredPath, 'disable', 'staff-subject')
  base = 'http://127.0.0.1:' + await listen(await buildServer({ ...env, DB_PATH: recoveredPath }), t)
  assert.equal((await fetch(base + '/healthz')).status, 200)
  t.diagnostic('Synthetic restore, account replay, and healthy startup in ' + Math.round(performance.now() - restoreStarted) + ' ms')
  await api(referral, cookie, undefined, 401)
  await api(referral, patientCookie, undefined, 401)
  assert.equal((await abandonedLogin()).headers.get('location'), '/signin?signin=expired')
  const disabledLogin = await begin('restore-disabled-login', 'second-patient-subject')
  assert.equal((await disabledLogin()).headers.get('location'), '/signin?signin=access')

  const recoveredPatient = await signIn('patient-subject')
  const recoveredReviewer = await signIn('recovery-subject')
  assert.deepEqual((await api(referral, recoveredPatient)).appointment, { id: booking.id, starts: future.toISOString() })
  assert.equal((await api(referral + '/messages', recoveredPatient)).rows[0].text, message.text)
  const restoredExchange = await api(path, recoveredPatient)
  assert.equal(restoredExchange.consent.state, 'withdrawn')
  assert.equal(restoredExchange.delivery.state, 'retryable')
  assert.equal(restoredExchange.delivery.attempts, 1)
  assert.equal((await api(path, recoveredReviewer, { ...send, version: 2 }, 409)).error, 'exchange_consent_required')
  assert.equal(outbound.length, 2)
  await api(path, recoveredPatient, { ...grant, version: 2 })
  const reconciled = await api(path, recoveredReviewer, { ...send, version: 3 })
  assert.equal(reconciled.state, 'delivered')
  assert.equal(reconciled.receipt, 'received-1')
  assert.equal(resources.size, 1)
  assert.equal(outbound.length, 3)
  assert.deepEqual(outbound[2], outbound[0])
})
