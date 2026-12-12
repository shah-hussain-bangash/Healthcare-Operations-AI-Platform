const appointmentEvents = new Set([
  'appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_reminder'
])
const filters = [
  ['all', 'allUpdates'],
  ['unread', 'unreadLabel'],
  ['schedule', 'schedulingUpdatesFilter'],
  ['appointment', 'appointmentRepliesFilter']
]
const filterEmpty = {
  unread: 'noUnreadUpdates',
  schedule: 'noSchedulingUpdates',
  'schedule-unread': 'noUnreadSchedulingUpdates',
  appointment: 'noAppointmentReplies',
  'appointment-unread': 'noUnreadAppointmentReplies'
}
const kinds = {
  information_requested: ['inboxInformation', '…', 'attention'],
  referral_approved: ['inboxApproved', '✓', 'complete'],
  referral_message_sent: ['inboxMessage', '▤', 'message'],
  fhir_dispatch_delivered: ['inboxDelivered', '⇄', 'complete'],
  appointment_booked: ['appointment_booked', '▣', 'complete'],
  appointment_rescheduled: ['appointment_rescheduled', '▣', 'attention'],
  appointment_cancelled: ['appointment_cancelled', '▣', 'attention'],
  appointment_reminder: ['inboxReminder', '◷', 'attention']
}

function inboxURL(filter = 'all', page = 1) {
  const query = new URLSearchParams()
  if (filter !== 'all') query.set('filter', filter)
  if (page > 1) query.set('page', page)
  return '#inbox' + (query.size ? '?' + query : '')
}

function inboxState(hash) {
  const query = new URLSearchParams(hash.split('?')[1])
  const filter = query.get('filter')
  const page = Number(query.get('page') ?? 1)
  return {
    filter: Object.hasOwn(filterEmpty, filter) ? filter : 'all',
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1
  }
}

export function inboxReturnURL(hash) {
  if (hash !== '#inbox' && !hash?.startsWith('#inbox?')) return ''
  const { filter, page } = inboxState(hash)
  return inboxURL(filter, page)
}

