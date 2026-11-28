import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openDatabase } from '../src/database.js'
import { buildServer } from '../src/server.js'

const origin = 'http://localhost:3000'

test('referral lifecycle, tenancy, role restrictions, export and audit', async t => {
  const server = await buildServer({ APP_MODE: 'demo', APP_ORIGIN: origin, DB_PATH: ':memory:' })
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

  await call('/api/referrals', { expected: 401 })
  await call('/auth/demo', { data: { role: 'reviewer', facility: 'meridian' }, requestOrigin: 'https://external.invalid', expected: 403 })
  const [patient, reviewer, coordinator, auditor, outside] = await Promise.all([
    login('patient'), login('reviewer'), login('coordinator'), login('auditor'), login('reviewer', 'harbor')
  ])
  const p = { cookie: patient }
  const r = { cookie: reviewer }
  const c = { cookie: coordinator }
  const a = { cookie: auditor }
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
  await call(path + '/transition', { ...p, data: { action: 'resubmit', version: 2, reason: 'Synthetic follow-up, morning preferred' } })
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
})
