import { draftHandover, handoverConfiguration } from './handover.js'
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as oidc from 'openid-client'
import { audit, openDatabase, roles, seedDemo, transaction } from './database.js'
import { auditFeed, changeReferralOwnership, changeReferralRouting, readReferralRouting, exportReferral, getReferral, HttpError, oldestPendingReferrals, patientFollowUpCount, pendingClarificationSummary, overview, queue, referralAging, referralId, referralOwnershipCounts, referralRoutingSummary, referralRoutingReport, routingRecoveryCounts, unavailableRoutingOwnerCount, replyPerformance, replyQueueCounts, submit, transition } from './referrals.js'
import { appointmentCalendar, changeAppointment, changeSlot, changeWaitlist, listAppointments, listSlots, patientReferralActions, schedulingSnapshot, waitlist } from './appointments.js'
import { messageList, sendMessage } from './messages.js'
import { changeConsent, dispatchReferral, exchangeConfiguration, exchangeExceptions, exchangeQueue, exchangeStatus } from './exchange.js'
import { readDirectory, readProviders, saveProvider, updateServiceProfile } from './directory.js'
import { inbox, patientConversations, patientRecentConversations, updateInbox } from './inbox.js'
import { changeComplaint, listComplaints, readComplaint, submitComplaint } from './complaints.js'
import { changeIncident, listIncidentPatterns, listIncidents, readIncident, submitIncident } from './incidents.js'
import { changeCorrectiveAction, correctiveActionOptions, createCorrectiveAction, listCorrectiveActions, readCorrectiveAction, unassignedCorrectiveActions } from './corrective-actions.js'
import { createAuditSample, listAuditSamples, readAuditSample, saveAuditFinding } from './audit-samples.js'
import { qualityEvidence, qualityMeasures } from './quality-measures.js'

const MAX_SESSION = 8 * 3600000
const IDLE_SESSION = 30 * 60000
const FLOW_TTL = 5 * 60000
const digest = (token) => createHash('sha256').update(token).digest('hex')
const randomToken = () => randomBytes(32).toString('base64url')
const publicAssets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/icons.js', ['icons.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/demo-guide.js', ['demo-guide.js', 'text/javascript']],
  ['/scheduling.js', ['scheduling.js', 'text/javascript']],
  ['/catalog.js', ['catalog.js', 'text/javascript']],
  ['/inbox.js', ['inbox.js', 'text/javascript']],
  ['/directory.js', ['directory.js', 'text/javascript']],
  ['/complaints.js', ['complaints.js', 'text/javascript']],
  ['/incidents.js', ['incidents.js', 'text/javascript']],
  ['/corrective-actions.js', ['corrective-actions.js', 'text/javascript']],
  ['/audit-samples.js', ['audit-samples.js', 'text/javascript']],
  ['/quality-measures.js', ['quality-measures.js', 'text/javascript']],
  ['/reply-performance.js', ['reply-performance.js', 'text/javascript']],
  ['/copy.js', ['copy.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/images/clinical-team.webp', ['images/clinical-team.webp', 'image/webp']],
  ['/images/consultation.webp', ['images/consultation.webp', 'image/webp']],
  ['/capabilities.json', ['capabilities.json', 'application/json']]
])

export function publicOrigin(input, demo) {
  const url = new URL(input)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.href !== url.origin + '/' || url.username || url.password ||
      (demo ? url.protocol !== 'http:' || !loopback : url.protocol !== 'https:')) {
    throw new Error('APP_ORIGIN must be an HTTPS origin in production or a local HTTP origin in demo')
  }
  return url.origin
}

function cookiedToken(req, name) {
  return req.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith(name + '='))?.slice(name.length + 1) ?? ''
}

function reply(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

function redirect(res, url) {
  res.writeHead(303, { Location: String(url) })
  res.end()
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'content_type')
  }
  const chunks = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > 8192) throw new HttpError(413, 'too_large')
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
    return data
  } catch {
    throw new HttpError(400, 'invalid_input')
  }
}

function configuredHours(env, key, fallback) {
  const setting = env[key] ?? fallback
  const hours = Number(setting)
  if (!/^[1-9][0-9]{0,2}$/.test(setting) || hours > 168) {
    throw new Error(key + ' must be a whole number from 1 to 168')
  }
  return hours
}