export function patientInbox({ t, escape, date, number, request, render, go, openReferral, openMessages, notify }) {
  const unreadText = count => `${number(count)} ${t('unreadUpdates')}`
  const appointmentReplyLabel = count => `${t('appointmentRepliesFilter')} · ${number(count)} ${t('unreadLabel')}`
  const appointmentReplyBadge = count => `<span class="badge submitted" data-unread-appointment-count>${number(count)}</span>`
  const reminderHours = hours => new Intl.NumberFormat(document.documentElement.lang,
    { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(hours)

  function rows(entries, { compact = false, filter = 'all' } = {}) {
    if (!entries.length) return `<p class="empty">${t(filterEmpty[filter] ?? 'noPatientUpdates')}</p>`
    return `<ul class="inbox-list">${entries.map(row => {
      const [label, icon, tone] = kinds[row.kind]
      const booking = row.bookingReply
      const appointment = row.reminderAppointment ?? row.appointmentChange?.id
      const starts = (booking ?? row.appointmentChange)?.starts
      const title = t(booking ? 'inboxAppointmentReply' : label)
      const destination = row.kind === 'referral_message_sent' ? (booking ? 'appointmentMessages' : 'referralMessages')
        : appointment ? 'viewAppointmentDetails' : appointmentEvents.has(row.kind) ? 'appointments' : 'details'
      return `<li class="inbox-row${row.hasRead ? '' : ' inbox-unread'}">
        <span class="inbox-icon ${tone}" aria-hidden="true">${icon}</span>
        <div class="inbox-entry"><h3>${title}${row.hasRead ? '' : ` <span class="inbox-new">${t('unreadLabel')}</span>`}</h3>
          <p>${t(row.service)} <span aria-hidden="true">·</span> <bdi>#${escape(row.referral.slice(0, 8).toUpperCase())}</bdi></p>
          ${starts ? `<p>${t('aboutAppointment')} · <time datetime="${escape(starts)}">${date(starts)}</time></p>` : ''}
          <time datetime="${escape(row.starts ?? row.created)}">${date(row.starts ?? row.created)}</time></div>
        <div class="inbox-actions">
          <button type="button" class="button text" data-inbox-action="open" data-event="${escape(row.id)}"
            data-kind="${escape(row.kind)}" data-referral="${escape(row.referral)}" data-read="${row.hasRead}"
            ${booking ? `data-appointment="${escape(booking.appointment)}" data-message="${escape(booking.message)}"`
              : appointment ? `data-appointment="${escape(appointment)}"` : ''}>
            ${t(destination)}</button>
          ${!compact && !row.hasRead ? `<button type="button" class="button secondary" data-inbox-action="read"
            data-event="${escape(row.id)}">${t('markRead')}</button>` : ''}
        </div></li>`
    }).join('')}</ul>`
  }

  function reminderWindow(data, includeStatus = false) {
    return `<form id="inbox-reminder-window" class="filters inbox-reminder-window">
      ${includeStatus ? `<label class="reminder-status">
        <input type="checkbox" name="appointmentReminders"${data.appointmentReminders ? ' checked' : ''}>
        ${t('showAppointmentReminders')}
      </label>` : ''}
      <label>${t('appointmentReminderWindow')}<select name="appointmentReminderHours">
        ${data.appointmentReminderWindows.map(hours => `<option value="${hours}"${hours === data.appointmentReminderHours ? ' selected' : ''}>
          ${reminderHours(hours)}</option>`).join('')}
      </select></label>
      <button type="submit" class="button secondary">${t(includeStatus ? 'saveReminderSettings' : 'saveReminderWindow')}</button>
    </form>`
  }

  function summary(data) {
    const unread = data?.unreadAppointmentReplies ?? 0
    const unreadScheduling = data?.unreadSchedulingUpdates ?? 0
    const schedulingLabel = t('schedulingUpdatesFilter')
    return `<section class="card inbox-panel">
      <div class="card-head"><div><h2>${t('latestUpdates')}</h2>
        <p class="muted">${data ? unreadText(data.unread) : t('updatesUnavailable')}</p></div>
        <div class="inbox-filters">
          <a href="${inboxURL(unread ? 'appointment-unread' : 'appointment')}" class="button secondary"${unread ? ` aria-label="${appointmentReplyLabel(unread)}"` : ''}>
            ${t('appointmentRepliesFilter')}${unread ? ' ' + appointmentReplyBadge(unread) : ''}</a>
          <a href="${inboxURL(unreadScheduling ? 'schedule-unread' : 'schedule')}" class="button secondary" data-inbox-scheduling-link
            ${unreadScheduling ? `aria-label="${schedulingLabel} · ${unreadText(unreadScheduling)}"` : ''}>
            ${schedulingLabel}${unreadScheduling ? ` <span class="badge submitted" aria-hidden="true">${number(unreadScheduling)}</span>` : ''}</a>
          <a href="${inboxURL()}" class="button secondary">${t('openInbox')}</a>
        </div>
      </div>
      ${data ? `<details class="dashboard-reminder-settings">
        <summary>${t('appointmentReminders')} <span class="muted reminder-preview">·
          ${t(data.appointmentReminders ? 'remindersOnWithTiming' : 'remindersOffWithTiming')
            .replace('{window}', reminderHours(data.appointmentReminderHours))}</span></summary>
        ${reminderWindow(data, true)}
      </details>${rows(data.rows.slice(0, 3), { compact: true })}` : ''}
    </section>`
  }

  function nextReminder(appointment, data) {
    if (!appointment || !data) return ''
    if (!data.appointmentReminders) return `<p class="muted">${t('nextReminderOff')}</p>`
    if (data.rows.some(row => row.reminderAppointment === appointment.id)) {
      return `<p><a href="${inboxURL('schedule')}" data-next-reminder-available>${t('nextReminderAvailable')}</a></p>`
    }
    const starts = Date.parse(appointment.starts) - data.appointmentReminderHours * 3600000
    if (starts <= Date.now()) return ''
    const time = `<time datetime="${new Date(starts).toISOString()}" data-next-reminder-time>${escape(date(starts))}</time>`
    return `<p class="muted">${t('nextReminderFrom').replace('{time}', time)}</p>`
  }

  async function view() {
    const { filter, page } = inboxState(location.hash)
    const data = await request('/api/inbox?' + new URLSearchParams({ page, filter }))
    const unreadBookingsOnly = filter === 'appointment-unread'
    const bookingFilter = filter === 'appointment' || unreadBookingsOnly
    const unreadSchedulingOnly = filter === 'schedule-unread'
    const schedulingFilter = filter === 'schedule' || unreadSchedulingOnly
    const category = bookingFilter ? 'appointment' : schedulingFilter ? 'schedule' : filter
    return `<p class="page-intro">${t('inboxIntro')}</p>
      <section class="card inbox-panel"><div class="card-head inbox-header">
        <div><h2>${t(schedulingFilter ? 'schedulingUpdatesFilter' : 'latestUpdates')}</h2>
          <p class="muted">${unreadText(schedulingFilter ? data.unreadSchedulingUpdates : data.unread)}</p></div>
        ${bookingFilter ? `<button type="button" class="button secondary" data-inbox-action="read-appointment-replies"
          data-through="${escape(data.appointmentRepliesThrough ?? '')}" ${data.unreadAppointmentReplies ? '' : 'disabled'}>${t('markAppointmentRepliesRead')}</button>`
          : schedulingFilter ? `<button type="button" class="button secondary" data-inbox-action="read-scheduling-updates"
            ${data.unreadSchedulingUpdates ? '' : 'disabled'}>${t('markSchedulingUpdatesRead')}</button>`
          : `<button type="button" class="button secondary" data-inbox-action="read-all" ${data.unread ? '' : 'disabled'}>${t('markAllRead')}</button>`}
      </div>
      <div class="inbox-toolbar">
        <div class="inbox-filters" role="group" aria-label="${t('inboxFilter')}">
          ${filters.map(([key, label]) => `<button type="button" class="button secondary" aria-pressed="${category === key}"
            data-inbox-action="filter" data-value="${key}"${key === 'appointment' && data.unreadAppointmentReplies
              ? ` aria-label="${appointmentReplyLabel(data.unreadAppointmentReplies)}"` : ''}>
            ${t(label)}${key === 'appointment' && data.unreadAppointmentReplies
              ? ' ' + appointmentReplyBadge(data.unreadAppointmentReplies) : ''}</button>`).join('')}
        </div>
        <div class="inbox-filters">
          ${bookingFilter ? `<button type="button" aria-pressed="${unreadBookingsOnly}" class="button secondary"
            data-inbox-action="filter" data-inbox-unread-toggle data-booking-unread-toggle data-value="${unreadBookingsOnly ? 'appointment' : 'appointment-unread'}">${t('unreadAppointmentRepliesOnly')}</button>` : ''}
          ${schedulingFilter ? `<button type="button" aria-pressed="${unreadSchedulingOnly}" class="button secondary"
            data-inbox-action="filter" data-inbox-unread-toggle data-value="${unreadSchedulingOnly ? 'schedule' : 'schedule-unread'}">${t('unreadSchedulingUpdatesOnly')}</button>` : ''}
          <button type="button" aria-pressed="${data.appointmentReminders}" class="button secondary"
            data-inbox-action="settings" data-value="${!data.appointmentReminders}">${t('appointmentReminders')}</button>
        </div>
      </div>
      ${reminderWindow(data)}
      ${rows(data.rows, { filter })}
      ${page > 1 || data.hasNext ? `<div class="pager">
        <button type="button" class="button secondary" data-inbox-action="page" data-value="-1" ${page === 1 ? 'disabled' : ''}>${t('previous')}</button>
        <span>${t('page')} ${number(page)}</span>
        <button type="button" class="button secondary" data-inbox-action="page" data-value="1" ${data.hasNext && page < 10000 ? '' : 'disabled'}>${t('next')}</button>
      </div>` : ''}
      </section>`
  }

  async function handle(control) {
    const { inboxAction, value, event, kind, referral, read, appointment, message, through } = control.dataset
    const hash = location.hash
    const { filter, page } = inboxState(hash)
    control.disabled = true
    try {
      if (inboxAction === 'open') {
        if (read !== '1') {
          await request('/api/inbox', { action: 'read', id: event }).catch(error => {
            if (error.message !== 'not_found') throw error
          })
        }
        if (location.hash !== hash || !control.isConnected) return
        if (appointmentEvents.has(kind) && appointment) {
          const query = new URLSearchParams({ appointment })
          const inbox = inboxReturnURL(hash)
          if (inbox) query.set('returnTo', inbox)
          return go('appointments?' + query)
        }
        if (appointmentEvents.has(kind)) return go('appointments')
        await render()
        if (location.hash !== hash) return
        return kind === 'referral_message_sent' ? openMessages(referral, 1, appointment, message) : openReferral(referral)
      }
      if (inboxAction === 'read') await request('/api/inbox', { action: 'read', id: event })
      if (inboxAction === 'read-all') {
        await request('/api/inbox', { action: 'read_all' })
      }
      if (inboxAction === 'read-scheduling-updates') {
        await request('/api/inbox', { action: 'read_scheduling_updates' })
      }
      if (inboxAction === 'read-appointment-replies') {
        await request('/api/inbox', { action: 'read_appointment_replies', through: Number(through) })
      }
      if (inboxAction === 'settings') {
        await request('/api/inbox', { action: 'preferences', appointmentReminders: value === 'true' })
      }
      if (location.hash !== hash || !control.isConnected) return
      if (inboxAction === 'filter' || inboxAction === 'page') {
        const next = inboxAction === 'filter' ? inboxURL(value) : inboxURL(filter, page + Number(value))
        if (next !== hash) history.pushState(null, '', next)
      } else if (page > 1 && (['read-all', 'read-appointment-replies', 'settings'].includes(inboxAction) ||
          (filter === 'schedule-unread' && ['read', 'read-scheduling-updates'].includes(inboxAction)))) {
        history.replaceState(null, '', inboxURL(filter))
      }
      await render()
      const focus = control.hasAttribute('data-inbox-unread-toggle') ? '[data-inbox-unread-toggle]'
        : ['filter', 'read-appointment-replies', 'read-scheduling-updates'].includes(inboxAction)
          ? '[data-inbox-action=filter][aria-pressed=true]:not([data-inbox-unread-toggle])' : '#main'
      document.querySelector(focus)?.focus()
    } finally {
      control.disabled = false
    }
  }

  async function saveReminderWindow(form) {
    const hash = location.hash
    const { filter, page } = inboxState(hash)
    const status = form.elements.appointmentReminders
    const hours = Number(form.elements.appointmentReminderHours.value)
    const preferences = { action: 'preferences', appointmentReminderHours: hours }
    if (status) preferences.appointmentReminders = status.checked
    await request('/api/inbox', preferences)
    if (location.hash !== hash || !form.isConnected) return
    const nextHash = !status && page > 1 ? inboxURL(filter) : hash
    if (nextHash !== hash) history.replaceState(null, '', nextHash)
    await render()
    if (location.hash !== nextHash) return
    const saved = document.querySelector('#inbox-reminder-window')
    const settings = saved?.closest('details')
    if (settings) settings.open = true
    saved?.querySelector(status ? 'input[name=appointmentReminders]' : 'select')?.focus()
    notify(t(status ? 'reminderSettingsSaved' : 'reminderWindowSaved'))
  }

  return { view, summary, nextReminder, handle, saveReminderWindow }
}
