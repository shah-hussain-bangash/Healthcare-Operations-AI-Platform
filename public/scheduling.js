import { inboxReturnURL } from './inbox.js'

const appointmentFilters = [['', 'allAppointmentReplyStatuses'], ['waiting', 'waitingForCareTeamReply'], ['unread', 'unreadReplies']]
const appointmentPeriods = [['', 'allAppointments'], ['upcoming', 'upcomingAppointmentList'], ['history', 'pastAppointmentList']]
const periodEmpty = { upcoming: 'noUpcomingAppointments', history: 'noAppointmentHistory' }
const appointmentEmpty = { waiting: 'noAppointmentsAwaitingReply', unread: 'noAppointmentsWithUnreadReplies' }
const waitlistFilters = [
  ['', 'allWaitlistEntries'], ['open', 'waitlistAvailableTimes'], ['waiting', 'waitlistWaitingTimes'],
  ['waiting-week', 'waitlistWaitingWeek']
]

function appointmentListState(query) {
  const reply = query.get('reply')
  const period = query.get('period')
  const page = Number(query.get('page') ?? 1)
  return {
    reply: appointmentFilters.some(([value]) => value === reply) ? reply : '',
    period: appointmentPeriods.some(([value]) => value === period) ? period : '',
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1
  }
}

function appointmentState() {
  const query = new URLSearchParams(location.hash.split('?')[1])
  const appointment = query.get('appointment') ?? ''
  const returnTo = query.get('returnTo')
  return {
    ...appointmentListState(query),
    appointment: /^[a-f0-9-]{36}$/.test(appointment) ? appointment : '',
    inbox: inboxReturnURL(returnTo),
    dashboard: returnTo === '#overview',
    list: appointmentListReturnURL(returnTo)
  }
}

function appointmentsURL({ reply, period, page = 1 }) {
  const query = new URLSearchParams()
  if (reply) query.set('reply', reply)
  if (period) query.set('period', period)
  if (page > 1) query.set('page', page)
  return '#appointments' + (query.size ? '?' + query : '')
}

function appointmentListReturnURL(hash) {
  if (hash !== '#appointments' && !hash?.startsWith('#appointments?')) return ''
  const query = new URLSearchParams(hash.split('?')[1])
  if (query.has('appointment')) return ''
  return appointmentsURL(appointmentListState(query))
}

export function appointmentDetailsURL(appointment, returnTo = '') {
  const query = new URLSearchParams({ appointment })
  if (returnTo) query.set('returnTo', returnTo)
  return '#appointments?' + query
}

function waitlistState(services) {
  const query = new URLSearchParams(location.hash.split('?')[1])
  const availability = query.get('availability')
  const service = query.get('service')
  const page = Number(query.get('page') ?? 1)
  return {
    availability: waitlistFilters.some(([value]) => value === availability) ? availability : '',
    service: services.includes(service) ? service : '',
    ref: normalizeWaitlistReference(query.get('ref')),
    sort: query.get('sort') === 'earliest' ? 'earliest' : '',
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1
  }
}

function normalizeWaitlistReference(value) {
  const reference = (value ?? '').trim().replace(/^#/, '').toLowerCase()
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})?$/.test(reference) ? reference : ''
}

function waitlistURL({ referral, availability, service, sort, ref, page = 1 }) {
  const query = new URLSearchParams()
  if (referral) query.set('referral', referral)
  if (availability) query.set('availability', availability)
  if (service) query.set('service', service)
  if (sort) query.set('sort', sort)
  if (ref) query.set('ref', ref)
  if (page > 1) query.set('page', page)
  return '#waitlist' + (query.size ? '?' + query : '')
}

