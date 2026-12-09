const appointmentEvents = new Set([
  'appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_reminder'
])
const filters = [
  ['all', 'allUpdates'],
  ['unread', 'unreadLabel'],
  ['appointment', 'appointmentRepliesFilter']
]
const filterEmpty = { unread: 'noUnreadUpdates', appointment: 'noAppointmentReplies' }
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

export function patientInbox({ t, escape, date, number, request, render, go, openReferral, openMessages }) {
  let page = 1
  let filter = 'all'
  const unreadText = count => `${number(count)} ${t('unreadUpdates')}`

  function rows(entries, compact = false) {
    if (!entries.length) return `<p class="empty">${t((!compact && filterEmpty[filter]) || 'noPatientUpdates')}</p>`
    return `<ul class="inbox-list">${entries.map(row => {
      const [label, icon, tone] = kinds[row.kind]
      const booking = row.bookingReply
      const title = t(booking ? 'inboxAppointmentReply' : label)
      const destination = row.kind === 'referral_message_sent' ? (booking ? 'appointmentMessages' : 'referralMessages')
        : appointmentEvents.has(row.kind) ? 'appointments' : 'details'
      return `<li class="inbox-row${row.hasRead ? '' : ' inbox-unread'}">
        <span class="inbox-icon ${tone}" aria-hidden="true">${icon}</span>
        <div class="inbox-entry"><h3>${title}${row.hasRead ? '' : ` <span class="inbox-new">${t('unreadLabel')}</span>`}</h3>
          <p>${t(row.service)} <span aria-hidden="true">·</span> <bdi>#${escape(row.referral.slice(0, 8).toUpperCase())}</bdi></p>
          ${booking ? `<p>${t('aboutAppointment')} · <time datetime="${escape(booking.starts)}">${date(booking.starts)}</time></p>` : ''}
          <time datetime="${escape(row.starts ?? row.created)}">${date(row.starts ?? row.created)}</time></div>
        <div class="inbox-actions">
          <button type="button" class="button text" data-inbox-action="open" data-event="${escape(row.id)}"
            data-kind="${escape(row.kind)}" data-referral="${escape(row.referral)}" data-read="${row.hasRead}"
            ${booking ? `data-appointment="${escape(booking.appointment)}" data-message="${escape(booking.message)}"` : ''}>
            ${t(destination)}</button>
          ${!compact && !row.hasRead ? `<button type="button" class="button secondary" data-inbox-action="read"
            data-event="${escape(row.id)}">${t('markRead')}</button>` : ''}
        </div></li>`
    }).join('')}</ul>`
  }

  function summary(data) {
    return `<section class="card inbox-panel">
      <div class="card-head"><div><h2>${t('latestUpdates')}</h2>
        <p class="muted">${data ? unreadText(data.unread) : t('updatesUnavailable')}</p></div>
        <a href="#inbox" class="button secondary">${t('openInbox')}</a></div>
      ${data ? rows(data.rows.slice(0, 3), true) : ''}
    </section>`
  }

  async function view() {
    const data = await request('/api/inbox?' + new URLSearchParams({ page, filter }))
    const bookingFilter = filter === 'appointment'
    return `<p class="page-intro">${t('inboxIntro')}</p>
      <section class="card inbox-panel"><div class="card-head inbox-header">
        <div><h2>${t('latestUpdates')}</h2><p class="muted">${unreadText(data.unread)}</p></div>
        ${bookingFilter ? `<button type="button" class="button secondary" data-inbox-action="read-appointment-replies"
          data-through="${escape(data.appointmentRepliesThrough ?? '')}" ${data.unreadAppointmentReplies ? '' : 'disabled'}>${t('markAppointmentRepliesRead')}</button>`
          : `<button type="button" class="button secondary" data-inbox-action="read-all" ${data.unread ? '' : 'disabled'}>${t('markAllRead')}</button>`}
      </div>
      <div class="inbox-toolbar">
        <div class="inbox-filters" role="group" aria-label="${t('inboxFilter')}">
          ${filters.map(([key, label]) => `<button type="button" class="button secondary" aria-pressed="${filter === key}"
            data-inbox-action="filter" data-value="${key}"${key === 'appointment' && data.unreadAppointmentReplies
              ? ` aria-label="${t(label)} · ${number(data.unreadAppointmentReplies)} ${t('unreadLabel')}"` : ''}>
            ${t(label)}${key === 'appointment' && data.unreadAppointmentReplies
              ? ` <span class="badge submitted" data-unread-appointment-count>${number(data.unreadAppointmentReplies)}</span>` : ''}</button>`).join('')}
        </div>
        <button type="button" aria-pressed="${data.appointmentReminders}" class="button secondary"
          data-inbox-action="settings" data-value="${!data.appointmentReminders}">${t('appointmentReminders')}</button>
      </div>
      ${rows(data.rows)}
      ${page > 1 || data.hasNext ? `<div class="pager">
        <button type="button" class="button secondary" data-inbox-action="page" data-value="-1" ${page === 1 ? 'disabled' : ''}>${t('previous')}</button>
        <span>${t('page')} ${number(page)}</span>
        <button type="button" class="button secondary" data-inbox-action="page" data-value="1" ${data.hasNext ? '' : 'disabled'}>${t('next')}</button>
      </div>` : ''}
      </section>`
  }

  async function handle(control) {
    const { inboxAction, value, event, kind, referral, read, appointment, message, through } = control.dataset
    control.disabled = true
    try {
      if (inboxAction === 'open') {
        if (read !== '1') {
          await request('/api/inbox', { action: 'read', id: event }).catch(error => {
            if (error.message !== 'not_found') throw error
          })
        }
        if (appointmentEvents.has(kind)) return go('appointments')
        await render()
        return kind === 'referral_message_sent' ? openMessages(referral, 1, appointment, message) : openReferral(referral)
      }
      if (inboxAction === 'read') await request('/api/inbox', { action: 'read', id: event })
      if (inboxAction === 'read-all') {
        await request('/api/inbox', { action: 'read_all' })
        page = 1
      }
      if (inboxAction === 'read-appointment-replies') {
        await request('/api/inbox', { action: 'read_appointment_replies', through: Number(through) })
        page = 1
      }
      if (inboxAction === 'filter') { filter = value; page = 1 }
      if (inboxAction === 'page') page += Number(value)
      if (inboxAction === 'settings') {
        await request('/api/inbox', { action: 'preferences', appointmentReminders: value === 'true' })
        page = 1
      }
      await render()
      const focus = ['filter', 'read-appointment-replies'].includes(inboxAction)
        ? '[data-inbox-action=filter][aria-pressed=true]' : '#main'
      document.querySelector(focus)?.focus()
    } finally {
      control.disabled = false
    }
  }

  return { view, summary, handle, reset: () => { page = 1; filter = 'all' } }
}
