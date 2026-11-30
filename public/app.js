import { ar, en } from './copy.js'
import { capabilityCoverage, catalogFilters, catalogSourcePages, catalogURL, coverageCounts, coverageStates, selectCapabilities } from './catalog.js'
import { facilityDirectory } from './directory.js'
import { patientInbox } from './inbox.js'
import { scheduling } from './scheduling.js'

const app = document.querySelector('#app')
const toast = document.querySelector('#notice')
const services = ['cardiology', 'orthopedics', 'neurology', 'endocrinology', 'general']
const statuses = ['submitted', 'needs_info', 'approved']
const symbols = {
  overview: '▦', queue: '☷', myReferrals: '☷', submitted: '◷', needs_info: '…', approved: '✓',
  appointments: '▣', appointmentSlots: '⊞', appointmentWaitlist: '≡', directory: '▤', inbox: '▰',
  exchange: '⇄', unconfirmedDeliveries: '?', rejectedDeliveries: '!', capabilities: '◈', audit: '◷'
}
const session = { user: null, demo: false }
let lang = localStorage.getItem('careops-language') === 'ar' ? 'ar' : 'en'
let renderId = 0
let toastTimer
let catalogCache
let auditTrail = []
let auditBefore = null
let exchangeFilters = { status: '', page: 1 }

const t = (key) => (lang === 'ar' ? ar : en)[key] ?? en[key] ?? key
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char])
const number = (value) => new Intl.NumberFormat(lang).format(value)
const date = (value) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const patient = () => session.user?.role === 'patient'
const operationsStaff = () => ['reviewer', 'coordinator'].includes(session.user?.role)
const showAudit = () => ['reviewer', 'auditor'].includes(session.user?.role)
const option = (value, label, selected) =>
  `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`
const facilityLabel = () => session.demo ? t(session.user.facility) : session.user.facilityName
const badge = status => `<span class="badge ${escape(status)}">${t(status)}</span>`
const button = (label, classes, attributes = '') => `<button type="button" class="button ${classes}" ${attributes}>${t(label)}</button>`

function notify(message, error = false) {
  clearTimeout(toastTimer)
  toast.textContent = message
  toast.classList.toggle('problem', error)
  toast.classList.add('visible')
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 4900)
}

async function request(url, payload, file = false) {
  const options = payload === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  }
  const response = await fetch(url, options).catch(() => { throw new Error('server_error') })
  if (response.status === 401) {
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
  const dialog = form?.closest('dialog[open]')
  if (!dialog) return notify(message, true)
  const alert = dialog.querySelector('.form-error')
  alert.hidden = false
  alert.textContent = message
  alert.focus()
}

async function commit(form, run) {
  const controls = Array.from(form.querySelectorAll('button, input, textarea, select')).filter(control => !control.disabled)
  for (const control of controls) control.disabled = true
  const alert = form.closest('dialog')?.querySelector('.form-error')
  if (alert) alert.hidden = true
  form.setAttribute('aria-busy', 'true')
  try { await run() } catch (error) { showError(error, form) }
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

function language() {
  return `<button type="button" data-language class="button language" aria-label="${lang === 'ar' ? 'English' : 'العربية'}" lang="${lang === 'ar' ? 'en' : 'ar'}">${lang === 'ar' ? 'English' : 'العربية'}</button>`
}

function signIn() {
  const errors = { failed: 'signInFailed', expired: 'signInExpired', access: 'signInAccess' }
  const problem = new URLSearchParams(location.search).get('signin')
  const signin = Object.hasOwn(errors, problem) ? errors[problem] : null
  app.innerHTML = `
    <div class="sign-layout">
      <main class="sign-panel" id="main" tabindex="-1">
        <header class="sign-header">${brand()}${language()}</header>
        <div class="sign-copy">
          ${session.demo ? `<span class="demo-pill sign-demo"><i></i>${t('demo')}</span>` : ''}
          <h1>${t('workspaceSignIn')}</h1>
          <p>${t('signInIntro')}</p>
          ${signin ? `<p class="inline-error" role="alert">${t(signin)}</p>` : ''}
          ${session.demo ? `
            <form id="demo-form" class="stack sign-form">
              <fieldset class="workspace-picker">
                <legend>${t('chooseWorkspace')}</legend>
                <div class="workspace-options">
                  <label><input type="radio" name="audience" value="staff" checked><span>${t('staffWorkspace')}</span></label>
                  <label><input type="radio" name="audience" value="patient"><span>${t('patientPortal')}</span></label>
                </div>
              </fieldset>
              <label>${t('facility')}<select name="facility">${['meridian', 'harbor'].map(id => option(id, t(id), 'meridian')).join('')}</select></label>
              <label data-staff-profile>${t('role')}<select name="role">${['reviewer', 'coordinator', 'auditor'].map(id => option(id, t(id), 'reviewer')).join('')}</select></label>
              <button class="button primary" type="submit">${t('demoAccess')}</button>
              <p class="form-help">${t('demoDataExplanation')}</p>
            </form>` : `
            <form method="post" action="/auth/start" class="stack sign-form">
              <button class="button primary" type="submit">${t('continue')}</button>
              <p class="form-help">${t('organizationAccount')}</p>
            </form>`}
        </div>
      </main>
      <aside class="sign-brand" aria-labelledby="welcome-title">
        <img class="sign-photo" src="/images/clinical-team.webp" width="1500" height="1000" alt="${t('clinicalTeamAlt')}" fetchpriority="high">
        <div class="sign-story">
          <h2 id="welcome-title">${t('signPhotoHeading')}</h2>
          <p>${t('signPhotoText')}</p>
        </div>
      </aside>
    </div>`
  const demoForm = document.querySelector('#demo-form')
  demoForm?.addEventListener('change', event => {
    if (event.target.name !== 'audience') return
    const patientWorkspace = event.target.value === 'patient'
    const staffProfile = demoForm.querySelector('[data-staff-profile]')
    staffProfile.hidden = patientWorkspace
    staffProfile.querySelector('select').disabled = patientWorkspace
  })
  demoForm?.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    const { audience, facility, role } = Object.fromEntries(new FormData(form))
    commit(form, async () => {
      await request('/auth/demo', { facility, role: audience === 'patient' ? 'patient' : role })
      Object.assign(session, await request('/api/session'))
      history.replaceState(null, '', '/')
      render()
      document.querySelector('#main').focus()
    })
  })
}

