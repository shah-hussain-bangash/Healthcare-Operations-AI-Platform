import { icon } from './icons.js'
import { ar, en } from './copy.js'
import { capabilityArea, capabilityAreas, capabilityCatalogCsv, capabilityCoverage, catalogFilters, catalogSourcePages, catalogURL, coverageCounts, coverageFilters, remainingCapabilitiesByArea, selectCapabilities } from './catalog.js'
import { facilityDirectory } from './directory.js'
import { patientComplaints } from './complaints.js'
import { safetyIncidents } from './incidents.js'
import { correctiveActions } from './corrective-actions.js'
import { clinicalAuditSamples } from './audit-samples.js'
import { safetyQualityMeasures } from './quality-measures.js'
import { patientInbox } from './inbox.js'
import { appointmentDetailsURL, scheduling } from './scheduling.js'
import { replyPerformanceCsv } from './reply-performance.js'
import { createDemoGuide, demoGuideSignIn, demoSignInSelection } from './demo-guide.js'

const app = document.querySelector('#app')
const toast = document.querySelector('#notice')
const services = ['cardiology', 'orthopedics', 'neurology', 'endocrinology', 'general']
const statuses = ['submitted', 'needs_info', 'approved']
const deliveryStatuses = ['sending', 'retryable', 'rejected', 'delivered']
const ownershipQueues = { mine: 'myAssignedReferrals', unassigned: 'unassignedReferrals', escalated: 'escalatedReferrals' }


const session = { user: null, demo: false }
let lang = localStorage.getItem('careops-language') === 'ar' ? 'ar' : 'en'
const textSizes = { standard: 'textSizeStandard', large: 'textSizeLarge', extra: 'textSizeExtra' }
const savedTextSize = localStorage.getItem('careops-text-size')
let textSize = Object.hasOwn(textSizes, savedTextSize) ? savedTextSize : 'standard'
let renderId = 0
let toastTimer
let catalogCache
let auditTrail = []
let auditBefore = null
let auditFilterKey = ''

const t = (key) => (lang === 'ar' ? ar : en)[key] ?? en[key] ?? key
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char])
const number = (value) => new Intl.NumberFormat(lang).format(value)
const date = (value) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const timeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone
const appointmentZone = () => `<p class="muted time-zone">${t('timesInZone')} <bdi>${escape(timeZone())}</bdi></p>`
const patient = () => session.user?.role === 'patient'
const operationsStaff = () => ['reviewer', 'coordinator'].includes(session.user?.role)
const clinicalReviewer = () => session.user?.role === 'reviewer'
const canUseComplaints = () => patient() || operationsStaff()
const showAudit = () => ['reviewer', 'auditor'].includes(session.user?.role)
const option = (value, label, selected) =>
  `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`
const facilityLabel = () => session.demo ? t(session.user.facility) : session.user.facilityName
const referralStatus = status => t(patient() && statuses.includes(status) ? 'patient_' + status : status)
const badge = status => `<span class="badge ${escape(status)}">${referralStatus(status)}</span>`
const button = (label, classes, attributes = '') => `<button type="button" class="button ${classes}" ${attributes}>${t(label)}</button>`

function waitDuration(hours) {
  if (hours < 1) return t('waitlistUnderHour')
  const unit = hours < 24 ? 'hour' : 'day'
  const amount = unit === 'hour' ? hours : Math.floor(hours / 24)
  return new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'long' }).format(amount)
}

function clarificationWaitHours(responded, asOf) {
  return Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(responded)) / 3600000))
}

function clarificationWait(responded, asOf) {
  const hours = clarificationWaitHours(responded, asOf)
  return hours < 1 ? t('clarificationWaitingUnderHour')
    : t('clarificationWaitingFor').replace('{duration}', waitDuration(hours))
}

function notify(message, error = false) {
  clearTimeout(toastTimer)
  toast.textContent = message
  toast.classList.toggle('problem', error)
  toast.classList.add('visible')
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 4900)
}

async function request(url, payload, file = false) {
  const currentUser = session.user
  const options = payload === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  }
  const response = await fetch(url, options).catch(() => { throw new Error('server_error') })
  if (response.status === 401) {
    if (session.user !== currentUser) throw new Error('sessionExpired')
    session.user = null
    render()
    throw new Error('sessionExpired')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(data.error || 'server_error')
  }
  return file ? response.blob() : response.json()
}

function showError(error, form) {
  const translation = t(error.message)
  const message = translation === error.message ? t('server_error') : translation
  const alert = form?.closest('dialog[open], [data-referral-panel], #demo-form')?.querySelector('.form-error')
  if (!alert) return notify(message, true)
  alert.hidden = false
  alert.textContent = message
  alert.focus()
}

async function commit(form, run) {
  if (form.getAttribute('aria-busy') === 'true') return
  const controls = Array.from(form.querySelectorAll('button, input, textarea, select')).filter(control => !control.disabled)
  for (const control of controls) control.disabled = true
  const alert = form.closest('dialog, [data-referral-panel], #demo-form')?.querySelector('.form-error')
  if (alert) alert.hidden = true
  form.setAttribute('aria-busy', 'true')
  try { await run() } catch (error) { if (form.isConnected) showError(error, form) }
  finally {
    for (const control of controls) control.disabled = false
    form.removeAttribute('aria-busy')
  }
}

function go(route) {
  if (location.hash === '#' + route) render()
  else location.hash = route
}

function brand() {
  return `<div class="brand"><span class="mark" aria-hidden="true"></span><span><strong>CareOps</strong><small>${t('brandLine')}</small></span></div>`
}

function displaySettings() {
  return `<div class="display-settings">
    <label class="text-size-control">${t('textSize')}
      <select data-text-size-select>${Object.entries(textSizes).map(([size, label]) => option(size, t(label), textSize)).join('')}</select>
    </label>
    <button type="button" data-language class="button language" aria-label="${lang === 'ar' ? 'English' : 'العربية'}"
      lang="${lang === 'ar' ? 'en' : 'ar'}">${lang === 'ar' ? 'English' : 'العربية'}</button>
  </div>`
}

function signInPhoto(patientWorkspace) {
  return patientWorkspace
    ? { source: '/images/consultation.webp', width: 1280, height: 640, alt: t('consultationAlt'),
      title: t('signPatientHeading'), description: t('signPatientText') }
    : { source: '/images/clinical-team.webp', width: 1500, height: 1000, alt: t('clinicalTeamAlt'),
      title: t('signPhotoHeading'), description: t('signPhotoText') }
}

function sharedBacklogContext(backlog, hidden) {
  if (!backlog) return ''
  const params = new URLSearchParams(backlog.split('?')[1])
  const labels = [
    params.get('appointmentService') || 'allServices',
    appointmentScopes[appointmentReportScope(params)].label,
    appointmentBacklogStatuses[params.get('appointmentStatus') ?? ''],
    params.get('appointmentOrder') === 'deadline' ? 'appointmentEarliestReplyDue' : 'appointmentBacklogVolume'
  ]
  return `<section class="sign-backlog-context" aria-labelledby="sign-backlog-title" data-sign-backlog-context${hidden ? ' hidden' : ''}>
    <h2 id="sign-backlog-title">${t('sharedAppointmentBacklog')}</h2>
    <ul role="list">${labels.map(label => `<li>${t(label)}</li>`).join('')}</ul>
  </section>`
}

function sharedReplyQueueContext(destination, hidden) {
  if (!destination) return ''
  const filters = currentQueueFilters(destination)
  const { attention, service, ownership } = filters
  const labels = [
    attention === 'patient-followup' ? 'patientFollowUpQueue' : isWaitingForPatientQueue(filters) ? 'waitingForPatientQueue'
      : attention === 'clarification-24h' ? 'clarificationQueue24h' : 'clarificationQueue',
    service || 'allServices', ownershipQueues[ownership] ?? 'allOwnership'
  ]
  const title = isWaitingForPatientQueue(filters) ? 'sharedWaitingForPatientQueue' : 'sharedClarificationQueue'
  return `<section class="sign-backlog-context" aria-labelledby="sign-reply-queue-title" data-sign-reply-queue-context${hidden ? ' hidden' : ''}>
    <h2 id="sign-reply-queue-title">${t(title)}</h2>
    <ul role="list">${labels.map(label => `<li>${t(label)}</li>`).join('')}</ul>
  </section>`
}

function signIn() {
  const errors = { failed: 'signInFailed', expired: 'signInExpired', access: 'signInAccess' }
  const params = new URLSearchParams(location.search)
  const problem = params.get('signin')
  const signin = Object.hasOwn(errors, problem) ? errors[problem] : null
  const pending = !session.demo && signin ? sessionStorage.getItem('careops-backlog-return') ?? '' : ''
  const staffDestination = appointmentBacklogReturn(location.hash) || sharedReplyQueueReturn(location.hash)
    || appointmentBacklogReturn(pending) || sharedReplyQueueReturn(pending)
  const backlog = appointmentBacklogReturn(staffDestination)
  const replyQueue = sharedReplyQueueReturn(staffDestination)
  const previous = document.querySelector('#demo-form')
  const guided = session.demo && location.hash === '#demo-guide'
  const guideSelection = demoSignInSelection(params)
  const demoWorkspace = previous?.elements.audience.value || params.get('workspace')
  const patientDemo = demoWorkspace === 'patient' || (guided && !demoWorkspace)
  const facility = previous?.elements.facility.value || (guided ? guideSelection.facility : 'meridian')
  const role = previous?.elements.role.value || (guided && guideSelection.role !== 'patient' ? guideSelection.role : 'reviewer')
  const demoAction = isPatient => t(isPatient ? 'openPatientDemo' : 'openStaffDemo')
  const photo = signInPhoto(session.demo && patientDemo)
  app.innerHTML = `
    <div class="sign-layout">
      <main class="sign-panel" id="main" tabindex="-1">
        <header class="sign-header">${brand()}${displaySettings()}</header>
        <div class="sign-copy">
          ${session.demo ? `<span class="demo-pill sign-demo"><i></i>${t('demo')}</span>` : ''}
          <h1>${t('workspaceSignIn')}</h1>
          <p>${t(session.demo ? 'signInIntro' : 'organizationAccount')}</p>
          ${signin ? `<p class="inline-error" role="alert">${t(signin)}</p>` : ''}
          ${sharedBacklogContext(backlog, session.demo && patientDemo)}
          ${sharedReplyQueueContext(replyQueue, session.demo && patientDemo)}
          ${guided ? `<p class="form-help" data-guide-signin>${t('guideSignIn')}</p>` : ''}
          ${session.demo ? `
            <form id="demo-form" class="stack sign-form">
              <fieldset class="workspace-picker">
                <legend>${t('chooseWorkspace')}</legend>
                <div class="workspace-options">
                  ${[['staff', 'staffWorkspace', 'staffDemoDescription', 'safety'], ['patient', 'patientPortal', 'patientDemoDescription', 'queue']]
                    .map(([value, title, description, glyph]) => `<label class="workspace-option">
                      <span class="workspace-option-icon" aria-hidden="true">${icon(glyph)}</span>
                      <input type="radio" name="audience" value="${value}" aria-labelledby="demo-${value}-title"
                        aria-describedby="demo-${value}-description"${value === (patientDemo ? 'patient' : 'staff') ? ' checked' : ''}>
                      <span class="workspace-option-copy"><strong id="demo-${value}-title">${t(title)}</strong>
                        <small id="demo-${value}-description">${t(description)}</small></span>
                    </label>`).join('')}
                </div>
              </fieldset>
              <div class="demo-profile${patientDemo ? ' patient-profile' : ''}">
                <label>${t('facility')}<select name="facility">${['meridian', 'harbor'].map(id => option(id, t(id), facility)).join('')}</select></label>
                <label data-staff-profile${patientDemo ? ' hidden' : ''}>${t('role')}<select name="role"${patientDemo ? ' disabled' : ''}>
                  ${['reviewer', 'coordinator', 'auditor'].map(id => option(id, t(id), role)).join('')}</select></label>
              </div>
              <p class="inline-error form-error" role="alert" tabindex="-1" hidden></p>
              <button class="button primary" type="submit" data-demo-continue>${demoAction(patientDemo)}</button>
              <p class="form-help">${t('demoDataExplanation')}</p>
              ${guided ? '' : `<a class="button secondary" href="${escape(demoGuideSignIn('patient', 'meridian'))}">${t('demo-guide')}</a>`}
            </form>` : `
            <form id="organization-signin" method="post" action="/auth/start" class="stack sign-form">
              <p class="inline-error form-error" role="alert" tabindex="-1" hidden></p>
              <button class="button primary" type="submit">${t('continue')}</button>
              <p class="form-help">${t('organizationAccessHelp')}</p>
            </form>
            <p class="form-help" role="status" data-signin-progress></p>`}
        </div>
      </main>
      <aside class="sign-brand" aria-labelledby="welcome-title">
        <div class="sign-visual">
          <img class="sign-photo" src="${photo.source}" width="${photo.width}" height="${photo.height}" alt="${photo.alt}" fetchpriority="high">
        </div>
        <div class="sign-story">
          <h2 id="welcome-title">${photo.title}</h2>
          <p>${photo.description}</p>
        </div>
      </aside>
    </div>`
  const demoForm = document.querySelector('#demo-form')
  document.querySelector('#organization-signin')?.addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.currentTarget
    if (form.getAttribute('aria-busy') === 'true') return
    const submit = form.querySelector('[type=submit]')
    const alert = form.querySelector('.form-error')
    const progress = document.querySelector('[data-signin-progress]')
    form.setAttribute('aria-busy', 'true')
    submit.disabled = true
    alert.hidden = true
    progress.textContent = t('signInConnecting')
    try {
      const response = await fetch('/auth/start', { method: 'POST', headers: { Accept: 'application/json' } })
      if (!response.ok) throw new Error('signInFailed')
      const { authorizationUrl } = await response.json()
      if (!form.isConnected) return
      sessionStorage.setItem('careops-backlog-return', staffDestination)
      location.assign(authorizationUrl)
    } catch {
      if (!form.isConnected) return
      form.removeAttribute('aria-busy')
      submit.disabled = false
      progress.textContent = ''
      alert.textContent = t('signInFailed')
      alert.hidden = false
      alert.focus()
    }
  })
  demoForm?.addEventListener('change', event => {
    if (event.target.name !== 'audience') return
    const patientWorkspace = event.target.value === 'patient'
    for (const context of document.querySelectorAll('[data-sign-backlog-context], [data-sign-reply-queue-context]')) {
      context.hidden = patientWorkspace
    }
    const staffProfile = demoForm.querySelector('[data-staff-profile]')
    staffProfile.hidden = patientWorkspace
    staffProfile.querySelector('select').disabled = patientWorkspace
    demoForm.querySelector('.demo-profile').classList.toggle('patient-profile', patientWorkspace)
    demoForm.querySelector('[data-demo-continue]').textContent = demoAction(patientWorkspace)
    const { source, width, height, alt, title, description } = signInPhoto(patientWorkspace)
    Object.assign(document.querySelector('.sign-photo'), { src: source, width, height, alt })
    document.querySelector('#welcome-title').textContent = title
    document.querySelector('.sign-story p').textContent = description
  })
  demoForm?.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    const { audience, facility, role } = Object.fromEntries(new FormData(form))
    commit(form, async () => {
      await request('/auth/demo', { facility, role: audience === 'patient' ? 'patient' : role })
      Object.assign(session, await request('/api/session'))
      const destination = guided ? '#demo-guide' : operationsStaff() ? staffDestination : ''
      history.replaceState(null, '', '/' + destination)
      render()
      document.querySelector('#main').focus()
    })
  })
}

function queueHash({
  q = '', status = '', service = '', ownership = '', attention = '', receivedFrom = '', receivedThrough = '',
  sort = 'newest', page = 1, referral = '', routingDays = '', routingAsOf = '', intakeService = ''
} = {}) {
  const query = new URLSearchParams()
  if (q) query.set('q', q)
  if (status) query.set('status', status)
  if (service) query.set('service', service)
  if (ownership) query.set('ownership', ownership)
  if (attention) query.set('attention', attention)
  if (attention === 'routing-missed' && routingAsOf) {
    query.set('routingDays', routingDays)
    query.set('routingAsOf', routingAsOf)
    query.set('intakeService', intakeService)
  }
  if (receivedFrom) query.set('receivedFrom', receivedFrom)
  if (receivedThrough) query.set('receivedThrough', receivedThrough)
  if (sort !== 'newest') query.set('sort', sort)
  if (page !== 1) query.set('page', page)
  if (referral) query.set('referral', referral)
  return 'queue' + (query.size ? '?' + query : '')
}

function routingRecoveryQueue({ service = '', referral = '', aged = false } = {}) {
  return queueHash({ service, attention: aged ? 'routing-missed-24h' : 'routing-missed', sort: 'receivedOldest', referral })
}

function isRoutingRecoveryQueue(attention) {
  return attention === 'routing-missed' || attention === 'routing-missed-24h'
}

function currentQueueFilters(hash = location.hash) {
  const query = new URLSearchParams(hash.split('?')[1])
  return {
    q: query.get('q') ?? '', status: query.get('status') ?? '',
    service: query.get('service') ?? '', ownership: query.get('ownership') ?? '', attention: query.get('attention') ?? '',
    routingDays: query.get('routingDays') ?? '', routingAsOf: query.get('routingAsOf') ?? '', intakeService: query.get('intakeService') ?? '',
    receivedFrom: query.get('receivedFrom') ?? '', receivedThrough: query.get('receivedThrough') ?? '', sort: query.get('sort') || 'newest', page: Number(query.get('page') ?? 1)
  }
}


function sidebarNavigation(route) {
  const item = (target, label, glyph) => `<a href="#${target}" class="nav-item${route === target ? ' active' : ''}"
    ${route === target ? 'aria-current="page"' : ''}>${glyph ? icon(glyph) : ''}${t(label)}</a>`
  const group = (label, glyph, links) => `<details class="nav-section"${links.some(([target]) => target === route) ? ' open' : ''}>
    <summary>${icon(glyph)}${t(label)}${icon('expand')}</summary>
    <div class="nav-subitems">${links.map(([target, text]) => item(target, text)).join('')}</div>
  </details>`
  const schedules = [['appointments', 'appointments'],
    ...(operationsStaff() ? [['slots', 'appointmentSlots']] : []),
    ...(operationsStaff() || patient() ? [['waitlist', 'appointmentWaitlist']] : [])]
  const safety = [['incidents', 'incidents'], ['correctiveActions', 'correctiveActions'], ['complaints', 'complaints'],
    ...(clinicalReviewer() ? [['incidentPatterns', 'incidentPatterns'], ['auditSamples', 'auditSamples'],
      ['qualityMeasures', 'qualityMeasures']] : [])]
  return `
    ${item('overview', 'overview', 'overview')}
    ${operationsStaff() ? group('referralNavigation', 'queue', [['queue', 'queue'], ['exchange', 'exchange']])
      : item('queue', patient() ? 'myReferrals' : 'queue', 'queue')}
    ${schedules.length > 1 ? group('appointments', 'appointments', schedules)
      : item('appointments', 'appointments', 'appointments')}
    ${item('directory', patient() ? 'browseServices' : 'directory', 'directory')}
    ${patient() ? item('inbox', 'inbox', 'inbox') + item('conversations', 'conversations', 'inbox') + item('complaints', 'complaints', 'audit') : ''}
    ${operationsStaff() ? group('qualityAndSafety', 'safety', safety) : ''}
    ${showAudit() ? item('audit', 'audit', 'audit') : ''}
    ${!patient() ? `<div class="nav-secondary">${item('capabilities', 'capabilities', 'capabilities')}</div>` : ''}`
}

function overviewHeader() {
  return `<header class="overview-header">
    <div class="overview-header-copy">
      <h1>${t('operations')}</h1>
      <p>${t('staffOverviewDescription')}</p>
      <div class="overview-actions">
        <a class="button" href="#${queueHash({ status: 'submitted', sort: 'oldest' })}">${icon('queue')}${t('openReviewQueue')}</a>
        <a class="button overview-appointment-link" href="#appointments">${icon('appointments')}${t('appointments')}</a>
      </div>
    </div>
    <div class="overview-visual"><img class="overview-team-image" src="/images/clinical-team.webp" width="1500" height="1000" alt=""></div>
  </header>`
}

