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

export function createDemoGuide({ user, t, escape, request, button, auditRoute }) {
  const storageKey = () => 'careops-demo-referral:' + user().facility

  function save(referral) {
    sessionStorage.setItem(storageKey(), referral)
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
      action = button('referralExchange', 'primary', `data-referral-exchange="${ref}" data-guide-exchange`)
    } else if (stage === 'audit') {
      action = `<a class="button primary" href="#${escape(auditRoute(row.id))}">${t(title)}</a>`
    } else {
      action = button('view', 'primary', `data-open="${ref}"`)
    }

    return `<div class="demo-guide-layout">
      <section class="card demo-guide" data-guide-stage="${stage}" aria-labelledby="guide-step-title">
        <header class="demo-guide-header">
          <span class="demo-pill">${t('demo')}</span>
          ${row ? `<bdi class="ref" title="${ref}" data-guide-reference="${ref}">#${escape(row.id.slice(0, 8).toUpperCase())}</bdi>` : ''}
        </header>
        <h2 id="guide-step-title" tabindex="-1">${t(title)}</h2>
        <p>${t(detail)}</p>
        ${saved && !row ? `<p class="muted">${t('guidePreviousUnavailable')}</p>` : ''}
        ${exchange && !exchange.enabled ? `<p class="muted">${t('exchange_unavailable')}</p>` : action}
        ${stage === 'book' || stage === 'deliver' ? `<details><summary>${t('guideRecovery')}</summary>
          <p>${t(stage === 'book' ? 'guideSlotRecovery' : 'guideDeliveryRecovery')}</p></details>` : ''}
        ${stage === 'audit' && neededRole === role ? `<div class="demo-guide-restart">
          ${button('guideRestart', 'secondary', 'data-guide-switch="patient" data-guide-restart')}</div>` : ''}
      </section>
      <section class="card demo-guide" aria-labelledby="guide-sequence-title">
        <h2 id="guide-sequence-title">${t('guideSteps')}</h2>
        <ol class="demo-guide-steps">${stages.map(([key, stageRole, label]) => `<li${stage === key ? ' aria-current="step"' : ''}>
          <strong>${t(label)}</strong><span>${t(stageRole)}</span></li>`).join('')}</ol>
      </section>
    </div>`
  }

  return { view, save, restart: () => sessionStorage.removeItem(storageKey()) }
}
