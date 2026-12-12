import { createHash } from 'node:crypto'
import { audit, transaction } from './database.js'
import { allow, findReferral, HttpError, referralId, serviceRequest } from './referrals.js'

const timeout = 8000
const lease = 30000
const facilityDeliveries = `WITH facility_deliveries AS (
  SELECT d.referral,r.service,d.attempts,d.updated,
    CASE WHEN d.state='sending' AND d.started<=? THEN 'retryable' ELSE d.state END AS status,
    COALESCE(c.state,'not_granted') AS consentState
  FROM referral_deliveries d JOIN referrals r ON r.id=d.referral
  LEFT JOIN referral_sharing_consent c ON c.referral=d.referral AND c.recipient=d.recipient
  WHERE d.recipient=? AND r.facility=?
)`

function recipientKey(facility, name, endpoint, system) {
  return createHash('sha256').update(JSON.stringify([facility, name, endpoint, system])).digest('hex')
}

export function exchangeConfiguration(env, demo, origin) {
  if (demo) return { demo: true, name: 'Demo receiving clinic', system: 'https://demo.invalid/referral-id' }
  if (!env.FHIR_EXCHANGE_BASE_URL) return null
  const base = new URL(env.FHIR_EXCHANGE_BASE_URL)
  const name = env.FHIR_EXCHANGE_RECIPIENT?.trim()
  const facility = env.FHIR_EXCHANGE_FACILITY
  const token = env.FHIR_EXCHANGE_TOKEN
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
      !name || name.length > 120 || !/^[a-z0-9][a-z0-9-]{1,49}$/.test(facility ?? '') ||
      !token || !/^[A-Za-z0-9._~+\/=-]+$/.test(token)) {
    throw new Error('FHIR exchange requires an HTTPS base, recipient name, valid facility, and bearer token')
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const endpoint = new URL('ServiceRequest', base).href
  const system = origin + '/fhir/referrals'
  const metadata = new URL('metadata', base).href
  return { facility, name, token, endpoint, metadata, system, key: recipientKey(facility, name, endpoint, system) }
}

function recipient(config, user) {
  if (!config) return null
  if (config.demo) {
    return { ...config, key: recipientKey(user.facility, config.name, 'demo', config.system) }
  }
  return config.facility === user.facility ? config : null
}

function requireRecipient(config, user, input) {
  const target = recipient(config, user)
  if (!target) throw new HttpError(409, 'exchange_unavailable')
  if (input.recipient !== target.key) throw new HttpError(409, 'exchange_changed')
  return target
}

function consent(db, id, key) {
  return db.prepare('SELECT state,version,changed FROM referral_sharing_consent WHERE referral=? AND recipient=?')
    .get(id, key) ?? { state: 'not_granted', version: 0, changed: null }
}

function delivery(db, id, key) {
  const row = db.prepare('SELECT * FROM referral_deliveries WHERE referral=? AND recipient=?').get(id, key)
  if (!row) return { state: 'unsent', attempts: 0, updated: null, receipt: null, error: null }
  const expired = row.state === 'sending' && Date.now() - row.started >= lease
  return {
    state: expired ? 'retryable' : row.state,
    attempts: row.attempts,
    updated: row.updated,
    receipt: row.receipt,
    error: expired ? 'delivery_unconfirmed' : row.error
  }
}

export function exchangeStatus(db, user, id, config) {
  allow(user, 'patient', 'coordinator', 'reviewer')
  const referral = findReferral(db, user, id)
  const target = recipient(config, user)
  if (!target) return { enabled: false }
  return {
    enabled: true,
    canSend: user.role === 'reviewer' && referral.status === 'approved',
    recipient: { key: target.key, name: target.name, demo: Boolean(target.demo) },
    consent: consent(db, id, target.key),
    delivery: delivery(db, id, target.key)
  }
}