function shell(route) {
  const title = route === 'overview' ? (patient() ? 'patientPortal' : 'operations')
    : route === 'queue' && patient() ? 'myReferrals'
      : ({ slots: 'appointmentSlots', waitlist: 'appointmentWaitlist' })[route] ?? route
  const menuScroll = document.querySelector('#workspace-navigation')?.scrollTop ?? 0
  const name = session.user.name
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase()
  app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        ${brand()}
        <button type="button" class="button sidebar-menu" id="toggle-navigation" aria-expanded="false"
          aria-controls="workspace-navigation">${t('workspaceMenu')}</button>
        <nav id="workspace-navigation" aria-label="${t('workspace')}">
          ${sidebarNavigation(route)}
        </nav>
        <div class="profile">
          <span class="avatar" aria-hidden="true">${escape(initials)}</span>
          <span><strong>${escape(name)}</strong><small>${t(session.user.role)}</small></span>
          ${button('signOut', 'text sidebar-exit', 'id="sign-out"')}
        </div>
      </aside>
      <div class="workspace">
        <header class="topbar">
          <div class="location"><span class="facility-icon" aria-hidden="true">✚</span><strong>${escape(facilityLabel())}</strong></div>
          <div class="header-actions">${session.demo ? `<span class="demo-pill" title="${t('synthetic')}"><i></i>${t('demo')}</span>` : ''}${displaySettings()}</div>
        </header>
        <main class="content" id="main" tabindex="-1">
          ${operationsStaff() && route === 'overview' ? overviewHeader() : `<div class="page-title"><h1>${t(title)}</h1>
            ${patient() && ['queue', 'overview'].includes(route) ? button('newReferral', 'primary', 'data-new') : ''}
          </div>`}
          ${session.demo && route !== 'demo-guide' ? `<div class="demo-guide-entry">
            <a class="button secondary" href="#demo-guide">${t('demo-guide')}</a></div>` : ''}
          <div id="view" aria-busy="true"><p class="loading" role="status">${t('loading')}</p></div>
        </main>
      </div>
    </div>
    <dialog id="dialog" aria-labelledby="dialog-title"></dialog>`
  document.querySelector('#workspace-navigation').scrollTop = menuScroll
}


function isAppointmentReplyQueue(attention) {
  return attention === 'appointment' || attention === 'appointment-overdue' || attention === 'appointment-due-soon'
}

function isReplyQueue(attention) {
  return attention === 'reply' || attention === 'overdue' || isAppointmentReplyQueue(attention)
}

function isClarificationQueue(attention) {
  return attention === 'clarification' || attention === 'clarification-24h'
}

function isWaitingForPatientQueue(filters) {
  return filters?.attention === 'patient-followup' || (filters?.status === 'needs_info' && !filters.attention)
}

function lastRequestFollowUp(time) {
  return time ? `${t('lastRequestFollowUp')} · <time datetime="${escape(time)}">${date(time)}</time>`
    : t('noRequestFollowUp')
}

function table(rows, filters = null, selected = null, asOf) {
  const replyQueue = isReplyQueue(filters?.attention)
  const clarificationQueue = isClarificationQueue(filters?.attention)
  const routingQueue = isRoutingRecoveryQueue(filters?.attention)
  const waitingForPatient = isWaitingForPatientQueue(filters)
  const overdue = filters?.attention === 'overdue'
  const myOverdue = overdue && filters.ownership === 'mine'
  const appointmentOnly = isAppointmentReplyQueue(filters?.attention)
  const emptyLabel = routingQueue ? 'routingRecoveryEmpty'
    : filters?.attention === 'clarification-24h' ? 'clarification24hEmpty'
    : clarificationQueue ? 'clarificationQueueEmpty' : filters?.attention === 'appointment-overdue' ? 'overdueAppointmentQuestionsEmpty'
    : filters?.attention === 'appointment-due-soon' ? 'dueSoonAppointmentQuestionsEmpty'
    : appointmentOnly ? 'appointmentQuestionsEmpty' : myOverdue ? 'myOverdueRepliesEmpty'
    : overdue ? 'overdueRepliesEmpty' : replyQueue ? 'patientReplyQueueEmpty'
      : filters?.attention === 'patient-followup' ? 'patientFollowUpQueueEmpty' : waitingForPatient ? 'waitingForPatientQueueEmpty' : 'empty'
  if (!rows.length) return `<p class="empty">${t(emptyLabel)}</p>`
  const reference = row => `<bdi class="ref" title="${escape(row.id)}">#${escape(row.id.slice(0, 8).toUpperCase())}</bdi>`
  const owner = row => operationsStaff() ? `<div class="queue-owner"><bdi>${escape(row.owner ?? t('ownerUnassigned'))}</bdi>
    ${row.escalated ? `<span class="escalation-tag">${t('escalationOpen')}</span>` : ''}</div>` : ''
  const details = row => session.user.role === 'auditor' ? '' : filters
    ? `<a class="button secondary" href="#${escape(queueHash({ ...filters, referral: row.id }))}" aria-label="${t('view')} #${escape(row.id.slice(0, 8).toUpperCase())}" data-queue-referral="${escape(row.id)}"
      ${row.id === selected ? ' aria-current="true"' : ''}>${t('view')}</a>`
    : button('view', 'secondary', `data-open="${escape(row.id)}" aria-label="${t('view')} #${escape(row.id.slice(0, 8).toUpperCase())}"`)
  const claim = row => button('claimReferral', 'secondary', `data-claim-referral="${escape(row.id)}"
    data-ownership-version="${escape(row.ownershipVersion)}"
    ${clarificationQueue || routingQueue ? `data-claim-queue="${escape(filters.attention)}" data-referral-version="${escape(row.version)}"` : ''}
    aria-label="${t('claimReferral')} #${escape(row.id.slice(0, 8).toUpperCase())}"`)
  const action = row => {
    const canClaim = row.owner === null && (replyQueue || ((clarificationQueue || routingQueue) && !selected))
    if (!replyQueue && !canClaim && !waitingForPatient) return details(row)
    return `<div class="schedule-actions">
      ${replyQueue ? button('replyToPatient', 'primary', `data-referral-messages="${escape(row.id)}"
        aria-label="${t('replyToPatient')} #${escape(row.id.slice(0, 8).toUpperCase())}"`) : ''}
      ${waitingForPatient ? button('followUpRequest', 'secondary', `data-referral-messages="${escape(row.id)}" data-request-follow-up
        aria-label="${t('followUpRequest')} #${escape(row.id.slice(0, 8).toUpperCase())}"`) : ''}
      ${canClaim ? claim(row) : ''}${details(row)}</div>`
  }
  const showReceived = filters?.receivedFrom || filters?.receivedThrough || filters?.sort === 'receivedOldest'
  const dateLabel = replyQueue ? 'replyDeadline' : clarificationQueue ? 'clarificationReceived'
    : waitingForPatient ? 'requestSentOn' : showReceived ? 'receivedUtc' : 'updated'
  const receivedDate = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' })
  const timestamp = row => {
    if (replyQueue) return `<div class="reply-deadline">
      <time datetime="${escape(row.replyDueAt)}">${date(row.replyDueAt)}</time>
      ${row.appointmentQuestion ? `<span class="badge submitted" data-appointment-question>
        ${row.dueSoonBookings !== undefined
          ? `<span data-due-soon-bookings="${escape(row.dueSoonBookings)}">${number(row.dueSoonBookings)}</span> · ${t('appointmentBookingsDueSoon')}`
          : appointmentOnly ? `<span data-pending-bookings>${number(row.pendingBookings)}</span> · ${t('bookingsAwaitingReply')}`
            : t('appointmentQuestion')}
      </span>` : ''}
      ${row.replyOverdue ? `<span class="escalation-tag" data-reply-overdue>${t('overdueReplyBadge')}</span>` : ''}
      <small class="muted">${t('waitingForReplySince')} · <time data-reply-waiting-since datetime="${escape(row.waitingSince)}">${date(row.waitingSince)}</time></small>
      ${row.lastPatientMessage !== row.waitingSince
        ? `<small class="muted">${t('lastPatientMessage')} · <time datetime="${escape(row.lastPatientMessage)}">${date(row.lastPatientMessage)}</time></small>`
        : ''}
    </div>`
    if (clarificationQueue) return `<div class="reply-deadline">
      <time data-clarification-received datetime="${escape(row.clarificationReceived)}">${date(row.clarificationReceived)}</time>
      <small class="muted" data-clarification-wait>${clarificationWait(row.clarificationReceived, asOf)}</small>
    </div>`
    if (waitingForPatient) return `<div class="reply-deadline">
      <time data-patient-request-sent datetime="${escape(row.updated)}">${date(row.updated)}</time>
      <small class="muted" data-patient-response-wait>${clarificationWait(row.updated, asOf)}</small>
      <small class="muted" data-last-request-follow-up="${escape(row.id)}"
        data-request-version="${escape(row.version)}">${lastRequestFollowUp(row.lastFollowUpAt)}</small>
      ${showReceived ? `<small class="muted">${t('receivedUtc')} ·
        <time datetime="${escape(row.created)}">${receivedDate.format(new Date(row.created))}</time></small>` : ''}
    </div>`
    const value = showReceived ? row.created : row.updated
    const display = showReceived ? receivedDate.format(new Date(value)) : date(value)
    return `<time class="muted" datetime="${escape(value)}">${display}</time>`
  }
  return `<div class="referral-records"><div class="table-scroll"><table class="referrals-table"><thead><tr>
      ${['reference', 'service', 'status', dateLabel].map(key => `<th scope="col">${t(key)}</th>`).join('')}
      ${session.user.role === 'auditor' ? '' : `<th scope="col">${t('action')}</th>`}
    </tr></thead><tbody>${rows.map(row => `<tr${row.id === selected ? ' class="selected-referral"' : ''}>
      <td>${reference(row)}</td><td>${t(row.service)}</td><td>${badge(row.status)}${owner(row)}</td>
      <td>${timestamp(row)}</td>${action(row) ? `<td>${action(row)}</td>` : ''}
    </tr>`).join('')}</tbody></table></div>
    <ul class="referral-list">${rows.map(row => `<li>
      <div class="referral-list-heading"><strong>${t(row.service)}</strong>${reference(row)}</div>
      <div>${badge(row.status)}${owner(row)}</div>
      <div class="referral-list-footer"><div>${showReceived || replyQueue || clarificationQueue || waitingForPatient ? `<small class="muted">${t(dateLabel)}</small>` : ''}${timestamp(row)}</div>${action(row)}</div>
    </li>`).join('')}</ul></div>`
}

function pager(page, hasNext) {
  return `<div class="pager">
    ${button('previous', 'secondary', `data-page="previous" ${page === 1 ? 'disabled' : ''}`)}
    <span>${t('page')} ${number(page)}</span>
    ${button('next', 'secondary', `data-page="next" ${hasNext ? '' : 'disabled'}`)}
  </div>`
}

function filtersBar(filters) {
  const tabs = [['', 'allStatuses'], ...statuses.map(status => [status, status])]
  const clarificationQueue = isClarificationQueue(filters.attention)
  const newest = isReplyQueue(filters.attention) ? 'latestReplyDeadlines' : clarificationQueue ? 'latestClarifications' : 'newestUpdates'
  const oldest = isReplyQueue(filters.attention) ? 'earliestReplyDeadlines' : clarificationQueue ? 'oldestClarifications' : 'oldestUpdates'
  const filtered = filters.q || filters.service || filters.ownership || filters.attention || filters.receivedFrom || filters.receivedThrough || filters.sort !== 'newest'
  return `<nav class="queue-tabs" aria-label="${t('status')}">${tabs.map(([status, label]) =>
    `<a href="#${escape(queueHash({ ...filters, status, page: 1 }))}"${filters.status === status ? ' aria-current="page"' : ''}>${referralStatus(label)}</a>`).join('')}</nav>
    <details class="queue-filter-box"${filtered ? ' open' : ''}>
    <summary>${t('queueFilters')}${icon('expand')}</summary>
    <form class="filters queue-filters" id="queue-filters">
    <label>${t('searchRef')}<input name="q" type="search" maxlength="36" pattern="[A-Fa-f0-9\\-]*" dir="ltr" value="${escape(filters.q)}" placeholder="3d7a"></label>
    <input type="hidden" name="status" value="${escape(filters.status)}">
    <label>${t(filters.intakeService ? 'routingQueueCurrentService' : 'service')}<select name="service">${option('', t('allServices'), filters.service)}${services.map(key => option(key, t(key), filters.service)).join('')}</select></label>
    ${operationsStaff() ? `<label>${t('referralOwnership')}<select name="ownership">
      ${option('', t('allOwnership'), filters.ownership)}
      ${Object.entries(ownershipQueues).map(([value, label]) => option(value, t(label), filters.ownership)).join('')}
    </select></label>` : ''}
    ${operationsStaff() ? `<label>${t('queueAttention')}<select name="attention">
      ${option('', t('allAttention'), filters.attention)}
      ${option('patient-followup', t('patientFollowUpQueue'), filters.attention)}
      ${option('routing-missed', t('routingRecoveryFilter'), filters.attention)}
      ${option('routing-missed-24h', t('routingRecovery24hTitle'), filters.attention)}
      ${option('clarification', t('clarificationQueue'), filters.attention)}
      ${option('clarification-24h', t('clarificationQueue24h'), filters.attention)}
      ${option('reply', t('patientReplyQueue'), filters.attention)}
      ${option('appointment', t('appointmentQuestions'), filters.attention)}
      ${option('appointment-due-soon', t('appointmentQuestionsDueSoon'), filters.attention)}
      ${option('appointment-overdue', t('overdueAppointmentQuestions'), filters.attention)}
      ${option('overdue', t('overdueReplyQueue'), filters.attention)}</select></label>${receivedDateInputs(filters)}` : ''}
    <label>${t('queueSort')}<select name="sort">${option('newest', t(newest), filters.sort)}
      ${option('oldest', t(oldest), filters.sort)}
      ${operationsStaff() ? option('receivedOldest', t('oldestReceived'), filters.sort) : ''}</select></label>
    <div class="queue-filter-actions"><button class="button primary" type="submit">${t('applyFilters')}</button>
      ${filters.q || filters.status || filters.service || filters.ownership || filters.attention || filters.receivedFrom || filters.receivedThrough || filters.sort !== 'newest'
        ? `<a class="button text" href="#queue">${t('resetFilters')}</a>` : ''}</div>
  </form></details>`
}



function weekChart(title, entries) {
  const dayCounts = new Map(entries.map(({ day, count }) => [day, count]))
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const weekdays = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' })
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today.valueOf() - (6 - index) * 86400000)
    return { name: weekdays.format(day), count: dayCounts.get(day.toISOString().slice(0, 10)) ?? 0 }
  })
  const high = Math.max(1, ...days.map(day => day.count))
  return `<section class="card trend"><div class="card-head"><h2>${t(title)}</h2><span class="tag">${t('lastSeven')}</span></div>
      <div class="bar-chart">${days.map(day => `<div class="bar-item">
        <span aria-hidden="true">${number(day.count)}</span>
        <progress class="vertical" max="${high}" value="${day.count}" aria-label="${escape(day.name)}: ${number(day.count)}"></progress>
        <span aria-hidden="true">${escape(day.name)}</span>
      </div>`).join('')}</div>
    </section>`
}

function validateReceivedDates(form) {
  const { receivedFrom, receivedThrough } = form.elements
  if (!receivedThrough) return true
  receivedThrough.setCustomValidity(receivedFrom.value && receivedThrough.value && receivedFrom.value > receivedThrough.value
    ? t('invalidReceivedRange') : '')
  return form.reportValidity()
}

function receivedDateInputs({ receivedFrom, receivedThrough }) {
  return `<label>${t('receivedFrom')}<input type="date" name="receivedFrom" value="${escape(receivedFrom)}"></label>
    <label>${t('receivedThrough')}<input type="date" name="receivedThrough" value="${escape(receivedThrough)}"></label>`
}

function formatDuration(seconds) {
  if (seconds === null) return t('noTimingSamples')
  if (seconds > 0 && seconds < 60) return t('underOneMinute')
  const unit = seconds >= 86400 ? 'day' : seconds >= 3600 ? 'hour' : 'minute'
  const scale = { day: 86400, hour: 3600, minute: 60 }
  return new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 })
    .format(seconds / scale[unit])
}

function timingMetrics(timing) {
  return `<section class="timing-metrics" aria-labelledby="timing-title">
    <h3 id="timing-title">${t('referralTiming')}</h3>
    <p class="muted">${t('referralTimingDescription')}</p>
    <dl>${Object.entries(timing).map(([key, metric]) => `<div data-timing="${key}">
      <dt>${t('median_' + key)}</dt>
      <dd><strong>${formatDuration(metric.medianSeconds)}</strong>
        <span class="muted">${t('referralsMeasured')} <span data-timing-samples>${number(metric.samples)}</span></span></dd>
    </div>`).join('')}</dl>
  </section>`
}

function overviewHash(filters) {
  const [route, query] = location.hash.split('?')
  const current = new URLSearchParams(route === '#overview' ? query : '')
  const appointmentScope = filters.appointmentScope ?? appointmentReportScope(current)
  const appointmentStatus = filters.appointmentStatus ?? current.get('appointmentStatus')
  const appointmentOrder = filters.appointmentOrder ?? current.get('appointmentOrder')
  const appointmentService = filters.appointmentService ?? current.get('appointmentService')
  const routingDays = filters.routingDays ?? current.get('routingDays')
  const routingService = filters.routingService ?? current.get('routingService')
  const params = new URLSearchParams(Object.entries({
    ...filters, routingDays: reportPeriods.includes(routingDays) && routingDays !== '30' ? routingDays : '',
    routingService: services.includes(routingService) ? routingService : '',
    appointmentScope: appointmentScope === 'facility' ? '' : appointmentScope,
    appointmentStatus: Object.hasOwn(appointmentBacklogStatuses, appointmentStatus) ? appointmentStatus : '',
    appointmentOrder: appointmentOrder === 'deadline' ? appointmentOrder : '',
    appointmentService: services.includes(appointmentService) ? appointmentService : ''
  }).filter(([, value]) => value))
  return 'overview' + (params.size ? '?' + params : '')
}

function agingPanel(result, filters, replyFilters) {
  const buckets = result.buckets ?? []
  const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0)
  return `<section class="card aging-panel" aria-labelledby="aging-title">
    <div class="card-head"><div><h2 id="aging-title">${t('referralAging')}</h2>
      <p class="muted">${t('referralAgingDescription')}</p></div></div>
    <form class="filters aging-filters" id="aging-filters">
      ${receivedDateInputs(filters)}
      <div class="queue-filter-actions"><button class="button secondary" type="submit">${t('applyFilters')}</button>
        ${filters.receivedFrom || filters.receivedThrough ? `<a class="button text" href="#${overviewHash(replyFilters)}">${t('resetFilters')}</a>` : ''}
      </div>
    </form>
    ${result.error ? `<p class="empty" role="alert">${t(result.error)}</p>`
      : total === 0 ? `<p class="empty">${t('referralAgingEmpty')}</p>` : ''}
    ${buckets.length ? `<ul class="aging-buckets" role="list">${buckets.map(bucket => {
      const label = `<span>${t('aging_' + bucket.key)}</span><strong>${number(bucket.count)}</strong>`
      const target = queueHash({ status: 'submitted', sort: 'receivedOldest', receivedFrom: bucket.receivedFrom, receivedThrough: bucket.receivedThrough })
      return `<li>${bucket.count ? `<a href="#${escape(target)}">${label}${icon('arrow')}</a>` : `<div>${label}</div>`}</li>`
    }).join('')}</ul>` : ''}
    ${result.timing ? timingMetrics(result.timing) : ''}
  </section>`
}

const reportPeriods = ['7', '30', '90']

function replyReportFilters(params) {
  const days = params.get('replyDays')
  const service = params.get('replyService')
  return {
    replyDays: days === '7' || days === '90' ? days : '',
    replyService: services.includes(service) ? service : ''
  }
}

function replyTargetTrend(trend, periodDays) {
  const formatter = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const day = value => new Date(value + 'T00:00:00.000Z')
  const maxCount = Math.max(1, ...trend.flatMap(row => [row.withinTarget, row.missedTarget]))
  const bar = (value, tone) => `<div class="reply-trend-value">
    <strong>${number(value)}</strong><progress class="${tone}" max="${maxCount}" value="${value}" aria-hidden="true"></progress>
  </div>`
  return `<section class="reply-trend" aria-labelledby="reply-trend-title">
    <div class="card-head"><div><h3 id="reply-trend-title">${t('replyTargetTrend')}</h3>
      <p class="muted">${t(periodDays === 7 ? 'replyTrendDaily' : 'replyTrendWeekly')}</p></div></div>
    <table>
      <thead><tr><th scope="col">${t('replyTrendDate')}</th><th scope="col">${t('replyPerformanceTarget')}</th>
        <th scope="col">${t('replyPerformanceMissed')}</th></tr></thead>
      <tbody>${trend.map(row => `<tr>
        <th scope="row">${escape(row.from === row.through ? formatter.format(day(row.from)) :
          formatter.formatRange(day(row.from), day(row.through)))}</th>
        <td>${bar(row.withinTarget, 'reply-trend-met')}</td>
        <td>${bar(row.missedTarget, 'reply-trend-missed')}</td>
      </tr>`).join('')}</tbody>
    </table>
  </section>`
}

function replyPerformancePanel(performance, replyFilters, referralDates, liveOverdue) {
  const { replyDays, replyService } = replyFilters
  const days = performance?.periodDays ?? Number(replyDays || '30')
  const label = value => t('replyPerformanceDays').replace('{days}', number(value))
  const navigation = `<nav class="queue-tabs" aria-label="${t('replyPerformancePeriod')}">
    ${reportPeriods.map(period => `<a href="#${escape(overviewHash({ ...referralDates, replyDays: period === '30' ? '' : period, replyService }))}"
      ${Number(period) === days ? 'aria-current="page"' : ''}>${label(Number(period))}</a>`).join('')}
    </nav>`
  const download = performance
    ? `<a class="button secondary" data-reply-csv download="careops-reply-performance-${days}d${replyService ? '-' + replyService : ''}.csv"
      href="data:text/csv;charset=utf-8,${encodeURIComponent(replyPerformanceCsv(performance))}">${t('replyPerformanceDownload')}</a>`
    : ''
  const title = `<div class="card-head"><div><h2 id="reply-performance-title">${t('replyPerformance')}</h2>
    <p class="muted">${t('replyPerformanceWindow').replace('{days}', number(days))}</p></div>${download}</div>${navigation}
    <form class="filters aging-filters" id="reply-service-filters">
      <label>${t('service')}<select name="replyService">
        ${option('', t('allServices'), replyService)}${services.map(key => option(key, t(key), replyService)).join('')}
      </select></label>
      <button class="button secondary" type="submit">${t('applyFilters')}</button>
    </form>`
  if (!performance) return `<section class="card" aria-labelledby="reply-performance-title">${title}
    <p class="empty">${t('replyPerformanceUnavailable')}</p></section>`
  const { answered, withinTarget, medianSeconds, responseHours, previous, byService, trend } = performance
  const percent = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 })
  const rate = answered ? percent.format(withinTarget / answered) : t('noTimingSamples')
  const priorRate = previous.answered ? percent.format(previous.withinTarget / previous.answered) : t('noTimingSamples')
  const comparison = value => t('replyPerformancePreviousValue').replace('{value}', value)
  const hasLiveCounts = Array.isArray(liveOverdue)
  const overdueForReport = (liveOverdue ?? []).filter(row => !replyService || row.service === replyService)
  const overdue = new Map(overdueForReport.map(row => [row.service, row.count]))
  const reportingServices = new Set(byService.map(row => row.service))
  const servicesToShow = [...byService, ...overdueForReport.filter(row => !reportingServices.has(row.service))
    .map(({ service }) => ({ service, answered: 0, withinTarget: 0, medianSeconds: null }))]
  const serviceHeadings = ['service', 'replyPerformanceAnswered', 'replyPerformanceMedian',
    'replyPerformanceTarget', 'replyPerformanceMissed', ...(hasLiveCounts ? ['replyPerformanceOverdueNow'] : [])]
  const serviceRows = servicesToShow.map(row => {
    const service = escape(t(row.service))
    const count = number(overdue.get(row.service) ?? 0)
    const target = queueHash({ service: row.service, attention: 'overdue', sort: 'oldest' })
    return [
      service, number(row.answered), formatDuration(row.medianSeconds),
      row.answered ? percent.format(row.withinTarget / row.answered) : t('noTimingSamples'),
      number(row.answered - row.withinTarget),
      ...(hasLiveCounts ? [`<a class="button text" data-service-overdue href="#${escape(target)}"
        aria-label="${t('replyPerformanceOverdueNow')} · ${service} · ${count}">${count}</a>`] : [])
    ]
  })
  return `<section class="card" aria-labelledby="reply-performance-title">${title}
    <div class="timing-metrics">
      <dl>
        <div><dt>${t('replyPerformanceAnswered')}</dt><dd><strong data-replies-answered>${number(answered)}</strong>
          <span class="muted reply-comparison" data-previous-replies>${comparison(number(previous.answered))}</span></dd></div>
        <div><dt>${t('replyPerformanceMedian')}</dt><dd><strong>${formatDuration(medianSeconds)}</strong>
          <span class="muted reply-comparison">${comparison(formatDuration(previous.medianSeconds))}</span></dd></div>
        <div><dt>${t('replyPerformanceTarget')}</dt><dd><strong>${rate}</strong>
          <span class="muted reply-comparison">${comparison(priorRate)}</span>
          ${answered ? `<span class="muted">${t('replyPerformanceRatio').replace('{within}', number(withinTarget)).replace('{total}', number(answered))}</span>` : ''}</dd></div>
      </dl>
      <p class="muted">${t('replyPerformancePreviousBasis')}</p>
      <p class="muted">${t('replyTargetHours').replace('{hours}', number(responseHours))}</p>
      ${button('missedReplyDetails', 'secondary', `data-missed-replies data-days="${days}"
        data-service="${escape(replyService)}" data-through="${escape(performance.throughUtc)}"`)}
    </div>
    ${answered ? replyTargetTrend(trend, days) : ''}
    ${serviceRows.length ? `<section aria-labelledby="reply-service-title">
      <div class="card-head"><div><h3 id="reply-service-title">${t('replyPerformanceByService')}</h3>
        <p class="muted">${t('replyPerformanceServiceOrder')}</p>
        ${hasLiveCounts ? `<p class="muted">${t('replyPerformanceOverdueNote')}</p>` : ''}</div></div>
      ${activityRecords(serviceHeadings, serviceRows, 0, 'noTimingSamples')}
    </section>` : ''}
  </section>`
}

