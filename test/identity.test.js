import assert from 'node:assert/strict'
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { test } from 'node:test'
import { buildServer } from '../src/server.js'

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
  t.after(() => new Promise(resolve => server.close(resolve)))
  return server.address().port
}

test('production OIDC validates a signed identity and applies provisioning and revocation', async t => {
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
    OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret
  }
  const provision = (...args) => execFileSync(process.execPath, ['src/provision.js', ...args], { env, stdio: 'ignore' })
  provision('facility', 'central', 'Central Clinic', 'https://example.org/ids')
  provision('user', 'central', 'reviewer', 'staff-subject', 'Example Reviewer')
  const server = await buildServer(env)
  const base = 'http://127.0.0.1:' + await listen(server, t)

  async function begin(code, subject, brokenSignature = false) {
    const start = await fetch(base + '/auth/start', { method: 'POST', headers: { Origin: appOrigin }, redirect: 'manual' })
    assert.equal(start.status, 303)
    assert.match(start.headers.get('set-cookie'), /^__Host-health_oidc=.*HttpOnly; SameSite=Lax; Max-Age=300; Secure/)
    const target = new URL(start.headers.get('location'))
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
  assert.equal((await wrongState('wrong')).headers.get('location'), '/?signin=failed')
  assert.equal(tokenRequests, 0)
  assert.equal((await wrongState()).headers.get('location'), '/?signin=expired')
  const invalidSignature = await begin('bad-signature', 'staff-subject', true)
  assert.equal((await invalidSignature()).headers.get('location'), '/?signin=failed')
  const unknown = await begin('unknown-user', 'unprovisioned-subject')
  assert.equal((await unknown()).headers.get('location'), '/?signin=access')
  const finish = await begin('success', 'staff-subject')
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
  provision('disable', 'staff-subject')
  assert.equal((await fetch(base + '/api/referrals', { headers: cookie })).status, 401)
})