export async function buildServer(env = process.env) {
  const mode = env.APP_MODE ?? 'production'
  if (!['production', 'demo'].includes(mode)) throw new Error('Invalid APP_MODE')
  const demo = mode === 'demo'
  const responseHours = configuredHours(env, 'PATIENT_REPLY_TARGET_HOURS', '24')
  const dueSoonHours = configuredHours(env, 'PATIENT_REPLY_DUE_SOON_HOURS', '2')
  const origin = publicOrigin(env.APP_ORIGIN ?? (demo ? 'http://localhost:3000' : ''), demo)
  const sourcePdf = readFileSync(new URL('../docs/healthcare-ai-capabilities-490.pdf', import.meta.url))
  const assets = new Map([...publicAssets].map(([url, [file, type]]) =>
    [url, [readFileSync(new URL('../public/' + file, import.meta.url)), type]]
  ))
  assets.set('/signin', assets.get('/'))
  let identity
  if (!demo) {
    if (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) throw new Error('OIDC configuration is required')
    const issuer = new URL(env.OIDC_ISSUER)
    if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash) {
      throw new Error('OIDC_ISSUER must be an HTTPS issuer URL')
    }
    identity = await oidc.discovery(issuer, env.OIDC_CLIENT_ID, env.OIDC_CLIENT_SECRET,
      oidc.ClientSecretBasic(env.OIDC_CLIENT_SECRET), { execute: [oidc.enableNonRepudiationChecks], timeout: 10 })
    if (identity.serverMetadata().issuer !== env.OIDC_ISSUER) {
      throw new Error('OIDC_ISSUER must exactly match the provider metadata issuer')
    }
  }
  const exchange = exchangeConfiguration(env, demo, origin)
  const handover = handoverConfiguration(env)
  const db = openDatabase(env.DB_PATH ?? (demo ? './data/demo.sqlite' : './data/operations.sqlite'), mode)
  if (demo) seedDemo(db)

  const sessionName = demo ? 'health_demo' : '__Host-health_session'
  const flowName = '__Host-health_oidc'
  const callback = origin + '/auth/callback'
  const cookie = (name, token, maxAge) =>
    `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${demo ? '' : '; Secure'}`

  function signIn(req, res, user) {
    const token = randomToken()
    const now = Date.now()
    transaction(db, () => {
      db.prepare('DELETE FROM sessions WHERE digest=?').run(digest(cookiedToken(req, sessionName)))
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(digest(token), user.id, now + MAX_SESSION, now)
      audit(db, user, 'signed_in')
    })
    res.setHeader('Set-Cookie', [
      cookie(sessionName, token, MAX_SESSION / 1000),
      ...(!demo ? [cookie(flowName, '', 0)] : [])
    ])
  }

  function getUser(req) {
    const token = cookiedToken(req, sessionName)
    if (!token) return null
    const now = Date.now()
    const session = digest(token)
    const user = db.prepare(`SELECT u.id,u.name,u.role,u.facility,f.name AS facilityName,s.last_seen
      FROM sessions s JOIN users u ON u.id=s.user_id JOIN facilities f ON f.id=u.facility
      WHERE s.digest=? AND s.expires>? AND s.last_seen>? AND u.active=1`)
      .get(session, now, now - IDLE_SESSION)
    if (!user) return null
    if (now - user.last_seen > 60000) db.prepare('UPDATE sessions SET last_seen=? WHERE digest=?').run(now, session)
    delete user.last_seen
    return user
  }

  async function startOidc(req, res) {
    const token = randomToken()
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    const code_challenge = await oidc.calculatePKCECodeChallenge(verifier)
    const url = oidc.buildAuthorizationUrl(identity, {
      redirect_uri: callback, scope: 'openid', state, nonce, code_challenge, code_challenge_method: 'S256'
    })
    db.prepare('INSERT INTO oidc_flows VALUES(?,?,?,?,?)').run(digest(token), state, verifier, nonce, Date.now() + FLOW_TTL)
    res.setHeader('Set-Cookie', cookie(flowName, token, FLOW_TTL / 1000))
    if (req.headers.accept === 'application/json') return reply(res, 200, { authorizationUrl: url.href })
    redirect(res, url)
  }

  async function finishOidc(req, res, url) {
    const token = cookiedToken(req, flowName)
    const flow = db.prepare('DELETE FROM oidc_flows WHERE digest=? RETURNING *').get(digest(token))
    res.setHeader('Set-Cookie', cookie(flowName, '', 0))
    if (!flow || flow.expires <= Date.now()) return redirect(res, '/signin?signin=expired')
    let claims
    try {
      const tokens = await oidc.authorizationCodeGrant(identity, url, {
        pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true
      })
      claims = tokens.claims()
    } catch {
      console.warn('OIDC callback failed validation or token exchange')
      return redirect(res, '/signin?signin=failed')
    }
    if (!claims?.sub || claims.iss !== env.OIDC_ISSUER) return redirect(res, '/signin?signin=failed')
    const user = db.prepare('SELECT * FROM users WHERE issuer=? AND subject=? AND active=1').get(claims.iss, claims.sub)
    if (!user) return redirect(res, '/signin?signin=access')
    signIn(req, res, user)
    redirect(res, '/')
  }

  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 12000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    if (!demo) res.setHeader('Strict-Transport-Security', 'max-age=31536000')

    try {
      if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405, 'method')
      if (req.method === 'POST' && req.headers.origin !== origin) throw new HttpError(403, 'origin')
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new HttpError(400, 'invalid_path')
      const url = new URL(origin + req.url)
      const route = url.pathname
      const asset = assets.get(route)
      if (req.method === 'GET' && asset) {
        res.writeHead(200, { 'Content-Type': asset[1].startsWith('image/') ? asset[1] : asset[1] + '; charset=utf-8' })
        return res.end(asset[0])
      }
      if (req.method === 'GET' && route === '/healthz') {
        db.prepare('SELECT 1').get()
        return reply(res, 200, { status: 'ok' })
      }
      if (req.method === 'GET' && route === '/api/session') return reply(res, 200, { user: getUser(req), demo, handoverAvailable: Boolean(handover) })
      if (!demo && req.method === 'POST' && route === '/auth/start') return await startOidc(req, res)
      if (!demo && req.method === 'GET' && route === '/auth/callback') return await finishOidc(req, res, url)
      if (demo && req.method === 'POST' && route === '/auth/demo') {
        const { role, facility } = await body(req)
        if (!roles.includes(role) || !['meridian', 'harbor'].includes(facility)) throw new HttpError(400, 'invalid_input')
        const user = db.prepare("SELECT * FROM users WHERE issuer='demo' AND role=? AND facility=? AND active=1").get(role, facility)
        if (!user) throw new HttpError(403, 'forbidden')
        signIn(req, res, user)
        return reply(res, 200, { signedIn: true })
      }

      if (!route.startsWith('/api/')) throw new HttpError(404, 'not_found')
      const authorize = () => {
        const current = getUser(req)
        if (!current) throw new HttpError(401, 'unauthenticated')
        return current
      }
      const user = authorize()
      if (req.method === 'POST' && route === '/api/signout') {
        transaction(db, () => {
          db.prepare('DELETE FROM sessions WHERE digest=?').run(digest(cookiedToken(req, sessionName)))
          audit(db, user, 'signed_out')
        })
        res.setHeader('Set-Cookie', cookie(sessionName, '', 0))
        return reply(res, 200, { signedOut: true })
      }
      if (req.method === 'GET' && route === '/api/capabilities/source') {
        if (user.role === 'patient') throw new HttpError(403, 'forbidden')
        res.writeHead(200, { 'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="healthcare-ai-capabilities-490.pdf"' })
        return res.end(sourcePdf)
      }
      if (req.method === 'GET' && route === '/api/overview') {
        const stats = overview(db, user)
        if (user.role === 'patient') {
          stats.referralActions = patientReferralActions(db, user)
          stats.recentConversations = patientRecentConversations(db, user)
        }
        return reply(res, 200, stats)
      }
      if (req.method === 'GET' && route === '/api/conversations') {
        return reply(res, 200, patientConversations(db, user, url.searchParams))
      }
      if (req.method === 'GET' && route === '/api/operations') {
        return reply(res, 200, {
          pending: oldestPendingReferrals(db, user),
          patientFollowUps: patientFollowUpCount(db, user),
          ...routingRecoveryCounts(db, user),
          ...pendingClarificationSummary(db, user),
          ownership: referralOwnershipCounts(db, user),
          ...replyQueueCounts(db, user, responseHours, dueSoonHours),
          ...(user.role === 'reviewer' ? {
            unassignedCorrective: unassignedCorrectiveActions(db, user),
            unavailableRoutingOwners: unavailableRoutingOwnerCount(db, user)
          } : {}),
          scheduling: schedulingSnapshot(db, user),
          exchange: exchangeExceptions(db, user, exchange)
        })
      }
      if (req.method === 'GET' && route === '/api/referrals/missed-replies') {
        return reply(res, 200, replyPerformance(db, user, responseHours, url.searchParams, { missedOnly: true }))
      }
      if (req.method === 'GET' && route === '/api/referrals/reply-performance') {
        return reply(res, 200, replyPerformance(db, user, responseHours, url.searchParams))
      }
      if (req.method === 'GET' && route === '/api/referrals/aging') return reply(res, 200, referralAging(db, user, url.searchParams))
      if (req.method === 'GET' && route === '/api/referral-routing/summary') {
        return reply(res, 200, referralRoutingSummary(db, user))
      }
      if (req.method === 'GET' && route === '/api/referral-routing/report') {
        return reply(res, 200, referralRoutingReport(db, user, url.searchParams))
      }
      if (route === '/api/referral-routing') {
        if (req.method === 'GET') return reply(res, 200, readReferralRouting(db, user, url.searchParams.get('service')))
        return reply(res, 200, changeReferralRouting(db, user, await body(req)))
      }
      if (req.method === 'GET' && route === '/api/referrals') return reply(res, 200, queue(db, user, url.searchParams, responseHours, dueSoonHours))
      if (req.method === 'POST' && route === '/api/referrals') return reply(res, 201, submit(db, user, await body(req)))
      if (req.method === 'GET' && route === '/api/exchange') return reply(res, 200, exchangeQueue(db, user, exchange, url.searchParams))
      if (req.method === 'GET' && route === '/api/exchange/summary') return reply(res, 200, exchangeExceptions(db, user, exchange))
      if (req.method === 'GET' && route === '/api/audit') return reply(res, 200, auditFeed(db, user, url.searchParams))
      if (req.method === 'GET' && route === '/api/complaints') return reply(res, 200, listComplaints(db, user, url.searchParams))
      if (req.method === 'POST' && route === '/api/complaints') return reply(res, 201, submitComplaint(db, user, await body(req)))
      if (req.method === 'GET' && route === '/api/incidents') return reply(res, 200, listIncidents(db, user, url.searchParams))
      if (req.method === 'POST' && route === '/api/incidents') return reply(res, 201, submitIncident(db, user, await body(req)))
      if (req.method === 'GET' && route === '/api/incident-patterns') return reply(res, 200, listIncidentPatterns(db, user, url.searchParams))
      if (req.method === 'GET' && route === '/api/corrective-actions') return reply(res, 200, listCorrectiveActions(db, user, url.searchParams))
      if (req.method === 'POST' && route === '/api/corrective-actions') return reply(res, 201, createCorrectiveAction(db, user, await body(req)))
      if (req.method === 'GET' && route === '/api/audit-samples') return reply(res, 200, listAuditSamples(db, user, url.searchParams))
      if (req.method === 'POST' && route === '/api/audit-samples') return reply(res, 201, createAuditSample(db, user, await body(req)))
      if (req.method === 'GET' && route === '/api/quality-measures') return reply(res, 200, qualityMeasures(db, user, url.searchParams))
      if (req.method === 'GET' && route === '/api/quality-measures/evidence') {
        const evidence = qualityEvidence(db, user, url.searchParams)
        res.setHeader('Content-Disposition', 'attachment; filename="careops-quality-evidence.json"')
        return reply(res, 200, evidence)
      }

      if (route === '/api/inbox') {
        if (req.method === 'GET') return reply(res, 200, inbox(db, user, url.searchParams))
        return reply(res, 200, updateInbox(db, user, await body(req)))
      }

      if (route === '/api/directory') {
        if (req.method === 'GET') return reply(res, 200, readDirectory(db, user))
        return reply(res, 200, updateServiceProfile(db, user, await body(req)))
      }

      if (route === '/api/directory/providers') {
        if (req.method === 'GET') return reply(res, 200, readProviders(db, user))
        return reply(res, 200, saveProvider(db, user, await body(req)))
      }

      if (route === '/api/appointments') {
        if (req.method === 'GET') return reply(res, 200, listAppointments(db, user, url.searchParams))
        return reply(res, 200, changeAppointment(db, user, await body(req)))
      }
      if (route === '/api/appointment-slots') {
        if (req.method === 'GET') return reply(res, 200, listSlots(db, user, url.searchParams))
        return reply(res, 200, changeSlot(db, user, await body(req)))
      }
      if (route === '/api/appointment-waitlist') {
        if (req.method === 'GET') return reply(res, 200, waitlist(db, user, url.searchParams))
        return reply(res, 200, changeWaitlist(db, user, await body(req)))
      }

      const [, api, entity, id, operation, extra] = route.split('/')
      if (api === 'api' && entity === 'appointments' && operation === 'calendar' && extra === undefined && req.method === 'GET') {
        const calendar = appointmentCalendar(db, user, id, url.searchParams.get('lang'))
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': 'attachment; filename="careops-appointment.ics"' })
        return res.end(calendar)
      }
      if (api === 'api' && entity === 'audit-samples' && id && referralId.test(id) && extra === undefined) {
        if (req.method === 'GET' && operation === undefined) return reply(res, 200, readAuditSample(db, user, id))
        if (req.method === 'POST' && operation && referralId.test(operation)) {
          return reply(res, 200, saveAuditFinding(db, user, id, operation, await body(req)))
        }
      }
      if (api === 'api' && entity === 'corrective-actions' && id && referralId.test(id) && operation === undefined) {
        if (req.method === 'GET') return reply(res, 200, readCorrectiveAction(db, user, id))
        if (req.method === 'POST') return reply(res, 200, changeCorrectiveAction(db, user, id, await body(req)))
      }
      if (api === 'api' && entity === 'incidents' && id && referralId.test(id) &&
          operation === 'action-options' && extra === undefined && req.method === 'GET') {
        return reply(res, 200, correctiveActionOptions(db, user, id))
      }
      if (api === 'api' && entity === 'incidents' && id && referralId.test(id) && operation === undefined) {
        if (req.method === 'GET') return reply(res, 200, readIncident(db, user, id))
        if (req.method === 'POST') return reply(res, 200, changeIncident(db, user, id, await body(req)))
      }
      if (api === 'api' && entity === 'complaints' && id && referralId.test(id) && operation === undefined) {
        if (req.method === 'GET') return reply(res, 200, readComplaint(db, user, id))
        if (req.method === 'POST') return reply(res, 200, changeComplaint(db, user, id, await body(req)))
      }
      if (api === 'api' && entity === 'referrals' && id && referralId.test(id) && extra === undefined) {
        if (req.method === 'GET' && operation === undefined) {
          const row = getReferral(db, user, id)
          if (user.role === 'patient') {
            const sharing = exchangeStatus(db, user, id, exchange)
            if (sharing.enabled) row.sharing = { consent: sharing.consent.state, delivery: sharing.delivery.state }
          }
          return reply(res, 200, row)
        }
        if (req.method === 'POST' && operation === 'handover') {
          await body(req)
          return reply(res, 200, await draftHandover(db, authorize, id, handover))
        }
        if (operation === 'exchange') {
          if (req.method === 'GET') return reply(res, 200, exchangeStatus(db, user, id, exchange))
          const input = await body(req)
          if (input.action === 'send') return reply(res, 200, await dispatchReferral(db, authorize, id, exchange, input))
          return reply(res, 200, changeConsent(db, user, id, exchange, input))
        }
        if (operation === 'messages') {
          if (req.method === 'GET') return reply(res, 200, messageList(db, user, id, url.searchParams, responseHours, dueSoonHours))
          return reply(res, 201, sendMessage(db, user, id, await body(req)))
        }
        if (req.method === 'POST' && operation === 'transition') {
          return reply(res, 200, transition(db, user, id, await body(req)))
        }
        if (req.method === 'POST' && operation === 'ownership') {
          return reply(res, 200, changeReferralOwnership(db, user, id, await body(req)))
        }
        if (req.method === 'POST' && operation === 'fhir') {
          const resource = exportReferral(db, user, id)
          res.writeHead(200, {
            'Content-Type': 'application/fhir+json; charset=utf-8',
            'Content-Disposition': `attachment; filename="referral-${id}.json"`
          })
          return res.end(JSON.stringify(resource, null, 2))
        }
      }

      throw new HttpError(404, 'not_found')
    } catch (error) {
      if (res.destroyed) return
      if (error instanceof HttpError) {
        if (error.status === 413) res.setHeader('Connection', 'close')
        return reply(res, error.status, { error: error.message })
      }
      console.error('Unexpected request failure', { error: error.code || error.name })
      reply(res, 500, { error: 'server_error' })
    }
  })
  const cleanup = setInterval(() => {
    const now = Date.now()
    try {
      db.prepare('DELETE FROM sessions WHERE expires<=? OR last_seen<=?').run(now, now - IDLE_SESSION)
      db.prepare('DELETE FROM oidc_flows WHERE expires<=?').run(now)
    } catch {
      console.error('Expired-session cleanup failed')
    }
  }, 60000).unref()
  server.on('close', () => { clearInterval(cleanup); db.close() })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077)
  const host = process.env.HOST || '127.0.0.1'
  if (process.env.APP_MODE === 'demo' && !['127.0.0.1', '::1'].includes(host)) {
    throw new Error('Demo binds only to loopback')
  }
  const server = await buildServer()
  server.listen(Number(process.env.PORT || 3000), host, () => console.log('Healthcare operations server listening'))
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close())
  }
}