function routingWindowLabel(from, asOf) {
  const utc = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
  const time = value => `<time datetime="${escape(value)}">${utc.format(new Date(value))}</time>`
  return `${time(from)} – ${time(asOf)} <bdi>UTC</bdi>`
}

function routingReportPanel(report, routingDays, routingService, filters) {
  const period = Number(routingDays)
  const navigation = `<nav class="queue-tabs" aria-label="${t('routingReportPeriod')}">
    ${reportPeriods.map(days => `<a data-routing-period="${days}"
      href="#${escape(overviewHash({ ...filters, routingDays: days, section: 'routing-report' }))}"
      ${days === routingDays ? 'aria-current="page"' : ''}>${t('replyPerformanceDays').replace('{days}', number(days))}</a>`).join('')}
    </nav>`
  const previous = new Map(report?.previousRows.map(row => [row.service, row]))
  const rows = report?.rows.map(row => ({
    ...row, previousRouted: previous.get(row.service)?.routed ?? 0, previousMissed: previous.get(row.service)?.missed ?? 0
  })) ?? []
  const currentServices = new Set(rows.map(row => row.service))
  for (const [service, { routed: previousRouted, missed: previousMissed }] of previous) {
    if (!currentServices.has(service)) rows.push({ service, routed: 0, missed: 0, open: 0, previousRouted, previousMissed })
  }
  const missRate = (routed, missed) => {
    const attempts = routed + missed
    return attempts ? Math.round(missed * 1000 / attempts) / 1000 : null
  }
  const csvPercent = rate => rate === null ? '' : (rate * 100).toFixed(1)
  let download = ''
  if (report) {
    // All cells come from fixed service codes, counts, and ISO timestamps.
    const csv = [
      'service,routed_at_intake,missed_at_intake,misses_cleared,misses_open,period_days,from_utc,as_of_utc,previous_missed_at_intake,change_in_misses,previous_from_utc,previous_until_utc_exclusive,previous_routed_at_intake,miss_rate_percent,previous_miss_rate_percent',
      ...rows.map(({ service, routed, missed, open, previousRouted, previousMissed }) => [
        service, routed, missed, missed - open, open, report.periodDays, report.from, report.asOf,
        previousMissed, missed - previousMissed, report.previousFrom, report.from,
        previousRouted, csvPercent(missRate(routed, missed)), csvPercent(missRate(previousRouted, previousMissed))
      ].join(','))
    ].join('\r\n') + '\r\n'
    download = `<a class="button secondary" data-routing-report-csv
      download="careops-routing-outcomes-${report.periodDays}d${report.service ? '-' + escape(report.service) : ''}.csv"
      href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}">${t('routingReportDownload')}</a>`
  }
  const serviceFilter = `<form class="filters aging-filters" id="routing-report-filters">
    <label>${t('service')}<select name="routingService">
      ${option('', t('allServices'), routingService)}
      ${services.map(service => option(service, t(service), routingService)).join('')}
    </select></label>
    <button type="submit" class="button secondary">${t('applyFilters')}</button>
  </form>`
  const percent = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 })
  const rateSummary = (label, key, source) => {
    const { routed, missed } = source.reduce((total, row) => ({
      routed: total.routed + row.routed, missed: total.missed + row.missed
    }), { routed: 0, missed: 0 })
    const rate = missRate(routed, missed)
    return `<div><dt>${t(label)}</dt><dd><strong data-routing-rate="${key}">${rate === null
      ? t('routingReportNoAttempts') : percent.format(rate)}</strong>
      ${rate === null ? '' : `<span class="muted">${t('routingReportMissedOfAttempts').replace('{missed}', number(missed))
        .replace('{attempts}', number(routed + missed))}</span>`}</dd></div>`
  }
  const signedNumber = new Intl.NumberFormat(lang, { signDisplay: 'exceptZero' })
  const openMisses = ({ service, open }) => {
    if (!open) return `<span data-routing-report-open>${number(open)}</span>`
    const href = queueHash({ attention: 'routing-missed', sort: 'receivedOldest',
      routingDays, routingAsOf: report.asOf, intakeService: service })
    const label = t('routingReportOpenLink').replace('{count}', number(open)).replace('{service}', t(service))
    return `<a href="#${escape(href)}" data-routing-report-open aria-label="${escape(label)}">${number(open)}</a>`
  }
  const metrics = ({ service, routed, missed, open, previousMissed }) => [
    `<span data-routing-report-routed>${number(routed)}</span>`,
    `<span data-routing-report-missed>${number(missed)}</span>`,
    `<span data-routing-report-cleared>${number(missed - open)}</span>`,
    openMisses({ service, open }),
    `<span data-routing-report-previous>${number(previousMissed)}</span>`,
    `<bdi data-routing-report-change>${signedNumber.format(missed - previousMissed)}</bdi>`
  ]
  const serviceCell = row => {
    const current = missRate(row.routed, row.missed)
    const previous = missRate(row.previousRouted, row.previousMissed)
    return `<span data-routing-report-service="${escape(row.service)}">${escape(t(row.service))}</span>
      <small class="muted routing-service-rates">${t('routingReportCurrentRate')}: <span data-service-rate="current">${current === null
        ? t('routingReportNoAttempts') : percent.format(current)}</span><br>
      ${t('routingReportPreviousRate')}: <span data-service-rate="previous">${previous === null
        ? t('routingReportNoAttempts') : percent.format(previous)}</span></small>`
  }
  return `<section class="card routing-report" aria-labelledby="routing-report-title" data-routing-report>
    <div class="card-head"><div>
      <h2 id="routing-report-title">${t('routingReportTitle').replace('{days}', number(period))}</h2>
      <p>${t('routingReportIntro')}</p>
      ${report ? `<p class="muted" data-routing-current-window>${routingWindowLabel(report.from, report.asOf)}</p>
        <p class="muted" data-routing-previous-window>${t('routingReportPreviousWindow')} ·
          ${routingWindowLabel(report.previousFrom, report.from)}</p>` : ''}
    </div>${download}</div>
    ${navigation}
    ${serviceFilter}
    ${rows.length ? `<dl class="routing-rate-summary">
      ${rateSummary('routingReportCurrentRate', 'current', report.rows)}
      ${rateSummary('routingReportPreviousRate', 'previous', report.previousRows)}
    </dl>` : ''}
    ${report ? activityRecords(
      ['service', 'routingReportRouted', 'routingReportMissed', 'routingReportCleared', 'routingReportOpen',
        'routingReportPreviousMisses', 'routingReportMissChange'],
      rows.map(row => [serviceCell(row), ...metrics(row)]),
      0, 'routingReportEmpty') : `<p class="empty">${t('routingReportUnavailable')}</p>`}
  </section>`
}

async function overviewView() {
  const isPatient = patient()
  const dates = new URLSearchParams(location.hash.split('?')[1])
  const filters = { receivedFrom: dates.get('receivedFrom') ?? '', receivedThrough: dates.get('receivedThrough') ?? '' }
  const replyFilters = replyReportFilters(dates)
  const requestedRoutingDays = dates.get('routingDays')
  const routingDays = reportPeriods.includes(requestedRoutingDays) ? requestedRoutingDays : '30'
  const requestedRoutingService = dates.get('routingService')
  const routingService = services.includes(requestedRoutingService) ? requestedRoutingService : ''
  const [data, list, extra, appointmentData, operations, aging, replyStats, routingReport] = await Promise.all([
    request('/api/overview'), request('/api/referrals'),
    isPatient ? request('/api/inbox').catch(() => null) : null,
    isPatient ? request('/api/appointments').catch(() => null) : null,
    operationsStaff() ? request('/api/operations').catch(() => null) : null,
    operationsStaff() ? request('/api/referrals/aging?' + new URLSearchParams(filters))
      .catch(error => ({ error: error.message === 'invalid_filter' ? 'invalidReceivedRange' : 'server_error' })) : null,
    operationsStaff() ? request('/api/referrals/reply-performance?' + new URLSearchParams({ days: replyFilters.replyDays || '30', service: replyFilters.replyService }))
      .catch(() => null) : null,
    clinicalReviewer() ? request('/api/referral-routing/report?' + new URLSearchParams({ days: routingDays, service: routingService })).catch(() => null) : null
  ])
  const counts = new Map(data.counts.map(row => [row.status, row.count]))
  const total = data.counts.reduce((sum, row) => sum + row.count, 0)
  const next = appointmentData?.rows.find(row => row.status === 'scheduled' && Date.parse(row.starts) > Date.now())
  const updates = isPatient ? inboxUI.summary(extra) : ''
  return `
    ${operationsStaff() ? deliverySnapshot(operations?.exchange) : ''}
    ${isPatient ? patientNextStep(data.referralActions, next) : ''}
    ${isPatient ? patientWaitlistSummary(data.referralActions) : ''}
    ${isPatient ? `<div class="patient-overview-grid">${nextAppointmentCard(next, appointmentData, extra)}${updates}</div>
      <div id="patient-conversations">${recentConversations(data.recentConversations)}</div>` : ''}
    <div class="metrics${operationsStaff() ? ' staff-metrics' : ''}">
      ${[['total', total, 'queue'], ['submitted', counts.get('submitted') ?? 0, 'clock'],
        ['needs_info', counts.get('needs_info') ?? 0, 'inbox'], ['approved', counts.get('approved') ?? 0, 'check']]
        .map(([key, value, glyph]) => `<a class="card metric overview-metric" href="#${queueHash({ status: key === 'total' ? '' : key })}">
          <span class="metric-icon ${key}" aria-hidden="true">${icon(glyph)}</span>
          <div><h2>${referralStatus(key)}</h2><strong>${number(value)}</strong></div></a>`).join('')}
    </div>
    ${operationsStaff() ? operationsCenter(operations, appointmentReportScope(dates), counts.get('needs_info') ?? 0) : ''}
    ${clinicalReviewer() ? routingReportPanel(routingReport, routingDays, routingService, { ...filters, ...replyFilters }) : ''}
    ${operationsStaff() ? replyPerformancePanel(replyStats, replyFilters, filters, operations?.overdueByService) : ''}
    ${aging ? agingPanel(aging, filters, replyFilters) : ''}
    <section class="card"><div class="card-head"><h2>${t('activity')}</h2><a class="button text" href="#queue">${t('browseAll')}</a></div>
      ${table(list.rows.slice(0, 5))}
    </section>`
}




const appointmentBacklogStatuses = {
  '': 'appointmentBacklogAll',
  'due-soon': 'appointmentBacklogDueSoon',
  overdue: 'appointmentBacklogOverdue'
}

const appointmentScopes = {
  facility: {
    label: 'appointmentScopeFacility', rows: 'appointmentQuestionsByService', empty: 'noAppointmentQuestionsByService',
    ownership: '', csvTotal: 'facility', csvService: 'service', fileSuffix: ''
  },
  mine: {
    label: 'appointmentScopeMine', rows: 'assignedAppointmentQuestionsByService', empty: 'noAssignedAppointmentQuestions',
    ownership: 'mine', csvTotal: 'assigned_to_me', csvService: 'assigned_service', fileSuffix: '-assigned-to-me'
  },
  unassigned: {
    label: 'ownerUnassigned', rows: 'unassignedAppointmentQuestionsByService', empty: 'noUnassignedAppointmentQuestions',
    ownership: 'unassigned', csvTotal: 'unassigned', csvService: 'unassigned_service', fileSuffix: '-unassigned'
  }
}

function appointmentReportScope(params) {
  const scope = params.get('appointmentScope')
  return Object.hasOwn(appointmentScopes, scope) ? scope : 'facility'
}

function dueSoonAppointmentIntro(hours) {
  const window = new Intl.NumberFormat(lang, { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(hours)
  return t('dueSoonAppointmentQuestionsIntro').replace('{window}', window)
}

function appointmentQuestionsByService(operations, scope = 'facility') {
  const { appointmentQuestionsAsOf, responseHours, dueSoonHours } = operations
  const settings = appointmentScopes[scope]
  const overviewFilters = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]))
  const status = Object.hasOwn(appointmentBacklogStatuses, overviewFilters.appointmentStatus) ? overviewFilters.appointmentStatus : ''
  const overdueOnly = status === 'overdue'
  const dueSoonOnly = status === 'due-soon'
  const deadlineFirst = overviewFilters.appointmentOrder === 'deadline'
  const selectedService = services.includes(overviewFilters.appointmentService) ? overviewFilters.appointmentService : ''
  const filteredRows = operations[settings.rows].filter(row =>
    (!selectedService || row.service === selectedService) && (!overdueOnly || row.overdue > 0) && (!dueSoonOnly || row.dueSoon > 0))
  const deadline = row => dueSoonOnly ? row.earliestDueSoonAt : row.earliestReplyDueAt
  const rows = deadlineFirst ? filteredRows.toSorted((left, right) => deadline(left).localeCompare(deadline(right)))
    : dueSoonOnly ? filteredRows.toSorted((left, right) => right.dueSoon - left.dueSoon || deadline(left).localeCompare(deadline(right)))
      : filteredRows
  const snapshot = [appointmentQuestionsAsOf, responseHours]
  const columns = [
    { key: 'pending', label: 'appointmentReferralsAwaitingReply', csv: 'referrals_awaiting_reply', attention: 'appointment', show: !status },
    { key: 'overdue', label: 'appointmentReferralsOverdue', csv: 'overdue_referrals', attention: 'appointment-overdue', show: !dueSoonOnly },
    { key: 'pendingBookings', label: 'bookingsAwaitingReply', csv: 'bookings_awaiting_reply', show: !status },
    { key: 'overdueBookings', label: 'overdueBookings', csv: 'overdue_bookings', show: !dueSoonOnly },
    { key: 'dueSoon', label: 'appointmentReferralsDueSoon', csv: 'referrals_due_soon', attention: 'appointment-due-soon', show: dueSoonOnly },
    { key: 'dueSoonBookings', label: 'appointmentBookingsDueSoon', csv: 'bookings_due_soon', show: dueSoonOnly }
  ].filter(column => column.show)
  const values = row => columns.map(({ key }) => row[key])
  const totals = Object.fromEntries(columns.map(({ key }) => [key, rows.reduce((sum, row) => sum + row[key], 0)]))
  const earliestReplyDueAt = rows.map(deadline).sort()[0] ?? ''
  const csvWindow = dueSoonOnly ? [dueSoonHours] : []
  const csvRows = selectedService
    ? [[...snapshot, settings.csvService, selectedService, ...values(totals), earliestReplyDueAt, ...csvWindow]]
    : [[...snapshot, settings.csvTotal, '', ...values(totals), earliestReplyDueAt, ...csvWindow],
      ...rows.map(row => [...snapshot, settings.csvService, row.service, ...values(row), deadline(row), ...csvWindow])]
  const csv = [
    ['as_of_utc', 'reply_target_hours', 'scope', 'service', ...columns.map(column => column.csv), 'earliest_reply_due_utc',
      ...(dueSoonOnly ? ['due_soon_window_hours'] : [])],
    ...csvRows
  ].map(columns => columns.join(',')).join('\r\n') + '\r\n'
  const count = (service, attention, value, label) => {
    const display = number(value)
    if (!value) return display
    const href = queueHash({ service, attention, sort: 'oldest', ownership: settings.ownership })
    return `<a class="button text" href="#${escape(href)}" aria-label="${escape(t(service || 'allServices'))} · ${display} ${t(label)}">${display}</a>`
  }
  const deadlineLink = (service, dueAt, overdue) => {
    const display = date(dueAt)
    const attention = overdue ? 'appointment-overdue' : dueSoonOnly ? 'appointment-due-soon' : 'appointment'
    const href = queueHash({ service, attention, sort: 'oldest', ownership: settings.ownership })
    const label = [t(service || 'allServices'), t('appointmentEarliestReplyDue'), display]
    if (overdue) label.push(t('overdueReplyBadge'))
    return `<div class="reply-deadline">
      <a class="button text" href="#${escape(href)}" aria-label="${escape(label.join(' · '))}">
        <time data-backlog-reply-due datetime="${escape(dueAt)}">${display}</time>
      </a>
      ${overdue ? `<span class="escalation-tag" aria-hidden="true" data-backlog-overdue>${t('overdueReplyBadge')}</span>` : ''}
    </div>`
  }
  const serviceRecord = (service, row, dueAt) => [
    escape(t(service || 'allServices')),
    ...columns.map(({ key, attention, label }) => attention ? count(service, attention, row[key], label) : number(row[key])),
    deadlineLink(service, dueAt, !dueSoonOnly && row.overdue > 0)
  ]
  const records = rows.map(row => serviceRecord(row.service, row, deadline(row)))
  if (records.length && !selectedService) records.unshift(serviceRecord('', totals, earliestReplyDueAt))
  const serviceSuffix = selectedService ? '-' + selectedService : ''
  return `<section class="card appointment-service-summary" aria-labelledby="appointment-service-title"
    aria-describedby="appointment-service-target appointment-service-counts" data-appointment-report-scope="${scope}">
    <div class="card-head">
      <div><h3 id="appointment-service-title" tabindex="-1">${t('appointmentQuestionsByService')}</h3>
        <p class="muted">${t('appointmentSnapshotTime')} ·
          <time data-appointment-snapshot datetime="${escape(appointmentQuestionsAsOf)}">${date(appointmentQuestionsAsOf)}</time>
          <bdi>(${escape(timeZone())})</bdi></p>
      </div>
      <div class="schedule-actions">
        ${button('refreshAppointmentSnapshot', 'secondary', 'data-refresh-appointment-snapshot')}
        ${button('copyAppointmentBacklogLink', 'secondary', 'data-copy-appointment-backlog-link')}
        <a class="button secondary" data-appointment-questions-csv download="careops-appointment-questions${settings.fileSuffix}${status ? '-' + status : ''}${serviceSuffix}.csv"
          href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}">${t('replyPerformanceDownload')}</a>
      </div>
    </div>
    <div class="appointment-service-guide muted">
      <p id="appointment-service-target">${t('replyTargetHours').replace('{hours}', number(responseHours))}</p>
      <p id="appointment-service-counts">${dueSoonOnly ? dueSoonAppointmentIntro(dueSoonHours) : t('appointmentBacklogCountGuide')}</p>
    </div>
    <div class="inbox-toolbar">
      <div class="inbox-filters" role="group" aria-label="${t('appointmentQuestionScope')}">
        ${Object.entries(appointmentScopes).map(([value, settings]) => `<a class="button secondary"
          href="#${escape(overviewHash({ ...overviewFilters, appointmentScope: value }))}"
          data-appointment-scope="${value}"${scope === value ? ' aria-current="page"' : ''}>${t(settings.label)}</a>`).join('')}
      </div>
      <div class="inbox-filters" role="group" aria-label="${t('appointmentBacklogStatus')}">
        ${Object.entries(appointmentBacklogStatuses).map(([value, label]) => `<a class="button secondary"
          href="#${escape(overviewHash({ ...overviewFilters, appointmentStatus: value }))}"
          data-appointment-status="${value || 'all'}"${status === value ? ' aria-current="page"' : ''}>${t(label)}</a>`).join('')}
      </div>
      <div class="inbox-filters" role="group" aria-label="${t('appointmentBacklogOrder')}">
        ${[['', 'appointmentBacklogVolume'], ['deadline', 'appointmentEarliestReplyDue']].map(([value, label]) => `<a class="button secondary"
          href="#${escape(overviewHash({ ...overviewFilters, appointmentOrder: value }))}"
          data-appointment-order="${value || 'volume'}"${deadlineFirst === Boolean(value) ? ' aria-current="page"' : ''}>${t(label)}</a>`).join('')}
      </div>
    </div>
    <form class="filters appointment-backlog-filters" id="appointment-backlog-filters">
      <label>${t('service')}<select name="appointmentService">
        ${option('', t('allServices'), selectedService)}
        ${services.map(service => option(service, t(service), selectedService)).join('')}
      </select></label>
      <button class="button secondary" type="submit">${t('applyFilters')}</button>
    </form>
    ${activityRecords(['service', ...columns.map(column => column.label), 'appointmentEarliestReplyDue'], records, 0,
      dueSoonOnly ? 'dueSoonAppointmentQuestionsEmpty' : overdueOnly ? 'overdueAppointmentQuestionsEmpty' : selectedService ? 'appointmentQuestionsEmpty' : settings.empty)}
  </section>`
}