export function exchangeQueue(db, user, config, query) {
  allow(user, 'coordinator', 'reviewer')
  const target = recipient(config, user)
  if (!target) return { enabled: false, rows: [], hasNext: false }
  const status = query.get('status') || ''
  const consentFilter = query.get('consent') || ''
  const sort = query.get('sort') || 'newest'
  const search = (query.get('ref') ?? '').trim().toLowerCase()
  const ref = search.replace(/^#/, '')
  const page = Number(query.get('page') ?? 1)
  if ((status && !['sending', 'retryable', 'rejected', 'delivered'].includes(status)) ||
      !['', 'granted', 'needed'].includes(consentFilter) ||
      !['newest', 'oldest'].includes(sort) ||
      (search && !/^[a-f0-9]{8}$/.test(ref) && !referralId.test(ref)) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  const conditions = []
  const parameters = [Date.now() - lease, target.key, user.facility]
  if (status) {
    conditions.push('status=?')
    parameters.push(status)
  }
  if (ref) {
    conditions.push('referral LIKE ?')
    parameters.push(ref + '%')
  }
  if (consentFilter) conditions.push(consentFilter === 'granted' ? "consentState='granted'" : "consentState<>'granted'")
  const rows = db.prepare(`
    ${facilityDeliveries}
    SELECT * FROM facility_deliveries ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
    ORDER BY updated ${sort === 'oldest' ? 'ASC' : 'DESC'},referral LIMIT 13 OFFSET ?
  `).all(...parameters, (page - 1) * 12)
  return { enabled: true, rows: rows.slice(0, 12), hasNext: rows.length > 12 }
}

export function exchangeExceptions(db, user, config) {
  allow(user, 'coordinator', 'reviewer')
  const target = recipient(config, user)
  if (!target) return null
  const checked = Date.now()
  const counts = db.prepare(`${facilityDeliveries}
    SELECT COUNT(CASE WHEN status='retryable' THEN 1 END) AS retryable,
      COUNT(CASE WHEN status='retryable' AND consentState='granted' THEN 1 END) AS retryableConsentGranted,
      COUNT(CASE WHEN status='retryable' AND consentState<>'granted' THEN 1 END) AS retryableConsentNeeded,
      MIN(CASE WHEN status='retryable' THEN updated END) AS oldestUnconfirmedUpdate,
      COUNT(CASE WHEN status='rejected' THEN 1 END) AS rejected
    FROM facility_deliveries`).get(checked - lease, target.key, user.facility)
  return { ...counts, asOf: new Date(checked).toISOString() }
}

export function changeConsent(db, user, id, config, input) {
  allow(user, 'patient')
  const target = requireRecipient(config, user, input)
  const state = input.action === 'grant' ? 'granted' : input.action === 'withdraw' ? 'withdrawn' : null
  if (!state || input.confirm !== true) throw new HttpError(400, 'invalid_input')
  return transaction(db, () => {
    findReferral(db, user, id)
    const current = consent(db, id, target.key)
    if (current.state === state) return current
    if (input.version !== current.version || (state === 'withdrawn' && current.state !== 'granted')) {
      throw new HttpError(409, 'exchange_changed')
    }
    const record = { state, version: current.version + 1, changed: new Date().toISOString() }
    db.prepare(`INSERT INTO referral_sharing_consent VALUES(?,?,?,?,?)
      ON CONFLICT(referral,recipient) DO UPDATE SET state=excluded.state,version=excluded.version,changed=excluded.changed`)
      .run(id, target.key, record.state, record.version, record.changed)
    audit(db, user, state === 'granted' ? 'sharing_granted' : 'sharing_withdrawn', id)
    return record
  })
}

export async function verifyConditionalCreate(target) {
  if (target.demo) return
  let statement
  try {
    const response = await fetch(target.metadata, {
      redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: 'Bearer ' + target.token, Accept: 'application/fhir+json' }
    })
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {})
      throw new HttpError(502, 'exchange_recipient_unavailable')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 1024 * 1024) throw new HttpError(502, 'exchange_incompatible')
      chunks.push(chunk)
    }
    statement = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(502, 'exchange_recipient_unavailable')
  }
  const supported = statement?.resourceType === 'CapabilityStatement' && statement.fhirVersion === '4.0.1' &&
    Array.isArray(statement.rest) && statement.rest.some(rest =>
      rest?.mode === 'server' && Array.isArray(rest.resource) && rest.resource.some(resource =>
        resource?.type === 'ServiceRequest' && resource.conditionalCreate === true &&
        Array.isArray(resource.interaction) && resource.interaction.some(entry => entry?.code === 'create')
      )
    )
  if (!supported) throw new HttpError(502, 'exchange_incompatible')
}