export function scheduling({ t, escape, date, appointmentZone, appointmentReplyStatus, appointmentUnread, appointmentCalendarLink,
  number, button, option, request, modal, commit, notify, render, patient, role, services, frame }) {
  let pages = { appointments: 1, slots: 1 }
  const staff = () => ['coordinator', 'reviewer'].includes(role())
  const reference = value => `<bdi class="ref" title="${escape(value)}">#${escape(value.slice(0, 8).toUpperCase())}</bdi>`
  const status = key => `<span class="badge ${escape(key)}">${t(key)}</span>`
  const upcoming = row => row.status === 'scheduled' && Date.parse(row.starts) > Date.now()
  const attributes = values => Object.entries(values).map(([key, value]) => `data-${key}="${escape(value)}"`).join(' ')
  const action = (label, data) => button(label, 'secondary', attributes(data))

  function waitDuration(hours) {
    if (hours < 1) return t('waitlistUnderHour')
    const unit = hours < 24 ? 'hour' : 'day'
    const amount = unit === 'hour' ? hours : Math.floor(hours / 24)
    return new Intl.NumberFormat(document.documentElement.lang, { style: 'unit', unit, unitDisplay: 'long' }).format(amount)
  }

  function section(title, rows, headings, kind, hasNext, extra = '', index = pages[kind], empty = 'scheduleEmpty') {
    return `<section class="card schedule-card">
      ${title || extra ? `<div class="card-head">${title ? `<h2>${t(title)}</h2>` : ''}${extra}</div>` : ''}
      ${rows.length ? `<div class="schedule-records"><div class="table-scroll"><table><thead><tr>${headings.map(key => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(cells => `<tr>${cells.map(content => `<td>${content}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <ul class="schedule-list">${rows.map(cells => `<li><dl>${cells.map((content, column) =>
        `<div><dt>${t(headings[column])}</dt><dd>${content}</dd></div>`).join('')}</dl></li>`).join('')}</ul></div>`
      : `<p class="empty">${t(empty)}</p>`}
      ${index > 1 || hasNext ? `<div class="pager">
        ${button('previous', 'secondary', `data-schedule-page="${kind}" data-step="-1" ${index === 1 ? 'disabled' : ''}`)}
        <span>${t('page')} ${number(index)}</span>
        ${button('next', 'secondary', `data-schedule-page="${kind}" data-step="1" ${hasNext && index < 10000 ? '' : 'disabled'}`)}
        </div>` : ''}
      </section>`
  }

  async function view(selected) {
    const { appointment, inbox, dashboard, list, reply, period, page: appointmentPage } = patient() ? appointmentState()
      : { appointment: '', inbox: '', dashboard: false, list: '', reply: '', period: '', page: pages.appointments }
    const listURL = appointmentsURL({ reply, period, page: appointmentPage })
    const appointmentQuery = new URLSearchParams(appointment ? { appointment } : { page: appointmentPage, reply, period })
    const waitlistContext = currentWaitlist()
    const { filters: waitlistFiltersState, referral: waitlistReferral } = waitlistContext
    const { availability, service, sort, ref } = waitlistFiltersState
    const [appointments, slots, waitlist] = await Promise.all([
      selected === 'appointments' ? request('/api/appointments?' + appointmentQuery).catch(error => {
        if (appointment && error.message === 'not_found') return { rows: [], hasNext: false }
        throw error
      }) : null,
      selected === 'slots' && staff() ? request('/api/appointment-slots?page=' + pages.slots) : null,
      selected === 'waitlist' && (staff() || patient()) ? loadWaitlist(waitlistContext) : null
    ])
    const editable = role() !== 'auditor'
    const headings = ['reference', 'service', 'appointmentTime', 'status', ...(editable ? ['action'] : [])]
    const rows = appointments?.rows.map(row => [
      reference(row.referral), t(row.service), patient() && !appointment
        ? `<a href="${escape(appointmentDetailsURL(row.id, listURL))}" data-appointment-details="${escape(row.id)}"><time datetime="${escape(row.starts)}">${date(row.starts)}</time></a>`
        : date(row.starts),
      status(row.status === 'scheduled' && !upcoming(row) ? 'pastAppointment' : row.status),
      ...(editable ? [`<div class="schedule-actions">
        ${upcoming(row) ? action('reschedule', { 'schedule-action': 'reschedule', referral: row.referral, previous: row.id }) +
          action('cancelAppointment', { 'schedule-action': 'cancel', referral: row.referral, appointment: row.id }) : ''}
        ${row.canRebook ? action('bookAnotherAppointment', { 'schedule-action': 'book', referral: row.referral }) : ''}
        ${patient() && upcoming(row) ? appointmentCalendarLink(row) : ''}
        ${patient() ? action('appointmentMessages', { 'referral-messages': row.referral, appointment: row.id }) + appointmentReplyStatus(row) + appointmentUnread(row)
          : upcoming(row) ? '' : '—'}
      </div>`] : [])
    ])
    const destinations = [['appointments', 'appointments', 'appointments'],
      ...(staff() ? [['slots', 'slots', 'appointmentSlots']] : []),
      ...(staff() || patient() ? [['waitlist', 'waitlist', 'appointmentWaitlist']] : [])]
    return `
      ${appointments && !appointment ? `<p class="page-intro">${t(patient() ? 'appointmentsPatientIntro' : 'appointmentsStaffIntro')}</p>` : ''}
      ${destinations.length > 1 ? `<nav class="schedule-tabs queue-tabs" aria-label="${t('appointments')}">
        ${destinations.map(([target, kind, label]) => `<a href="#${target}"${selected === kind ? ' aria-current="page"' : ''}>${t(label)}</a>`).join('')}
      </nav>` : ''}
      ${appointments || slots || waitlist ? appointmentZone() : ''}
      ${appointments && patient() && !appointment ? `<nav class="queue-tabs" aria-label="${t('appointmentPeriodFilter')}">
        ${appointmentPeriods.map(([value, label]) => `<a href="${appointmentsURL({ reply, period: value })}" data-appointment-period="${value || 'all'}"
          ${period === value ? 'aria-current="page"' : ''}>${t(label)}</a>`).join('')}
      </nav><nav class="queue-tabs" aria-label="${t('appointmentReplyFilter')}">
        ${appointmentFilters.map(([value, label]) => `<a href="${appointmentsURL({ reply: value, period })}"
          ${reply === value ? 'aria-current="page"' : ''}>${t(label)}</a>`).join('')}
      </nav>` : ''}
      ${appointments && appointment ? section(null, rows, headings, 'appointments', false,
        `<h2 id="selected-appointment-title" tabindex="-1">${t('appointmentDetails')}</h2>
        <div class="schedule-actions">
          ${inbox ? `<a class="button secondary" href="${escape(inbox)}" data-return-inbox>${t('backToInbox')}</a>` : ''}
          ${dashboard ? `<a class="button secondary" href="#overview?section=next-appointment" data-return-dashboard>${t('backToDashboard')}</a>` : ''}
          ${list && list !== '#appointments' ? `<a class="button secondary" href="${escape(list)}" data-return-appointments>${t('backToFilteredAppointments')}</a>` : ''}
          <a class="button secondary" href="#appointments">${t('allAppointments')}</a>
        </div>`, 1, 'appointmentUnavailable')
        : appointments ? section(appointmentPeriods.find(([value]) => period && period === value)?.[1] ?? 'appointmentHistory',
        rows, headings, 'appointments', appointments.hasNext,
        patient() ? `<a class="button text" href="#queue">${t('myReferrals')}</a>` : '',
        appointmentPage, appointmentEmpty[reply] ?? periodEmpty[period]) : ''}
      ${appointments?.related?.length ? `<section class="card schedule-card">
        <div class="card-head"><h2>${t('rescheduleHistory')}</h2></div>
        <ul class="appointment-history-links">${appointments.related.map(row => `<li>
          <a href="${escape(appointmentDetailsURL(row.id, dashboard ? '#overview' : inbox || list))}" data-related-appointment="${row.relation}">
            ${t(row.relation === 'previous' ? 'previousAppointment' : 'replacementAppointment')}
            · <time datetime="${escape(row.starts)}">${date(row.starts)}</time>
          </a>
        </li>`).join('')}</ul>
      </section>` : ''}
      ${slots ? section(selected === 'slots' ? null : 'appointmentSlots', slots.rows.map(row => [
        t(row.service), date(row.starts), status(row.occupied ? 'slotOccupied' : row.is_open ? 'slotOpen' : 'slotClosed'),
        row.occupied ? '—' : action(row.is_open ? 'closeSlot' : 'openSlot', {
          'schedule-action': row.is_open ? 'close-slot' : 'reopen-slot', slot: row.id
        })
      ]), ['service', 'appointmentTime', 'status', 'action'], 'slots', slots.hasNext,
      action('createSlot', { 'schedule-action': 'create-slot' })) : ''}
      ${waitlist && !waitlistReferral ? `<nav class="queue-tabs" aria-label="${t('waitlistAvailabilityFilter')}">
        ${waitlistFilters.map(([value, label]) => `<a href="${escape(waitlistURL({ availability: value, service, sort, ref }))}" data-waitlist-availability="${value || 'all'}"
          ${availability === value ? 'aria-current="page"' : ''}>${t(label)}</a>`).join('')}
      </nav>
      <form class="filters waitlist-filters" id="waitlist-filters">
        <label>${t('searchRef')}<input name="ref" type="search" maxlength="37" dir="ltr" value="${escape(ref)}"
          pattern="#?[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}-4[A-Fa-f0-9]{3}-[89AaBb][A-Fa-f0-9]{3}-[A-Fa-f0-9]{12})?"
          aria-describedby="waitlist-reference-hint">
          <small id="waitlist-reference-hint" class="muted">${t('auditReferenceHint')}</small>
        </label>
        <label>${t('service')}<select name="service">
          ${option('', t('allServices'), service)}${services.map(key => option(key, t(key), service)).join('')}
        </select></label>
        <label>${t('waitlistSort')}<select name="sort">
          ${option('', t('waitlistLongestFirst'), sort)}${option('earliest', t('waitlistEarliestFirst'), sort)}
        </select></label>
        <button class="button secondary" type="submit">${t('applyFilters')}</button>
      </form>` : ''}
      ${waitlist ? waitlistResults(waitlist, waitlistContext) : ''}`
  }

  function currentWaitlist() {
    const selection = patient() ? new URLSearchParams(location.hash.split('?')[1]).get('referral') : null
    return {
      referral: /^[a-f0-9-]{36}$/i.test(selection ?? '') ? selection : '',
      filters: waitlistState(services)
    }
  }

  function loadWaitlist({ referral, filters }) {
    return request('/api/appointment-waitlist?' + new URLSearchParams(referral ? { referral } : filters))
  }

  function waitlistResults(waitlist, { referral: waitlistReferral, filters: waitlistFiltersState }) {
    const { availability, ref, page: waitlistPage } = waitlistFiltersState
    const wholeWaitlist = waitlistURL(waitlistFiltersState)
    return section(null, waitlist.rows.map(row => [
        patient() && !waitlistReferral
          ? `<a href="${escape(waitlistURL({ ...waitlistFiltersState, referral: row.referral }))}" data-open-waitlist-entry="${escape(row.referral)}"
            aria-label="${t('viewWaitlistEntry')} #${escape(row.referral.slice(0, 8).toUpperCase())}">${reference(row.referral)}</a>`
          : reference(row.referral),
        t(row.service), `<div><time datetime="${escape(row.joined)}">${date(row.joined)}</time>
          <div class="muted"><small data-waitlist-duration>${escape(waitDuration(row.waitHours))}</small></div></div>`,
        row.nextStart ? `<time datetime="${escape(row.nextStart)}">${date(row.nextStart)}</time>` : '—',
        status(row.available ? 'slotOpen' : 'waiting'),
        `<div class="schedule-actions">
          ${staff() ? button('details', 'secondary', `data-open="${escape(row.referral)}"
            aria-label="${t('details')} #${escape(row.referral.slice(0, 8).toUpperCase())}"`) : ''}
          ${row.available ? action('bookAppointment', {
            'schedule-action': 'book', referral: row.referral, 'preferred-start': row.nextStart
          }) : ''}
          ${patient() ? action('leaveWaitlist', { 'schedule-action': 'leave', referral: row.referral }) : ''}
        </div>`
      ]), ['reference', 'service', 'waitlistJoined', 'firstMatchingSlot', 'status', 'action'], 'waitlist', waitlist.hasNext,
      `<div>
        ${waitlistReferral ? `<h2 id="selected-waitlist-title" tabindex="-1">${t('waitlistEntryDetails')}</h2>` : ''}
        <p class="muted">${t('appointmentSnapshotTime')} · <time datetime="${escape(waitlist.asOf)}" data-waitlist-checked>${date(waitlist.asOf)}</time></p>
      </div>
      <div class="schedule-actions">
        ${button('refreshWaitlist', 'secondary', 'data-schedule-action="refresh-waitlist"')}
        ${waitlistReferral ? `<a class="button secondary" href="${escape(wholeWaitlist)}" data-return-waitlist>
          ${t(wholeWaitlist === '#waitlist' ? 'allWaitlistEntries' : 'backToWaitlist')}</a>` : ''}
      </div>`,
      waitlistReferral ? 1 : waitlistPage, waitlistReferral ? 'waitlistEntryUnavailable'
        : ref ? 'noWaitlistReferenceMatches'
        : ({ open: 'noWaitlistOpenings', waiting: 'noPendingWaitlistEntries', 'waiting-week': 'noWeekWaitlistEntries' })[availability] ?? 'scheduleEmpty')
  }

  function form(dialog, submit, onSuccess, onError) {
    dialog.querySelector('.schedule-form')?.addEventListener('submit', event => {
      event.preventDefault()
      const current = event.currentTarget
      const values = Object.fromEntries(new FormData(current))
      const submittedFrame = frame()
      const isActive = () => submittedFrame === frame() && current.isConnected && dialog.open
      commit(current, async () => {
        let result
        try {
          result = await submit(values)
        } catch (error) {
          const recovery = isActive() && onError?.(error)
          if (!recovery) throw error
          await recovery.catch(loadError => notify(t(loadError.message), true))
          return
        }
        if (!isActive()) return
        dialog.close()
        notify(t('scheduleSaved'))
        if (onSuccess) await onSuccess(result)
        else render()
      })
    })
  }

  async function showSavedAppointment(saved) {
    const hash = location.hash
    if (staff() && hash.split('?')[0] === '#waitlist') {
      await render()
      if (location.hash === hash) document.querySelector('#waitlist-filters button[type=submit]')?.focus()
      return
    }
    const origin = appointmentState()
    const fromDashboard = hash.split('?')[0] === '#overview' || origin.dashboard
    const returnTo = fromDashboard ? '#overview' : origin.inbox || origin.list || appointmentListReturnURL(hash)
    const next = patient() ? appointmentDetailsURL(saved.id, returnTo) : '#appointments'
    if (hash !== next) location.hash = next
    else render()
  }

  async function booking(referral, previous, { page = 1, id = crypto.randomUUID(), preferredStart, refreshed = false } = {}) {
    const current = frame()
    const title = previous ? 'reschedule' : 'bookAppointment'
    const dialog = modal(title, `<p role="status">${t('loading')}</p>`)
    const revision = dialog.dataset.revision
    try {
      const slots = await request('/api/appointment-slots?' + new URLSearchParams({ referral, page }))
      if (current !== frame() || !dialog.open || dialog.dataset.revision !== revision) return
      const preferredSlot = slots.rows.find(row => row.starts === preferredStart)
      modal(title, `
        ${appointmentZone()}
        ${refreshed ? `<p role="alert" data-schedule-refreshed>${t('bookingOptionsRefreshed')}</p>` : ''}
        ${preferredStart && !preferredSlot && slots.rows.length
          ? `<p class="muted" data-waitlist-alternatives>${t('waitlistChooseAnotherTime')}</p>` : ''}
        ${slots.rows.length ? `<form class="stack schedule-form">
          <label>${t('appointmentTime')}<select name="slot" required>
            ${option('', t('chooseSlot'), preferredSlot?.id ?? '')}
            ${slots.rows.map(row => option(row.id, date(row.starts), preferredSlot?.id)).join('')}
          </select></label><button class="button primary" type="submit">${t(title)}</button></form>` : `<p>${t('noOpenSlots')}</p>`}
        ${page > 1 || slots.hasNext ? `<div class="schedule-actions">
          ${button('previous', 'secondary', `data-slot-step="-1" ${page === 1 ? 'disabled' : ''}`)}
          ${button('next', 'secondary', `data-slot-step="1" ${slots.hasNext ? '' : 'disabled'}`)}
        </div>` : ''}
        ${patient() && !previous ? `<p class="muted">${t('waitlistExplained')}</p>
          ${action('joinWaitlist', { 'schedule-action': 'join', referral })}` : ''}`)
      form(dialog, ({ slot }) => request('/api/appointments', { action: previous ? 'reschedule' : 'book', id, slot, referral, previous }),
        saved => {
          pages = { appointments: 1, slots: 1 }
          return showSavedAppointment(saved)
        },
        error => ['slot_unavailable', 'appointment_overlap'].includes(error.message)
          ? booking(referral, previous, { id, refreshed: true }) : undefined)
      for (const control of dialog.querySelectorAll('[data-slot-step]')) {
        control.addEventListener('click', () => {
          booking(referral, previous, { page: page + Number(control.dataset.slotStep), id })
            .catch(error => notify(t(error.message), true))
        })
      }
    } catch (error) {
      if (current !== frame() || !dialog.open || dialog.dataset.revision !== revision) return
      dialog.close()
      throw error
    }
  }

  function confirmation(title, message, submit, onSuccess) {
    const dialog = modal(title, `<form class="stack schedule-form"><p>${t(message)}</p>
      <button class="button primary" type="submit">${t(title)}</button></form>`)
    form(dialog, submit, onSuccess)
  }

  function createSlot() {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
    const dialog = modal('createSlot', `<form class="stack schedule-form">
      <label>${t('service')}<select name="service" required>${option('', t('choose'), '')}${services.map(key => option(key, t(key))).join('')}</select></label>
      <label>${t('appointmentTime')} <bdi>${escape(zone)}</bdi><input name="starts" type="datetime-local" step="1800" required></label>
      <p class="muted">${t('slotTimeHint')}</p><button class="button primary" type="submit">${t('createSlot')}</button>
      </form>`)
    form(dialog, ({ service, starts }) => {
      const time = new Date(starts)
      if (!Number.isFinite(time.valueOf())) throw new Error('slot_time_invalid')
      return request('/api/appointment-slots', { action: 'create', service, starts: time.toISOString() })
    })
  }

  async function refreshWaitlist(control) {
    const panel = control.closest('.schedule-card')
    if (control.getAttribute('aria-disabled') === 'true') return
    const context = currentWaitlist()
    const hash = location.hash
    const isCurrent = () => panel.isConnected && location.hash === hash
    control.setAttribute('aria-disabled', 'true')
    panel.setAttribute('aria-busy', 'true')
    try {
      const waitlist = await loadWaitlist(context)
      if (!isCurrent()) return
      const restoreFocus = panel.contains(document.activeElement)
      const parent = panel.parentElement
      panel.outerHTML = waitlistResults(waitlist, context)
      if (restoreFocus) parent.querySelector('[data-schedule-action=refresh-waitlist]').focus({ preventScroll: true })
      notify(t('waitlistRefreshed'))
    } catch {
      if (isCurrent()) notify(t('waitlistRefreshFailed'), true)
    } finally {
      control.removeAttribute('aria-disabled')
      panel.removeAttribute('aria-busy')
    }
  }

  async function handle(control) {
    const { scheduleAction, referral, previous, appointment, slot, schedulePage, step, preferredStart } = control.dataset
    if (schedulePage === 'appointments' && patient()) {
      const state = appointmentState()
      location.hash = appointmentsURL({ ...state, page: state.page + Number(step) })
      return
    }
    if (schedulePage === 'waitlist') {
      const state = waitlistState(services)
      location.hash = waitlistURL({ ...state, page: state.page + Number(step) })
      return
    }
    if (schedulePage && Object.hasOwn(pages, schedulePage)) {
      pages[schedulePage] += Number(step)
      return render()
    }
    switch (scheduleAction) {
      case 'refresh-waitlist':
        return refreshWaitlist(control)
      case 'book':
      case 'reschedule':
        return booking(referral, previous, { preferredStart })
      case 'create-slot':
        return createSlot()
      case 'cancel':
        return confirmation('cancelAppointment', 'cancelAppointmentConfirm',
          () => request('/api/appointments', { action: 'cancel', referral, id: appointment }),
          patient() ? showSavedAppointment : undefined)
      case 'join':
      case 'leave':
        return confirmation(scheduleAction === 'join' ? 'joinWaitlist' : 'leaveWaitlist',
          scheduleAction === 'join' ? 'joinWaitlistConfirm' : 'leaveWaitlistConfirm',
          () => request('/api/appointment-waitlist', { action: scheduleAction, referral }), saved => {
            if (scheduleAction === 'join') {
              const next = waitlistURL({ referral: saved.id })
              if (location.hash !== next) {
                location.hash = next
                return
              }
            } else if (location.hash.startsWith('#waitlist?') && new URLSearchParams(location.hash.split('?')[1]).has('referral')) {
              location.hash = waitlistURL(waitlistState(services))
              return
            }
            render()
          })
      case 'close-slot':
      case 'reopen-slot':
        return confirmation(scheduleAction === 'close-slot' ? 'closeSlot' : 'openSlot',
          scheduleAction === 'close-slot' ? 'closeSlotConfirm' : 'openSlotConfirm',
          () => request('/api/appointment-slots', { action: scheduleAction === 'close-slot' ? 'close' : 'reopen', id: slot }))
    }
  }

  function filterWaitlist({ service, sort, ref }) {
    const { availability } = waitlistState(services)
    location.hash = waitlistURL({ availability, service, sort, ref: normalizeWaitlistReference(ref) })
  }

  return { view, handle, filterWaitlist, reset: () => { pages = { appointments: 1, slots: 1 } } }
}
