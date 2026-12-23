const route = '#demo-guide'
const roles = ['patient', 'coordinator', 'reviewer']
const facilities = ['meridian', 'harbor']
const referralPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

const stages = [
  ['create', 'patient', 'guideCreate', 'guideCreateDetail'],
  ['clarify', 'coordinator', 'requestInformation', 'guideClarifyDetail'],
  ['reply', 'patient', 'respondToRequest', 'guideReplyDetail'],
  ['approve', 'reviewer', 'approve', 'guideApproveDetail'],
  ['book', 'patient', 'bookAppointment', 'guideBookDetail'],
  ['consent', 'patient', 'grantConsent', 'guideConsentDetail'],
  ['deliver', 'reviewer', 'sendExchange', 'guideDeliverDetail'],
  ['audit', 'reviewer', 'auditReferenceLink', 'guideAuditDetail']
]

export function demoSignInSelection(params) {
  const role = params.get('role')
  const facility = params.get('facility')
  return {
    role: roles.includes(role) ? role : 'patient',
    facility: facilities.includes(facility) ? facility : 'meridian'
  }
}

export function demoGuideSignIn(role, facility) {
  return '/signin?' + new URLSearchParams({ workspace: role === 'patient' ? 'patient' : 'staff', role, facility }) + route
}

function nextStage(row, exchange) {
  if (!row) return 'create'
  if (row.status === 'needs_info') return 'reply'
  if (row.status === 'submitted') return row.clarifications.length ? 'approve' : 'clarify'
  if (exchange?.delivery?.state === 'delivered') return 'audit'
  // The staff referral detail exposes booking events. The patient also sees the current booking.
  const lastBooking = row.timeline.find(event =>
    ['appointment_booked', 'appointment_rescheduled', 'appointment_cancelled'].includes(event.action))
  if (!row.appointment && (!lastBooking || lastBooking.action === 'appointment_cancelled')) return 'book'
  return exchange?.consent?.state === 'granted' ? 'deliver' : 'consent'
}