function queueHash({ q = '', status = '', service = '', page = 1 } = {}) {
  const query = new URLSearchParams()
  if (q) query.set('q', q)
  if (status) query.set('status', status)
  if (service) query.set('service', service)
  if (page !== 1) query.set('page', page)
  return 'queue' + (query.size ? '?' + query : '')
}

function currentQueueFilters() {
  const query = new URLSearchParams(location.hash.split('?')[1])
  return {
    q: query.get('q') ?? '', status: query.get('status') ?? '',
    service: query.get('service') ?? '', page: Number(query.get('page') ?? 1)
  }
}

function sidebarNavigation(route) {
  const canCoordinate = operationsStaff()
  const isPatient = patient()
  const status = new URLSearchParams(location.hash.split('?')[1]).get('status')
  let active = route
  if (route === 'queue' && canCoordinate && statuses.includes(status)) active = queueHash({ status })
  if (route === 'exchange' && ['retryable', 'rejected'].includes(status)) active = 'exchange?status=' + status

  const item = (target, label = target) => {
    const current = target === active
    return `<a href="#${target}" class="nav-item${current ? ' active' : ''}"${current ? ' aria-current="page"' : ''}>
      <span aria-hidden="true">${symbols[label]}</span>${t(label)}</a>`
  }
  const group = (title, items) => `<div class="nav-group" role="group" aria-label="${t(title)}">
    <span class="nav-label" aria-hidden="true">${t(title)}</span>${items.join('')}</div>`

  return [
    group('workspace', [item('overview'), ...(isPatient ? [item('inbox')] : [])]),
    group('referralNavigation', [item('queue', isPatient ? 'myReferrals' : 'queue'),
      ...(canCoordinate ? statuses.map(status => item(queueHash({ status }), status)) : [])]),
    group('schedulingNavigation', [item('appointments'),
      ...(canCoordinate ? [item('slots', 'appointmentSlots')] : []),
      ...(canCoordinate || isPatient ? [item('waitlist', 'appointmentWaitlist')] : [])]),
    group('careNetwork', [item('directory'), ...(canCoordinate ? [item('exchange'),
      item('exchange?status=retryable', 'unconfirmedDeliveries'),
      item('exchange?status=rejected', 'rejectedDeliveries')] : [])]),
    ...(isPatient ? [] : [group('portfolio', [item('capabilities')])]),
    ...(showAudit() ? [group('security', [item('audit')])] : [])
  ].join('')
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
          <div class="header-actions">${session.demo ? `<span class="demo-pill" title="${t('synthetic')}"><i></i>${t('demo')}</span>` : ''}${language()}</div>
        </header>
        <main class="content" id="main" tabindex="-1">
          <div class="page-title"><div><h1>${t(title)}</h1></div>
          ${patient() && ['queue', 'overview'].includes(route) ? button('newReferral', 'primary', 'data-new') : ''}
          ${!patient() && route === 'overview' ? `<a class="button secondary" href="${catalogURL()}">${t('browseCapabilities')}</a>` : ''}</div>
          <div id="view" aria-busy="true"><p class="loading" role="status">${t('loading')}</p></div>
        </main>
      </div>
    </div>
    <dialog id="dialog" aria-labelledby="dialog-title"></dialog>`
  document.querySelector('#workspace-navigation').scrollTop = menuScroll
}

function table(rows) {
  if (!rows.length) return `<p class="empty">${t('empty')}</p>`
  return `<div class="table-scroll"><table><thead><tr>
      ${['reference', 'service', 'status', 'updated'].map(key => `<th scope="col">${t(key)}</th>`).join('')}
      ${session.user.role === 'auditor' ? '' : `<th scope="col">${t('action')}</th>`}
    </tr></thead><tbody>${rows.map(row => `<tr>
      <td class="ref"><span dir="ltr" title="${escape(row.id)}">#${escape(row.id.slice(0, 8).toUpperCase())}</span></td>
      <td>${t(row.service)}</td><td>${badge(row.status)}</td><td class="muted">${date(row.updated)}</td>
      ${session.user.role === 'auditor' ? '' : `<td>${button('view', 'text', `data-open="${escape(row.id)}" aria-label="${t('view')} #${escape(row.id.slice(0, 8).toUpperCase())}"`)}</td>`}
    </tr>`).join('')}</tbody></table></div>`
}

function pager(page, hasNext) {
  return `<div class="pager">
    ${button('previous', 'secondary', `data-page="previous" ${page === 1 ? 'disabled' : ''}`)}
    <span>${t('page')} ${number(page)}</span>
    ${button('next', 'secondary', `data-page="next" ${hasNext ? '' : 'disabled'}`)}
  </div>`
}

function filtersBar(filters) {
  return `<form class="filters" id="queue-filters">
    <label>${t('searchRef')}<input name="q" type="search" maxlength="36" pattern="[A-Fa-f0-9\\-]*" dir="ltr" value="${escape(filters.q)}" placeholder="e.g. 3d7a"></label>
    <label>${t('status')}<select name="status">${option('', t('allStatuses'), filters.status)}${statuses.map(key => option(key, t(key), filters.status)).join('')}</select></label>
    <label>${t('service')}<select name="service">${option('', t('allServices'), filters.service)}${services.map(key => option(key, t(key), filters.service)).join('')}</select></label>
    <button class="button secondary" type="submit">${t('search')}</button>
  </form>`
}

function charts(data) {
  const dayCounts = new Map(data.days.map(({ day, count }) => [day, count]))
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const weekdays = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' })
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today.valueOf() - (6 - index) * 86400000)
    return { name: weekdays.format(day), count: dayCounts.get(day.toISOString().slice(0, 10)) ?? 0 }
  })
  const high = Math.max(1, ...days.map(day => day.count))
  const highService = Math.max(1, ...data.byService.map(entry => entry.count))
  return `<div class="charts">
    <section class="card trend"><div class="card-head"><h2>${t('trends')}</h2><span class="tag">${t('lastSeven')}</span></div>
      <div class="bar-chart">${days.map(day => `<div class="bar-item">
        <span aria-hidden="true">${number(day.count)}</span>
        <progress class="vertical" max="${high}" value="${day.count}" aria-label="${escape(day.name)}: ${number(day.count)}"></progress>
        <span aria-hidden="true">${escape(day.name)}</span>
      </div>`).join('')}</div>
    </section>
    <section class="card services"><div class="card-head"><h2>${t('services')}</h2><span class="tag">${t('allTime')}</span></div>
      ${data.byService.length ? data.byService.map(entry => `<div class="service-line">
        <div><span>${t(entry.service)}</span><strong>${number(entry.count)}</strong></div>
        <progress max="${highService}" value="${entry.count}" aria-label="${t(entry.service)}: ${number(entry.count)}"></progress>
      </div>`).join('') : `<p class="empty">${t('emptyChart')}</p>`}
    </section>
  </div>`
}

async function overviewView() {
  const isPatient = patient()
  const [data, list, extra, appointmentData, operations] = await Promise.all([
    request('/api/overview'), request('/api/referrals'),
    (isPatient ? request('/api/inbox') : loadCatalog()).catch(() => null),
    isPatient ? request('/api/appointments').catch(() => null) : null,
    operationsStaff() ? request('/api/operations').catch(() => null) : null
  ])
  const counts = new Map(data.counts.map(row => [row.status, row.count]))
  const total = data.counts.reduce((sum, row) => sum + row.count, 0)
  const priority = isPatient ? extra?.unread : counts.get('submitted') ?? 0
  const priorityLabel = isPatient ? 'unreadUpdates' : 'submitted'
  const priorityLink = isPatient ? `href="#inbox"` : `href="#${queueHash({ status: 'submitted' })}"`
  const photo = isPatient ? '/images/consultation.webp' : '/images/clinical-team.webp'
  return `
    <section class="hero portal-hero">
      <div class="portal-hero-copy">
        <h2>${t('welcome')}, ${escape(session.user.name.trim().split(/\s+/)[0])}</h2>
        <p>${t(isPatient ? 'patientIntro' : 'staffIntro')}</p>
        <div class="hero-actions"><a class="button primary" href="#queue">${t(isPatient ? 'viewReferrals' : 'openQueue')}</a>
          ${isPatient ? `<a class="button secondary" href="#directory">${t('browseServices')}</a>` : ''}</div>
        ${priority === undefined ? '' : `<a ${priorityLink} class="hero-priority">
          <span aria-hidden="true">${isPatient ? '▰' : '◷'}</span><strong>${number(priority)}</strong><span>${t(priorityLabel)}</span>
        </a>`}
      </div>
      <div class="portal-hero-image"><img src="${photo}" width="${isPatient ? 1280 : 1500}" height="${isPatient ? 640 : 1000}"
        alt="${t(isPatient ? 'consultationAlt' : 'clinicalTeamAlt')}"></div>
    </section>
    ${operationsStaff() ? operationsCenter(operations) : ''}
    <div class="metrics">
      ${[['total', total, '▤'], ['submitted', counts.get('submitted') ?? 0, '◷'],
        ['needs_info', counts.get('needs_info') ?? 0, '…'], ['approved', counts.get('approved') ?? 0, '✓']]
        .map(([key, value, icon]) => `<a class="card metric overview-metric" href="#${queueHash({ status: key === 'total' ? '' : key })}">
          <span class="metric-icon ${key}" aria-hidden="true">${icon}</span>
          <div><h2>${t(key)}</h2><strong>${number(value)}</strong></div></a>`).join('')}
    </div>
    ${isPatient ? `<div class="patient-overview-grid">${nextAppointmentCard(appointmentData)}${inboxUI.summary(extra)}</div>` : charts(data)}
    <section class="card"><div class="card-head"><h2>${t('activity')}</h2><a class="button text" href="#queue">${t('browseAll')}</a></div>
      ${table(list.rows.slice(0, 5))}
    </section>
    ${isPatient ? '' : capabilitySummary(extra, true)}`
}

function operationsCenter(operations) {
  if (!operations) return `<section class="card operations-center">
    <div class="card-head"><h2>${t('operationsCenter')}</h2></div>
    <p class="empty">${t('operationsUnavailable')}</p>
  </section>`
  const { pending, scheduling, exchange } = operations
  return `<section class="operations-center" aria-labelledby="operations-center-title">
    <h2 id="operations-center-title">${t('operationsCenter')}</h2>
    <div class="operations-grid">
      <section class="card operations-card">
        <h3>${t('oldestPending')}</h3>
        ${pending.length ? `<ul class="operations-list">${pending.map(row => `<li>
          <div><strong>${t(row.service)}</strong>
            <time datetime="${escape(row.updated)}">${date(row.updated)}</time></div>
          <button type="button" class="button text" data-open="${escape(row.id)}"
            aria-label="${t('view')} #${escape(row.id.slice(0, 8).toUpperCase())}">${t('view')}</button>
        </li>`).join('')}</ul>` : `<p class="muted">${t('noPendingReview')}</p>`}
        <a class="button secondary" href="#${queueHash({ status: 'submitted' })}">${t('openReviewQueue')}</a>
      </section>
      <section class="card operations-card">
        <h3>${t('schedulingSnapshot')}</h3>
        <dl class="operations-list">${[['upcoming48', scheduling.upcoming], ['waitlistTotal', scheduling.waiting],
          ['waitlistWithSlots', scheduling.matching]].map(([key, count]) =>
          `<div><dt>${t(key)}</dt><dd>${number(count)}</dd></div>`).join('')}</dl>
        <a class="button secondary" href="#appointments">${t('openScheduling')}</a>
      </section>
      <section class="card operations-card">
        <h3>${t('deliveryExceptions')}</h3>
        ${exchange ? `<ul class="operations-list">${['retryable', 'rejected'].map(status =>
          `<li><a href="#exchange?status=${status}"><span>${t(status)}</span><strong>${number(exchange[status])}</strong></a></li>`).join('')}</ul>
          <a class="button secondary" href="#exchange">${t('exchange')}</a>` : `<p class="muted">${t('exchange_unavailable')}</p>`}
      </section>
    </div>
  </section>`
}

function nextAppointmentCard(schedule) {
  const next = schedule?.rows.find(appointment => appointment.status === 'scheduled' &&
    Date.parse(appointment.starts) > Date.now())
  return `<section class="card next-appointment">
    <div class="card-head"><h2>${t('nextAppointment')}</h2></div>
    <div class="next-appointment-body">
      ${next ? `<div class="appointment-date"><span aria-hidden="true">▣</span>
        <div><h3>${t(next.service)}</h3><time datetime="${escape(next.starts)}">${date(next.starts)}</time></div></div>`
        : `<p class="muted">${t(schedule ? 'noUpcomingAppointments' : 'appointmentsUnavailable')}</p>`}
      <a class="button secondary" href="#appointments">${t('appointments')}</a>
    </div>
  </section>`
}

async function queueView() {
  const filters = currentQueueFilters()
  const { rows, hasNext } = await request('/api/referrals?' + new URLSearchParams(filters))
  return `<p class="page-intro">${t(patient() ? 'myReferralsIntro' : 'queueIntro')}</p>
    <section class="card">${filtersBar(filters)}${table(rows)}${pager(filters.page, hasNext)}</section>`
}

async function loadCatalog() {
  catalogCache ??= await request('/capabilities.json')
  return catalogCache
}

function currentCatalogFilters() {
  return catalogFilters(new URLSearchParams(location.hash.split('?')[1]))
}

function capabilitySummary(entries, overview = false) {
  const title = overview ? 'capabilityPortfolio' : 'capabilityCoverage'
  const link = overview ? '' : `<a class="button secondary" href="/api/capabilities/source" target="_blank" rel="noopener">${t('openRequirements')}</a>`
  const counts = entries && coverageCounts(entries)
  return `<section class="card capability-summary">
    <div class="card-head"><div><h2>${t(title)}</h2>${entries ? `<p class="muted">${number(entries.length)} ${t('entries')}</p>` : ''}</div>${link}</div>
    ${counts ? `<div class="catalog-stats">${coverageStates.map(key =>
      `<a href="${catalogURL({ coverage: key })}">${badge(key)}<strong>${number(counts[key])}</strong></a>`).join('')}</div>` : ''}
  </section>`
}

async function catalogView() {
  const entries = await loadCatalog()
  const filters = currentCatalogFilters()
  const found = selectCapabilities(entries, filters)
  const size = filters.size === 'all' ? Math.max(1, found.length) : Number(filters.size)
  const page = Math.min(filters.page, Math.max(1, Math.ceil(found.length / size)))
  const offset = (page - 1) * size
  const visible = found.slice(offset, offset + size)
  const pageLabels = catalogSourcePages(entries).map(group => option(group.page,
    `${t('page')} ${number(group.page)} · ${number(group.first)}–${number(group.last)}`, Number(filters.source))).join('')
  return `<p class="page-intro">${t('catalogIntro')}</p>
    ${capabilitySummary(entries)}
    <section class="card capability-results">
      <form class="filters catalog-library-filters" id="catalog-filters">
        <label>${t('catalogSearch')}<input name="q" type="search" value="${escape(filters.q)}" maxlength="140"></label>
        <label>${t('coverage')}<select name="coverage">${option('', t('allCoverage'), filters.coverage)}
          ${coverageStates.map(key => option(key, t(key), filters.coverage)).join('')}</select></label>
        <label>${t('sourcePage')}<select name="source">${option('', t('allSourcePages'), filters.source)}${pageLabels}</select></label>
        <label>${t('rowsPerPage')}<select name="size">${option('all', t('showAllRows'), filters.size)}
          ${option('24', number(24), filters.size)}${option('48', number(48), filters.size)}</select></label>
        <div class="catalog-actions"><button class="button primary" type="submit">${t('search')}</button>
          <a class="button text" href="${catalogURL()}">${t('resetFilters')}</a></div>
      </form>
      <div class="catalog-note" role="status"><strong>${number(found.length)} ${t('entries')}</strong>
        ${found.length > size ? `<span>${t('catalogRows')} ${number(offset + 1)}–${number(offset + visible.length)}</span>` : ''}
        ${lang === 'ar' ? `<span>${t('sourceTitles')}</span>` : ''}</div>
      ${visible.length ? `<div class="table-scroll"><table><thead><tr><th scope="col">ID</th><th scope="col">${t('title')}</th>
        <th scope="col">${t('coverage')}</th><th scope="col">${t('action')}</th></tr></thead>
        <tbody>${visible.map(({ id, title }) => `<tr>
          <td class="ref">#${number(id)}</td><td><bdi lang="en">${escape(title)}</bdi></td><td>${badge(capabilityCoverage(id).status)}</td>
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
  const hasWorkflow = route && (route !== 'exchange' || operationsStaff()) && (route !== 'audit' || showAudit())
  modal('capabilityDetails', `
    <div class="detail-meta"><bdi class="ref">#${number(entry.id)}</bdi>${badge(status)}</div>
    <h3><bdi lang="en">${escape(entry.title)}</bdi></h3>
    <p>${t(detail)}</p>
    <div class="catalog-actions">
      ${hasWorkflow ? `<a class="button primary" href="#${route}" data-close-modal>${t(route)}</a>` : ''}
      <a class="button secondary" href="/api/capabilities/source#page=${entry.page}" target="_blank" rel="noopener">
        ${t('sourcePage')} ${number(entry.page)}</a>
      <a class="button text" href="${catalogURL({ q: '#' + entry.id })}" data-close-modal>${t('capabilityPermalink')}</a>
    </div>`)
}

async function auditView() {
  const query = auditBefore ? '?before=' + auditBefore : ''
  const { rows, next } = await request('/api/audit' + query)
  return `<p class="page-intro">${t('auditIntro')}</p><section class="card">
    ${rows.length ? `<div class="table-scroll"><table><thead><tr>
      ${['event', 'actor', 'reference', 'time'].map(key => `<th scope="col">${t(key)}</th>`).join('')}
      </tr></thead><tbody>${rows.map(row => `<tr>
        <td>${escape(t(row.action))}</td><td>${escape(row.actor)}</td>
        <td class="ref"><bdi>${row.referral ? '#' + escape(row.referral.slice(0, 8).toUpperCase()) : row.service ? escape(t(row.service)) : '—'}</bdi></td>
        <td class="muted">${date(row.occurred)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('noEvents')}</p>`}
      <div class="pager">${button('previous', 'secondary', `data-page="previous" ${auditTrail.length ? '' : 'disabled'}`)}
      <span>${t('page')} ${number(auditTrail.length + 1)}</span>
      ${button('next', 'secondary', `data-page="next" data-before="${next ?? ''}" ${next ? '' : 'disabled'}`)}</div>
    </section>`
}

const schedule = scheduling({ t, escape, date, number, button, option, request, modal, commit, notify, render,
  patient, role: () => session.user?.role, services, frame: () => renderId })
const directory = facilityDirectory({ t, escape, date, request, modal, commit, notify, render, patient,
  language: () => lang, frame: () => renderId })
const inboxUI = patientInbox({ t, escape, date, number, request, render, go, openReferral, openMessages })
const views = { inbox: inboxUI.view, overview: overviewView, queue: queueView, capabilities: catalogView, audit: auditView, appointments: schedule.view,
  slots: () => schedule.view('slots'), waitlist: () => schedule.view('waitlist'), exchange: exchangeView, directory: directory.view }

function modal(title, html) {
  const dialog = document.querySelector('#dialog')
  if (!dialog) return null
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${t(title)}</h2>
    <form method="dialog"><button class="button secondary" type="submit">${t('close')}</button></form>
  </div><div class="dialog-content"><p class="inline-error form-error" role="alert" tabindex="-1" hidden></p>${html}</div>`
  if (!dialog.open) dialog.showModal()
  return dialog
}

async function newReferral(preselected = '') {
  const frame = renderId
  const dialog = modal('newReferral', `<p role="status">${t('loading')}</p>`)
  let data
  try {
    data = await request('/api/directory')
  } catch (error) {
    dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open) return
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
      <label>${t('reason')}<textarea name="reason" required maxlength="1200" rows="5" dir="auto"></textarea></label>
      <button class="button primary" type="submit">${t('submit')}</button>
    </form>`)
  dialog.querySelector('#new-referral').addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    const data = Object.fromEntries(new FormData(form))
    commit(form, async () => {
      await request('/api/referrals', { id, ...data })
      dialog.close()
      notify(t('createdNotice'))
      go('queue')
    })
  })
}

async function openReferral(id) {
  const frame = renderId
  const dialog = modal('details', `<p role="status">${t('loading')}</p>`)
  const row = await request('/api/referrals/' + id).catch(error => {
    dialog?.close()
    throw error
  })
  if (frame !== renderId || !dialog.open) return
  const review = !patient() && row.status === 'submitted'
  const approve = review && session.user.role === 'reviewer'
  const exportable = session.user.role === 'reviewer' && row.status === 'approved'
  const resubmit = patient() && row.status === 'needs_info'
  modal('details', `
    <div class="detail-meta"><span class="ref" dir="ltr">#${escape(row.id)}</span>${badge(row.status)}</div>
    <dl class="detail"><div><dt>${t('service')}</dt><dd>${t(row.service)}</dd></div>
      <div><dt>${t('created')}</dt><dd>${date(row.created)}</dd></div></dl>
    <h3>${t('reason')}</h3><p class="entered" dir="auto">${escape(row.reason)}</p>
    ${row.request ? `<h3>${t('requestLabel')}</h3><p class="entered" dir="auto">${escape(row.request)}</p>` : ''}
    ${review ? `<details><summary>${t('requestInformation')}</summary><form class="stack transition" data-transition="request_information">
      <label>${t('requestLabel')}<textarea name="request" required maxlength="500" rows="3" dir="auto"></textarea></label>
      <button class="button secondary" type="submit">${t('sendRequest')}</button></form></details>` : ''}
    ${approve ? `<form class="stack transition approval" data-transition="approve">
      <label class="check"><input type="checkbox" required> ${t('confirmApprove')}</label>
      <button class="button primary" type="submit">${t('approve')}</button></form>` : ''}
    ${resubmit ? `<form class="stack transition" data-transition="resubmit">
      <label>${t('reason')}<textarea name="reason" required maxlength="1200" rows="5" dir="auto">${escape(row.reason)}</textarea></label>
      <button class="button primary" type="submit">${t('resubmit')}</button></form>` : ''}
    ${button('referralMessages', 'secondary', `data-referral-messages="${escape(row.id)}"`)}
    ${button('referralExchange', 'secondary', `data-referral-exchange="${escape(row.id)}"`)}
    ${patient() && row.status === 'approved' ? button('bookAppointment', 'secondary',
      `data-schedule-action="book" data-referral="${escape(row.id)}"`) : ''}
    ${exportable ? `<form id="export" class="stack"><p class="muted">${t('exportIntro')}</p>
      <button class="button primary" type="submit">${t('export')}</button></form>` : ''}`)
  for (const form of dialog.querySelectorAll('.transition')) {
    form.addEventListener('submit', event => {
      event.preventDefault()
      const data = Object.fromEntries(new FormData(form))
      commit(form, async () => {
        await request('/api/referrals/' + id + '/transition', { ...data, action: form.dataset.transition, version: row.version })
        dialog.close()
        notify(t('saved'))
        render()
      })
    })
  }
  dialog.querySelector('#export')?.addEventListener('submit', event => {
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

async function exchangeView() {
  const status = new URLSearchParams(location.hash.split('?')[1]).get('status') ?? ''
  if (exchangeFilters.status !== status) exchangeFilters = { status, page: 1 }
  const result = await request('/api/exchange?' + new URLSearchParams(exchangeFilters))
  if (!result.enabled) return `<p class="page-intro">${t('exchange_unavailable')}</p>`
  return `<p class="page-intro">${t('exchangeIntro')}</p><section class="card">
    <form id="exchange-filters" class="filters catalog-filters">
      <label>${t('deliveryLabel')}<select name="status">
        ${option('', t('allStatuses'), exchangeFilters.status)}
        ${['sending', 'retryable', 'rejected', 'delivered'].map(key => option(key, t(key), exchangeFilters.status)).join('')}
      </select></label><button type="submit" class="button secondary">${t('search')}</button>
    </form>
    ${result.rows.length ? `<div class="table-scroll"><table><thead><tr>
      ${['reference', 'service', 'deliveryLabel', 'attemptsLabel', 'updated', 'action'].map(key => `<th scope="col">${t(key)}</th>`).join('')}
      </tr></thead><tbody>${result.rows.map(row => `<tr><td><bdi class="ref">#${escape(row.referral.slice(0, 8).toUpperCase())}</bdi></td>
        <td>${t(row.service)}</td><td>${badge(row.status)}</td><td>${number(row.attempts)}</td><td>${date(row.updated)}</td>
        <td>${button('view', 'text', `data-referral-exchange="${escape(row.referral)}" aria-label="${t('view')} #${escape(row.referral.slice(0, 8).toUpperCase())}"`)}</td>
      </tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('exchangeEmpty')}</p>`}
    ${pager(exchangeFilters.page, result.hasNext)}
    </section>`
}

async function openExchange(id) {
  const frame = renderId
  const path = '/api/referrals/' + id + '/exchange'
  const dialog = modal('referralExchange', `<p role="status">${t('loading')}</p>`)
  let data
  try {
    data = await request(path)
  } catch (error) {
    dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open) return
  const back = button('details', 'text', `data-open="${escape(id)}"`)
  if (!data.enabled) {
    modal('referralExchange', `<p>${t('exchange_unavailable')}</p>${back}`)
    return
  }
  const { recipient, consent, delivery } = data
  const received = delivery.state === 'delivered'
  const permission = consent.state === 'granted'
  const allowSend = data.canSend && permission && !received && delivery.state !== 'sending'
  const consentAction = permission ? 'withdraw' : 'grant'
  const sendAction = delivery.attempts ? 'retryExchange' : 'sendExchange'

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
    ${patient() ? `<form id="exchange-form" class="stack">
      <p class="muted">${t('withdrawScope')}</p>
      <label class="check"><input type="checkbox" required> ${t('confirm_' + consentAction)}</label>
      <button class="button primary" type="submit">${t(consentAction + 'Consent')}</button>
    </form>` : ''}
    ${allowSend ? `<form id="exchange-form" class="stack">
      <label class="check"><input type="checkbox" required> ${t('confirmSend')}</label>
      <button class="button primary" type="submit">${t(sendAction)}</button>
    </form>` : ''}
    ${delivery.state === 'sending' ? button('refreshExchange', 'secondary', `data-referral-exchange="${escape(id)}"`) : ''}
    ${back}`)
  dialog.querySelector('#exchange-form')?.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    commit(form, async () => {
      await request(path, { action: patient() ? consentAction : 'send', recipient: recipient.key, version: consent.version, confirm: true })
      if (frame === renderId && dialog.open && form.isConnected) {
        if (location.hash.split('?')[0] === '#exchange') {
          await render()
          await openExchange(id)
        } else await openExchange(id)
      }
    })
  })
}

async function openMessages(id, page = 1) {
  const frame = renderId
  const dialog = modal('referralMessages', `<p role="status">${t('loading')}</p>`)
  let thread
  try {
    thread = await request('/api/referrals/' + id + '/messages?' + new URLSearchParams({ page }))
  } catch (error) {
    dialog.close()
    throw error
  }
  if (frame !== renderId || !dialog.open) return

  modal('referralMessages', `
    <p class="muted">${t(thread.service)} · <bdi class="ref">#${escape(id.slice(0, 8).toUpperCase())}</bdi></p>
    <p class="muted">${t('messageUse')}</p>
    ${thread.rows.length ? `<ol class="message-list">${thread.rows.map(message => `<li class="entered">
      <div class="message-meta"><strong>${t(message.sender)}</strong><time datetime="${escape(message.created)}">${date(message.created)}</time></div>
      <p dir="auto">${escape(message.text)}</p>
    </li>`).join('')}</ol>` : `<p>${t('messageEmpty')}</p>`}
    ${page > 1 || thread.hasNext ? `<div class="schedule-actions">
      ${button('previous', 'secondary', `data-thread-page="${page - 1}" ${page === 1 ? 'disabled' : ''}`)}
      ${button('next', 'secondary', `data-thread-page="${page + 1}" ${thread.hasNext ? '' : 'disabled'}`)}
    </div>` : ''}
    <form id="message-form" class="stack">
      <label>${t('messageText')}<textarea name="text" required maxlength="1500" rows="4" dir="auto"></textarea></label>
      <button class="button primary" type="submit">${t('sendMessage')}</button>
    </form>
    ${button('details', 'text', `data-open="${escape(id)}"`)}`)
  const messageId = crypto.randomUUID()
  dialog.querySelector('#message-form').addEventListener('submit', event => {
    event.preventDefault()
    const form = event.currentTarget
    const text = new FormData(form).get('text')
    commit(form, async () => {
      await request('/api/referrals/' + id + '/messages', { id: messageId, text })
      try {
        if (frame === renderId && dialog.open && form.isConnected) await openMessages(id)
        notify(t('messageSent'))
      } catch (error) {
        showError(error)
      }
    })
  })
  for (const control of dialog.querySelectorAll('[data-thread-page]')) {
    control.addEventListener('click', () => openMessages(id, Number(control.dataset.threadPage)).catch(showError))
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
    exchangeFilters.page += next ? 1 : -1
  } else if (route === 'audit') {
    if (next) { auditTrail.push(auditBefore); auditBefore = control.dataset.before }
    else auditBefore = auditTrail.pop()
  }
  render()
}

async function render() {
  const frame = ++renderId
  document.documentElement.lang = lang
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
  document.querySelector('#skip').textContent = t('skip')
  if (!session.user) return signIn()
  let route = location.hash.slice(1).split('?')[0]
  if (!Object.hasOwn(views, route) || (route === 'capabilities' && patient()) || (route === 'inbox' && !patient()) || (route === 'audit' && !showAudit()) || (['exchange', 'slots'].includes(route) && !operationsStaff()) || (route === 'waitlist' && !patient() && !operationsStaff())) {
    route = 'overview'
  }
  shell(route)
  const view = document.querySelector('#view')
  try {
    const content = await views[route]()
    if (frame !== renderId) return
    view.innerHTML = content
  } catch (error) {
    if (frame !== renderId) return
    const key = ['invalid_filter', 'forbidden'].includes(error.message) ? error.message : 'server_error'
    view.innerHTML = `<p class="inline-error" role="alert">${t(key)}</p>${button('retry', 'secondary', 'data-retry')}`
  } finally {
    view.setAttribute('aria-busy', 'false')
  }
  view.querySelector('#queue-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    go(queueHash(Object.fromEntries(new FormData(event.currentTarget))))
  })
  view.querySelector('#catalog-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    const hash = catalogURL(Object.fromEntries(new FormData(event.currentTarget)))
    if (location.hash !== hash) location.hash = hash
    else render()
  })
  view.querySelector('#exchange-filters')?.addEventListener('submit', event => {
    event.preventDefault()
    const status = new FormData(event.currentTarget).get('status')
    exchangeFilters.page = 1
    go(status ? 'exchange?' + new URLSearchParams({ status }) : 'exchange')
  })
  for (const control of view.querySelectorAll('[data-page]')) {
    control.addEventListener('click', () => updatePage(route, control))
  }
}

app.addEventListener('click', async event => {
  if (event.target.closest('[data-close-modal]')) document.querySelector('#dialog')?.close()
  const control = event.target.closest('button')
  if (!control) return
  try {
    if (control.matches('[data-language]')) {
      lang = lang === 'en' ? 'ar' : 'en'
      localStorage.setItem('careops-language', lang)
      render()
      document.querySelector('[data-language]').focus()
    } else if (control.id === 'toggle-navigation') {
      const expanded = control.getAttribute('aria-expanded') === 'true'
      control.setAttribute('aria-expanded', String(!expanded))
      document.querySelector('#workspace-navigation').classList.toggle('nav-open', !expanded)
    } else if (control.id === 'sign-out') {
      control.disabled = true
      try { await request('/api/signout', {}) } finally { control.disabled = false }
      session.user = null
      auditTrail = []
      auditBefore = null
      exchangeFilters = { status: '', page: 1 }
      schedule.reset()
      inboxUI.reset()
      history.replaceState(null, '', '/')
      render()
    } else if (control.dataset.inboxAction) {
      await inboxUI.handle(control)
    } else if (control.matches('[data-new]')) {
      await newReferral(control.dataset.service)
    } else if (control.dataset.editService) {
      await directory.edit(control.dataset.editService)
    } else if (control.dataset.capability) {
      await openCapability(Number(control.dataset.capability))
    } else if (control.dataset.referralExchange) {
      await openExchange(control.dataset.referralExchange)
    } else if (control.dataset.referralMessages) {
      await openMessages(control.dataset.referralMessages)
    } else if (control.dataset.open) {
      await openReferral(control.dataset.open)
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
try {
  Object.assign(session, await request('/api/session'))
  render()
} catch (error) {
  app.innerHTML = `<main id="main" class="content"><p role="alert">${t('server_error')}</p>${button('retry', 'secondary', 'data-retry')}</main>`
}