function waitlistServiceSummary({ waitlistByService, asOf }) {
  const count = (row, availability, total, label) => {
    if (!total) return number(0)
    const query = new URLSearchParams(availability ? { availability, service: row.service } : { service: row.service })
    return `<a href="#waitlist?${escape(query)}" aria-label="${escape(t(row.service))} · ${number(total)} ${t(label)}">${number(total)}</a>`
  }
  const rows = waitlistByService.map(row => [
    escape(t(row.service)),
    count(row, '', row.total, 'allWaitlistEntries'),
    count(row, 'open', row.matching, 'waitlistAvailableTimes'),
    count(row, 'waiting', row.total - row.matching, 'waitlistWaitingTimes'),
    count(row, 'waiting-week', row.waitingWeek, 'waitlistWaitingWeek'),
    row.oldestWaiting ? `<a href="#waitlist?${escape(new URLSearchParams({ availability: 'waiting', service: row.service }))}">
      <time datetime="${escape(row.oldestWaiting)}" data-oldest-waitlist-entry>${date(row.oldestWaiting)}</time></a>` : '—'
  ])
  const csv = [
    'service,total_waitlisted,with_matching_time,still_waiting,snapshot_utc,oldest_waiting_since_utc,waiting_7_days_or_more',
    ...waitlistByService.map(row => [row.service, row.total, row.matching, row.total - row.matching,
      asOf, row.oldestWaiting ?? '', row.waitingWeek].join(','))
  ].join('\r\n') + '\r\n'
  return `<section class="card waitlist-service-summary" aria-labelledby="waitlist-service-title">
    <div class="card-head">
      <div><h3 id="waitlist-service-title">${t('waitlistByService')}</h3>
        <p class="muted">${t('appointmentSnapshotTime')} · <time data-waitlist-snapshot datetime="${escape(asOf)}">${date(asOf)}</time>
          <bdi>(${escape(timeZone())})</bdi></p></div>
      <div class="schedule-actions">
        ${button('refreshAppointmentSnapshot', 'secondary', 'data-refresh-waitlist-snapshot')}
        ${rows.length ? `<a class="button secondary" data-waitlist-csv download="careops-waitlist-by-service.csv"
          href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}">${t('waitlistDownload')}</a>` : ''}
      </div>
    </div>
    ${activityRecords(['service', 'allWaitlistEntries', 'waitlistAvailableTimes', 'waitlistWaitingTimes',
      'waitlistWaitingWeek', 'waitlistOldestWaiting'], rows, 0, 'waitlistSummaryEmpty')}
  </section>`
}

function deliverySnapshot(exchange) {
  if (!exchange) return ''
  const exceptions = [['retryable', 'unconfirmedDeliveries'], ['rejected', 'rejectedDeliveries']]
    .filter(([status]) => exchange[status] > 0)
  const active = exceptions.length > 0
  const checked = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(exchange.asOf))
  return `<section class="card delivery-snapshot${active ? ' delivery-attention' : ''}" aria-labelledby="delivery-attention-title"
    data-exchange-snapshot${active ? ' data-delivery-attention' : ''}>
    <header class="delivery-snapshot-heading"><div>
      <h2 id="delivery-attention-title">${t(active ? 'deliveryAttention' : 'deliverySnapshot')}</h2>
      <p>${t(active ? 'deliveryAttentionDetail' : 'noDeliveryExceptions')}</p>
      <p class="muted">${t('appointmentSnapshotTime')} · <time datetime="${escape(exchange.asOf)}" data-exchange-snapshot-time>${checked}</time></p>
    </div>${button('refreshDeliverySnapshot', 'secondary', 'data-refresh-exchange-snapshot')}</header>
    ${active ? `<div class="schedule-actions">${exceptions.map(([status, label]) => `
      <a class="button secondary" href="#${escape(exchangeRoute({ status }))}">${t(label)} · ${number(exchange[status])}</a>`).join('')}</div>` : ''}
    ${exchange.oldestUnconfirmedUpdate ? `<p class="delivery-oldest-update">
      <a href="#${exchangeRoute({ status: 'retryable', sort: 'oldest' })}" data-oldest-unconfirmed-link>
        ${t('oldestUnconfirmedUpdate')} · <time datetime="${escape(exchange.oldestUnconfirmedUpdate)}"
          >${date(exchange.oldestUnconfirmedUpdate)}</time></a></p>` : ''}
    ${exchange.retryable ? `<div class="delivery-consent-breakdown">
      <h3>${t('unconfirmedConsentBreakdown')}</h3>
      <ul class="schedule-actions">
        ${[['granted', 'exchangeConsentGranted', exchange.retryableConsentGranted],
          ['needed', 'exchangeConsentNeeded', exchange.retryableConsentNeeded]].map(([consent, label, count]) => `
            <li><a class="button secondary" href="#${escape(exchangeRoute({ status: 'retryable', consent }))}">
              ${t(label)} <strong data-exchange-consent-count="${consent}">${number(count)}</strong></a></li>`).join('')}
      </ul></div>` : ''}
  </section>`
}

function clarificationServiceSummary({ clarificationsByService, clarificationAsOf, clarificationOwnership }) {
  const records = clarificationsByService.map(row => {
    const href = queueHash({ service: row.service, attention: 'clarification', sort: 'oldest' })
    const agedHref = queueHash({ service: row.service, attention: 'clarification-24h', sort: 'oldest' })
    return [
      escape(t(row.service)),
      `<span data-service-reply-count>${number(row.pending)}</span>`,
      `<a href="#${escape(agedHref)}" data-clarification-service-24h="${escape(row.service)}"
        aria-label="${escape(t(row.service))} · ${t('clarificationQueue24h')} · ${number(row.pending24h)}">${number(row.pending24h)}</a>`,
      `<div class="reply-deadline">
        <time datetime="${escape(row.oldestReplyAt)}">${date(row.oldestReplyAt)}</time>
        <small class="muted">${clarificationWait(row.oldestReplyAt, clarificationAsOf)}</small></div>`,
      `<a class="button secondary" href="#${escape(href)}" data-clarification-service="${escape(row.service)}"
        aria-label="${t('openQueue')} · ${escape(t(row.service))}">${t('openQueue')}</a>`
    ]
  })
  const csv = [
    'specialty,pending_replies,oldest_reply_utc,oldest_wait_hours,snapshot_utc,pending_replies_24h',
    ...clarificationsByService.map(({ service, pending, pending24h, oldestReplyAt }) =>
      [service, pending, oldestReplyAt, clarificationWaitHours(oldestReplyAt, clarificationAsOf), clarificationAsOf, pending24h].join(','))
  ].join('\r\n') + '\r\n'
  return `<section class="card clarification-service-summary" aria-labelledby="clarification-service-title">
    <div class="card-head">
      <div>
        <h3 id="clarification-service-title">${t('clarificationRepliesByService')}</h3>
        <p class="muted">${t('clarificationQueueChecked')} · <time data-clarification-service-snapshot
          datetime="${escape(clarificationAsOf)}">${date(clarificationAsOf)}</time> <bdi>(${escape(timeZone())})</bdi></p>
      </div>
      <div class="schedule-actions">
        ${button('refreshAppointmentSnapshot', 'secondary', 'data-refresh-clarification-snapshot')}
        ${records.length ? `<a class="button secondary" data-clarification-service-csv download="careops-patient-replies-by-specialty.csv"
          href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}">${t('downloadClarificationSnapshot')}</a>` : ''}
      </div>
    </div>
    <nav class="schedule-actions clarification-ownership" aria-label="${t('referralOwnership')}">
      ${Object.entries({ ...ownershipQueues, escalated: 'escalatedClarificationReplies' }).map(([ownership, label]) => {
        const href = queueHash({ ownership, attention: 'clarification', sort: 'oldest' })
        return `<a href="#${escape(href)}" class="button secondary" data-clarification-ownership="${ownership}">
          <span>${t(label)}</span> <strong class="badge submitted">${number(clarificationOwnership[ownership])}</strong></a>`
      }).join('')}
    </nav>
    ${activityRecords(['service', 'clarificationPendingCount', 'clarificationWaiting24h', 'oldestPendingClarification', 'action'], records, 0, 'clarificationSummaryEmpty')}
  </section>`
}

function oldestClarificationLink({ oldestPendingClarification: oldest, clarificationAsOf }) {
  if (!oldest) return ''
  const href = queueHash({ attention: 'clarification', sort: 'oldest', referral: oldest.id })
  return `<a class="oldest-clarification-link" data-oldest-clarification href="#${escape(href)}">
    <span><strong>${t('oldestPendingClarification')}</strong>
      <span class="muted">${t(oldest.service)} · ${clarificationWait(oldest.responded, clarificationAsOf)}</span>
      <time datetime="${escape(oldest.responded)}">${date(oldest.responded)}</time></span>${icon('arrow')}
  </a>`
}

function operationsCenter(operations, appointmentScope, waitingForPatient) {
  if (!operations) return `<section class="card operations-center">
    <div class="card-head"><h2>${t('operationsCenter')}</h2></div>
    <p class="empty">${t('operationsUnavailable')}</p>
  </section>`
  const { pending, pendingClarifications, pendingClarifications24h, oldestPendingClarification, exchange, ownership, scheduling,
    unassignedCorrective, waitingForReply, appointmentQuestions,
    appointmentQuestionsDueSoon, overdueAppointmentQuestions, overdueReplies, myOverdueReplies } = operations
  const queueLink = (target, title, value, snapshotCount, group = 'appointment') => `<li><a href="#${target}"><span>${title}</span>
    <strong class="task-count"${snapshotCount ? ` data-${group}-count="${snapshotCount}"` : ''}>${number(value)}</strong>${icon('arrow')}</a></li>`
  return `<section class="operations-center" aria-labelledby="operations-center-title">
    <h2 id="operations-center-title">${t('operationsCenter')}</h2>
    <div class="operations-grid">
      <section class="card operations-card">
        <h3>${icon('clock')}${t('oldestPending')}</h3>
        ${pending.length ? `<ul class="operations-list">${pending.map(row => `<li>
          <div><strong>${t(row.service)}</strong>
            <time datetime="${escape(row.updated)}">${date(row.updated)}</time></div>
          <a class="button secondary operations-referral" href="#${escape(queueHash({ status: 'submitted', sort: 'oldest', referral: row.id }))}"
            aria-label="${t('view')} #${escape(row.id.slice(0, 8).toUpperCase())}">${t('view')}</a>
        </li>`).join('')}</ul>` : `<p class="muted">${t('noPendingReview')}</p>`}
      </section>
      <section class="card operations-card">
        <h3>${icon('queue')}${t('workQueues')}</h3>
        <ul class="operations-list task-list">${Object.entries(ownershipQueues).map(([key, label]) =>
          queueLink(queueHash({ ownership: key }), t(label), ownership[key])).join('')}
          ${queueLink(queueHash({ attention: 'clarification', sort: 'oldest' }), t('clarificationQueue'), pendingClarifications, 'pending', 'clarification')}
          ${queueLink(queueHash({ status: 'needs_info', sort: 'oldest' }), t('waitingForPatientQueue'), waitingForPatient, 'pending', 'patient-response')}
          ${queueLink(queueHash({ attention: 'patient-followup', sort: 'oldest' }), t('patientFollowUpQueue'), operations.patientFollowUps, 'pending', 'patient-followup')}
          ${queueLink(queueHash({ attention: 'clarification-24h', sort: 'oldest' }), t('clarificationQueue24h'), pendingClarifications24h, 'pending24h', 'clarification')}
          <li data-oldest-clarification-slot${oldestPendingClarification ? '' : ' hidden'}>${oldestClarificationLink(operations)}</li>
          ${queueLink(queueHash({ attention: 'reply', sort: 'oldest' }), t('patientReplyQueue'), waitingForReply)}
          ${queueLink(queueHash({ attention: 'appointment', sort: 'oldest' }), t('appointmentQuestions'), appointmentQuestions, 'appointmentQuestions')}
          ${queueLink(queueHash({ attention: 'appointment-due-soon', sort: 'oldest' }), t('appointmentQuestionsDueSoon'), appointmentQuestionsDueSoon, 'appointmentQuestionsDueSoon')}
          ${queueLink(queueHash({ attention: 'appointment-overdue', sort: 'oldest' }), t('overdueAppointmentQuestions'), overdueAppointmentQuestions, 'overdueAppointmentQuestions')}
          ${queueLink(queueHash({ attention: 'overdue', sort: 'oldest' }), t('overdueReplyQueue'), overdueReplies)}
          ${queueLink(queueHash({ ownership: 'mine', attention: 'overdue', sort: 'oldest' }), t('myOverdueReplyQueue'), myOverdueReplies)}
          ${queueLink(routingRecoveryQueue(),
            t('routingRecoveryQueue'), operations.routingRecovery, 'missed', 'routing')}
          ${queueLink(routingRecoveryQueue({ aged: true }),
            t('routingRecovery24hTitle'), operations.routingRecovery24h, 'missed24h', 'routing')}
          ${operations.unavailableRoutingOwners > 0
            ? queueLink('directory?section=routing', t('routingRulesNeedAttention'), operations.unavailableRoutingOwners, 'unavailable', 'routing') : ''}
          ${Number.isInteger(unassignedCorrective)
            ? queueLink('correctiveActions?status=unassigned', t('unassignedCorrective'), unassignedCorrective) : ''}
          ${exchange ? ['retryable', 'rejected'].map(status =>
            queueLink(exchangeRoute({ status }), t(status === 'retryable' ? 'unconfirmedDeliveries' : 'rejectedDeliveries'),
              exchange[status], status, 'exchange')).join('') : ''}
        </ul>
        ${exchange ? '' : `<p class="muted">${t('exchange_unavailable')}</p>`}
      </section>
      <section class="card operations-card">
        <h3>${icon('appointments')}${t('schedulingSnapshot')}</h3>
        <ul class="operations-list task-list">
          ${queueLink('appointments', t('upcoming48'), scheduling.upcoming, 'upcoming', 'scheduling')}
          ${queueLink('waitlist', t('waitlistTotal'), scheduling.waiting, 'waiting', 'scheduling')}
          ${queueLink('waitlist?availability=open', t('waitlistWithSlots'), scheduling.matching, 'matching', 'scheduling')}
        </ul>
      </section>
      ${clarificationServiceSummary(operations)}
      ${waitlistServiceSummary(scheduling)}
      ${appointmentQuestionsByService(operations, appointmentScope)}
    </div>
  </section>`
}

async function refreshDeliverySnapshot(control) {
  const panel = control.closest('[data-exchange-snapshot]')
  if (panel.getAttribute('aria-busy') === 'true') return
  const hash = location.hash
  const isActive = () => panel.isConnected && location.hash === hash
  control.setAttribute('aria-disabled', 'true')
  panel.setAttribute('aria-busy', 'true')
  try {
    const exchange = await request('/api/exchange/summary')
    if (!isActive()) return
    if (!exchange) throw new Error('exchange_unavailable')
    const restoreFocus = panel.contains(document.activeElement)
    const view = panel.parentElement
    panel.outerHTML = deliverySnapshot(exchange)
    for (const item of view.querySelectorAll('[data-exchange-count]')) {
      item.textContent = number(exchange[item.dataset.exchangeCount])
    }
    if (restoreFocus) view.querySelector('[data-refresh-exchange-snapshot]')?.focus({ preventScroll: true })
    notify(t('deliverySnapshotRefreshed'))
  } catch {
    if (isActive()) notify(t('deliverySnapshotRefreshFailed'), true)
  } finally {
    control.removeAttribute('aria-disabled')
    panel.removeAttribute('aria-busy')
  }
}

async function refreshClarificationSnapshot(control) {
  if (control.getAttribute('aria-disabled') === 'true') return
  const panel = control.closest('.clarification-service-summary')
  const center = panel.closest('.operations-center')
  const hash = location.hash
  const isCurrent = () => panel.isConnected && hash === location.hash
  control.setAttribute('aria-disabled', 'true')
  panel.setAttribute('aria-busy', 'true')
  try {
    const operations = await request('/api/operations')
    if (!isCurrent()) return
    const oldest = center.querySelector('[data-oldest-clarification-slot]')
    const restoreFocus = panel.contains(document.activeElement) || oldest.contains(document.activeElement)
    panel.outerHTML = clarificationServiceSummary(operations)
    oldest.innerHTML = oldestClarificationLink(operations)
    oldest.hidden = !operations.oldestPendingClarification
    center.querySelector('[data-clarification-count=pending]').textContent = number(operations.pendingClarifications)
    center.querySelector('[data-clarification-count=pending24h]').textContent = number(operations.pendingClarifications24h)
    if (restoreFocus) center.querySelector('[data-refresh-clarification-snapshot]').focus({ preventScroll: true })
    notify(t('clarificationSnapshotRefreshed'))
  } catch {
    if (isCurrent()) notify(t('clarificationSnapshotRefreshFailed'), true)
  } finally {
    control.removeAttribute('aria-disabled')
    panel.removeAttribute('aria-busy')
  }
}

async function refreshOperationsSnapshot(control) {
  const waitlist = control.hasAttribute('data-refresh-waitlist-snapshot')
  const panel = control.closest(waitlist ? '.waitlist-service-summary' : '.appointment-service-summary')
  if (panel.getAttribute('aria-busy') === 'true') return
  const scope = panel.dataset.appointmentReportScope
  const center = panel.closest('.operations-center')
  control.setAttribute('aria-disabled', 'true')
  panel.setAttribute('aria-busy', 'true')
  try {
    const operations = await request('/api/operations')
    if (!panel.isConnected) return
    const restoreFocus = panel.contains(document.activeElement)
    panel.outerHTML = waitlist ? waitlistServiceSummary(operations.scheduling) : appointmentQuestionsByService(operations, scope)
    const countKey = waitlist ? 'data-scheduling-count' : 'data-appointment-count'
    const counts = waitlist ? operations.scheduling : operations
    for (const count of center.querySelectorAll(`[${countKey}]`)) {
      count.textContent = number(counts[count.getAttribute(countKey)])
    }
    if (restoreFocus) {
      const button = waitlist ? '[data-refresh-waitlist-snapshot]' : '[data-refresh-appointment-snapshot]'
      center.querySelector(button)?.focus({ preventScroll: true })
    }
    notify(t(waitlist ? 'waitlistSnapshotRefreshed' : 'appointmentSnapshotRefreshed'))
  } catch (error) {
    if (panel.isConnected) showError(error)
  } finally {
    control.removeAttribute('aria-disabled')
    panel.removeAttribute('aria-busy')
  }
}

function appointmentBacklogHash(params) {
  return '#' + overviewHash({
    section: 'appointment-backlog',
    appointmentScope: appointmentReportScope(params),
    appointmentStatus: params.get('appointmentStatus') ?? '',
    appointmentOrder: params.get('appointmentOrder') ?? '',
    appointmentService: params.get('appointmentService') ?? ''
  })
}

function appointmentBacklogReturn(hash) {
  const [route, query] = hash.split('?')
  const params = new URLSearchParams(query)
  return route === '#overview' && params.get('section') === 'appointment-backlog' ? appointmentBacklogHash(params) : ''
}

function sharedReplyQueueReturn(hash) {
  const filters = currentQueueFilters(hash)
  const { status, service, ownership, attention, receivedFrom, receivedThrough, sort } = filters
  if (hash.split('?')[0] !== '#queue' || !(isClarificationQueue(attention) || isWaitingForPatientQueue(filters))) return ''
  const datesValid = [receivedFrom, receivedThrough].every(value => {
    if (!value) return true
    const date = new Date(value)
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.valueOf()) && date.toISOString().startsWith(value + 'T')
  }) && (!receivedFrom || !receivedThrough || receivedFrom <= receivedThrough)
  return '#' + queueHash({
    attention,
    status: statuses.includes(status) ? status : '',
    service: services.includes(service) ? service : '',
    ownership: Object.hasOwn(ownershipQueues, ownership) ? ownership : '',
    receivedFrom: datesValid ? receivedFrom : '',
    receivedThrough: datesValid ? receivedThrough : '',
    sort: ['newest', 'oldest', 'receivedOldest'].includes(sort) ? sort : 'newest'
  })
}

async function copyStaffViewLink(control, hash, { title, copied, manual, field }) {
  if (!hash) return
  const url = new URL(location.href)
  url.search = ''
  url.hash = hash
  try {
    await navigator.clipboard.writeText(url.href)
    if (control.isConnected) notify(t(copied))
  } catch {
    if (!control.isConnected) return
    const dialog = modal(title, `<label>${t(manual)}
      <input type="url" value="${escape(url.href)}" readonly dir="ltr" ${field}></label>`)
    const input = dialog?.querySelector('input[type=url]')
    input?.focus()
    input?.select()
  }
}

function dashboardAppointmentLink(appointment) {
  return `<a class="button primary" href="${escape(appointmentDetailsURL(appointment.id, '#overview'))}" data-dashboard-appointment>${t('viewAppointmentDetails')}</a>`
}

function patientWaitlistSummary(actions) {
  const opening = actions?.waitlistReady
  if (actions?.waitlistWaiting) {
    return `<section class="card patient-waitlist-summary" data-patient-waitlist-waiting><div class="card-head">
      <div><h2>${t('waitlistAwaitingOpening')}</h2><p class="muted">${t('waitlistAwaitingOpeningDetail')}</p></div>
      <a class="button secondary" href="#waitlist">${t('appointmentWaitlist')}</a>
    </div></section>`
  }
  if (!opening) return ''
  return `<section class="card patient-waitlist-summary" data-patient-waitlist-opening><div class="card-head">
    <div><h2>${t('waitlistOpening')}</h2>
      <p>${t(opening.service)} · <time datetime="${escape(opening.nextStart)}">${date(opening.nextStart)}</time></p>
      ${appointmentZone()}
    </div>
    ${button('bookAppointment', 'primary', `data-schedule-action="book" data-referral="${escape(opening.id)}"
      data-preferred-start="${escape(opening.nextStart)}"`)}
  </div></section>`
}

function patientNextStep(actions, appointment) {
  const needsInfo = actions?.needsInfo
  const bookable = actions?.bookable
  let heading = t('patientWelcome')
  let description = t('patientIntro')
  let action = `<a class="button primary" href="#queue">${t('viewReferrals')}</a>`
  if (needsInfo) {
    heading = t('nextStepReply')
    description = t(needsInfo.service)
    action = button('respondToRequest', 'primary', `data-open="${escape(needsInfo.id)}" data-open-referral-reply`)
  } else if (appointment) {
    heading = t('nextStepAppointment')
    description = t(appointment.service)
    action = dashboardAppointmentLink(appointment)
  } else if (bookable) {
    heading = t('nextStepBook')
    description = t(bookable.service)
    action = button('bookAppointment', 'primary', `data-schedule-action="book" data-referral="${escape(bookable.id)}"`)
  }
  return `<section class="patient-next card">
    <div class="patient-next-content">
      <span class="next-step-label">${t('yourNextStep')}</span>
      <h2>${heading}</h2><p>${description}</p>
      <div class="patient-next-actions">${action}</div>
    </div>
    <div class="patient-next-visual"><img src="/images/consultation.webp" width="1280" height="640" alt=""></div>
  </section>`
}

function appointmentReplyStatus(row) {
  return `<span data-appointment-awaiting-reply="${escape(row.id)}"${row.awaitingReply ? '' : ' hidden'}>
    <span class="badge needs_info">${t('waitingForCareTeamReply')}</span></span>`
}

function appointmentCalendarLink(row) {
  return `<a class="button secondary" href="/api/appointments/${encodeURIComponent(row.id)}/calendar?lang=${lang}"
    download="careops-appointment.ics" data-appointment-calendar="${escape(row.id)}">${t('downloadAppointmentCalendar')}</a>`
}

function appointmentUnread(row) {
  if (!row?.unreadReplies) return ''
  return `<span class="badge submitted" data-appointment-unread="${escape(row.id)}">${number(row.unreadReplies)} · ${t('unreadReplies')}</span>
    ${button('markRepliesRead', 'text', `data-read-replies="${escape(row.referral)}"
      data-appointment="${escape(row.id)}" data-through="${escape(row.unreadThrough)}"
      aria-label="${t('markRepliesRead')} · ${escape(date(row.starts))}"`)}`
}

function nextAppointmentCard(next, schedule, inbox) {
  return `<section class="card next-appointment">
    <div class="card-head"><h2 id="next-appointment-title" tabindex="-1">${t('nextAppointment')}</h2></div>
    <div class="next-appointment-body">
      ${next ? `<div class="appointment-date"><span aria-hidden="true">▣</span>
        <div><h3>${t(next.service)}</h3><time datetime="${escape(next.starts)}">${date(next.starts)}</time>${appointmentZone()}</div></div>`
        : `<p class="muted">${t(schedule ? 'noUpcomingAppointments' : 'appointmentsUnavailable')}</p>`}
      ${inboxUI.nextReminder(next, inbox)}
      <div class="schedule-actions">
        ${next ? dashboardAppointmentLink(next) : ''}
        <a class="button secondary" href="#appointments">${t('appointments')}</a>
        ${next ? appointmentCalendarLink(next) : ''}
        ${next ? button('appointmentMessages', 'secondary', `data-referral-messages="${escape(next.referral)}" data-appointment="${escape(next.id)}"`) : ''}
        ${next ? appointmentReplyStatus(next) : ''}
        ${appointmentUnread(next)}
      </div>
    </div>
  </section>`
}

function conversationStatus(sender) {
  const key = sender === 'careTeam' ? 'latestMessageFromCareTeam' : 'waitingForCareTeamReply'
  return `<span class="badge ${sender === 'patient' ? 'needs_info' : 'submitted'}" data-latest-sender="${escape(sender)}">${t(key)}</span>`
}

function conversationRecords(rows, emptyMessage = 'messageEmpty') {
  return activityRecords(['service', 'reference', 'lastMessage', 'status', 'action'], rows.map(row => {
    const id = escape(row.id)
    const reference = '#' + escape(row.id.slice(0, 8).toUpperCase())
    return [escape(t(row.service)), `<bdi class="ref">${reference}</bdi>`,
      `<time datetime="${escape(row.created)}">${date(row.created)}</time>`,
      `<div class="conversation-status">${conversationStatus(row.sender)}
        ${row.unreadReplies ? `<span class="badge submitted" data-unread-replies>${number(row.unreadReplies)} · ${t('unreadReplies')}</span>` : ''}</div>`,
      `<div class="conversation-actions">
        ${button('openConversation', 'secondary', `data-referral-messages="${id}" aria-label="${t('openConversation')} ${reference}"`)}
        ${row.unreadThrough ? button('markRepliesRead', 'text', `data-read-replies="${id}" data-through="${row.unreadThrough}" aria-label="${t('markRepliesRead')} ${reference}"`) : ''}
      </div>`]
  }), 0, emptyMessage)
}

function recentConversations(rows) {
  if (!rows?.length) return ''
  return `<section class="card" aria-labelledby="recent-conversations-title">
    <div class="card-head"><h2 id="recent-conversations-title">${t('recentConversations')}</h2>
      <a class="button secondary" href="#conversations">${t('allConversations')}</a></div>
    ${conversationRecords(rows)}
  </section>`
}

function conversationsURL(status, page = 1) {
  const query = new URLSearchParams()
  if (status) query.set('status', status)
  if (page > 1) query.set('page', page)
  return '#conversations' + (query.size ? '?' + query : '')
}

async function conversationResults(hash) {
  const { rows, page, status, hasNext } = await request('/api/conversations?' + (hash.split('?')[1] ?? ''))
  const pageLink = (label, destination, enabled) => enabled
    ? `<a class="button secondary" href="${escape(conversationsURL(status, destination))}">${t(label)}</a>`
    : button(label, 'secondary', 'disabled')
  return `<nav class="queue-tabs" aria-label="${t('conversationFilter')}">${[
    ['', 'allConversations'], ['unread', 'unreadReplies'], ['waiting', 'waitingForCareTeamReply'], ['replied', 'latestMessageFromCareTeam']
  ].map(([value, label]) =>
    `<a href="${escape(conversationsURL(value))}"${value === status ? ' aria-current="page"' : ''}>${t(label)}</a>`).join('')}</nav>
    <section class="card">
      ${conversationRecords(rows, status === 'unread' ? 'noUnreadReplies' : 'noMatchingConversations')}
      ${page > 1 || hasNext ? `<div class="pager">
        ${pageLink('previous', page - 1, page > 1)}
        <span>${t('page')} ${number(page)}</span>
        ${pageLink('next', page + 1, hasNext)}
      </div>` : ''}
    </section>`
}

async function conversationsView() {
  return `<p class="page-intro">${t('conversationsIntro')}</p>
    <div id="all-conversations">${await conversationResults(location.hash)}</div>`
}

function nextClarificationAction(filters, row) {
  if (!row) return ''
  const href = queueHash({ ...filters, referral: row.id })
  return `<a class="button primary" href="#${escape(href)}" data-next-clarification>${t('reviewNextClarification')}</a>`
}

function clarificationReviewOutcome(outcome, nextAction = '') {
  const approved = outcome.action === 'approve'
  return `<section class="card card-head clarification-outcome" aria-labelledby="clarification-outcome-title" data-clarification-outcome>
    <div>
      <h2 id="clarification-outcome-title" tabindex="-1">${t(approved ? 'referral_approved' : 'information_requested')}</h2>
      <p><bdi class="ref" title="${escape(outcome.id)}">#${escape(outcome.id.slice(0, 8).toUpperCase())}</bdi></p>
    </div>
    <div data-clarification-outcome-next${nextAction ? '' : ' hidden'}>${nextAction}</div>
  </section>`
}

async function loadQueuePage(filters) {
  const load = () => request('/api/referrals?' + new URLSearchParams(filters))
  let result = await load()
  if (!result.rows.length && filters.page > 1) {
    filters.page -= 1
    result = await load()
    if (!result.rows.length && filters.page > 1) {
      filters.page = 1
      result = await load()
    }
  }
  return result
}

function queuePageRecords(result, filters, selected) {
  return `${table(result.rows, operationsStaff() ? filters : null, selected, result.asOf)}
    ${filters.page > 1 || result.hasNext ? pager(filters.page, result.hasNext) : ''}`
}

async function refreshReplyReviewQueue(control, { announce = true } = {}) {
  if (control.getAttribute('aria-disabled') === 'true') return
  const hash = location.hash
  const view = control.closest('.queue-results')
  const records = view.querySelector('[data-queue-page]')
  const next = view.querySelector('[data-clarification-outcome-next]')
  const filters = currentQueueFilters()
  const previousPage = filters.page
  const waiting = isWaitingForPatientQueue(filters)
  const panel = view.parentElement.querySelector('[data-referral-panel]')
  const selected = panel?.dataset.referralPanel
  const current = () => control.isConnected && location.hash === hash
  control.setAttribute('aria-disabled', 'true')
  records.setAttribute('aria-busy', 'true')
  try {
    const result = await loadQueuePage(filters)
    if (!current()) return
    if (previousPage !== filters.page) {
      history.replaceState(null, '', '#' + queueHash({ ...filters, referral: selected }))
      const back = panel?.querySelector('[data-back-to-queue]')
      if (back) back.href = '#' + queueHash(filters)
    }
    const focused = document.activeElement
    if (records.contains(focused) || next?.contains(focused)) control.focus({ preventScroll: true })
    records.innerHTML = queuePageRecords(result, filters, selected)
    if (next) {
      next.innerHTML = nextClarificationAction(filters, result.rows[0])
      next.hidden = !result.rows.length
    }
    const checked = view.querySelector('[data-reply-review-checked]')
    checked.dateTime = result.asOf
    checked.textContent = date(result.asOf)
    if (announce) notify(t(waiting ? 'waitingForPatientRefreshed' : 'clarificationQueueRefreshed'))
    return true
  } catch {
    if (current()) notify(t(waiting ? 'waitingForPatientRefreshFailed' : 'clarificationQueueRefreshFailed'), true)
    return false
  } finally {
    control.removeAttribute('aria-disabled')
    records.removeAttribute('aria-busy')
  }
}

async function queueView(outcome) {
  const frame = renderId
  const hash = location.hash
  const filters = currentQueueFilters()
  const previousPage = filters.page
  const selection = new URLSearchParams(hash.split('?')[1]).get('referral')
  const selected = operationsStaff() && /^[a-f0-9-]{36}$/.test(selection ?? '') ? selection : null
  const result = await loadQueuePage(filters)
  if (previousPage !== filters.page && frame === renderId && hash === location.hash) {
    history.replaceState(null, '', '#' + queueHash({ ...filters, referral: selected }))
  }
  const { rows, responseHours, dueSoonHours, asOf, routingWindow } = result
  const overdueIntro = filters.ownership === 'mine' ? 'myOverdueReplyQueueIntro' : 'overdueReplyQueueIntro'
  const replyIntro = dueSoonHours ? dueSoonAppointmentIntro(dueSoonHours) : t(filters.attention === 'overdue' ? overdueIntro
    : filters.attention === 'appointment-overdue' ? 'overdueAppointmentQuestionsIntro'
      : filters.attention === 'appointment' ? 'appointmentQuestionsIntro' : 'patientReplyQueueIntro')
  const clarificationQueue = isClarificationQueue(filters.attention)
  const waitingForPatient = operationsStaff() && isWaitingForPatientQueue(filters)
  const clarificationIntro = filters.attention === 'clarification-24h' ? 'clarification24hIntro' : 'clarificationQueueIntro'
  const routingRecovery = isRoutingRecoveryQueue(filters.attention)
  const routingAged = filters.attention === 'routing-missed-24h'
  const waitingIntro = filters.attention === 'patient-followup' ? 'patientFollowUpQueueIntro' : 'waitingForPatientQueueIntro'
  const intro = patient() ? t('myReferralsIntro') : isReplyQueue(filters.attention) ? replyIntro
    : t(routingRecovery ? (routingAged ? 'routingRecovery24hIntro' : 'routingRecoveryIntro') : clarificationQueue ? clarificationIntro : waitingForPatient ? waitingIntro : 'queueIntro')
  const close = escape(queueHash(filters))
  const backlog = isAppointmentReplyQueue(filters.attention) ? overviewHash({
    section: 'appointment-backlog',
    appointmentScope: Object.hasOwn(appointmentScopes, filters.ownership) ? filters.ownership : 'facility',
    appointmentService: filters.service,
    appointmentStatus: filters.attention === 'appointment-overdue' ? 'overdue' : filters.attention === 'appointment-due-soon' ? 'due-soon' : ''
  }) : ''
  return `<div class="review-workspace${selected ? ' has-selection' : ''}">
    <div class="queue-results">
      ${outcome ? clarificationReviewOutcome(outcome, nextClarificationAction(filters, rows[0])) : ''}
      ${filters.attention === 'patient-followup' ? `<h2 id="request-follow-up-title">${t('patientFollowUpQueue')}</h2>` : ''}
      ${routingRecovery ? `<h2 id="routing-recovery-title" tabindex="-1">${t(routingAged ? 'routingRecovery24hTitle' : 'routingRecoveryQueue')}${filters.service ? ` · ${escape(t(filters.service))}` : ''}</h2>` : ''}
      <p class="page-intro">${intro}</p>
      ${routingWindow ? `<p class="muted" data-routing-queue-window>${t('routingQueueIntakeService')} · ${escape(t(routingWindow.service))}<br>
        ${routingWindowLabel(routingWindow.from, routingWindow.asOf)}</p>
        <p><a class="button secondary" href="#${escape(overviewHash({
          routingDays: filters.routingDays, routingService: routingWindow.service, section: 'routing-report'
        }))}" data-back-to-routing-report>${t('backToRoutingReport')}</a></p>` : ''}
      ${routingRecovery && filters.service && clinicalReviewer() ? `<p><a class="button secondary" href="#directory?section=routing"
        data-back-to-routing-rules>${t('backToRoutingRules')}</a></p>` : ''}
      ${responseHours ? `<p class="muted">${t('replyTargetHours').replace('{hours}', number(responseHours))}</p>` : ''}
      ${backlog ? `<p><a class="button secondary" href="#${escape(backlog)}" data-appointment-backlog-link>
        ${t('viewAppointmentBacklog')}</a></p>` : ''}
      <section class="card">
        ${clarificationQueue || waitingForPatient ? `<div class="card-head clarification-refresh">
          <p class="muted">${t('clarificationQueueChecked')} · <time data-reply-review-checked datetime="${escape(asOf)}">${date(asOf)}</time></p>
          <div class="schedule-actions">
            ${button(waitingForPatient ? 'refreshPatientRequests' : 'refreshClarificationQueue', 'secondary',
              waitingForPatient ? 'data-refresh-patient-requests' : 'data-refresh-clarifications')}
            ${button('copyClarificationQueueLink', 'secondary', 'data-copy-clarification-queue-link')}
          </div>
        </div>` : ''}
        ${filtersBar(filters)}<div data-queue-page>${queuePageRecords(result, filters, selected)}</div>
      </section>
    </div>
    ${selected ? `<section class="card referral-panel" data-referral-panel="${escape(selected)}"
       aria-labelledby="referral-panel-title">
      <header class="card-head"><h2 id="referral-panel-title" tabindex="-1">${t('details')}</h2>
        <a class="button secondary" href="#${close}" data-back-to-queue>${t('backToQueue')}</a></header>
      <div class="referral-panel-body" aria-busy="true"><p role="status">${t('loading')}</p></div>
    </section>` : ''}
  </div>`
}

async function loadCatalog() {
  catalogCache ??= await request('/capabilities.json')
  return catalogCache
}

function currentCatalogFilters() {
  return catalogFilters(new URLSearchParams(location.hash.split('?')[1]))
}

function coverageTiles(entries, area, coverage) {
  const counts = coverageCounts(entries)
  const totals = { ...counts, remaining: counts.partial + counts.planned }
  return `<div class="catalog-stats">${coverageFilters.map(key =>
    `<a href="${escape(catalogURL({ area, coverage: key }))}" data-catalog-coverage="${key}"${key === coverage ? ' aria-current="page"' : ''}>
      ${badge(key)}<strong>${number(totals[key])}</strong></a>`).join('')}</div>`
}



function capabilitySummary(entries, { area, coverage }) {
  const group = area ? entries.filter(entry => capabilityArea(entry.id) === area) : entries
  return `<section class="card capability-summary">
    <div class="card-head"><div><h2>${t(area || 'capabilityCoverage')}</h2>
      <p class="muted">${number(group.length)} ${t('entries')}</p></div>
      <a class="button secondary" href="/api/capabilities/source" target="_blank" rel="noopener">${t('openRequirements')}</a></div>
    ${coverageTiles(group, area, coverage)}
  </section>`
}

function catalogRemainingAreas(entries, size) {
  const rows = remainingCapabilitiesByArea(entries).map(({ area, partial, planned, remaining }) => {
    const href = catalogURL({ area, coverage: 'remaining', size })
    const link = `<a href="${escape(href)}" data-catalog-remaining-area="${area}">${t(area)}</a>`
    return [link, number(partial), number(planned), number(remaining)]
  })
  return `<details class="card catalog-area-summary" data-catalog-area-summary>
    <summary>${t('catalogRemainingByArea')}</summary>
    ${activityRecords(['capabilityAreaLabel', 'partial', 'planned', 'remaining'], rows, 0, 'noCapabilities')}
  </details>`
}

async function catalogView() {
  const entries = await loadCatalog()
  const filters = currentCatalogFilters()
  const found = selectCapabilities(entries, filters)
  const remainingCounts = filters.coverage === 'remaining' ? coverageCounts(found) : null
  const csvName = ['careops-capabilities', filters.area, filters.coverage].filter(Boolean).join('-') + '.csv'
  const size = filters.size === 'all' ? Math.max(1, found.length) : Number(filters.size)
  const page = Math.min(filters.page, Math.max(1, Math.ceil(found.length / size)))
  const offset = (page - 1) * size
  const visible = found.slice(offset, offset + size)
  const pageLabels = catalogSourcePages(entries).map(group => option(group.page,
    `${t('page')} ${number(group.page)} · ${number(group.first)}–${number(group.last)}`, Number(filters.source))).join('')
  return `<p class="page-intro">${t('catalogIntro')}</p>
    ${capabilitySummary(entries, filters)}
    ${!filters.area && !filters.q && !filters.source && (!filters.coverage || filters.coverage === 'remaining')
      ? catalogRemainingAreas(entries, filters.size) : ''}
    <section class="card capability-results">
      <form class="filters catalog-library-filters" id="catalog-filters">
        <label>${t('catalogSearch')}<input name="q" type="search" value="${escape(filters.q)}" maxlength="140"></label>
        <label>${t('capabilityAreaLabel')}<select name="area">${option('', t('allCapabilityAreas'), filters.area)}
          ${capabilityAreas.map(area => option(area, t(area), filters.area)).join('')}</select></label>
        <label>${t('coverage')}<select name="coverage">${option('', t('allCoverage'), filters.coverage)}
          ${coverageFilters.map(key => option(key, t(key), filters.coverage)).join('')}</select></label>
        <label>${t('sourcePage')}<select name="source">${option('', t('allSourcePages'), filters.source)}${pageLabels}</select></label>
        <label>${t('rowsPerPage')}<select name="size">${option('all', t('showAllRows'), filters.size)}
          ${option('24', number(24), filters.size)}${option('48', number(48), filters.size)}</select></label>
        <div class="catalog-actions"><button class="button primary" type="submit">${t('search')}</button>
          <a class="button text" href="${catalogURL()}">${t('resetFilters')}</a></div>
      </form>
      <div class="catalog-result-header">
        <div class="catalog-note" role="status"><strong>${number(found.length)} ${t('entries')}</strong>
          ${remainingCounts ? `<span data-catalog-remaining-breakdown>
            ${t('partial')} ${number(remainingCounts.partial)} · ${t('planned')} ${number(remainingCounts.planned)}
          </span>` : ''}
          ${found.length > size ? `<span>${t('catalogRows')} ${number(offset + 1)}–${number(offset + visible.length)}</span>` : ''}
          ${lang === 'ar' ? `<span>${t('sourceTitles')}</span>` : ''}</div>
        ${found.length ? `<a class="button secondary" download="${escape(csvName)}" data-catalog-csv
          href="data:text/csv;charset=utf-8,${encodeURIComponent(capabilityCatalogCsv(found, t))}">${t('downloadCatalogCsv')}</a>` : ''}
      </div>
      ${visible.length ? `<div class="table-scroll"><table><thead><tr><th scope="col">ID</th><th scope="col">${t('title')}</th>
        <th scope="col">${t('coverage')}</th><th scope="col">${t('action')}</th></tr></thead>
        <tbody>${visible.map(({ id, title }) => `<tr>
          <td class="ref">#${number(id)}</td><td><bdi lang="en">${escape(title)}</bdi>${filters.area ? '' : `<small class="catalog-area-label">${t(capabilityArea(id))}</small>`}</td>
          <td>${badge(capabilityCoverage(id).status)}</td>
          <td>${button('view', 'text', `data-capability="${id}" aria-label="${t('view')} #${number(id)}"`)}</td></tr>`).join('')}</tbody></table></div>`
        : `<p class="empty">${t('noCapabilities')}</p>`}
      ${found.length > size ? pager(page, page * size < found.length) : ''}
    </section>`
}

async function openCapability(id) {
  if (!session.user || patient()) return
  const entry = (await loadCatalog()).find(row => row.id === id)
  if (!entry) return
  const { status, detail, route } = capabilityCoverage(id)
  const area = capabilityArea(id)
  const hasWorkflow = route && (route !== 'exchange' || operationsStaff()) && (route !== 'audit' || showAudit()) &&
    (route !== 'complaints' || canUseComplaints()) && (route !== 'incidents' || operationsStaff()) &&
    (!['incidentPatterns', 'auditSamples', 'qualityMeasures'].includes(route) || clinicalReviewer()) &&
    (route !== 'correctiveActions' || operationsStaff())
  modal('capabilityDetails', `
    <div class="detail-meta"><bdi class="ref">#${number(entry.id)}</bdi>${badge(status)}</div>
    <h3><bdi lang="en">${escape(entry.title)}</bdi></h3>
    <p>${t(detail)}</p>
    ${area ? `<a href="${escape(catalogURL({ area }))}" class="catalog-detail-area" data-close-modal>${t(area)}</a>` : ''}
    <div class="catalog-actions">
      ${hasWorkflow ? `<a class="button primary" href="#${route}" data-close-modal>${t(route)}</a>` : ''}
      <a class="button secondary" href="/api/capabilities/source#page=${entry.page}" target="_blank" rel="noopener">
        ${t('sourcePage')} ${number(entry.page)}</a>
      <a class="button text" href="${catalogURL({ q: '#' + entry.id })}" data-close-modal>${t('capabilityPermalink')}</a>
    </div>`)
}

function activityRecords(headings, rows, lead, emptyMessage) {
  if (!rows.length) return `<p class="empty">${t(emptyMessage)}</p>`
  return `<div class="activity-records">
    <div class="table-scroll"><table><thead><tr>
      ${headings.map(key => `<th scope="col">${t(key)}</th>`).join('')}
    </tr></thead><tbody>${rows.map(cells =>
      `<tr>${cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <ul class="activity-list" role="list">${rows.map(cells => `<li>
      <strong class="activity-title">${cells[lead]}</strong>
      <dl>${cells.map((cell, index) => index === lead || headings[index] === 'action' ? ''
        : `<div><dt>${t(headings[index])}</dt><dd>${cell}</dd></div>`).join('')}</dl>
      ${headings.at(-1) === 'action' ? `<div>${cells.at(-1)}</div>` : ''}
    </li>`).join('')}</ul>
  </div>`
}

function auditRoute(reference, size = '10', { from, through, action } = {}) {
  const filters = new URLSearchParams()
  if (reference) filters.set('ref', reference.trim().replace(/^#/, '').toLowerCase())
  if (size !== '10') filters.set('size', size)
  if (from) filters.set('from', from)
  if (through) filters.set('through', through)
  if (action) filters.set('action', action)
  return filters.size ? 'audit?' + filters : 'audit'
}

async function auditView() {
  const filters = new URLSearchParams(location.hash.split('?')[1])
  const reference = filters.get('ref') ?? ''
  const size = filters.get('size') ?? '10'
  const from = filters.get('from') || ''
  const through = filters.get('through') || ''
  const action = filters.get('action') || ''
  const key = auditRoute(reference, size, { from, through, action })
  if (auditFilterKey !== key) {
    auditFilterKey = key
    auditTrail = []
    auditBefore = null
  }
  const query = new URLSearchParams({ ref: reference, size, from, through, action })
  if (auditBefore) query.set('before', auditBefore)
  const { rows, next, actions } = await request('/api/audit?' + query)
  const eventOptions = [...new Set([...actions, ...(action ? [action] : [])])]
    .sort((left, right) => t(left).localeCompare(t(right), lang))
  const records = rows.map(row => {
    const id = row.auditSample ?? row.correctiveAction ?? row.referral ?? row.complaint ?? row.incident ?? row.directoryProvider
    return [
      escape(t(row.action)),
      `<bdi>${escape(row.actor === 'referral-routing' ? t('referralRouting') : row.actor)}</bdi>`,
      id ? `<bdi class="ref">#${escape(id.slice(0, 8).toUpperCase())}</bdi>` : row.service ? escape(t(row.service)) : '—',
      `<time class="muted" datetime="${escape(row.occurred)}">${date(row.occurred)}</time>`
    ]
  })
  return `<p class="page-intro">${t('auditIntro')}</p>
    ${session.demo ? guide.auditReview(reference, rows) : ''}<section class="card">
    <form id="audit-filters" class="filters audit-filters">
      <label>${t('reference')}<input name="ref" type="search" maxlength="37" dir="ltr"
        pattern="#?[A-Fa-f0-9]{8}(?:-(?:[A-Fa-f0-9]{4}-){3}[A-Fa-f0-9]{12})?"
        value="${escape(reference)}" aria-describedby="audit-reference-hint">
        <small id="audit-reference-hint" class="muted">${t('auditReferenceHint')}</small></label>
      <label>${t('rowsPerPage')}<select name="size">
        ${['10', '25'].map(value => option(value, number(Number(value)), size)).join('')}
      </select></label>
      <label>${t('auditEventType')}<select name="action">
        ${option('', t('auditAllEvents'), action)}${eventOptions.map(value => option(value, t(value), action)).join('')}
      </select></label>
      <label>${t('auditFrom')}<input type="date" name="from" value="${escape(from)}"></label>
      <label>${t('auditThrough')}<input type="date" name="through" min="${escape(from)}" value="${escape(through)}"></label>
      <div class="queue-filter-actions"><button type="submit" class="button secondary">${t('applyFilters')}</button>
        ${reference || size !== '10' || action || from || through ? `<a class="button text" href="#audit">${t('resetFilters')}</a>` : ''}</div>
    </form>
    ${activityRecords(['event', 'actor', 'reference', 'time'], records, 0, 'noEvents')}
    <div class="pager">${button('previous', 'secondary', `data-page="previous" ${auditTrail.length ? '' : 'disabled'}`)}
      <span>${t('page')} ${number(auditTrail.length + 1)}</span>
      ${button('next', 'secondary', `data-page="next" data-before="${next ?? ''}" ${next ? '' : 'disabled'}`)}</div>
  </section>`
}

const schedule = scheduling({ t, escape, date, appointmentZone, appointmentReplyStatus, appointmentUnread, appointmentCalendarLink,
  number, waitDuration, button, option, request, modal, commit, notify, render,
  patient, role: () => session.user?.role, services, frame: () => renderId })
const directory = facilityDirectory({ t, escape, date, number, serviceNames: key => [en[key], ar[key]],
  request, modal, commit, notify, render, patient, clinicalReviewer, routingRecoveryQueue, clarificationWait,
  language: () => lang, frame: () => renderId })
const inboxUI = patientInbox({ t, escape, date, number, request, render, go, openReferral, openMessages, notify })
const complaints = patientComplaints({ t, escape, option, number, date, request, modal, commit, notify, render, go, weekChart,
  patient, frame: () => renderId })
const incidents = safetyIncidents({ t, escape, option, number, date, request, modal, commit, notify, render, go,
  reviewer: clinicalReviewer, frame: () => renderId })
const corrective = correctiveActions({ t, escape, option, number, request, modal, commit, notify, render, go,
  reviewer: clinicalReviewer, frame: () => renderId })
const auditSamples = clinicalAuditSamples({ t, escape, option, number, date, request, modal, commit, notify, render, go,
  frame: () => renderId })
const quality = safetyQualityMeasures({ t, escape, number, request, go,
  percent: value => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(value) })
const guide = createDemoGuide({ user: () => session.user, language: () => lang, number, t, escape, request, button, auditRoute, exchangeRoute })
const views = { 'demo-guide': guide.view, conversations: conversationsView, inbox: inboxUI.view, overview: overviewView, queue: queueView, capabilities: catalogView, audit: auditView, appointments: () => schedule.view('appointments'),
  slots: () => schedule.view('slots'), waitlist: () => schedule.view('waitlist'), exchange: exchangeView, directory: directory.view,
  complaints: complaints.view, incidents: incidents.view, incidentPatterns: incidents.patterns, correctiveActions: corrective.view,
  auditSamples: auditSamples.view, qualityMeasures: quality.view }

let modalRevision = 0

function modal(title, html) {
  const dialog = document.querySelector('#dialog')
  if (!dialog) return null
  dialog.dataset.revision = String(++modalRevision)
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title" tabindex="-1">${t(title)}</h2>
    <form method="dialog"><button class="button secondary" type="submit">${t('close')}</button></form>
  </div><div class="dialog-content"><p class="inline-error form-error" role="alert" tabindex="-1" hidden></p>${html}</div>`
  if (!dialog.open) dialog.showModal()
  dialog.querySelector('#dialog-title').focus({ preventScroll: true })
  return dialog
}

async function newReferral(preselected = '', guided = false) {
  const frame = renderId
  const dialog = modal('newReferral', `<p role="status">${t('loading')}</p>`)
  const revision = dialog.dataset.revision
  let data
  try {
    data = await request('/api/directory')
  } catch (error) {
    if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
    dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
  const available = data.profiles.filter(profile => profile.intakeOpen)
  if (!available.length) {
    modal('newReferral', `<p>${t('noOpenServices')}</p><a class="button secondary" href="#directory" data-close-modal>${t('browseServices')}</a>`)
    return
  }
  const id = crypto.randomUUID()
  modal('newReferral', `
    <p class="muted">${t('referralIntro')}</p>
    ${preselected && !available.some(profile => profile.service === preselected)
      ? `<p class="inline-error" role="alert">${t('service_closed')}</p>` : ''}
    <form id="new-referral" class="stack">
      <label>${t('service')}<select name="service" required>${option('', t('choose'), preselected)}
        ${available.map(({ service }) => option(service, t(service), preselected)).join('')}</select></label>
      <label>${t('reason')}<textarea name="reason" required maxlength="1200" rows="5" dir="auto">${guided ? escape(t('guideSampleReason')) : ''}</textarea></label>
      <button class="button primary" type="submit">${t('submit')}</button>
    </form>`)
  dialog.querySelector('#new-referral').addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    const data = Object.fromEntries(new FormData(form))
    commit(form, async () => {
      await request('/api/referrals', { id, ...data })
      if (frame !== renderId || !dialog.open || !form.isConnected) return
      dialog.close()
      notify(t('createdNotice'))
      if (guided) {
        guide.save(id)
        await render()
      } else go('queue')
    })
  })
}

function ownershipForm(row, inRecoveryQueue) {
  const { assignee, escalated } = row.ownership
  const owner = row.eligibleStaff.find(staff => staff.id === assignee)
  const defaultOwner = inRecoveryQueue ? row.routingRecovery?.owner : null
  return `<details class="ownership-editor"${defaultOwner ? ' open' : ''}>
    <summary>${t('referralOwnership')} <bdi>${escape(owner?.name ?? t('ownerUnassigned'))}</bdi>
      ${escalated ? `<span class="escalation-tag">${t('escalationOpen')}</span>` : ''}</summary>
    ${defaultOwner ? `<form id="routing-recovery-form" class="stack">
      <p class="muted">${t('referralDefaultOwner')} · <bdi>${escape(defaultOwner)}</bdi></p>
      <button type="submit" class="button primary">${t('assignCurrentDefault')}</button>
    </form>` : ''}
    <form id="ownership-form" class="stack">
      <label>${t('assignedTo')}<select name="assignee">${option('', t('ownerUnassigned'), assignee ?? '')}
        ${row.eligibleStaff.map(staff => option(staff.id, `${staff.name} · ${t(staff.role)}`, assignee)).join('')}
      </select></label>
      <label class="check"><input type="checkbox" name="escalated"${escalated ? ' checked' : ''}>
        ${t('keepEscalatedOpen')}</label>
      <button type="submit" class="button secondary">${t('saveOwnership')}</button>
    </form>
  </details>`
}

function clarificationContent(item) {
  return `<strong>${t('requestLabel')}</strong><p class="entered" dir="auto">${escape(item.request)}</p>
    <strong>${t('clarificationReply')}</strong><p class="entered" dir="auto">${escape(item.response)}</p>
    <time class="muted" datetime="${escape(item.responded)}">${date(item.responded)}</time>`
}

function patientReferralReply(row) {
  return `<section class="referral-clarification" aria-labelledby="referral-request-title">
    <h3 id="referral-request-title">${t('requestLabel')}</h3>
    <p id="referral-request-text" class="entered" dir="auto">${escape(row.request)}</p>
    <form class="stack transition" data-transition="resubmit">
      <label>${t('clarificationReply')}<textarea name="response" required maxlength="1200"
        rows="5" dir="auto" aria-describedby="referral-request-text"></textarea></label>
      <button class="button primary" type="submit">${t('sendReferralReply')}</button>
    </form>
  </section>`
}

function patientReferralProgress(row) {
  const reference = escape(row.id)
  const approved = row.status === 'approved'
  const reviewNotes = {
    submitted: 'waitingForReview', needs_info: 'patientNeedsInfoExplanation', approved: 'patientReferralReviewComplete'
  }
  const latestReply = row.clarifications[0]
  const replyInReview = row.status === 'submitted' && latestReply
  const appointment = row.appointment ?? row.pastAppointment
  let appointmentStage = 'pending'
  let scheduling = `<p>${t('patientReferralBookingPending')}</p>`
  if (appointment) {
    appointmentStage = row.appointment ? 'booked' : 'past'
    scheduling = `<p>${t(row.appointment ? 'patientReferralBookingConfirmed' : 'pastAppointment')}</p>
      <time datetime="${escape(appointment.starts)}">${date(appointment.starts)}</time>
      ${appointmentZone()}
      <a class="button secondary" href="${escape(appointmentDetailsURL(appointment.id))}" data-referral-booking-link data-close-modal>
        ${t('viewAppointmentDetails')}</a>`
  } else if (approved) {
    appointmentStage = row.waitlisted ? 'waitlisted' : 'available'
    scheduling = `<p>${t(row.waitlisted ? 'patientReferralOnWaitlist' : 'patientApprovedExplanation')}</p>
      ${row.waitlisted ? `<a class="button primary" href="#waitlist?referral=${reference}" data-referral-waitlist-link data-close-modal>${t('appointmentWaitlist')}</a>` : ''}
      ${button('bookAppointment', row.waitlisted ? 'secondary' : 'primary', `data-schedule-action="book" data-referral="${reference}"`)}`
  }

  return `<section class="patient-referral-progress" aria-labelledby="patient-referral-progress-title" data-patient-referral-progress>
    <h3 id="patient-referral-progress-title">${t('patientReferralProgress')}</h3>
    <div class="patient-progress-grid">
      <section class="patient-progress-item" data-referral-review-stage="${escape(row.status)}">
        <h4>${t('patientReferralReview')}</h4>
        <p>${t(replyInReview ? 'patientReplyInReview' : reviewNotes[row.status])}</p>
        ${replyInReview ? `<p class="muted" data-referral-reply-sent-at>${t('referralReplySent')} ·
          <time datetime="${escape(latestReply.responded)}">${date(latestReply.responded)}</time></p>` : ''}
      </section>
      <section class="patient-progress-item" data-referral-appointment-stage="${appointmentStage}">
        <h4>${t('appointmentDetails')}</h4>${scheduling}
      </section>
      ${row.sharing ? `<section class="patient-progress-item" data-referral-sharing-stage>
        <h4>${t('referralExchange')}</h4>
        <dl><div><dt>${t('consentLabel')}</dt><dd>${badge(row.sharing.consent)}</dd></div>
          <div><dt>${t('deliveryLabel')}</dt><dd>${badge(row.sharing.delivery)}</dd></div></dl>
        ${button('referralExchange', 'secondary', `data-referral-exchange="${reference}"`)}
      </section>` : ''}
    </div>
  </section>`
}

function showReferralConflict(content) {
  content.insertAdjacentHTML('afterbegin', `<div data-referral-conflict>
    <p class="inline-error" id="referral-conflict-message" role="alert" tabindex="-1">${t('referralReviewConflict')}</p>
    ${button('reloadReferralDetails', 'secondary', 'data-reload-referral aria-describedby="referral-conflict-message"')}
  </div>`)
  content.querySelector('[data-reload-referral]').addEventListener('click', () => render())
  content.querySelector('#referral-conflict-message').focus()
}

async function openReferral(id, panel = null, { focusReply = false } = {}) {
  const frame = renderId
  const dialog = panel ? null : modal('details', `<p role="status">${t('loading')}</p>`)
  const revision = dialog?.dataset.revision
  const content = panel?.querySelector('.referral-panel-body')
  let row
  try {
    row = await request('/api/referrals/' + encodeURIComponent(id))
  } catch (error) {
    if (frame !== renderId || (dialog && (!dialog.open || dialog.dataset.revision !== revision))) return
    if (content) {
      const key = error.message === 'not_found' ? 'referralUnavailable' : 'server_error'
      content.innerHTML = `<p class="inline-error" role="alert">${t(key)}</p>
        ${error.message === 'not_found' ? '' : button('retry', 'secondary', 'data-retry-referral')}`
      content.querySelector('[data-retry-referral]')?.addEventListener('click', () => {
        content.setAttribute('aria-busy', 'true')
        content.innerHTML = `<p role="status">${t('loading')}</p>`
        openReferral(id, panel)
      })
      content.setAttribute('aria-busy', 'false')
      return
    }
    dialog?.close()
    throw error
  }
  if (frame !== renderId || (dialog && (!dialog.open || dialog.dataset.revision !== revision))) return
  const review = !patient() && row.status === 'submitted'
  const latestClarification = review ? row.clarifications[0] : null
  const clarificationHistory = latestClarification ? row.clarifications.slice(1) : row.clarifications
  const approve = review && session.user.role === 'reviewer'
  const exportable = session.user.role === 'reviewer' && row.status === 'approved'
  const resubmit = patient() && row.status === 'needs_info'
  const openRequest = operationsStaff() && row.status === 'needs_info' && row.request
  const staffNextAction = { needs_info: 'waitingForPatient', submitted: 'reviewNextStep', approved: 'readyForScheduling' }[row.status]
  const details = `
    <div class="referral-summary">
      <div class="detail-meta"><span class="ref" dir="ltr" title="${escape(id)}">#${escape(id.slice(0, 8).toUpperCase())}</span>${badge(row.status)}</div>
      <h3>${t(row.service)}</h3>
      ${patient() ? '' : `<p>${t(staffNextAction)}</p>`}
    </div>
    ${resubmit ? patientReferralReply(row) : ''}
    ${openRequest ? `<section class="referral-clarification" aria-labelledby="open-request-title" data-open-patient-request>
      <h3 id="open-request-title">${t('requestLabel')}</h3>
      <p class="entered" dir="auto">${escape(row.request)}</p>
      <p class="muted">${t('requestSentOn')} · <time datetime="${escape(row.updated)}">${date(row.updated)}</time></p>
    </section>` : ''}
    ${patient() ? patientReferralProgress(row) : ''}
    ${latestClarification ? `<section class="referral-clarification" aria-labelledby="latest-clarification-title" data-latest-clarification>
      <h3 id="latest-clarification-title">${t('clarificationReceived')}</h3>
      ${clarificationContent(latestClarification)}
    </section>` : ''}
    ${row.ownership ? ownershipForm(row, panel && isRoutingRecoveryQueue(currentQueueFilters().attention)) : ''}
    <dl class="detail"><div><dt>${t('created')}</dt><dd><time datetime="${escape(row.created)}">${date(row.created)}</time></dd></div>
      <div><dt>${t('updated')}</dt><dd><time datetime="${escape(row.updated)}">${date(row.updated)}</time></dd></div></dl>
    <h3>${t('reason')}</h3><p class="entered" dir="auto">${escape(row.reason)}</p>
    ${row.request && !resubmit && !openRequest ? `<h3>${t('requestLabel')}</h3><p class="entered" dir="auto">${escape(row.request)}</p>` : ''}
    ${row.serviceCorrections?.length ? `<section class="referral-history">
      <h3>${t('serviceCorrectionHistory')}</h3>
      <ol class="timeline">${row.serviceCorrections.map(item => `<li>
        <strong>${t(item.priorService)} → ${t(item.service)}</strong>
        <p class="entered" dir="auto">${escape(item.rationale)}</p>
        <time class="muted" datetime="${escape(item.corrected)}">${date(item.corrected)}</time>
      </li>`).join('')}</ol>
    </section>` : ''}
    ${review && row.correctionServices.length ? `<details><summary>${t('correctReferralService')}</summary>
      <form class="stack transition" data-transition="correct_service">
        <label>${t('service')}<select name="service" required>${option('', t('choose'), '')}
          ${row.correctionServices.map(key => option(key, t(key))).join('')}</select></label>
        <label>${t('correctionRationale')}<textarea name="rationale" maxlength="500" required rows="3" dir="auto"></textarea></label>
        <button class="button secondary" type="submit">${t('saveServiceCorrection')}</button>
      </form>
    </details>` : ''}
    ${review ? `<details><summary>${t('requestInformation')}</summary><form class="stack transition" data-transition="request_information">
      <label>${t('requestLabel')}<textarea name="request" required maxlength="500" rows="3" dir="auto"></textarea></label>
      <button class="button secondary" type="submit">${t('sendRequest')}</button></form></details>` : ''}
    ${approve ? `<form class="stack transition approval" data-transition="approve">
      <label class="check"><input type="checkbox" required> ${t('confirmApprove')}</label>
      <button class="button primary" type="submit">${t('approve')}</button></form>` : ''}
    ${clarificationHistory.length ? `<section class="referral-history" aria-label="${t('clarifications')}">
      <h3>${t('clarifications')}</h3>
      <ol class="timeline">${clarificationHistory.map(item => `<li>${clarificationContent(item)}</li>`).join('')}</ol>
    </section>` : ''}
    <div class="referral-tools">
      ${button('referralMessages', 'secondary', `data-referral-messages="${escape(id)}"`)}
      ${operationsStaff() ? button('recordComplaint', 'secondary', `data-new-complaint="${escape(id)}"`) : ''}
      ${!patient() || !row.sharing ? button('referralExchange', 'secondary', `data-referral-exchange="${escape(id)}"`) : ''}
      ${operationsStaff() && session.handoverAvailable ? button('handoverTitle', 'secondary', `data-handover="${escape(id)}"`) : ''}
    </div>
    ${exportable ? `<form id="export" class="stack"><p class="muted">${t('exportIntro')}</p>
      <button class="button secondary" type="submit">${t('export')}</button></form>` : ''}
    <section class="referral-history" aria-label="${t('referralHistory')}">
      <h3>${t('referralHistory')}</h3>
      <ol class="timeline">${row.timeline.map(event => `<li><strong>${t(event.action)}</strong>
        <time class="muted" datetime="${escape(event.occurred)}">${date(event.occurred)}</time></li>`).join('')}</ol>
    </section>`
  if (content) {
    content.innerHTML = `<p class="inline-error form-error" role="alert" tabindex="-1" hidden></p>${details}`
    content.setAttribute('aria-busy', 'false')
  } else {
    modal('details', details)
  }
  const target = panel ?? dialog
  if (focusReply && resubmit) target.querySelector('[name=response]').focus()
  for (const form of target.querySelectorAll('#ownership-form, #routing-recovery-form')) {
    form.addEventListener('submit', event => {
      event.preventDefault()
      const recovering = form.id === 'routing-recovery-form'
      const data = new FormData(form)
      const assignee = data.get('assignee') || null
      const change = recovering
        ? { action: 'recover_default', referralVersion: row.version, ruleVersion: row.routingRecovery.ruleVersion }
        : { assignee, escalated: data.has('escalated') }
      commit(form, async () => {
        await request('/api/referrals/' + id + '/ownership', { ...change, version: row.ownership.version })
        if (frame !== renderId) return
        const filters = currentQueueFilters()
        if (panel && isRoutingRecoveryQueue(filters.attention) && (recovering || assignee)) {
          history.replaceState(null, '', '#' + queueHash(filters))
          await render()
          if (frame + 1 === renderId) document.querySelector('#routing-recovery-title')?.focus()
          notify(t('ownershipSaved'))
          return
        }
        const reopen = dialog?.open
        dialog?.close()
        await render()
        if (reopen && frame + 1 === renderId) await openReferral(id)
        notify(t('ownershipSaved'))
      })
    })
  }
  let stale = false
  for (const form of target.querySelectorAll('.transition')) {
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (stale) return
      const data = Object.fromEntries(new FormData(form))
      await commit(form, async () => {
        const action = form.dataset.transition
        try {
          await request('/api/referrals/' + id + '/transition', { ...data, action, version: row.version })
        } catch (error) {
          if (error.message !== 'conflict' || !content) throw error
          if (!stale && frame === renderId && content.isConnected) showReferralConflict(content)
          stale = true
          return
        }
        if (action === 'resubmit' && frame === renderId && dialog?.open && dialog.contains(form)) {
          modal('referralReplySent', `<div class="referral-summary" data-referral-reply-confirmation>
            <bdi class="ref" title="${escape(id)}">#${escape(id.slice(0, 8).toUpperCase())}</bdi>
            <h3>${t(row.service)}</h3>
            <p>${t('resubmittedNext')}</p>
            <div>${button('details', 'primary', `data-open="${escape(id)}"`)}</div>
          </div>`)
          dialog.addEventListener('close', async () => {
            if (frame !== renderId) return
            await render()
            if (frame + 1 === renderId && location.hash !== '#demo-guide') document.querySelector('#main')?.focus()
          }, { once: true })
          return
        }
        const feedback = { request_information: 'requestSentNext', approve: 'approvalNext',
          resubmit: 'resubmittedNext', correct_service: 'serviceCorrectionSaved' }
        if (panel && frame === renderId && panel.isConnected && ['approve', 'request_information'].includes(action)) {
          const filters = currentQueueFilters()
          if (isClarificationQueue(filters.attention)) {
            history.replaceState(null, '', '#' + queueHash({ ...filters, page: 1 }))
            await render({ clarificationOutcome: { action, id } })
            return
          }
        }
        notify(t(feedback[action]))
        if (frame !== renderId || (dialog?.open && !dialog.contains(form))) return
        if (panel) {
          history.replaceState(null, '', '#' + queueHash(currentQueueFilters()))
          await render()
          document.querySelector('.queue-tabs [aria-current]')?.focus()
        } else {
          dialog.close()
          render()
        }
      })
      if (stale) {
        for (const control of target.querySelectorAll('.transition button[type=submit]')) control.disabled = true
      }
    })
  }
  target.querySelector('#export')?.addEventListener('submit', event => {
    event.preventDefault()
    commit(event.currentTarget, async () => {
      const blob = await request('/api/referrals/' + id + '/fhir', {}, true)
      const url = URL.createObjectURL(blob)
      const link = Object.assign(document.createElement('a'), { href: url, download: `referral-${id}.json` })
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      notify(t('downloadNotice'))
    })
  })
}

function currentExchangeFilters() {
  const params = new URLSearchParams(location.hash.split('?')[1])
  const page = Number(params.get('page') ?? 1)
  return {
    status: params.get('status') ?? '',
    ref: params.get('ref') ?? '',
    consent: params.get('consent') ?? '',
    sort: params.get('sort') || 'newest',
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1
  }
}

function exchangeRoute({ status, ref, consent, sort = 'newest', page = 1 }) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (ref) params.set('ref', ref.trim().replace(/^#/, '').toLowerCase())
  if (consent) params.set('consent', consent)
  if (sort !== 'newest') params.set('sort', sort)
  if (page > 1) params.set('page', page)
  return 'exchange' + (params.size ? '?' + params : '')
}

async function exchangeView() {
  const { status, ref, consent, sort, page } = currentExchangeFilters()
  const result = await request('/api/exchange?' + new URLSearchParams({ status, ref, consent, sort, page })).catch(error => {
    if (error.message === 'invalid_filter') return { enabled: true, rows: [], hasNext: false, invalid: true }
    throw error
  })
  if (!result.enabled) return `<p class="page-intro">${t('exchange_unavailable')}</p>`
  const records = result.rows.map(row => {
    const reference = '#' + escape(row.referral.slice(0, 8).toUpperCase())
    return [
      `<bdi class="ref">${reference}</bdi>`, t(row.service), badge(row.status), badge(row.consentState), number(row.attempts),
      `<time class="muted" datetime="${escape(row.updated)}">${date(row.updated)}</time>`,
      button('view', 'secondary', `data-referral-exchange="${escape(row.referral)}" aria-label="${t('view')} ${reference}"`)
    ]
  })
  return `<p class="page-intro">${t('exchangeIntro')}</p><section class="card">
    <form id="exchange-filters" class="filters exchange-filters">
      <label>${t('searchRef')}<input type="search" name="ref" dir="ltr" maxlength="37"
        pattern="#?[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}-4[A-Fa-f0-9]{3}-[89AaBb][A-Fa-f0-9]{3}-[A-Fa-f0-9]{12})?"
        value="${escape(ref)}" aria-describedby="exchange-reference-hint">
        <small class="muted" id="exchange-reference-hint">${t('auditReferenceHint')}</small></label>
      <label>${t('deliveryLabel')}<select name="status">
        ${option('', t('allStatuses'), status)}
        ${deliveryStatuses.map(key => option(key, t(key), status)).join('')}
      </select></label>
      <label>${t('consentLabel')}<select name="consent">
        ${option('', t('exchangeAllConsent'), consent)}
        ${option('granted', t('granted'), consent)}
        ${option('needed', t('exchangeConsentNeeded'), consent)}
      </select></label>
      <label>${t('sortUpdates')}<select name="sort">
        ${option('newest', t('newestUpdates'), sort)}
        ${option('oldest', t('oldestUpdates'), sort)}
      </select></label>
      <div class="queue-filter-actions"><button type="submit" class="button secondary">${t('applyFilters')}</button>
        ${result.invalid ? `<a class="button text" href="#exchange">${t('resetFilters')}</a>`
          : ref ? `<a class="button text" href="#${escape(exchangeRoute({ status, consent, sort }))}" data-clear-exchange-ref>${t('clearReference')}</a>` : ''}
      </div>
    </form>
    ${result.invalid ? `<p class="inline-error" role="alert">${t('invalid_filter')}</p>` :
      activityRecords(['reference', 'service', 'deliveryLabel', 'consentLabel', 'attemptsLabel', 'updated', 'action'], records, 1, 'exchangeEmpty')}
    ${records.length === 0 && !result.invalid && ((status && ref) || consent) ? `<div class="exchange-empty-actions schedule-actions">
      ${status && ref ? `<a class="button secondary" href="#${escape(exchangeRoute({ ref, consent, sort }))}" data-exchange-all-states>${t('exchangeAllStatesForReference')}</a>` : ''}
      ${consent ? `<a class="button secondary" href="#${escape(exchangeRoute({ status, ref, sort }))}" data-exchange-all-consent>${t('exchangeAllConsent')}</a>` : ''}</div>` : ''}
    ${result.invalid ? '' : pager(page, result.hasNext && page < 10000)}
    </section>`
}

async function openExchange(id, guided = false) {
  const frame = renderId
  const path = '/api/referrals/' + id + '/exchange'
  const dialog = modal('referralExchange', `<p role="status">${t('loading')}</p>`)
  const revision = dialog.dataset.revision
  let data
  try {
    data = await request(path)
  } catch (error) {
    if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
    dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
  const back = button('details', 'text', `data-open="${escape(id)}"`)
  if (!data.enabled) {
    modal('referralExchange', `<p>${t('exchange_unavailable')}</p>${back}`)
    return
  }
  const { recipient, consent, delivery } = data
  const received = delivery.state === 'delivered'
  const permission = consent.state === 'granted'
  const allowSend = data.canSend && permission && !received && delivery.state !== 'sending'
  const waitingOnConsent = !patient() && delivery.state === 'retryable' && !permission
  const consentAction = permission ? 'withdraw' : 'grant'
  const sendAction = delivery.attempts ? 'retryExchange' : 'sendExchange'
  const canSimulateUnconfirmed = guided && session.demo && recipient.demo && delivery.attempts === 0

  modal('referralExchange', `
    <h3>${escape(recipient.demo ? t('demoRecipient') : recipient.name)}</h3>
    ${recipient.demo ? `<p class="muted">${t('demoExchange')}</p>` : ''}
    <p>${t('exchangeScope')}</p>
    <dl class="detail">
      <div><dt>${t('consentLabel')}</dt><dd>${badge(consent.state)}${consent.changed ? ` <span>${date(consent.changed)}</span>` : ''}</dd></div>
      <div><dt>${t('deliveryLabel')}</dt><dd>${badge(delivery.state)}${delivery.updated ? ` <span>${date(delivery.updated)}</span>` : ''}</dd></div>
    </dl>
    ${delivery.receipt ? `<p><strong>${t('receiptLabel')}</strong> <bdi class="ref">${escape(delivery.receipt)}</bdi></p>` : ''}
    ${delivery.error ? `<p class="inline-error">${t(delivery.error)}</p>` : ''}
    ${waitingOnConsent ? `<p data-exchange-consent-block>${t('exchangeConsentBlocksRetry')}</p>` : ''}
    ${patient() ? `<form id="exchange-form" class="stack">
      <p class="muted">${t('withdrawScope')}</p>
      <label class="check"><input type="checkbox" required> ${t('confirm_' + consentAction)}</label>
      <button class="button primary" type="submit">${t(consentAction + 'Consent')}</button>
    </form>` : ''}
    ${allowSend ? `<form id="exchange-form" class="stack">
      <label class="check"><input type="checkbox" required> ${t('confirmSend')}</label>
      ${canSimulateUnconfirmed ? `<label class="check">
        <input type="checkbox" name="simulateUnconfirmed"> ${t('simulateUnconfirmed')}</label>` : ''}
      <button class="button primary" type="submit">${t(sendAction)}</button>
    </form>` : ''}
    ${showAudit() ? `<a class="button secondary" href="#${auditRoute(id)}" data-close-modal>${t('auditReferenceLink')}</a>` : ''}
    ${delivery.state === 'sending' || waitingOnConsent ? button('refreshExchange', 'secondary', `data-referral-exchange="${escape(id)}"`) : ''}
    ${back}`)
  dialog.querySelector('#exchange-form')?.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    const simulateUnconfirmed = canSimulateUnconfirmed && form.elements.simulateUnconfirmed?.checked
    commit(form, async () => {
      await request(path, {
        action: patient() ? consentAction : 'send', recipient: recipient.key, version: consent.version, confirm: true,
        ...(simulateUnconfirmed ? { simulateUnconfirmed: true } : {})
      })
      if (frame === renderId && dialog.open && form.isConnected) {
        if (location.hash.split('?')[0] === '#exchange') {
          await render()
          await openExchange(id)
        } else await openExchange(id, guided)
      }
    })
  })
}

function openHandover(id) {
  const dialog = modal('handoverTitle', `
    <p>${t('handoverExplanation')}</p>
    <form id="handover-request"><button class="button primary" type="submit">${t('handoverGenerate')}</button></form>`)
  const frame = renderId
  const revision = dialog.dataset.revision
  dialog.querySelector('#handover-request').addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    commit(form, async () => {
      const result = await request('/api/referrals/' + id + '/handover', {})
      if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
      const evidence = new Map(result.sources.map(source => [source.number, source]))
      const eventText = source => `${t(source.action)} · ${date(source.occurred)}`
      const recorded = result.recorded.map(key => evidence.get(key))
      const suggested = result.highlights.filter(key => !result.recorded.includes(key)).map(key => evidence.get(key))
      const summary = [...recorded, ...suggested]
      const draft = [referralStatus(result.status),
        t('handoverRecorded'), ...recorded.map(eventText),
        ...(suggested.length ? [t('handoverSuggested'), ...suggested.map(eventText)] : [])].join('\n')
      const list = sources => `<ul class="handover-highlights">${sources.map(source => `<li>${escape(eventText(source))}
        <button type="button" class="button text" data-evidence="${source.number}">${t('handoverSource')} ${number(source.number)}</button>
      </li>`).join('')}</ul>`
      modal('handoverTitle', `
        <h3>${t('handoverDraft')}</h3>
        <p>${badge(result.status)}</p>
        ${recorded.length ? `<h3>${t('handoverRecorded')}</h3>${list(recorded)}` : ''}
        <h3>${t('handoverSuggested')}</h3>
        ${suggested.length ? list(suggested) : `<p>${t('handoverAbstained')}</p>`}
        ${result.sources.length ? `<details class="handover-sources"><summary>${t('handoverEvidence')}</summary>
          <ol class="timeline">${result.sources.map(source => `<li tabindex="-1" data-handover-source="${source.number}">
            <strong>${t('handoverSource')} ${number(source.number)} · ${t(source.action)}</strong>
            <time datetime="${escape(source.occurred)}">${date(source.occurred)}</time></li>`).join('')}</ol></details>` : ''}
        ${summary.length ? `<form class="stack" id="handover-review">
          <label class="check"><input type="checkbox" required>${t('handoverReviewed')}</label>
          <button class="button secondary" type="submit">${t('handoverCopy')}</button>
        </form>` : ''}
        ${button('details', 'text', `data-open="${escape(id)}"`)}`)
      for (const control of dialog.querySelectorAll('[data-evidence]')) {
        control.addEventListener('click', () => {
          dialog.querySelector('.handover-sources').open = true
          dialog.querySelector(`[data-handover-source="${control.dataset.evidence}"]`).focus()
        })
      }
      dialog.querySelector('#handover-review')?.addEventListener('submit', event => {
        event.preventDefault()
        commit(event.currentTarget, async () => {
          try {
            await navigator.clipboard.writeText(draft)
            notify(t('handoverCopied'))
          } catch {
            throw new Error('handover_copy_failed')
          }
        })
      })
    })
  })
}

async function claimReferral(control) {
  const { claimReferral: id, ownershipVersion, claimQueue, referralVersion } = control.dataset
  const routing = isRoutingRecoveryQueue(claimQueue)
  const frame = renderId
  const hash = location.hash
  let issue
  control.disabled = true
  try {
    await request('/api/referrals/' + id + '/ownership', {
      action: 'claim', version: Number(ownershipVersion),
      ...(claimQueue ? { queue: claimQueue, referralVersion: Number(referralVersion) } : {})
    })
  } catch (error) {
    if (frame !== renderId || hash !== location.hash) return
    if (!['ownership_conflict', 'referral_already_claimed', 'claim_reply_resolved', 'claim_clarification_resolved',
      'claim_referral_changed', 'claim_routing_resolved'].includes(error.message)) throw error
    issue = error.message === 'ownership_conflict' ? 'claim_queue_changed' : error.message
  } finally {
    if (control.isConnected) control.disabled = false
  }
  if (frame !== renderId || hash !== location.hash) return
  await render()
  if (renderId !== frame + 1 || (!routing && hash !== location.hash)) return
  const focusAttribute = claimQueue ? 'data-queue-referral' : 'data-referral-messages'
  const nextAction = Array.from(document.querySelectorAll(`[${focusAttribute}="${CSS.escape(id)}"]`))
    .find(item => item.getClientRects().length)
  const nextClaim = routing && Array.from(document.querySelectorAll('[data-claim-referral]'))
    .find(item => item.getClientRects().length)
  const fallback = document.querySelector(routing ? '#routing-recovery-title' : '#main')
  const focusTarget = nextAction || nextClaim || fallback
  focusTarget?.focus()
  if (issue) notify(t(issue), true)
  else notify(t('referralClaimed'))
}

async function openMissedReplyDetails(filters, page = 1) {
  const frame = renderId
  const dialog = modal('missedReplyDetails', `<p role="status">${t('loading')}</p>`)
  const revision = dialog.dataset.revision
  let result
  try {
    result = await request('/api/referrals/missed-replies?' + new URLSearchParams({ ...filters, page }))
  } catch (error) {
    if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
    dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return

  const time = value => `<time datetime="${escape(value)}">${date(value)}</time>`
  const rows = result.rows.map(row => {
    const reference = '#' + escape(row.referral.slice(0, 8).toUpperCase())
    const target = queueHash({ q: row.referral, referral: row.referral })
    return [`<bdi class="ref">${reference}</bdi>`, escape(t(row.service)), time(row.patientMessageAt), time(row.repliedAt),
      formatDuration(row.seconds), `<a class="button secondary" href="#${escape(target)}" data-close-modal
        aria-label="${t('view')} ${reference}">${t('view')}</a>`]
  })
  modal('missedReplyDetails', `<p class="muted">${t('missedReplyDetailsOrder')}</p>
    <p class="muted">${t('replyTargetHours').replace('{hours}', number(result.responseHours))}</p>
    ${activityRecords(['reference', 'service', 'firstPatientMessage', 'staffReplyAt', 'replyElapsed', 'action'], rows, 0, 'missedReplyDetailsEmpty')}
    ${page > 1 || result.hasNext ? `<div class="schedule-actions">
      ${button('previous', 'secondary', `data-missed-page="${page - 1}" ${page === 1 ? 'disabled' : ''}`)}
      ${button('next', 'secondary', `data-missed-page="${page + 1}" ${result.hasNext ? '' : 'disabled'}`)}
    </div>` : ''}`)
  for (const control of dialog.querySelectorAll('[data-missed-page]')) {
    control.addEventListener('click', () => openMissedReplyDetails({ ...filters, through: result.throughUtc },
      Number(control.dataset.missedPage)).catch(showError))
  }
}

function refreshConversationsOnClose(dialog) {
  const list = document.querySelector('#patient-conversations, #all-conversations')
  if (!list || dialog.dataset.refreshConversations) return
  const hash = location.hash
  dialog.dataset.refreshConversations = 'true'
  dialog.addEventListener('close', async () => {
    delete dialog.dataset.refreshConversations
    if (!list.isConnected || dialog.open) return
    const revision = dialog.dataset.revision
    try {
      const content = list.id === 'all-conversations' ? await conversationResults(hash)
        : recentConversations((await request('/api/overview')).recentConversations)
      if (!list.isConnected || hash !== location.hash || dialog.open || dialog.dataset.revision !== revision) return
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.referralMessages : null
      list.innerHTML = content
      if (focused) {
        const buttons = list.querySelectorAll(`[data-referral-messages="${CSS.escape(focused)}"]`)
        const nextFocus = Array.from(buttons).find(button => button.getClientRects().length) ?? document.querySelector('#main')
        nextFocus?.focus({ preventScroll: true })
      }
    } catch (error) {
      if (list.isConnected && !dialog.open && error.message !== 'sessionExpired') showError(error)
    }
  }, { once: true })
}

function messageAppointment(appointment) {
  return `<p class="muted message-appointment" data-message-appointment="${escape(appointment.id)}">
    ${t('aboutAppointment')} · <time datetime="${escape(appointment.starts)}">${date(appointment.starts)}</time>
    <bdi>(${escape(timeZone())})</bdi>
  </p>`
}

function bookingQuestion(heading, question) {
  return `<div class="message-meta"><strong>${t(heading)}</strong>
    <time datetime="${escape(question.created)}">${date(question.created)}</time></div>
    <blockquote class="entered" dir="auto">${escape(question.text)}</blockquote>`
}

function bookingReplyPriority(booking) {
  return booking.replyOverdue ? 'overdueReplyBadge' : booking.replyDueSoon ? 'appointmentBacklogDueSoon' : ''
}

function bookingReplyDetails(booking) {
  if (!booking?.replyDueAt) return ''
  const { question } = booking
  const priority = bookingReplyPriority(booking)
  return `<p class="muted" data-booking-reply-deadline="${escape(booking.id)}">
    ${t('replyDeadline')} · <time datetime="${escape(booking.replyDueAt)}">${date(booking.replyDueAt)}</time>
    ${priority ? `<span class="${booking.replyOverdue ? 'escalation-tag' : 'badge submitted'}"
      data-booking-reply-priority>${t(priority)}</span>` : ''}</p>
    <div class="booking-reply-question" data-booking-question="${escape(booking.id)}">
      ${bookingQuestion('latestUnansweredBookingMessage', question)}
    </div>`
}

async function openMessages(id, page = 1, appointment, focusMessage, recovery, { followUp = false } = {}) {
  const frame = renderId
  const title = followUp ? 'followUpRequest' : appointment ? 'appointmentMessages' : 'referralMessages'
  const dialog = recovery ? recovery.form.closest('dialog[open]') : modal(title, `<p role="status">${t('loading')}</p>`)
  if (!dialog) return
  const revision = dialog.dataset.revision
  let thread
  try {
    const query = new URLSearchParams({ page })
    if (appointment) query.set('appointment', appointment)
    if (focusMessage) query.set('message', focusMessage)
    if (followUp) query.set('followUp', '1')
    thread = await request('/api/referrals/' + id + '/messages?' + query)
  } catch (error) {
    if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return
    if (!recovery) dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open || dialog.dataset.revision !== revision) return

  if (patient() && thread.appointment) {
    const badges = document.querySelectorAll(`[data-appointment-awaiting-reply="${CSS.escape(thread.appointment.id)}"]`)
    for (const badge of badges) badge.hidden = thread.latestSender !== 'patient'
  }
  const threadPage = thread.page ?? page
  const attention = currentQueueFilters().attention
  const firstFollowUpOnly = followUp && attention === 'patient-followup'
  const fromReplyQueue = operationsStaff() && location.hash.split('?')[0] === '#queue' && isReplyQueue(attention)
  const fromAppointmentQueue = fromReplyQueue && isAppointmentReplyQueue(attention)
  const pendingBookings = thread.pendingAppointments ?? []
  const bookingStillPending = pendingBookings.some(booking => booking.id === recovery?.appointment)
  const canReply = fromAppointmentQueue ? pendingBookings.length > 0 : thread.latestSender === 'patient'
  const replyTo = fromReplyQueue && threadPage === 1 && canReply && (!recovery?.appointment || pendingBookings.length)
    ? thread.rows[0]?.id : undefined
  const context = thread.appointment ?? (replyTo ? thread.pendingAppointment : null)
  const replyBookings = replyTo ? [...pendingBookings].sort((left, right) => left.replyDueAt.localeCompare(right.replyDueAt)) : []
  const reselectBooking = recovery && !bookingStillPending && replyBookings.length > 0
  const chooseBooking = replyBookings.length > 1 || reselectBooking
  const selectedBooking = bookingStillPending ? recovery.appointment : ''
  modal(title, `
    <p class="muted">${t(thread.service)} · <bdi class="ref">#${escape(id.slice(0, 8).toUpperCase())}</bdi></p>
    ${patient() && thread.latestSender ? `<p>${conversationStatus(thread.latestSender)}</p>` : ''}
    <p class="muted">${t('messageUse')}</p>
    ${thread.informationRequest ? `<section class="referral-clarification" aria-labelledby="message-request-title" data-message-request>
      <h3 id="message-request-title">${t('requestLabel')}</h3>
      <p class="entered" dir="auto">${escape(thread.informationRequest.text)}</p>
      <p class="muted">${t('requestSentOn')} · <time datetime="${escape(thread.informationRequest.sentAt)}">${date(thread.informationRequest.sentAt)}</time></p>
    </section>` : followUp ? `<p class="muted" data-request-no-longer-pending>${t('followUpRequestClosed')}</p>` : ''}
    ${thread.appointment ? button('referralMessages', 'secondary', 'data-full-referral-thread') : ''}
    ${thread.rows.length ? `<ol class="message-list">${thread.rows.map(message => `<li class="entered"${message.id === focusMessage ? ' tabindex="-1" data-selected-message' : ''}>
      <div class="message-meta"><strong>${t(message.sender)}</strong><time datetime="${escape(message.created)}">${date(message.created)}</time></div>
      ${message.appointment ? messageAppointment(message.appointment) : ''}
      ${message.question ? `<div class="booking-reply-question" data-replied-booking-question>
        ${bookingQuestion('replyToBookingQuestion', message.question)}</div>` : ''}
      <p dir="auto">${escape(message.text)}</p>
    </li>`).join('')}</ol>` : `<p>${t('messageEmpty')}</p>`}
    ${threadPage > 1 || thread.hasNext ? `<div class="schedule-actions">
      ${button('previous', 'secondary', `data-thread-page="${threadPage - 1}" ${threadPage === 1 ? 'disabled' : ''}`)}
      ${button('next', 'secondary', `data-thread-page="${threadPage + 1}" ${thread.hasNext ? '' : 'disabled'}`)}
    </div>` : ''}
    ${fromAppointmentQueue && threadPage === 1 && !pendingBookings.length ? `<p class="muted">${t('appointmentQuestionsEmpty')}</p>` : ''}
    ${(followUp && thread.informationRequest) || (!followUp && (!fromReplyQueue || replyTo)) ? `<form id="message-form" class="stack">
      ${chooseBooking ? `<label>${t('replyAppointment')} <bdi>(${escape(timeZone())})</bdi>
        <select name="replyAppointment" required>
          ${option('', t('chooseReplyAppointment'), selectedBooking)}
          ${replyBookings.map(booking => {
            const priority = bookingReplyPriority(booking)
            const label = [date(booking.starts), t(booking.status)]
            if (priority) label.push(t(priority))
            return option(booking.id, label.join(' · '), selectedBooking)
          }).join('')}
        </select></label>
        ${replyBookings.length > 1 ? `<div class="schedule-actions">
          ${button('selectEarliestBooking', 'secondary', 'data-select-earliest-booking')}
        </div>` : ''}
        <div data-selected-booking-details aria-live="polite">
          ${bookingReplyDetails(replyBookings.find(booking => booking.id === selectedBooking))}</div>`
        : context ? messageAppointment(context) + bookingReplyDetails(replyBookings[0]) : ''}
      ${recovery ? `<p role="status" data-reply-refreshed>${t(reselectBooking ? 'replyDraftChooseBooking' : 'replyDraftRefreshed')}</p>` : ''}
      <label>${t('messageText')}<textarea name="text" required maxlength="1500" rows="4" dir="auto"></textarea></label>
      <div class="schedule-actions">
        <button class="button primary" type="submit">${t('sendMessage')}</button>
        ${fromReplyQueue ? button('refreshReplyThread', 'secondary', 'data-refresh-reply hidden') : ''}
      </div>
    </form>` : recovery ? `<p role="status" data-reply-refreshed>${t('noPendingReplyDraft')}</p>
      <label>${t('replyDraft')}<textarea data-reply-draft readonly rows="4" dir="auto"></textarea></label>` : ''}
    ${button('details', 'text', `data-open="${escape(id)}"`)}`)
  dialog.querySelector('[data-selected-message]')?.focus()
  if (patient()) refreshConversationsOnClose(dialog)
  const form = dialog.querySelector('#message-form')
  const bookingPicker = form?.elements.replyAppointment
  if (recovery) {
    const draftField = form?.elements.text ?? dialog.querySelector('[data-reply-draft]')
    draftField.value = recovery.text
    const focus = reselectBooking ? bookingPicker : draftField
    focus.focus()
  }
  const refresh = form?.querySelector('[data-refresh-reply]')
  refresh?.addEventListener('click', () => {
    const draft = { form, text: form.elements.text.value, appointment: bookingPicker?.value || context?.id }
    commit(form, () => openMessages(id, 1, appointment, undefined, draft))
  })
  bookingPicker?.addEventListener('change', () => {
    const selected = replyBookings.find(booking => booking.id === bookingPicker.value)
    dialog.querySelector('[data-selected-booking-details]').innerHTML = bookingReplyDetails(selected)
  })
  form?.querySelector('[data-select-earliest-booking]')?.addEventListener('click', () => {
    bookingPicker.value = replyBookings[0].id
    bookingPicker.dispatchEvent(new Event('change'))
    bookingPicker.focus()
  })
  const messageId = crypto.randomUUID()
  let requestChanged = false
  form?.addEventListener('submit', event => {
    event.preventDefault()
    if (requestChanged || (refresh && !refresh.hidden)) return
    const form = event.currentTarget
    const data = new FormData(form)
    const text = data.get('text')
    const replyAppointment = chooseBooking ? data.get('replyAppointment') : context?.id
    const question = replyBookings.find(booking => booking.id === replyAppointment)?.question.id
    commit(form, async () => {
      let sent
      try {
        sent = await request('/api/referrals/' + id + '/messages', {
          id: messageId, text, inReplyTo: replyTo, appointment: replyAppointment, question,
          requestVersion: thread.informationRequest?.version, firstFollowUpOnly: firstFollowUpOnly || undefined
        })
      } catch (error) {
        if (['information_request_changed', 'information_request_already_followed_up'].includes(error.message)) requestChanged = true
        if (error.message === 'message_thread_changed' && refresh && form.isConnected) {
          refresh.hidden = false
        }
        throw error
      }
      try {
        if (frame === renderId && dialog.open && form.isConnected) {
          if (sent.followUpSentAt && thread.informationRequest) {
            const selector = `[data-last-request-follow-up="${CSS.escape(id)}"][data-request-version="${thread.informationRequest.version}"]`
            for (const field of document.querySelectorAll(selector)) {
              const newest = field.querySelector('time')?.dateTime
              if (!newest || newest < sent.followUpSentAt) field.innerHTML = lastRequestFollowUp(sent.followUpSentAt)
            }
          }
          const filters = currentQueueFilters()
          if (fromReplyQueue) {
            const visibleReplies = () => [...document.querySelectorAll('.queue-results [data-referral-messages]')]
              .filter(control => control.checkVisibility())
            const rowIndex = visibleReplies().findIndex(control => control.dataset.referralMessages === id)
            dialog.close()
            history.replaceState(null, '', '#' + queueHash(filters))
            await render()
            if (renderId === frame + 1) {
              const controls = visibleReplies()
              const reply = controls.find(control => control.dataset.referralMessages === id)
              const nextIndex = currentQueueFilters().page === filters.page ? Math.max(rowIndex, 0) : 0
              const nextReply = controls[Math.min(nextIndex, controls.length - 1)]
              const target = reply ?? nextReply ?? document.querySelector('#main')
              target?.focus()
            }
          } else if (firstFollowUpOnly) {
            dialog.close()
            const control = document.querySelector('[data-refresh-patient-requests]')
            if (control) {
              control.focus()
              const refreshed = await refreshReplyReviewQueue(control, { announce: false })
              if (refreshed === false) {
                notify(t('followUpSentRefreshFailed'), true)
                return
              }
            }
          } else await openMessages(id, 1, appointment, undefined, undefined, { followUp })
        }
        const remaining = sent.pendingBookingCount
        const confirmation = fromAppointmentQueue && Number.isInteger(remaining)
          ? t(remaining === 0 ? 'bookingRepliesComplete' : remaining === 1 ? 'oneBookingReplyRemaining' : 'bookingRepliesRemaining')
            .replace('{count}', number(remaining))
          : t('messageSent')
        notify(confirmation)
      } catch (error) {
        showError(error)
      }
    }).finally(() => {
      if (form.isConnected && (requestChanged || (refresh && !refresh.hidden))) form.querySelector('[type=submit]').disabled = true
    })
  })
  dialog.querySelector('[data-full-referral-thread]')?.addEventListener('click', () => openMessages(id).catch(showError))
  for (const control of dialog.querySelectorAll('[data-thread-page]')) {
    control.addEventListener('click', () => openMessages(id, Number(control.dataset.threadPage), appointment, undefined, undefined, { followUp }).catch(showError))
  }
}

function updatePage(route, control) {
  const next = control.dataset.page === 'next'
  if (route === 'capabilities') {
    const current = currentCatalogFilters()
    const size = Number(current.size)
    const last = Math.ceil(selectCapabilities(catalogCache, current).length / size)
    current.page = Math.min(current.page, last) + (next ? 1 : -1)
    location.hash = catalogURL(current)
    return
  }
  if (route === 'queue') {
    const filters = currentQueueFilters()
    return go(queueHash({ ...filters, page: filters.page + (next ? 1 : -1) }))
  } else if (route === 'exchange') {
    const filters = currentExchangeFilters()
    return go(exchangeRoute({ ...filters, page: filters.page + (next ? 1 : -1) }))
  } else if (route === 'audit') {
    if (next) { auditTrail.push(auditBefore); auditBefore = control.dataset.before }
    else auditBefore = auditTrail.pop()
  }
  render()
  document.querySelector('#main')?.focus()
}

async function render({ clarificationOutcome } = {}) {
  const frame = ++renderId
  document.documentElement.lang = lang
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
  document.documentElement.dataset.textSize = textSize
  document.querySelector('#skip').textContent = t('skip')
  if (!session.user) return signIn()
  if (location.pathname === '/signin') history.replaceState(null, '', '/' + location.hash)
  let route = location.hash.slice(1).split('?')[0]
  if (!Object.hasOwn(views, route) || (route === 'demo-guide' && !session.demo) || (route === 'capabilities' && patient()) || (['inbox', 'conversations'].includes(route) && !patient()) || (route === 'audit' && !showAudit()) ||
      (['exchange', 'slots', 'incidents', 'correctiveActions'].includes(route) && !operationsStaff()) || (route === 'waitlist' && !patient() && !operationsStaff()) ||
      (route === 'complaints' && !canUseComplaints()) || (['incidentPatterns', 'auditSamples', 'qualityMeasures'].includes(route) && !clinicalReviewer())) {
    route = 'overview'
  }
  shell(route)
  const view = document.querySelector('#view')
  try {
    const content = route === 'queue' ? await queueView(clarificationOutcome) : await views[route]()
    if (frame !== renderId) return
    view.innerHTML = content
    if (route === 'overview') {
      const section = new URLSearchParams(location.hash.split('?')[1]).get('section')
      if (section === 'appointment-backlog') view.querySelector('#appointment-service-title')?.focus()
      if (section === 'next-appointment') view.querySelector('#next-appointment-title')?.focus()
      if (section === 'routing-report') view.querySelector('[data-routing-period][aria-current="page"]')?.focus()
      if (section === 'routing-service') view.querySelector('#routing-report-filters select')?.focus()
    }
    if (route === 'demo-guide') view.querySelector('#guide-step-title')?.focus()
    if (route === 'queue' && view.querySelector('[data-routing-queue-window]') && !view.querySelector('[data-referral-panel]')) {
      view.querySelector('#routing-recovery-title')?.focus()
    }
    if (route === 'appointments') view.querySelector('#selected-appointment-title')?.focus()
    if (route === 'waitlist') view.querySelector('#selected-waitlist-title')?.focus()
    if (route === 'directory' && new URLSearchParams(location.hash.split('?')[1]).get('section') === 'routing') {
      view.querySelector('#referral-routing-summary-title')?.focus()
    }
  } catch (error) {
    if (frame !== renderId) return
    const key = ['invalid_filter', 'forbidden'].includes(error.message) ? error.message : 'server_error'
    view.innerHTML = `${clarificationOutcome ? clarificationReviewOutcome(clarificationOutcome) : ''}
      <p class="inline-error" role="alert">${t(key)}</p>${button('retry', 'secondary', 'data-retry')}`
  } finally {
    view.setAttribute('aria-busy', 'false')
  }
  if (clarificationOutcome) view.querySelector('#clarification-outcome-title')?.focus()
  if (route === 'directory') directory.bind(view)
  if (route === 'complaints') complaints.bind(view)
  if (route === 'incidents') incidents.bind(view)
  if (route === 'qualityMeasures') quality.bind(view)
  view.querySelector('#waitlist-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    schedule.filterWaitlist(Object.fromEntries(new FormData(event.currentTarget)))
  })
  view.querySelector('#inbox-reminder-window')?.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    commit(form, () => inboxUI.saveReminderWindow(form))
  })
  view.querySelector('#aging-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    if (!validateReceivedDates(form)) return
    const replyFilters = replyReportFilters(new URLSearchParams(location.hash.split('?')[1]))
    go(overviewHash({ ...Object.fromEntries(new FormData(form)), ...replyFilters }))
  })
  view.querySelector('#routing-report-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    const query = new URLSearchParams(location.hash.split('?')[1])
    const routingService = new FormData(event.currentTarget).get('routingService')
    go(overviewHash({
      receivedFrom: query.get('receivedFrom'), receivedThrough: query.get('receivedThrough'),
      ...replyReportFilters(query), routingService, section: 'routing-service'
    }))
  })
  view.querySelector('#reply-service-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    const query = new URLSearchParams(location.hash.split('?')[1])
    const { replyDays } = replyReportFilters(query)
    const replyService = new FormData(event.currentTarget).get('replyService')
    go(overviewHash({ receivedFrom: query.get('receivedFrom'), receivedThrough: query.get('receivedThrough'), replyDays, replyService }))
  })
  for (const form of view.querySelectorAll('#aging-filters, #queue-filters')) {
    form.addEventListener('input', () => form.elements.receivedThrough?.setCustomValidity(''))
  }
  view.querySelector('#queue-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    if (!validateReceivedDates(event.currentTarget)) return
    const { routingDays, routingAsOf, intakeService } = currentQueueFilters()
    go(queueHash({ routingDays, routingAsOf, intakeService, ...Object.fromEntries(new FormData(event.currentTarget)) }))
  })
  view.querySelector('#catalog-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    const hash = catalogURL(Object.fromEntries(new FormData(event.currentTarget)))
    if (location.hash !== hash) location.hash = hash
    else render()
  })
  const auditFilters = view.querySelector('#audit-filters')
  auditFilters?.addEventListener('input', () => {
    auditFilters.elements.through.min = auditFilters.elements.from.value
  })
  auditFilters?.addEventListener('submit', event => {
    event.preventDefault()
    const filters = new FormData(event.currentTarget)
    auditTrail = []
    auditBefore = null
    go(auditRoute(filters.get('ref'), filters.get('size'), Object.fromEntries(filters)))
    document.querySelector('#main')?.focus()
  })
  view.querySelector('#exchange-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    go(exchangeRoute(Object.fromEntries(new FormData(event.currentTarget))))
  })
  if (route === 'queue') {
    view.querySelector('[data-queue-page]')?.addEventListener('click', event => {
      const control = event.target.closest('button[data-page]:enabled')
      if (control) updatePage(route, control)
    })
  } else {
    for (const control of view.querySelectorAll('[data-page]')) {
      control.addEventListener('click', () => updatePage(route, control))
    }
  }
  const panel = view.querySelector('[data-referral-panel]')
  if (panel) {
    panel.querySelector('h2').focus({ preventScroll: true })
    await openReferral(panel.dataset.referralPanel, panel)
  }
}

app.addEventListener('submit', event => {
  if (event.target.id !== 'appointment-backlog-filters') return
  event.preventDefault()
  const filters = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]))
  go(overviewHash({ ...filters, ...Object.fromEntries(new FormData(event.target)) }))
})

app.addEventListener('change', event => {
  const control = event.target
  if (!control.matches('[data-text-size-select]') || !Object.hasOwn(textSizes, control.value)) return
  textSize = control.value
  document.documentElement.dataset.textSize = textSize
  localStorage.setItem('careops-text-size', textSize)
})

app.addEventListener('click', async event => {
  if (event.target.closest('[data-close-modal]')) document.querySelector('#dialog')?.close()
  const control = event.target.closest('button')
  if (!control) return
  try {
    if (control.matches('[data-refresh-clarifications], [data-refresh-patient-requests]')) {
      await refreshReplyReviewQueue(control)
    } else if (control.matches('[data-language]')) {
      lang = lang === 'en' ? 'ar' : 'en'
      localStorage.setItem('careops-language', lang)
      render()
      document.querySelector('[data-language]').focus()
    } else if (control.id === 'toggle-navigation') {
      const expanded = control.getAttribute('aria-expanded') === 'true'
      control.setAttribute('aria-expanded', String(!expanded))
      document.querySelector('#workspace-navigation').classList.toggle('nav-open', !expanded)
    } else if (control.id === 'sign-out' || (session.demo && control.dataset.guideSwitch)) {
      const role = control.dataset.guideSwitch
      const destination = role ? demoGuideSignIn(role, session.user.facility) : '/signin'
      control.disabled = true
      try { await request('/api/signout', {}) } finally { control.disabled = false }
      if (role && control.hasAttribute('data-guide-restart')) guide.restart()
      session.user = null
      auditTrail = []
      auditBefore = null
      auditFilterKey = ''
      schedule.reset()
      history.replaceState(null, '', destination)
      render()
    } else if (control.dataset.inboxAction) {
      await inboxUI.handle(control)
    } else if (control.matches('[data-new-complaint]')) {
      await complaints.create(control.dataset.newComplaint)
    } else if (control.dataset.openComplaint) {
      await complaints.open(control.dataset.openComplaint)
    } else if (control.matches('[data-new-incident]')) {
      await incidents.create()
    } else if (control.dataset.openIncident) {
      await incidents.open(control.dataset.openIncident)
    } else if (control.dataset.newCorrectiveAction) {
      await corrective.create(control.dataset.newCorrectiveAction)
    } else if (control.dataset.openCorrectiveAction) {
      await corrective.open(control.dataset.openCorrectiveAction)
    } else if (control.matches('[data-new-audit-sample]')) {
      await auditSamples.create()
    } else if (control.dataset.auditFinding) {
      await auditSamples.finding(control.dataset.auditSample, control.dataset.auditFinding)
    } else if (control.dataset.qualityExport) {
      await quality.download(control)
    } else if (session.demo && control.dataset.guideReviewAction) {
      const frame = renderId
      guide.reviewAction(control.dataset.guideReviewAction, control.dataset.stage)
      await render()
      if (frame + 1 === renderId) document.querySelector('#guide-review-title')?.focus()
    } else if (session.demo && patient() && control.hasAttribute('data-guide-create')) {
      await newReferral('cardiology', true)
    } else if (control.matches('[data-new]')) {
      await newReferral(control.dataset.service)
    } else if (control.hasAttribute('data-refresh-referral-routing')) {
      await directory.refreshRouting(control.closest('[data-routing-summary]'))
    } else if (control.dataset.referralRouting) {
      await directory.editRouting(control.dataset.referralRouting)
    } else if (control.dataset.providerService) {
      await directory.editProvider(control.dataset.providerService, control.dataset.editProvider)
    } else if (control.dataset.editService) {
      await directory.edit(control.dataset.editService)
    } else if (control.dataset.capability) {
      await openCapability(Number(control.dataset.capability))
    } else if (control.dataset.referralExchange) {
      const dialog = document.querySelector('#dialog')
      const frame = renderId
      const guided = control.hasAttribute('data-guide-exchange')
      await openExchange(control.dataset.referralExchange, guided)
      if (guided && frame === renderId && dialog.open) {
        dialog.addEventListener('close', () => {
          if (frame === renderId && location.hash === '#demo-guide') render()
        }, { once: true })
      }
    } else if (control.dataset.handover) {
      openHandover(control.dataset.handover)
    } else if (control.hasAttribute('data-refresh-exchange-snapshot')) {
      await refreshDeliverySnapshot(control)
    } else if (control.matches('[data-refresh-clarification-snapshot]')) {
      await refreshClarificationSnapshot(control)
    } else if (control.matches('[data-refresh-appointment-snapshot], [data-refresh-waitlist-snapshot]')) {
      await refreshOperationsSnapshot(control)
    } else if (control.matches('[data-copy-appointment-backlog-link]')) {
      await copyStaffViewLink(control, appointmentBacklogHash(new URLSearchParams(location.hash.split('?')[1])), {
        title: 'copyAppointmentBacklogLink', copied: 'appointmentBacklogLinkCopied',
        manual: 'copyAppointmentBacklogManually', field: 'data-appointment-backlog-url'
      })
    } else if (control.matches('[data-copy-clarification-queue-link]')) {
      await copyStaffViewLink(control, sharedReplyQueueReturn(location.hash), {
        title: 'copyClarificationQueueLink', copied: isWaitingForPatientQueue(currentQueueFilters())
          ? 'waitingForPatientLinkCopied' : 'clarificationQueueLinkCopied',
        manual: 'copyClarificationQueueManually', field: 'data-clarification-queue-url'
      })
    } else if (control.matches('[data-missed-replies]')) {
      const { days, service, through } = control.dataset
      await openMissedReplyDetails({ days, service, through })
    } else if (control.dataset.claimReferral) {
      await claimReferral(control)
    } else if (control.dataset.readReplies) {
      const frame = renderId
      const { readReplies: referral, through, appointment } = control.dataset
      control.disabled = true
      try {
        await request('/api/inbox', { action: 'read_replies', referral, through: Number(through), appointment })
        if (renderId === frame) {
          await render()
          if (renderId === frame + 1) {
            const buttons = document.querySelectorAll(`[data-referral-messages="${CSS.escape(referral)}"]`)
            const nextFocus = Array.from(buttons).find(button =>
              (!appointment || button.dataset.appointment === appointment) && button.getClientRects().length) ?? document.querySelector('#main')
            nextFocus?.focus({ preventScroll: true })
          }
        }
        notify(t('repliesMarkedRead'))
      } finally {
        control.disabled = false
      }
    } else if (control.dataset.referralMessages) {
      await openMessages(control.dataset.referralMessages, 1, control.dataset.appointment, undefined, undefined, {
        followUp: control.hasAttribute('data-request-follow-up')
      })
    } else if (control.dataset.open) {
      await openReferral(control.dataset.open, null, { focusReply: control.hasAttribute('data-open-referral-reply') })
    } else if (control.matches('[data-schedule-action], [data-schedule-page]')) {
      await schedule.handle(control)
    } else if (control.matches('[data-retry]')) {
      location.reload()
    }
  } catch (error) { showError(error) }
})

document.querySelector('#skip').addEventListener('click', event => {
  event.preventDefault()
  document.querySelector('#main')?.focus()
})

window.addEventListener('hashchange', () => {
  render()
  document.querySelector('#main')?.focus()
})
window.addEventListener('pageshow', event => {
  if (event.persisted && document.querySelector('#organization-signin[aria-busy="true"]')) render()
})
try {
  Object.assign(session, await request('/api/session'))
  if (session.user) {
    const pending = sessionStorage.getItem('careops-backlog-return') ?? ''
    const destination = appointmentBacklogReturn(pending) || sharedReplyQueueReturn(pending)
    sessionStorage.removeItem('careops-backlog-return')
    if (operationsStaff() && !location.hash && destination) history.replaceState(null, '', '/' + destination)
  }
  render()
} catch (error) {
  app.innerHTML = `<main id="main" class="content"><p role="alert">${t('server_error')}</p>${button('retry', 'secondary', 'data-retry')}</main>`
}