export function createDemoGuide({ user, language, number, t, escape, request, button, auditRoute, exchangeRoute }) {
  const storageKey = () => 'careops-demo-referral:' + user().facility

  const reviewKey = () => 'careops-demo-review:' + user().facility
  const readReview = () => JSON.parse(sessionStorage.getItem(reviewKey()))
  const writeReview = review => sessionStorage.setItem(reviewKey(), JSON.stringify(review))

  function save(referral) {
    sessionStorage.setItem(storageKey(), referral)
    const review = readReview()
    if (review?.outcome === 'running') writeReview({ ...review, referral })
  }

  function reviewAction(action, stage) {
    const review = readReview()
    if (action === 'start' && !review && stage === 'create') {
      writeReview({ started: Date.now(), language: language(), outcome: 'running', stage, assistance: [] })
    } else if (review?.outcome === 'running') {
      if (action === 'flag' && !review.assistance.includes(stage)) {
        writeReview({ ...review, assistance: [...review.assistance, stage] })
      } else if (action === 'complete' || action === 'stop') {
        const seconds = Math.max(0, Math.round((Date.now() - review.started) / 1000))
        writeReview({ ...review, stage, seconds, outcome: action === 'complete' ? 'completed' : 'stopped' })
      }
    }
  }

  function reviewPanel(review, stage, { verified = false } = {}) {
    const control = (label, action, style = 'secondary', disabled = false) =>
      button(label, style, `data-guide-review-action="${action}" data-stage="${stage}"${disabled ? ' disabled' : ''}`)
    const heading = `<h2 id="guide-review-title" tabindex="-1">${t('guideReview')}</h2>`
    if (!review) return `<section class="card demo-guide demo-review-panel" data-guide-review="ready" aria-labelledby="guide-review-title">
      ${heading}<p>${t('guideReviewIntro')}</p>${control('guideReviewStart', 'start')}</section>`
    if (review.outcome === 'running') {
      return `<section class="card demo-guide demo-review-panel" data-guide-review="running" aria-labelledby="guide-review-title">
        ${heading}<p>${t(verified ? 'guideReviewAuditReady' : 'guideReviewRunning')}</p>
        <div class="schedule-actions">
          ${verified ? control('guideReviewComplete', 'complete', 'primary') : ''}
          ${control(review.assistance.includes(stage) ? 'guideReviewFlagged' : 'guideReviewFlag', 'flag', 'secondary', review.assistance.includes(stage))}
          ${control('guideReviewStop', 'stop')}
        </div>
      </section>`
    }
    const duration = new Intl.NumberFormat(language(), { style: 'unit', unit: 'second', unitDisplay: 'long' }).format(review.seconds)
    const stageLabel = key => t(stages.find(([stageId]) => stageId === key)[2])
    const csv = [
      'language,outcome,elapsed_seconds,last_stage,stages_requiring_help',
      [review.language, review.outcome, review.seconds, review.stage, review.assistance.join('|')].join(',')
    ].join('\r\n') + '\r\n'
    return `<section class="card demo-guide demo-review-panel" data-guide-review="${review.outcome}" aria-labelledby="guide-review-title">
      ${heading}
      <p>${t(review.outcome === 'completed' ? 'guideReviewCompleted' : 'guideReviewStopped')} · ${escape(duration)}</p>
      <p>${t('guideReviewLastStage')} · ${stageLabel(review.stage)}</p>
      <p>${t('guideReviewHelpStages')} · ${review.assistance.map(stageLabel).join(' · ') || number(0)}</p>
      <a class="button secondary" data-guide-review-csv download="careops-demo-review.csv"
        href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}">${t('guideReviewDownload')}</a></section>`
  }

  function auditReview(reference, rows) {
    const review = readReview()
    if (!review?.referral || reference !== review.referral ||
        !rows.some(row => row.referral === reference && row.action === 'fhir_dispatch_delivered')) return ''
    return reviewPanel(review, 'audit', { verified: true })
  }

  async function view() {
    const role = user().role
    if (!roles.includes(role)) {
      return `<section class="card demo-guide"><p>${t('guidePatientStart')}</p>
        ${button('patient', 'primary', 'data-guide-switch="patient"')}</section>`
    }
    const saved = sessionStorage.getItem(storageKey()) ?? ''
    let row = null
    let exchange = null
    if (referralPattern.test(saved)) {
      try {
        row = await request('/api/referrals/' + saved)
      } catch (error) {
        if (error.message !== 'not_found') throw error
      }
      if (row?.status === 'approved') exchange = await request('/api/referrals/' + saved + '/exchange')
    }

    const stage = nextStage(row, exchange)
    const needsRetry = stage === 'deliver' && exchange?.delivery?.state === 'retryable' && role === 'reviewer'
    const review = readReview()
    const [, neededRole, title, detail] = stages.find(([key]) => key === stage)
    const ref = row ? escape(row.id) : ''
    let action
    if (neededRole !== role) {
      action = `<p class="muted">${t('guideSwitchHelp')}</p>
        ${button(neededRole, 'primary', `data-guide-switch="${neededRole}"`)}`
    } else if (stage === 'create') {
      action = button('guideCreate', 'primary', 'data-guide-create')
    } else if (stage === 'book') {
      action = button(title, 'primary', `data-schedule-action="book" data-referral="${ref}"`)
    } else if (stage === 'consent' || stage === 'deliver') {
      action = `<div class="schedule-actions">
        ${button(needsRetry ? 'retryExchange' : 'referralExchange', 'primary', `data-referral-exchange="${ref}" data-guide-exchange`)}
        ${needsRetry ? `<a class="button secondary" href="#${escape(exchangeRoute({ status: 'retryable', ref: row.id }))}">${t('unconfirmedDeliveries')}</a>` : ''}
      </div>`
    } else if (stage === 'audit') {
      action = `<a class="button primary" href="#${escape(auditRoute(row.id))}">${t(title)}</a>`
    } else {
      action = button('view', 'primary', `data-open="${ref}"`)
    }

    return `<div class="demo-guide-layout">
      <div class="demo-guide-main">
        <section class="card demo-guide" data-guide-stage="${stage}" aria-labelledby="guide-step-title">
          <header class="demo-guide-header">
            <span class="demo-pill">${t('demo')}</span>
            ${row ? `<bdi class="ref" title="${ref}" data-guide-reference="${ref}">#${escape(row.id.slice(0, 8).toUpperCase())}</bdi>` : ''}
          </header>
          <h2 id="guide-step-title" tabindex="-1">${t(title)}</h2>
          <p>${t(needsRetry ? 'guideDeliveryUnconfirmed' : detail)}</p>
          ${saved && !row ? `<p class="muted">${t('guidePreviousUnavailable')}</p>` : ''}
          ${exchange && !exchange.enabled ? `<p class="muted">${t('exchange_unavailable')}</p>` : action}
          ${stage === 'book' || stage === 'deliver' ? `<details><summary>${t('guideRecovery')}</summary>
            <p>${t(stage === 'book' ? 'guideSlotRecovery' : 'guideDeliveryRecovery')}</p></details>` : ''}
          ${stage === 'audit' && neededRole === role && review?.outcome !== 'running' ? `<div class="demo-guide-restart">
            ${button('guideRestart', 'secondary', 'data-guide-switch="patient" data-guide-restart')}</div>` : ''}
        </section>
        ${review || (stage === 'create' && role === 'patient') ? reviewPanel(review, stage) : ''}
      </div>
      <section class="card demo-guide" aria-labelledby="guide-sequence-title">
        <h2 id="guide-sequence-title">${t('guideSteps')}</h2>
        <ol class="demo-guide-steps">${stages.map(([key, stageRole, label]) => `<li${stage === key ? ' aria-current="step"' : ''}>
          <strong>${t(label)}</strong><span>${t(stageRole)}</span></li>`).join('')}</ol>
      </section>
    </div>`
  }

  function restart() {
    sessionStorage.removeItem(storageKey())
    sessionStorage.removeItem(reviewKey())
  }

  return { view, save, restart, reviewAction, auditReview }
}