async function sendToRecipient(target, resource) {
  if (target.demo) return { state: 'delivered', receipt: 'demo-' + resource.identifier[0].value, error: null }
  const filter = new URLSearchParams({ identifier: target.system + '|' + resource.identifier[0].value })
  try {
    const response = await fetch(target.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: {
        Authorization: 'Bearer ' + target.token,
        'Content-Type': 'application/fhir+json',
        Accept: 'application/fhir+json',
        Prefer: 'return=minimal',
        'If-None-Exist': filter.toString()
      },
      body: JSON.stringify(resource)
    })
    void response.body?.cancel().catch(() => {})
    if (response.status === 200 || response.status === 201) {
      const location = response.headers.get('location') ?? response.headers.get('content-location')
      const remote = location && new URL(location, target.endpoint)
      const receipt = remote && remote.href.startsWith(target.endpoint + '/') &&
        /^([A-Za-z0-9.-]{1,64})(?:\/_history\/[A-Za-z0-9.-]{1,64})?$/.exec(remote.href.slice(target.endpoint.length + 1))
      if (receipt) return { state: 'delivered', receipt: receipt[1], error: null }
      return { state: 'retryable', receipt: null, error: 'delivery_unconfirmed' }
    }
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500
    return {
      state: retryable ? 'retryable' : 'rejected',
      receipt: null,
      error: retryable ? 'delivery_unconfirmed' : 'delivery_rejected'
    }
  } catch {
    return { state: 'retryable', receipt: null, error: 'delivery_unconfirmed' }
  }
}

export async function dispatchReferral(db, authorize, id, config, input) {
  const user = authorize()
  allow(user, 'reviewer')
  const target = requireRecipient(config, user, input)
  if (input.confirm !== true) throw new HttpError(400, 'invalid_input')
  if (input.simulateUnconfirmed !== undefined && (!target.demo || input.simulateUnconfirmed !== true)) {
    throw new HttpError(400, 'invalid_input')
  }

  function checkDispatch() {
    const row = findReferral(db, user, id)
    const previous = delivery(db, id, target.key)
    if (previous.state === 'delivered') return null
    if (previous.state === 'sending') throw new HttpError(409, 'exchange_in_progress')
    const permission = consent(db, id, target.key)
    if (permission.state !== 'granted' || input.version !== permission.version) {
      throw new HttpError(409, 'exchange_consent_required')
    }
    if (row.status !== 'approved') throw new HttpError(409, 'approval_required')
    return { row, previous }
  }

  if (!checkDispatch()) return delivery(db, id, target.key)
  await verifyConditionalCreate(target)
  const job = transaction(db, () => {
    const current = authorize()
    allow(current, 'reviewer')
    if (current.id !== user.id || current.facility !== user.facility) throw new HttpError(403, 'forbidden')
    const dispatch = checkDispatch()
    if (!dispatch) return null
    const { row, previous } = dispatch
    const resource = serviceRequest(db, row)
    delete resource.id
    resource.status = 'active'
    resource.identifier = [{ system: target.system, value: id }]
    const attempt = previous.attempts + 1
    db.prepare(`INSERT INTO referral_deliveries VALUES(?,?,'sending',?,?,?,NULL,NULL)
      ON CONFLICT(referral,recipient) DO UPDATE SET state='sending',attempts=excluded.attempts,
        started=excluded.started,updated=excluded.updated,receipt=NULL,error=NULL`)
      .run(id, target.key, attempt, Date.now(), new Date().toISOString())
    audit(db, user, 'fhir_dispatch_started', id)
    return { resource, attempt }
  })
  if (!job) return delivery(db, id, target.key)

  const result = input.simulateUnconfirmed && job.attempt === 1
    ? { state: 'retryable', receipt: null, error: 'delivery_unconfirmed' }
    : await sendToRecipient(target, job.resource)
  return transaction(db, () => {
    const update = db.prepare(`UPDATE referral_deliveries SET state=?, updated=?, receipt=?, error=?
      WHERE referral=? AND recipient=? AND state='sending' AND attempts=?`)
      .run(result.state, new Date().toISOString(), result.receipt, result.error, id, target.key, job.attempt)
    if (update.changes) audit(db, user, result.state === 'delivered' ? 'fhir_dispatch_delivered'
      : result.state === 'rejected' ? 'fhir_dispatch_rejected' : 'fhir_dispatch_unconfirmed', id)
    return delivery(db, id, target.key)
  })
}
