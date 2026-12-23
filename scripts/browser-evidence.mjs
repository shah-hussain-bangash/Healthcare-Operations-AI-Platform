import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

const [origin, output, mode = 'journey'] = process.argv.slice(2)
if (!origin || !output || !['baseline', 'journey', 'screens', 'walkthrough', 'guided'].includes(mode) ||
    !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) {
  throw new Error('Usage: node scripts/browser-evidence.mjs http://localhost:3020 OUTPUT [baseline|screens|journey|walkthrough|guided]')
}
await mkdir(output, { recursive: true })
const debugPort = Number(process.env.CAREOPS_CDP_PORT ?? 9331)
const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
const target = targets.find(item => item.type === 'page')
const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})
let id = 0
const replies = new Map()
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  replies.get(message.id)?.(message)
})

async function command(method, params = {}) {
  const request = ++id
  const pending = new Promise(resolve => replies.set(request, resolve))
  socket.send(JSON.stringify({ id: request, method, params }))
  const result = await pending
  replies.delete(request)
  assert.ifError(result.error)
  return result.result
}

const quote = JSON.stringify
const query = selector => `document.querySelector(${quote(selector)})`
async function page(expression) {
  const data = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  assert.ok(!data.exceptionDetails, JSON.stringify(data.exceptionDetails))
  return data.result.value
}

async function wait(expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await page(expression)) return
    await delay(50)
  }
  assert.fail('Timed out waiting for ' + expression)
}

const visible = selector => wait(`${query(selector)}?.checkVisibility()`)
const click = selector => page(`(() => { const el = ${query(selector)}; el.focus(); el.click() })()`)
const fill = (selector, value) => page(`${query(selector)}.value = ${quote(value)}`)
const close = () => click('#dialog header button, #dialog .dialog-head button')
const submit = selector => click(`${selector} button[type="submit"]`)
const openDialog = async (button, content) => {
  await click(button)
  await visible('#dialog[open] ' + content)
}

async function verifyDownload(selector, filename, expected) {
  const directory = await mkdtemp(join(tmpdir(), 'careops-browser-download-'))
  await command('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: directory })
  try {
    await click(selector)
    let downloaded
    for (let attempt = 0; attempt < 50 && downloaded === undefined; attempt++) {
      try { downloaded = await readFile(join(directory, filename), 'utf8') }
      catch (error) {
        if (error.code !== 'ENOENT') throw error
        await delay(50)
      }
    }
    assert.equal(downloaded, expected)
  } finally {
    await command('Page.setDownloadBehavior', { behavior: 'default' })
    await rm(directory, { recursive: true, force: true })
  }
}

async function key(name, code) {
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code })
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code })
}

async function go(hash, ready = '#view[aria-busy=false]') {
  await page(`location.hash = ${quote(hash)}`)
  await wait(`location.hash === ${quote('#' + hash)} && ${query(ready)} !== null`)
}

async function start(lang, width, height) {
  await command('Network.clearBrowserCookies')
  await command('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage' })
  await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await command('Page.navigate', { url: origin + '/signin' })
  await visible('[data-demo-continue]')
  if (lang === 'ar') await click('[data-language]')
  assert.equal(await page('document.documentElement.dir'), lang === 'ar' ? 'rtl' : 'ltr')
}

async function signIn(role) {
  await visible('[data-demo-continue]')
  await click(`[name=audience][value=${role === 'patient' ? 'patient' : 'staff'}]`)
  if (role !== 'patient') await fill('select[name=role]', role)
  await click('[data-demo-continue]')
  await visible('#view[aria-busy=false]')
}

async function signOut() {
  // The control is in the shell, so close any modal first.
  if (await page("document.querySelector('#dialog')?.open")) await close()
  await click('#sign-out')
  await visible('[data-demo-continue]')
}

async function checkpoint(name, screenshot = false, scrollTarget = null) {
  const measures = await page(`({
    route: location.pathname + location.hash.split('?')[0],
    direction: document.dir,
    width: document.documentElement.clientWidth,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    height: document.documentElement.scrollHeight,
    focus: document.activeElement.tagName + '#' + document.activeElement.id,
    visibleNavigation: Array.from(document.querySelectorAll('.nav-item, .nav-section > summary')).filter(el => el.checkVisibility()).length,
    scrollingTables: Array.from(document.querySelectorAll('.table-scroll')).filter(el => el.scrollWidth > el.clientWidth).length
  })`)
  console.log(JSON.stringify({ name, ...measures }))
  if (mode !== 'baseline') assert.equal(measures.overflow, 0, name)
  if (screenshot) {
    await wait("!document.querySelector('#notice.visible')")
    await page(scrollTarget ? `${query(scrollTarget)}.scrollIntoView({ block: 'center' })` : 'window.scrollTo(0, 0)')
    const image = await command('Page.captureScreenshot', { format: 'jpeg', quality: 84 })
    await writeFile(`${output}/${name}.jpg`, Buffer.from(image.data, 'base64'))
  }
}

async function screens(lang, width, height) {
  const label = `${lang}-${width}`
  const desktop = width > 600
  await start(lang, width, height)
  await checkpoint(label + '-signin', lang === 'en' && desktop)
  await signIn('reviewer')
  if (mode !== 'baseline') {
    await visible('.overview-header h1')
    await visible('.operations-card a[href="#waitlist"]')
    if (desktop) await wait("document.querySelector('.overview-team-image')?.naturalWidth > 0")
    else assert.equal(await page("document.querySelector('.overview-team-image').checkVisibility()"), false)
  }
  await checkpoint(label + '-staff', lang === 'en' && desktop)
  if (mode !== 'baseline') {
    await click('.overview-actions a[href="#appointments"]')
    await wait("location.hash === '#appointments' && document.querySelector('#view[aria-busy=false]')")
    await go('overview', '.operations-center')
    await click('.overview-actions a[href^="#queue"]')
    await wait("location.hash.includes('status=submitted') && document.querySelector('#queue-filters')")
    await go('overview', '.aging-buckets')
    await checkpoint(label + '-aging', lang === 'en' && desktop, '.aging-panel')
    await fill('#aging-filters [name=receivedFrom]', '2000-01-01')
    await fill('#aging-filters [name=receivedThrough]', '2000-01-01')
    await submit('#aging-filters')
    await wait("location.hash.includes('receivedThrough=2000-01-01') && document.querySelector('.aging-panel .empty')")
    assert.ok(await page(`Array.from(document.querySelectorAll('[data-timing-samples]')).every(
      sample => sample.textContent === new Intl.NumberFormat(document.documentElement.lang).format(0))`))
    await click('#aging-filters a[href="#overview"]')
    await wait("location.hash === '#overview' && document.querySelector('.aging-buckets a')")
    const receivingDates = await page("document.querySelector('.aging-buckets a').hash")
    await click('.aging-buckets a')
    await wait(`location.hash === ${quote(receivingDates)} && document.querySelector('.queue-results .referral-records')`)
    assert.equal(await page("document.querySelector('#queue-filters select[name=sort]').value"), 'receivedOldest')
    assert.ok(await page("Boolean(document.querySelector('#queue-filters [name=receivedThrough]').value)"))
  }
  // Upstream queue filters live in a form that may be collapsed on the redesigned screen.
  await go('queue', '#queue-filters')
  await checkpoint(label + '-queue', lang === 'ar' && !desktop)
  await click(desktop || mode === 'baseline' ? '.queue-results tbody a' : '.queue-results .referral-list a')
  await visible('.referral-summary')
  await checkpoint(label + '-detail', lang === 'ar' && !desktop)
  await openDialog('[data-referral-messages]', '#message-form')
  await checkpoint(label + '-messages')
  await close()
  await openDialog('[data-referral-exchange]', '[data-open]')
  await checkpoint(label + '-exchange')
  await close()
  await go('appointments')
  await checkpoint(label + '-appointments')
  await signOut()
  await signIn('patient')
  await checkpoint(label + '-patient', lang === 'ar' && !desktop)
  await go('directory', '[data-new][data-service]')
  await openDialog('[data-new][data-service]', '#new-referral')
  await checkpoint(label + '-submission', lang === 'ar' && !desktop)
}

async function journey(lang, width, height) {
  const label = `${lang}-${width}`
  const small = width <= 600
  const text = lang === 'ar' ? 'متابعة تجريبية' : 'Synthetic follow-up'
  const request = lang === 'ar' ? 'أكد الوقت المناسب' : 'Confirm preferred time'
  const reply = lang === 'ar' ? 'أفضل الصباح' : 'Morning is preferred'
  const message = lang === 'ar' ? 'تم تأكيد الموعد التجريبي' : 'The synthetic appointment is confirmed'
  const scene = async (name, target = null) => {
    if (mode === 'walkthrough') await checkpoint('walkthrough-' + name, true, target)
  }
  await start(lang, width, height)
  await key('Tab', 9)
  assert.notEqual(await page('document.activeElement.tagName'), 'BODY')
  if (mode === 'walkthrough') {
    await signIn('reviewer')
    await scene('01-overview')
    await signOut()
  }
  await signIn('patient')
  await go('directory', '[data-new][data-service=cardiology]')
  const trigger = '[data-new][data-service=cardiology]'
  const directorySearch = '#service-filters input[type=search]'
  for (const term of ['cardiology', 'القَلْب']) {
    await fill(directorySearch, term)
    await page(`${query(directorySearch)}.dispatchEvent(new Event('input', { bubbles: true }))`)
    assert.equal(await page("document.querySelectorAll('.service-profile:not([hidden])').length"), 1)
    await visible(trigger)
    assert.equal(await page(`${query('[aria-labelledby=service-neurology]')}.checkVisibility()`), false)
  }
  await fill(directorySearch, '')
  await page(`${query(directorySearch)}.dispatchEvent(new Event('input', { bubbles: true }))`)
  await openDialog(trigger, '#new-referral')
  assert.equal(await page('document.activeElement.id'), 'dialog-title')
  await key('Escape', 27)
  assert.equal(await page("document.querySelector('#dialog').open"), false)
  assert.equal(await page(`document.activeElement === ${query(trigger)}`), true)
  // Hold the first directory response, then open another service before releasing it.
  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = async (url, options) => {
      if (url !== '/api/directory') return fetchNormally(url, options)
      window.fetch = fetchNormally
      const response = await fetchNormally(url, options)
      await new Promise(resolve => { window.releaseDirectory = resolve })
      return response
    }
  })()`)
  await click(trigger)
  await wait("typeof window.releaseDirectory === 'function'")
  await key('Escape', 27)
  await openDialog('[data-new][data-service=neurology]', '#new-referral')
  await page('window.releaseDirectory()')
  await delay(100)
  assert.equal(await page("document.querySelector('#new-referral select').value"), 'neurology')
  await close()
  await openDialog(trigger, '#new-referral')
  await fill('#new-referral textarea', text)
  await scene('02-intake')
  // One recoverable write failure in this dedicated browser. No server or clinical data is modified.
  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = (url, options) => {
      if (url === '/api/referrals' && options?.method === 'POST') {
        window.fetch = fetchNormally
        return Promise.resolve(new Response('{"error":"server_error"}', { status: 503 }))
      }
      return fetchNormally(url, options)
    }
  })()`)
  await submit('#new-referral')
  await visible('#dialog .form-error')
  assert.equal(await page(`${query('#new-referral textarea')}.value`), text)
  await submit('#new-referral')
  await wait("location.hash === '#queue' && document.querySelector('#view[aria-busy=false]') && !document.querySelector('#dialog').open")
  const referral = await page("fetch('/api/referrals?service=cardiology').then(response => response.json()).then(data => data.rows[0].id)")
  const patientDetail = small ? `.referral-list [data-open="${referral}"]` : `table [data-open="${referral}"]`
  await signOut()

  await signIn('coordinator')
  const staffDetail = 'queue?referral=' + referral
  await go(staffDetail, '.referral-summary')
  await click('details:has([data-transition=request_information]) > summary')
  await fill('[data-transition=request_information] textarea', request)
  await submit('[data-transition=request_information]')
  await wait("!location.hash.includes('referral=') && document.querySelector('#view[aria-busy=false]')")
  await signOut()

  await signIn('patient')
  await go('queue', patientDetail)
  await openDialog(patientDetail, '[data-transition=resubmit]')
  assert.ok((await page("document.querySelector('#dialog').textContent")).includes(request))
  await fill('[data-transition=resubmit] textarea', reply)
  await submit('[data-transition=resubmit]')
  await visible('#dialog[open] [data-referral-reply-confirmation]')
  await close()
  await wait("!document.querySelector('#dialog').open && document.querySelector('#view[aria-busy=false]')")
  await signOut()

  await signIn('reviewer')
  await go(staffDetail, '[data-transition=approve]')
  for (const value of [text, request, reply]) {
    assert.ok(await page(`document.querySelector('.referral-summary').parentElement.innerText.includes(${quote(value)})`))
  }
  await click('[data-transition=approve] input')
  await scene('03-review', '[data-transition=approve]')
  await submit('[data-transition=approve]')
  await wait("!location.hash.includes('referral=') && document.querySelector('#view[aria-busy=false]')")
  await signOut()

  await signIn('patient')
  await go('queue', patientDetail)
  await openDialog(patientDetail, '[data-schedule-action=book]')
  await openDialog('#dialog [data-schedule-action=book]', '.schedule-form select[name=slot]')
  const slot = await page("document.querySelector('#dialog select[name=slot]').options[1].value")
  await fill('#dialog select[name=slot]', slot)
  await submit('#dialog .schedule-form')
  await visible('#selected-appointment-title')
  const bookedId = await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')")
  assert.ok(bookedId)
  assert.equal(await page('document.activeElement.id'), 'selected-appointment-title')
  assert.ok((await page("document.querySelector('#view').textContent")).includes('Asia/Dubai'))
  await checkpoint(label + '-journey-booked', lang === 'ar' && small)
  await scene('04-booking')
  const bookingLayout = small ? '.schedule-list' : '.table-scroll'
  const anyBookingMessage = `${bookingLayout} [data-referral-messages="${referral}"][data-appointment]`
  const appointmentQuestion = lang === 'ar' ? 'أين أسجل الوصول للموعد؟' : 'Where should I check in for my appointment?'
  await openDialog(anyBookingMessage, '#message-form [data-message-appointment]')
  const appointmentId = await page("document.querySelector('#message-form [data-message-appointment]').dataset.messageAppointment")
  assert.equal(appointmentId, bookedId)
  const bookingMessage = `${anyBookingMessage}[data-appointment="${appointmentId}"]`
  const awaitingFirst = `${bookingLayout} [data-appointment-awaiting-reply="${appointmentId}"]`
  assert.equal(await page(`document.querySelector(${quote(awaitingFirst)}).hidden`), true)
  await fill('#message-form textarea', appointmentQuestion)
  await submit('#message-form')
  const appointmentContext = `.message-list [data-message-appointment="${appointmentId}"]`
  await visible(appointmentContext)
  await checkpoint(label + '-appointment-message')
  await close()
  await visible(awaitingFirst)
  const calendarLink = `${bookingLayout} [data-appointment-calendar="${appointmentId}"]`
  await visible(calendarLink)
  if (lang === 'en' && !small) {
    const calendar = await page(`fetch(${query(calendarLink)}.href).then(response => response.text())`)
    assert.ok(calendar.startsWith('BEGIN:VCALENDAR\r\n'))
    await verifyDownload(calendarLink, 'careops-appointment.ics', calendar)
    const reminder = `[data-inbox-action=open][data-kind=appointment_reminder][data-appointment="${appointmentId}"]`
    const schedulingLink = '[data-inbox-scheduling-link]'
    await go('overview', schedulingLink)
    await visible('.next-appointment [data-next-reminder-available]')
    assert.equal(await page("document.querySelector('[data-next-reminder-available]').getAttribute('href')"), '#inbox?filter=schedule')
    assert.equal(await page(`${query(schedulingLink)}.getAttribute('href')`), '#inbox?filter=schedule-unread')
    assert.equal(await page(`${query(schedulingLink)}.querySelector('.badge').textContent`), '2')
    await click(schedulingLink)
    await visible('#view[aria-busy=false] ' + reminder)
    await click(reminder)
    await visible('#selected-appointment-title')
    const details = 'appointments?' + new URLSearchParams({ appointment: appointmentId, returnTo: '#inbox?filter=schedule-unread' })
    assert.equal(await page('location.hash'), '#' + details)
    assert.equal(await page('document.activeElement.id'), 'selected-appointment-title')
    assert.equal(await page(`document.querySelectorAll(${quote(bookingLayout + ' [data-referral-messages]')}).length`), 1)
    await visible(calendarLink)
    await click('[data-return-inbox]')
    await visible('#view[aria-busy=false] [data-inbox-unread-toggle][aria-pressed=true]')
    assert.equal(await page('location.hash'), '#inbox?filter=schedule-unread')
    assert.equal(await page(`Boolean(${query(reminder)})`), false)
    await go('inbox', reminder)
    assert.equal(await page(`${query(reminder)}.dataset.read`), '1')
    await click('[data-inbox-action=filter][data-value=schedule]')
    await visible('#view[aria-busy=false] [data-value=schedule][aria-pressed=true]')
    assert.deepEqual(await page("Array.from(document.querySelectorAll('.inbox-list [data-kind]'), item => item.dataset.kind)"),
      ['appointment_reminder', 'appointment_booked'])
    const confirmation = `[data-inbox-action=open][data-kind=appointment_booked][data-appointment="${appointmentId}"]`
    await visible(confirmation)
    const unreadToggle = '[data-inbox-unread-toggle]'
    await click(unreadToggle)
    await wait(`location.hash === '#inbox?filter=schedule-unread' && document.activeElement.matches(${quote(unreadToggle)})`)
    assert.equal(await page(`Boolean(${query(reminder)})`), false)
    const readScheduling = '[data-inbox-action=read-scheduling-updates]'
    await visible(readScheduling + ':enabled')
    await click(readScheduling)
    await wait(`!${query(confirmation)} && document.activeElement.dataset.value === 'schedule'`)
    await visible('#view[aria-busy=false] ' + readScheduling + ':disabled')
    await visible('.inbox-panel p.empty')
    await go('overview', schedulingLink)
    assert.equal(await page(`${query(schedulingLink)}.getAttribute('href')`), '#inbox?filter=schedule')
    assert.equal(await page(`Boolean(${query(schedulingLink)}.querySelector('.badge'))`), false)
    await click(schedulingLink)
    await visible(confirmation)
    assert.equal(await page(`${query(confirmation)}.dataset.read`), '1')
    await click(confirmation)
    await visible('#selected-appointment-title')
    assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')"), appointmentId)
    await click('[data-return-inbox]')
    await visible('#view[aria-busy=false] [data-value=schedule][aria-pressed=true]')
    assert.equal(await page('location.hash'), '#inbox?filter=schedule')
    await click(confirmation)
    await visible('#selected-appointment-title')
    await click('.schedule-card .card-head a[href="#appointments"]')
    await visible('[data-appointment-period=all][aria-current=page]')
  }
  await openDialog(`${bookingLayout} [data-schedule-action=reschedule][data-previous="${appointmentId}"]`,
    '.schedule-form select[name=slot]')
  const newSlot = await page("document.querySelector('#dialog select[name=slot]').options[1].value")
  await fill('#dialog select[name=slot]', newSlot)
  await submit('#dialog .schedule-form')
  const newBookingMessage = `${anyBookingMessage}:not([data-appointment="${appointmentId}"])`
  await visible(newBookingMessage)
  await visible('#selected-appointment-title')
  assert.equal(await page(`Boolean(${query(bookingMessage)})`), false)
  const revisedId = await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')")
  await click('[data-related-appointment=previous]')
  await visible(bookingMessage)
  assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')"), appointmentId)
  await click('[data-related-appointment=replacement]')
  await visible(newBookingMessage)
  assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')"), revisedId)
  await openDialog(newBookingMessage, '#message-form [data-message-appointment]')
  const newAppointment = await page("document.querySelector('#message-form [data-message-appointment]').dataset.messageAppointment")
  assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')"), newAppointment)
  const newBookingQuestion = lang === 'ar' ? 'هل تغيّر المدخل؟' : 'Did the entrance change for the new booking?'
  await fill('#message-form textarea', newBookingQuestion)
  await submit('#message-form')
  await visible(`.message-list [data-message-appointment="${newAppointment}"]`)
  await close()
  const awaitingNew = `${bookingLayout} [data-appointment-awaiting-reply="${newAppointment}"]`
  await visible(awaitingNew)
  await visible(`${bookingLayout} [data-appointment-calendar="${newAppointment}"]`)
  assert.equal(await page(`Boolean(${query(calendarLink)})`), false)
  await click('.schedule-card .card-head a[href="#appointments"]')
  const waitingAppointments = 'a[href="#appointments?reply=waiting"]'
  await visible(waitingAppointments)
  await click(waitingAppointments)
  await visible(waitingAppointments + '[aria-current="page"]')
  await visible(awaitingFirst)
  await visible(awaitingNew)
  const upcomingPeriod = '[data-appointment-period=upcoming]'
  const historyPeriod = '[data-appointment-period=history]'
  const allPeriods = '[data-appointment-period=all]'
  await click(upcomingPeriod)
  await visible(upcomingPeriod + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#appointments?reply=waiting&period=upcoming')
  await visible(awaitingNew)
  assert.equal(await page(`Boolean(${query(awaitingFirst)})`), false)
  await click(historyPeriod)
  await visible(historyPeriod + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#appointments?reply=waiting&period=history')
  await visible(awaitingFirst)
  assert.equal(await page(`Boolean(${query(awaitingNew)})`), false)
  await click(`${bookingLayout} [data-appointment-details="${appointmentId}"]`)
  await visible(bookingMessage)
  await click('[data-related-appointment=replacement]')
  await visible(newBookingMessage)
  await click('[data-return-appointments]')
  await visible(historyPeriod + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#appointments?reply=waiting&period=history')
  await visible(awaitingFirst)
  assert.equal(await page(`Boolean(${query(awaitingNew)})`), false)
  await click(allPeriods)
  await visible(allPeriods + '[aria-current=page]')
  await visible(awaitingFirst)
  await visible(awaitingNew)
  assert.ok(await page(`Array.from(document.querySelectorAll(${quote(bookingLayout + ' [data-referral-messages][data-appointment]')})).every(button => {
    const status = button.parentElement.querySelector('[data-appointment-awaiting-reply]')
    return status && !status.hidden
  })`))
  if (lang === 'en' && !small) {
    const nextBooking = `.next-appointment [data-appointment-awaiting-reply="${newAppointment}"]`
    await go('overview', nextBooking)
    await visible(nextBooking)
    await visible(`.next-appointment [data-appointment-calendar="${newAppointment}"]`)
    await click('.next-appointment [data-dashboard-appointment]')
    await visible('#selected-appointment-title')
    assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')"), newAppointment)
    await visible(`${bookingLayout} [data-appointment-calendar="${newAppointment}"]`)
    assert.equal(await page(`Boolean(${query(bookingMessage)})`), false)
    await click('[data-return-dashboard]')
    await wait("document.activeElement.id === 'next-appointment-title'")
    await visible(nextBooking)
  }
  await signOut()

  await signIn('reviewer')
  const serviceSummary = '[aria-labelledby="appointment-service-title"]'
  const appointmentServiceLayout = small ? '.activity-list' : '.table-scroll'
  const staffAppointmentQueue = `${serviceSummary} ${appointmentServiceLayout} a[href="#queue?service=cardiology&attention=appointment&sort=oldest"]`
  const appointmentLayout = small ? '.referral-list' : '.referrals-table'
  const appointmentReply = `${appointmentLayout} [data-referral-messages="${referral}"]`
  const overdueAppointmentQueue = '.operations-center a[href="#queue?attention=appointment-overdue&sort=oldest"]'
  await go('overview', overdueAppointmentQueue)
  if (lang === 'en' && !small) {
    await wait("document.querySelector('.overview-team-image')?.naturalWidth > 0")
    await checkpoint('en-staff-dashboard-current', true)
  }
  const dueSoonQueue = '.operations-center a[href="#queue?attention=appointment-due-soon&sort=oldest"]'
  const dueSoonCount = await page(`${query(dueSoonQueue + ' .task-count')}.textContent`)
  await click(dueSoonQueue)
  await wait("location.hash === '#queue?attention=appointment-due-soon&sort=oldest' && document.querySelector('#view[aria-busy=false] #queue-filters')")
  const dueSoonQueueIntro = await page("document.querySelector('.queue-results .page-intro').textContent")
  assert.equal(await page("document.querySelector('#queue-filters [name=attention]').value"), 'appointment-due-soon')
  assert.equal(await page(`new Intl.NumberFormat(document.documentElement.lang).format(
    document.querySelectorAll(${quote(appointmentLayout + ' [data-appointment-question]')}).length
  )`), dueSoonCount)
  const dueSoonBookings = await page(`Array.from(
    document.querySelectorAll(${quote(appointmentLayout + ' [data-due-soon-bookings]')}), item => Number(item.dataset.dueSoonBookings)
  ).reduce((sum, count) => sum + count, 0)`)
  const summaryLink = '[data-appointment-backlog-link]'
  await click(summaryLink)
  await visible('[data-appointment-status=due-soon][aria-current=page]')
  assert.equal(await page('location.hash'), '#overview?section=appointment-backlog&appointmentStatus=due-soon')
  const dueSoonCsvLink = '[data-appointment-questions-csv][download="careops-appointment-questions-due-soon.csv"]'
  const [dueSoonHeader, dueSoonTotal] = await page(`decodeURIComponent(${query(dueSoonCsvLink)}.href.split(',')[1]).split('\\r\\n')`)
  assert.equal(dueSoonHeader, 'as_of_utc,reply_target_hours,scope,service,referrals_due_soon,bookings_due_soon,earliest_reply_due_utc,due_soon_window_hours')
  const [countDueSoon, bookingCountDueSoon, deadlineDueSoon, dueSoonWindowHours] = dueSoonTotal.split(',').slice(4)
  assert.ok(Number(dueSoonWindowHours) > 0)
  const formattedDueSoonWindow = await page(`new Intl.NumberFormat(document.documentElement.lang,
    { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(${Number(dueSoonWindowHours)})`)
  assert.ok(dueSoonQueueIntro.includes(formattedDueSoonWindow))
  assert.ok((await page("document.querySelector('#appointment-service-counts').textContent")).includes(formattedDueSoonWindow))
  assert.equal(await page(`new Intl.NumberFormat(document.documentElement.lang).format(${Number(countDueSoon)})`), dueSoonCount)
  assert.equal(Number(bookingCountDueSoon), dueSoonBookings)
  if (Number(countDueSoon) === 1 && Number(dueSoonTotal.split(',')[1]) <= Number(dueSoonWindowHours)) {
    assert.equal(dueSoonBookings, 2)
  }
  if (Number(countDueSoon)) {
    const firstDeadline = `${serviceSummary} ${appointmentServiceLayout} [data-backlog-reply-due]`
    assert.equal(await page(`${query(firstDeadline)}.dateTime`), deadlineDueSoon)
    assert.ok(await page(`${query(firstDeadline)}.closest('a').hash.includes('attention=appointment-due-soon')`))
  }
  await go('overview', overdueAppointmentQueue)
  await click(overdueAppointmentQueue)
  await wait("location.hash.includes('attention=appointment-overdue') && document.querySelector('#view[aria-busy=false] .queue-results .empty')")
  assert.equal(await page("document.querySelector('#queue-filters [name=attention]').value"), 'appointment-overdue')
  const summaryFocused = "document.activeElement.id === 'appointment-service-title'"
  await click(summaryLink)
  await wait(`location.hash === '#overview?section=appointment-backlog&appointmentStatus=overdue' && ${summaryFocused}`)
  await visible('[data-appointment-status=overdue][aria-current=page]')
  await go('overview', staffAppointmentQueue)
  const exportAppointmentCsv = '[data-appointment-questions-csv]'
  const refreshSnapshot = '[data-refresh-appointment-snapshot]'
  const snapshotTime = '[data-appointment-snapshot]'
  await visible(exportAppointmentCsv)
  const previousSnapshot = await page(`${query(snapshotTime)}.dateTime`)
  await page("document.querySelector('.staff-metrics').dataset.refreshProbe = 'preserved'")
  await click(refreshSnapshot)
  await wait(`Date.parse(${query(snapshotTime)}?.dateTime) > Date.parse(${quote(previousSnapshot)})`)
  assert.equal(await page("document.querySelector('.staff-metrics').dataset.refreshProbe"), 'preserved')
  assert.ok(await page(`document.activeElement.matches(${quote(refreshSnapshot)})`))
  await go('overview?replyDays=7', staffAppointmentQueue)
  const assignedScope = '[data-appointment-scope=mine]'
  const facilityScope = '[data-appointment-scope=facility]'
  await click(assignedScope)
  await visible(assignedScope + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#overview?replyDays=7&appointmentScope=mine')
  const longerReport = 'a[href="#overview?replyDays=90&appointmentScope=mine"]'
  await visible(longerReport)
  await click(longerReport)
  await wait("location.hash === '#overview?replyDays=90&appointmentScope=mine' && document.querySelector('#view[aria-busy=false]')")
  await visible(assignedScope + '[aria-current=page]')
  await visible(serviceSummary + ' .empty')
  assert.equal(await page(`${query(exportAppointmentCsv)}.download`), 'careops-appointment-questions-assigned-to-me.csv')
  const assignedCsv = await page(`decodeURIComponent(${query(exportAppointmentCsv)}.href.split(',')[1])`)
  assert.ok(assignedCsv.includes(',assigned_to_me,,0,0,0,0'))
  assert.equal(await page(`Boolean(${query(staffAppointmentQueue)})`), false)
  await click(refreshSnapshot)
  await wait(`${query(refreshSnapshot)}?.getAttribute('aria-disabled') === null`)
  await visible(assignedScope + '[aria-current=page]')
  const unassignedScope = '[data-appointment-scope=unassigned]'
  await click(unassignedScope)
  await visible(unassignedScope + '[aria-current=page]')
  const unassignedQueue = `${serviceSummary} ${appointmentServiceLayout} a[href="#queue?service=cardiology&ownership=unassigned&attention=appointment&sort=oldest"]`
  const allUnassignedQueue = `${serviceSummary} ${appointmentServiceLayout} a[href="#queue?ownership=unassigned&attention=appointment&sort=oldest"]`
  await visible(unassignedQueue)
  await visible(allUnassignedQueue)
  assert.equal(await page(`${query(allUnassignedQueue)}.textContent`),
    await page("new Intl.NumberFormat(document.documentElement.lang).format(1)"))
  assert.equal(await page(`${query(exportAppointmentCsv)}.download`), 'careops-appointment-questions-unassigned.csv')
  const unassignedCsv = await page(`decodeURIComponent(${query(exportAppointmentCsv)}.href.split(',')[1])`)
  assert.ok(unassignedCsv.includes(',unassigned,,1,0,2,0'))
  assert.ok(unassignedCsv.includes(',unassigned_service,cardiology,1,0,2,0'))
  if (lang === 'en' && !small) await checkpoint('en-staff-appointment-backlog', true, serviceSummary)
  await click(allUnassignedQueue)
  await visible(`${appointmentLayout} [data-claim-referral="${referral}"]`)
  assert.equal(await page("document.querySelector('#queue-filters [name=ownership]').value"), 'unassigned')
  assert.equal(await page("document.querySelector('#queue-filters [name=service]').value"), '')
  assert.equal(await page(`${query(summaryLink)}.getAttribute('href')`), '#overview?section=appointment-backlog&appointmentScope=unassigned')
  await page('history.back()')
  await visible(unassignedScope + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#overview?replyDays=90&appointmentScope=unassigned')
  await visible(unassignedQueue)
  const overdueOnlyToggle = '[data-appointment-status=overdue]'
  const allWaitingToggle = '[data-appointment-status=all]'
  await click(overdueOnlyToggle)
  await visible(overdueOnlyToggle + '[aria-current=page]')
  await visible(serviceSummary + ' .empty')
  assert.equal(await page('location.hash'), '#overview?replyDays=90&appointmentScope=unassigned&appointmentStatus=overdue')
  assert.equal(await page(`${query(exportAppointmentCsv)}.download`), 'careops-appointment-questions-unassigned-overdue.csv')
  const overdueCsv = await page(`decodeURIComponent(${query(exportAppointmentCsv)}.href.split(',')[1])`)
  const [overdueHeader, overdueTotal] = overdueCsv.trimEnd().split('\r\n')
  assert.equal(overdueHeader, 'as_of_utc,reply_target_hours,scope,service,overdue_referrals,overdue_bookings,earliest_reply_due_utc')
  assert.ok(overdueTotal.endsWith(',unassigned,,0,0,'))
  await click(refreshSnapshot)
  await wait(`${query(refreshSnapshot)}?.getAttribute('aria-disabled') === null`)
  await visible(overdueOnlyToggle + '[aria-current=page]')
  await click(allWaitingToggle)
  await visible(allWaitingToggle + '[aria-current=page]')
  await visible(unassignedQueue)
  await click(facilityScope)
  await visible(facilityScope + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#overview?replyDays=90')
  await visible(staffAppointmentQueue)

  const appointmentCsv = await page(`(() => {
    const link = ${query(exportAppointmentCsv)}
    return { filename: link.download, csv: decodeURIComponent(link.href.split(',')[1]) }
  })()`)
  assert.equal(appointmentCsv.filename, 'careops-appointment-questions.csv')
  const [columns, facilityRow, serviceRow] = appointmentCsv.csv.trimEnd().split('\r\n')
  assert.equal(columns, 'as_of_utc,reply_target_hours,scope,service,referrals_awaiting_reply,overdue_referrals,bookings_awaiting_reply,overdue_bookings,earliest_reply_due_utc')
  const [snapshot, hours] = facilityRow.split(',')
  assert.ok(Number.isFinite(Date.parse(snapshot)))
  assert.equal(snapshot, await page(`${query(snapshotTime)}.dateTime`))

  assert.ok(Number.isInteger(Number(hours)) && Number(hours) > 0)
  await visible('#appointment-service-counts')
  await visible('#appointment-service-target')
  const localizedHours = await page(`new Intl.NumberFormat(document.documentElement.lang).format(${Number(hours)})`)
  const targetText = await page("document.querySelector('#appointment-service-target').textContent")
  assert.ok(targetText.includes(localizedHours))
  assert.ok(targetText.includes(lang === 'ar' ? 'أول رسالة' : 'first unanswered message'))
  const backlogDeadline = `${serviceSummary} ${appointmentServiceLayout} [data-backlog-reply-due]`
  await visible(backlogDeadline)
  const earliestDue = await page(`${query(backlogDeadline)}.dateTime`)
  assert.ok(Date.parse(earliestDue) > Date.parse(snapshot))
  assert.equal(facilityRow, `${snapshot},${hours},facility,,1,0,2,0,${earliestDue}`)
  assert.equal(serviceRow, `${snapshot},${hours},service,cardiology,1,0,2,0,${earliestDue}`)
  if (lang === 'en' && !small) await verifyDownload(exportAppointmentCsv, appointmentCsv.filename, appointmentCsv.csv)
  assert.equal(await page(`${query(staffAppointmentQueue)}.textContent`),
    await page("new Intl.NumberFormat(document.documentElement.lang).format(1)"))
  const serviceDeadline = `${serviceSummary} ${appointmentServiceLayout} a:has([data-backlog-reply-due])[href*="service=cardiology"]`
  await click(serviceDeadline)
  await visible(appointmentReply)
  assert.equal(await page("document.querySelector('#queue-filters [name=service]').value"), 'cardiology')
  await visible(`${appointmentLayout} [data-appointment-question]`)
  assert.equal(await page("document.querySelector('#queue-filters [name=attention]').value"), 'appointment')
  assert.equal(await page("document.querySelector('#queue-filters [name=sort]').value"), 'oldest')
  const waitingSince = `${appointmentLayout} [data-reply-waiting-since]`
  await visible(waitingSince)
  const [dueAt, waitingFrom, latestMessage] = await page(`Array.from(
    ${query(waitingSince)}.closest('.reply-deadline').querySelectorAll('time'), time => Date.parse(time.dateTime)
  )`)
  assert.equal(dueAt - waitingFrom, 3600_000 * Number(hours))
  assert.equal(dueAt, Date.parse(earliestDue))
  assert.ok(latestMessage > waitingFrom)
  await openDialog(appointmentReply, appointmentContext)
  assert.ok(await page(`document.querySelector('.message-list').textContent.includes(${quote(appointmentQuestion)})`))
  await checkpoint(label + '-staff-appointment-question')
  const replyAppointment = '#message-form select[name=replyAppointment]'
  await visible(replyAppointment)
  assert.equal(await page(`document.querySelector(${quote(replyAppointment)}).value`), '')
  await visible(appointmentContext)
  assert.ok(await page(`Array.from(document.querySelector(${quote(replyAppointment)}).options).some(option => option.value === ${quote(newAppointment)})`))
  assert.equal(await page(`document.querySelector(${quote(replyAppointment)}).options[1].value`), appointmentId)
  const firstDeadline = `[data-booking-reply-deadline="${appointmentId}"] time`
  const secondDeadline = `[data-booking-reply-deadline="${newAppointment}"] time`
  await fill(replyAppointment, newAppointment)
  await page(`document.querySelector(${quote(replyAppointment)}).dispatchEvent(new Event('change', { bubbles: true }))`)
  await visible(secondDeadline)
  const secondPriority = `[data-booking-reply-deadline="${newAppointment}"] [data-booking-reply-priority]`
  if (Number(hours) <= Number(dueSoonWindowHours)) {
    await visible(secondPriority)
    const dueSoonLabel = lang === 'ar' ? 'المستحقة قريبًا' : 'Due soon'
    assert.equal(await page(`${query(secondPriority)}.textContent`), dueSoonLabel)
    assert.ok(await page(`${query(replyAppointment)}.selectedOptions[0].textContent.endsWith(${quote(dueSoonLabel)})`))
  } else {
    assert.equal(await page(`Boolean(${query(secondPriority)})`), false)
  }
  const firstQuestion = `[data-booking-question="${appointmentId}"] blockquote`
  const secondQuestion = `[data-booking-question="${newAppointment}"] blockquote`
  assert.equal(await page(`document.querySelector(${quote(secondQuestion)}).textContent`), newBookingQuestion)
  await fill('#message-form textarea', message)
  await click('#message-form [data-select-earliest-booking]')
  await visible(firstDeadline)
  assert.equal(await page(`${query(replyAppointment)}.value`), appointmentId)
  assert.ok(await page(`document.activeElement === ${query(replyAppointment)}`))
  assert.equal(await page(`document.querySelector(${quote(firstQuestion)}).textContent`), appointmentQuestion)
  assert.equal(await page("document.querySelector('#message-form textarea').value"), message)
  const refreshReply = '#message-form [data-refresh-reply]'
  assert.equal(await page(`${query(refreshReply)}.checkVisibility()`), false)
  if (lang === 'en' && !small) {
    const note = 'Synthetic staff update sent while the reply is being drafted.'
    const messagePath = '/api/referrals/' + referral + '/messages'
    assert.equal(await page(`fetch(${quote(messagePath)}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: crypto.randomUUID(), text: ${quote(note)} })
    }).then(response => response.status)`), 201)
    await submit('#message-form')
    await visible(refreshReply)
    await wait(`${query('#message-form [type=submit]')}.disabled`)
    assert.equal(await page(`${query('#message-form textarea')}.value`), message)
    await click(refreshReply)
    await visible('#message-form [data-reply-refreshed]')
    assert.equal(await page(`${query('#message-form textarea')}.value`), message)
    assert.equal(await page(`${query(replyAppointment)}.value`), appointmentId)
    assert.ok(await page(`document.querySelector('.message-list').textContent.includes(${quote(note)})`))
  }
  await submit('#message-form')
  const pendingBookings = `${appointmentLayout} [data-pending-bookings]`
  await wait(`document.querySelector(${quote(pendingBookings)})?.textContent ===
    new Intl.NumberFormat(document.documentElement.lang).format(1) && !document.querySelector('#dialog').open`)
  const remainingConfirmation = lang === 'ar' ? 'موعد واحد' : 'One booking on this referral still needs a reply.'
  await wait(`document.querySelector('#notice.visible')?.textContent.includes(${quote(remainingConfirmation)})`)
  assert.ok(await page(`document.activeElement.matches(${quote(appointmentReply)})`))
  await openDialog(appointmentReply, `#message-form [data-message-appointment="${newAppointment}"]`)
  assert.equal(await page("Boolean(document.querySelector('[data-select-earliest-booking]'))"), false)
  await visible(secondDeadline)
  assert.equal(await page(`document.querySelector(${quote(secondQuestion)}).textContent`), newBookingQuestion)
  await fill('#message-form textarea', lang === 'ar' ? 'المدخل الجديد بجانب الاستقبال.' : 'The new entrance is beside reception.')
  await submit('#message-form')
  await wait(`location.hash.includes('attention=appointment') && document.querySelector('#view[aria-busy=false]') &&
    !document.querySelector(${quote(appointmentReply)}) && !document.querySelector('#dialog').open`)
  assert.equal(await page('document.activeElement.id'), 'main')
  const completeConfirmation = lang === 'ar' ? 'تمت الإجابة عن جميع أسئلة المواعيد' : 'All booking questions on this referral have been answered.'
  await wait(`document.querySelector('#notice.visible')?.textContent.includes(${quote(completeConfirmation)})`)
  await signOut()

  await signIn('patient')
  await go('appointments', bookingMessage)
  const bookingBadge = `${small ? '.schedule-list' : '.table-scroll'} [data-appointment-unread="${appointmentId}"]`
  await visible(bookingBadge)
  const unreadAppointments = 'a[href="#appointments?reply=unread"]'
  await click(unreadAppointments)
  await visible(unreadAppointments + '[aria-current="page"]')
  await visible(bookingBadge)
  assert.ok(await page(`Array.from(document.querySelectorAll(${quote(bookingLayout + ' [data-referral-messages][data-appointment]')}))
    .every(button => button.parentElement.querySelector('[data-appointment-unread]'))`))
  assert.equal(await page(`document.querySelector(${quote(awaitingFirst)}).hidden`), true)
  assert.equal(await page(`document.querySelector(${quote(awaitingNew)}).hidden`), true)
  await openDialog(bookingMessage, appointmentContext)
  assert.ok(await page(`document.querySelector('.message-list').textContent.includes(${quote(message)})`))
  assert.equal(await page("document.querySelector('.message-list [data-replied-booking-question] blockquote').textContent"),
    appointmentQuestion)
  assert.equal(await page(`document.querySelectorAll('.message-list [data-message-appointment="${appointmentId}"]').length`), 2)
  await openDialog('#dialog [data-full-referral-thread]', '.message-list')
  await wait("!document.querySelector('#dialog [data-full-referral-thread]')")
  await close()
  const notice = `[data-inbox-action=open][data-appointment="${appointmentId}"][data-read="0"]`
  const appointmentShortcut = '.inbox-panel a[href="#inbox?filter=appointment-unread"]'
  const appointmentHistory = '.inbox-panel a[href="#inbox?filter=appointment"]'
  const unreadToggle = '[data-booking-unread-toggle]'
  await go('overview', appointmentShortcut)
  await visible(appointmentShortcut + ' [data-unread-appointment-count]')
  await click(appointmentShortcut)
  const appointmentFilter = '[data-inbox-action=filter][data-value=appointment]'
  await visible(appointmentFilter + '[aria-pressed=true]')
  assert.equal(await page('location.hash'), '#inbox?filter=appointment-unread')
  await visible(unreadToggle + '[aria-pressed=true]')
  const allUpdates = '[data-inbox-action=filter][data-value=all]'
  await click(allUpdates)
  await visible(allUpdates + '[aria-pressed=true]')
  assert.equal(await page('location.hash'), '#inbox')
  await page('history.back()')
  await visible(appointmentFilter + '[aria-pressed=true]')
  assert.equal(await page('location.hash'), '#inbox?filter=appointment-unread')
  await visible(unreadToggle + '[aria-pressed=true]')
  await visible(appointmentFilter + ' [data-unread-appointment-count]')
  await visible('[data-inbox-action=read-appointment-replies]:enabled')
  await visible(notice)
  assert.ok(await page("Array.from(document.querySelectorAll('#view .inbox-row')).every(row => row.querySelector('[data-inbox-action=open][data-appointment][data-read=\"0\"]'))"))
  const readNotice = `[data-inbox-action=open][data-appointment="${appointmentId}"][data-read="1"]`
  const markAppointmentReplies = '[data-inbox-action=read-appointment-replies]'
  if (lang === 'ar' && small) {
    await click(markAppointmentReplies)
    await visible(markAppointmentReplies + ':disabled')
    await visible('#view .empty')
    await click(unreadToggle)
    await visible(unreadToggle + '[aria-pressed=false]')
    await visible(readNotice)
  }
  await openDialog(lang === 'ar' && small ? readNotice : notice, '[data-selected-message]')
  assert.ok(await page(`document.activeElement.matches('[data-selected-message]') &&
    document.activeElement.textContent.includes(${quote(message)})`))
  assert.equal(await page("document.activeElement.querySelector('[data-replied-booking-question] blockquote').textContent"),
    appointmentQuestion)
  await checkpoint(label + '-appointment-inbox-reply')
  await close()
  await visible(appointmentFilter + '[aria-pressed=true]')
  if (!(lang === 'ar' && small)) {
    await visible(`[data-inbox-action=open][data-appointment="${newAppointment}"][data-read="0"]`)
    await click(markAppointmentReplies)
    await visible('#view .empty')
    await click(unreadToggle)
    await visible(unreadToggle + '[aria-pressed=false]')
  }
  assert.equal(await page('location.hash'), '#inbox?filter=appointment')
  await visible(readNotice)
  await visible(markAppointmentReplies + ':disabled')
  if (lang === 'en' && !small) {
    const form = '#inbox-reminder-window'
    const windowSelect = form + ' select'
    await fill(windowSelect, '24')
    await submit(form)
    await wait("document.querySelector('#notice.visible')?.textContent.includes('Reminder timing saved.')")
    assert.equal(await page('location.hash'), '#inbox?filter=appointment')
    assert.equal(await page(`${query(windowSelect)}.value`), '24')
    assert.ok(await page(`document.activeElement === ${query(windowSelect)}`))
    await go('inbox', windowSelect)
    assert.equal(await page(`${query(windowSelect)}.value`), '24')
    const reminderSettings = '.dashboard-reminder-settings'
    const reminderPreview = reminderSettings + ' .reminder-preview'
    await go('overview', reminderSettings + ' summary')
    assert.match(await page(`${query(reminderPreview)}.textContent`), /On · 24 hours before the visit/)
    const reminderTime = '.next-appointment [data-next-reminder-time]'
    await visible(reminderTime)
    const bookingStart = await page("document.querySelector('.next-appointment .appointment-date time').dateTime")
    assert.equal(await page(`${query(reminderTime)}.dateTime`), new Date(Date.parse(bookingStart) - 86400000).toISOString())
    await click(reminderSettings + ' summary')
    await visible(windowSelect)
    assert.equal(await page(`${query(windowSelect)}.value`), '24')
    const reminderStatus = form + ' [name=appointmentReminders]'
    assert.equal(await page(`${query(reminderStatus)}.checked`), true)
    await click(reminderStatus)
    await fill(windowSelect, '48')
    await submit(form)
    await wait(`${query(reminderSettings)}?.open && document.activeElement === ${query(reminderStatus)} && !${query(reminderStatus)}.checked`)
    assert.equal(await page('location.hash'), '#overview')
    assert.match(await page(`${query(reminderPreview)}.textContent`), /Off · 48 hours saved/)
    assert.match(await page("document.querySelector('.next-appointment').textContent"), /Inbox reminders are off/)
    await go('inbox', windowSelect)
    assert.equal(await page(`${query(windowSelect)}.value`), '48')
    const inboxReminderStatus = '[data-inbox-action=settings]'
    await visible(inboxReminderStatus + '[aria-pressed=false]')
    await click(inboxReminderStatus)
    await visible(inboxReminderStatus + '[aria-pressed=true]')
    await go('overview', reminderSettings + ' summary')
    assert.match(await page(`${query(reminderPreview)}.textContent`), /On · 48 hours before the visit/)
    await click(reminderSettings + ' summary')
    assert.equal(await page(`${query(reminderStatus)}.checked`), true)
  }
  await go('appointments', bookingMessage)
  assert.equal(await page(`Boolean(document.querySelector(${quote(bookingBadge)}))`), false)
  await click(unreadAppointments)
  await visible(unreadAppointments + '[aria-current="page"]')
  await visible('.schedule-card .empty')
  const conversation = `#patient-conversations ${small ? '.activity-list' : '.table-scroll'} [data-referral-messages="${referral}"]`
  await go('overview', conversation)
  await visible(appointmentHistory)
  assert.equal(await page(`Boolean(document.querySelector(${quote(appointmentShortcut)}))`), false)
  await click('#patient-conversations a[href="#conversations"]')
  await visible('#all-conversations')
  await click('#all-conversations a[href="#conversations?status=replied"]')
  const filtered = `#all-conversations ${small ? '.activity-list' : '.table-scroll'} [data-referral-messages="${referral}"]`
  await visible(filtered)
  await openDialog(filtered, '.message-list')
  await visible('#dialog [data-latest-sender=careTeam]')
  assert.ok((await page("document.querySelector('.message-list').textContent")).includes(message))
  const followUp = lang === 'ar' ? 'أين يقع المدخل؟' : 'Where is the entrance?'
  await fill('#message-form textarea', followUp)
  await submit('#message-form')
  await wait(`document.querySelector('.message-list')?.textContent.includes(${quote(followUp)})`)
  await visible('#dialog [data-latest-sender=patient]')
  await close()
  await wait(`!document.querySelector('#dialog').open && !document.querySelector(${quote(filtered)})`)
  await click('#all-conversations a[href="#conversations?status=waiting"]')
  await visible(filtered)
  await visible(`#all-conversations ${small ? '.activity-list' : '.table-scroll'} [data-latest-sender=patient]`)
  await checkpoint(label + '-patient-conversations')
  await go('overview', conversation)
  await visible(`#patient-conversations ${small ? '.activity-list' : '.table-scroll'} [data-latest-sender=patient]`)
  await checkpoint(label + '-patient-conversation-status')
  await openDialog(conversation, '.message-list')
  await click('#dialog [data-open]')
  await visible('#dialog [data-referral-exchange]')
  await openDialog('#dialog [data-referral-exchange]', '#exchange-form')
  await click('#exchange-form input')
  await submit('#exchange-form')
  await visible('#dialog .badge.granted')
  await scene('05-consent')
  await signOut()

  await signIn('reviewer')
  await go('overview', '.operations-center a[href="#queue?attention=reply&sort=oldest"]')
  await click('.operations-center a[href="#queue?ownership=mine&attention=overdue&sort=oldest"]')
  await wait("location.hash.includes('ownership=mine&attention=overdue') && document.querySelector('#view[aria-busy=false] .empty') !== null")
  assert.equal(await page("document.querySelector('#queue-filters [name=ownership]').value"), 'mine')
  await go('overview', '.operations-center a[href="#queue?attention=overdue&sort=oldest"]')
  await click('.operations-center a[href="#queue?attention=overdue&sort=oldest"]')
  await wait("location.hash.includes('attention=overdue') && document.querySelector('#view[aria-busy=false] .empty') !== null")
  await go('overview', '.operations-center a[href="#queue?attention=reply&sort=oldest"]')
  await click('.operations-center a[href="#queue?attention=reply&sort=oldest"]')
  const openReply = small ? '.referral-list' : '.referrals-table'
  await visible(`${openReply} [data-referral-messages="${referral}"]`)
  await visible(`${openReply} .reply-deadline time`)
  assert.equal(await page("Boolean(document.querySelector('[data-reply-overdue]'))"), false)
  const claim = `${openReply} [data-claim-referral="${referral}"]`
  await visible(claim)
  await click(claim)
  await wait(`!document.querySelector(${quote(claim)}) &&
    document.activeElement?.dataset.referralMessages === ${quote(referral)}`)
  await openDialog(`${openReply} [data-referral-messages="${referral}"]`, '#message-form')
  assert.ok((await page("document.querySelector('.message-list').textContent")).includes(followUp))
  await fill('#message-form textarea', lang === 'ar' ? 'استخدم مدخل العيادات الخارجية.' : 'Use the outpatient entrance.')
  await submit('#message-form')
  await wait("location.hash.includes('attention=reply') && document.querySelector('#view[aria-busy=false] .empty') !== null && !document.querySelector('#dialog').open")
  await wait("document.activeElement.id === 'main'")
  await checkpoint(label + '-staff-reply-inbox')
  await go('overview', '[data-replies-answered]')
  assert.ok(await page(`document.querySelector('[data-replies-answered]').textContent !==
    new Intl.NumberFormat(document.documentElement.lang).format(0)`))
  const serviceLayout = small ? '.activity-list' : '.table-scroll'
  await visible(`[aria-labelledby=reply-service-title] ${serviceLayout}`)
  const serviceName = lang === 'ar' ? 'أمراض القلب' : 'Cardiology'
  assert.ok(await page(`${query(`[aria-labelledby=reply-service-title] ${serviceLayout}`)}.textContent.includes(${quote(serviceName)})`))
  const referralDate = new Date().toISOString().slice(0, 10)
  const periodLink = days => `nav a[href="#overview?receivedFrom=${referralDate}${days === 30 ? '' : '&replyDays=' + days}"]`
  await go('overview?receivedFrom=' + referralDate, periodLink(30))
  for (const days of [7, 90, 30]) {
    const selector = periodLink(days)
    await click(selector)
    await wait(`${query(selector)}?.getAttribute('aria-current') === 'page' &&
      document.querySelector('#aging-filters input[name=receivedFrom]')?.value === ${quote(referralDate)}`)
    await visible(`[aria-labelledby=reply-service-title] ${serviceLayout}`)
    const exportLink = await page(`(() => {
      const link = document.querySelector('[data-reply-csv]')
      return { filename: link.download, csv: decodeURIComponent(link.href.split(',')[1]) }
    })()`)
    assert.equal(exportLink.filename, `careops-reply-performance-${days}d.csv`)
    assert.ok(exportLink.csv.includes(`current,facility,,${days},`))
    assert.ok(exportLink.csv.includes(`previous,facility,,${days},`))
    assert.ok(exportLink.csv.includes(`current,service,cardiology,${days},`))
    await visible('.reply-trend table')
    assert.equal(await page("document.querySelectorAll('.reply-trend tbody tr').length"), days === 7 ? 7 : Math.ceil(days / 7))
    const answered = await page("Array.from(document.querySelectorAll('.reply-trend progress')).reduce((total, bar) => total + bar.value, 0)")
    assert.equal(await page("document.querySelector('[data-replies-answered]').textContent"),
      new Intl.NumberFormat(lang).format(answered))
    if (lang === 'en' && width === 1440 && days === 7) await verifyDownload('[data-reply-csv]', exportLink.filename, exportLink.csv)
  }
  await visible('[data-previous-replies]')
  const previousLabel = lang === 'ar' ? 'الفترة السابقة' : 'Previous period'
  assert.ok(await page(`document.querySelector('[data-previous-replies]').textContent.includes(${quote(previousLabel)})`))
  await fill('#reply-service-filters [name=replyService]', 'cardiology')
  await submit('#reply-service-filters')
  await wait("document.querySelector('[data-reply-csv]')?.download === 'careops-reply-performance-30d-cardiology.csv'")
  assert.ok(await page("decodeURIComponent(document.querySelector('[data-reply-csv]').href).includes('previous,service,cardiology,30,')"))
  const filteredWeek = `a[href="#overview?receivedFrom=${referralDate}&replyDays=7&replyService=cardiology"]`
  await click(filteredWeek)
  await wait("document.querySelector('[data-reply-csv]')?.download === 'careops-reply-performance-7d-cardiology.csv'")
  assert.equal(await page("document.querySelector('#reply-service-filters [name=replyService]').value"), 'cardiology')
  assert.equal(await page("document.querySelector('#aging-filters [name=receivedFrom]').value"), referralDate)
  await fill('#reply-service-filters [name=replyService]', '')
  await submit('#reply-service-filters')
  await wait("document.querySelector('[data-reply-csv]')?.download === 'careops-reply-performance-7d.csv'")
  await openDialog('[data-missed-replies]', '.empty')
  const emptyMissed = lang === 'ar' ? 'لا توجد ردود مكتملة' : 'No completed replies missed'
  assert.ok(await page(`document.querySelector('#dialog .empty').textContent.includes(${quote(emptyMissed)})`))
  await close()
  await checkpoint(label + '-reply-performance')
  await click(`[aria-labelledby=reply-service-title] ${serviceLayout} a[data-service-overdue][href*="service=cardiology"]`)
  await wait("location.hash === '#queue?service=cardiology&attention=overdue&sort=oldest' && document.querySelector('#view[aria-busy=false] .queue-results .empty') !== null")
  assert.equal(await page("document.querySelector('#queue-filters [name=service]').value"), 'cardiology')
  await go(staffDetail, '[data-referral-exchange]')
  await openDialog('[data-referral-exchange]', '#exchange-form')
  await click('#exchange-form input')
  await submit('#exchange-form')
  await visible('#dialog .badge.delivered')
  await checkpoint(label + '-journey-delivered', lang === 'en' && !small && mode !== 'walkthrough')
  await scene('06-delivery')
  await close()
  if (await page("Boolean(document.querySelector('[data-handover]'))")) {
    await openDialog('[data-handover]', '#handover-request')
    await submit('#handover-request')
    await visible('#handover-review')
    assert.equal(await page("document.querySelector('#handover-review').checkValidity()"), false)
    await click('#dialog [data-evidence]')
    assert.ok(await page("document.activeElement.matches('[data-handover-source]')"))
    await checkpoint(label + '-journey-handover', lang === 'en' && !small)
    await close()
  }
  const activity = small ? '.activity-list' : '.activity-records .table-scroll'
  const shortRef = quote(referral.slice(0, 8).toUpperCase())
  await go('exchange?status=delivered', '.activity-records')
  await visible(activity)
  assert.ok(await page(`${query(activity)}.innerText.includes(${shortRef})`))
  await checkpoint(label + '-journey-exchange-list', lang === 'ar' && small)
  await openDialog(`${activity} [data-referral-exchange="${referral}"]`, '.badge.delivered')
  await click('#dialog a[href^="#audit?ref="]')
  await wait(`location.hash === ${quote('#audit?ref=' + referral)} && document.querySelector('#audit-filters') !== null`)
  await visible(activity)
  assert.ok(await page(`Array.from(${query(activity)}.querySelectorAll('.ref')).every(el => el.textContent.includes(${shortRef}))`))
  await scene('07-audit')
  await go('exchange?status=delivered', '#exchange-filters')
  await fill('#exchange-filters select', 'rejected')
  await submit('#exchange-filters')
  await wait("location.hash === '#exchange?status=rejected' && document.querySelector('#view[aria-busy=false] .empty') !== null")
  await go('audit', '.activity-records')
  await visible(activity)
  assert.ok(await page(`${query(activity)}.innerText.includes(${shortRef})`))
  await checkpoint(label + '-journey-audit', lang === 'ar' && small)
  const pageIndicator = () => page("document.querySelector('.pager span').textContent")
  const firstPage = await pageIndicator()
  assert.equal(await page("document.querySelectorAll('.activity-records tbody tr').length"), 10)
  await visible('.pager [data-page=next]:enabled')
  await click('.pager [data-page=next]')
  await wait(`document.querySelector('.pager span')?.textContent && document.querySelector('.pager span').textContent !== ${quote(firstPage)}`)
  assert.equal(await page('document.activeElement.id'), 'main')
  await click('.pager [data-page=previous]')
  await wait(`document.querySelector('.pager span')?.textContent === ${quote(firstPage)}`)
  await fill('#audit-filters [name=ref]', '#' + referral.slice(0, 8).toUpperCase())
  await fill('#audit-filters [name=size]', '25')
  await submit('#audit-filters')
  await wait(`location.hash === ${quote('#audit?ref=' + referral.slice(0, 8) + '&size=25')} && document.querySelector('#view[aria-busy=false] .activity-records') !== null`)
  assert.ok(await page(`Array.from(${query(activity)}.querySelectorAll('.ref')).every(el => el.textContent.includes(${shortRef}))`))
  await click('#audit-filters a[href="#audit"]')
  await wait("location.hash === '#audit' && document.querySelector('#view[aria-busy=false] #audit-filters [name=size]')?.value === '10'")
  await fill('#audit-filters [name=action]', 'referral_approved')
  await submit('#audit-filters')
  await wait("location.hash.includes('action=referral_approved') && document.querySelector('#view[aria-busy=false] .activity-records') !== null")
  await go(staffDetail, '[data-new-complaint]')
  await openDialog('[data-new-complaint]', '#complaint-form')
  assert.equal(await page("document.querySelector('#complaint-form [name=referral]').value"), referral)
  await fill('#complaint-form [name=channel]', 'phone')
  await fill('#complaint-form [name=language]', lang)
  await fill('#complaint-form [name=category]', 'communication')
  await fill('#complaint-form [name=description]', 'Synthetic feedback about appointment communication')
  await submit('#complaint-form')
  await wait("location.hash === '#complaints' && Boolean(document.querySelector('#complaint-filters'))")
  await fill('#complaint-filters [name=channel]', 'phone')
  await fill('#complaint-filters [name=language]', lang)
  await submit('#complaint-filters')
  await wait(`location.hash.includes(${quote('language=' + lang)}) && document.querySelector('#view[aria-busy=false] [data-open-complaint]') !== null`)
  await checkpoint(label + '-complaint-trends')
  await go('overview', '[data-timing="approvalToBooking"] [data-timing-samples]')
  for (const measure of ['firstReview', 'approvalToBooking']) {
    assert.ok(await page(`(() => {
      const sample = document.querySelector('[data-timing="${measure}"] [data-timing-samples]');
      return sample && sample.textContent !== new Intl.NumberFormat(document.documentElement.lang).format(0);
    })()`))
  }
  await checkpoint(label + '-referral-turnaround', lang === 'en' && !small, '.timing-metrics')
  await click('.operations-center a[href="#correctiveActions?status=unassigned"]')
  await wait("location.hash === '#correctiveActions?status=unassigned' && document.querySelector('#view[aria-busy=false] a[aria-current=true][href*=unassigned]') !== null")
  await checkpoint(label + '-unassigned-corrective-actions')
  await go('queue?q=00000000-0000-0000-0000-000000000000', '.queue-results .empty')
  await checkpoint(label + '-journey-empty')
  if (small) {
    await command('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false })
    await page(`(() => {
      const select = document.querySelector('[data-text-size-select]')
      select.value = 'extra'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await go('overview', '.operations-center')
    assert.equal(await page('getComputedStyle(document.documentElement).fontSize'), '24px')
    await checkpoint(label + '-journey-extra-large')
    await go('audit', '.activity-records')
    await visible('.activity-list')
    await checkpoint(label + '-audit-extra-large')
    await go('exchange?status=delivered', '.activity-records')
    await visible('.activity-list')
    await checkpoint(label + '-exchange-extra-large')
  }
  if (lang === 'en' && !small) {
    await signOut()
    await signIn('patient')
    const cancel = `${bookingLayout} [data-schedule-action=cancel][data-appointment="${newAppointment}"]`
    await go('appointments?period=upcoming', cancel)
    await openDialog(cancel, '.schedule-form')
    await submit('#dialog .schedule-form')
    await visible(`${bookingLayout} .badge.cancelled`)
    assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')"), newAppointment)
    assert.equal(await page(`Boolean(${query(cancel)})`), false)
    assert.equal(await page(`Boolean(${query(bookingLayout + ' [data-appointment-calendar]')})`), false)
    await visible('[data-return-appointments][href="#appointments?period=upcoming"]')
    await openDialog(`${bookingLayout} [data-schedule-action=book]`, '.schedule-form select[name=slot]')
    await openDialog('#dialog [data-schedule-action=join]', '.schedule-form button[type=submit]')
    await submit('#dialog .schedule-form')
    await wait("document.activeElement.id === 'selected-waitlist-title'")
    assert.equal(await page('location.hash'), '#waitlist?referral=' + referral)
    await go('queue', patientDetail)
    await openDialog(patientDetail, '[data-referral-appointment-stage=waitlisted]')
    await click('[data-referral-waitlist-link]')
    await visible('#selected-waitlist-title')
    assert.equal(await page('location.hash'), '#waitlist?referral=' + referral)
    const waited = `${bookingLayout} [data-waitlist-duration]`
    await visible(waited)
    assert.equal(await page(`${query(waited)}.textContent`), 'Less than 1 hour')
    await visible(`${bookingLayout} [data-schedule-action=leave][data-referral="${referral}"]`)
    await visible('a[href="#waitlist"].button.secondary')
    const staffHeaders = { Origin: origin, 'Content-Type': 'application/json' }
    const staffSession = await fetch(origin + '/auth/demo', {
      method: 'POST', headers: staffHeaders, body: JSON.stringify({ role: 'coordinator', facility: 'meridian' })
    })
    assert.equal(staffSession.status, 200)
    staffHeaders.Cookie = staffSession.headers.get('set-cookie').split(';')[0]
    const changeSlot = async (id, action) => {
      const response = await fetch(origin + '/api/appointment-slots', {
        method: 'POST', headers: staffHeaders, body: JSON.stringify({ id, action })
      })
      assert.equal(response.status, 200)
    }
    const openSlots = await page(`fetch('/api/appointment-slots?referral=' + ${quote(referral)})
      .then(response => response.json()).then(data => data.rows)`)
    assert.ok(openSlots.length > 0)
    const refreshQueue = '[data-schedule-action=refresh-waitlist]'
    const checkedTime = '[data-waitlist-checked]'
    const initialChecked = await page(`${query(checkedTime)}.dateTime`)
    await visible(`${bookingLayout} [data-schedule-action=book]`)
    for (const slot of openSlots) await changeSlot(slot.id, 'close')
    await click(refreshQueue)
    await wait(`document.activeElement === ${query(refreshQueue)} && ${query(checkedTime)}?.dateTime > ${quote(initialChecked)}`)
    assert.equal(await page('location.hash'), '#waitlist?referral=' + referral)
    assert.equal(await page(`Boolean(${query(bookingLayout + ' [data-schedule-action=book]')})`), false)
    const waitingLink = '[data-patient-waitlist-waiting] a[href="#waitlist"]'
    await go('overview', waitingLink)
    await click(waitingLink)
    await visible(`[data-schedule-action=leave][data-referral="${referral}"]`)
    await click('[data-waitlist-availability=open]')
    await visible('.schedule-card .empty')
    await click('[data-waitlist-availability=waiting]')
    const waitlistEntry = `${bookingLayout} [data-open-waitlist-entry="${referral}"]`
    await visible(waitlistEntry)
    const serviceFilter = '#waitlist-filters select[name=service]'
    const listChecked = await page(`${query(checkedTime)}.dateTime`)
    await fill(serviceFilter, 'neurology')
    const failedRequests = await page(`new Promise(resolve => {
      const originalFetch = window.fetch
      let requests = 0
      window.fetch = (url, ...args) => {
        if (!url.startsWith('/api/appointment-waitlist?')) return originalFetch(url, ...args)
        requests++
        return new Promise((_, reject) => setTimeout(() => {
          window.fetch = originalFetch
          reject(new Error('Temporary connection failure'))
          resolve(requests)
        }, 100))
      }
      const button = ${query(refreshQueue)}
      button.focus()
      button.click()
      button.click()
    })`)
    assert.equal(failedRequests, 1)
    await wait("document.querySelector('#notice.problem.visible')?.textContent === 'Could not refresh the waitlist. Try again.'")
    await visible(waitlistEntry)
    assert.equal(await page(`${query(checkedTime)}.dateTime`), listChecked)
    assert.equal(await page(`${query(serviceFilter)}.value`), 'neurology')
    await click(refreshQueue)
    await wait(`${query(checkedTime)}?.dateTime > ${quote(listChecked)}`)
    await visible(waitlistEntry)
    assert.equal(await page('location.hash'), '#waitlist?availability=waiting')
    assert.equal(await page(`${query(serviceFilter)}.value`), 'neurology')
    await submit('#waitlist-filters')
    await wait("location.hash === '#waitlist?availability=waiting&service=neurology' && document.querySelector('.schedule-card .empty')")
    await fill(serviceFilter, 'cardiology')
    await submit('#waitlist-filters')
    await visible(waitlistEntry)
    await click(waitlistEntry)
    await visible('#selected-waitlist-title')
    assert.equal(await page('location.hash'), '#waitlist?referral=' + referral + '&availability=waiting&service=cardiology')
    assert.equal(await page(`Boolean(${query(bookingLayout + ' [data-schedule-action=book]')})`), false)
    await click('[data-return-waitlist]')
    await visible('[data-waitlist-availability=waiting][aria-current=page]')
    assert.equal(await page(`${query(serviceFilter)}.value`), 'cardiology')
    await visible(waitlistEntry)
    const joined = await page(`fetch('/api/appointment-waitlist?referral=' + ${quote(referral)})
      .then(response => response.json()).then(data => data.rows[0].joined)`)
    await signOut()
    await signIn('coordinator')
    const oldestWait = '.waitlist-service-summary .table-scroll [data-oldest-waitlist-entry]'
    await go('overview', oldestWait)
    assert.equal(await page(`${query(oldestWait)}.dateTime`), joined)
    const header = 'service,total_waitlisted,with_matching_time,still_waiting,snapshot_utc,oldest_waiting_since_utc,waiting_7_days_or_more\r\n'
    const waitingSnapshot = await page("document.querySelector('[data-waitlist-snapshot]').dateTime")
    await verifyDownload('[data-waitlist-csv]', 'careops-waitlist-by-service.csv',
      header + 'cardiology,1,0,1,' + waitingSnapshot + ',' + joined + ',0\r\n')
    await click(oldestWait)
    await visible('[data-waitlist-availability=waiting][aria-current=page]')
    await click('[data-waitlist-availability=waiting-week]')
    await visible('[data-waitlist-availability=waiting-week][aria-current=page]')
    await visible('.schedule-card .empty')
    assert.equal(await page('location.hash'), '#waitlist?availability=waiting-week&service=cardiology')
    await go('overview', oldestWait)
    for (const slot of openSlots) await changeSlot(slot.id, 'reopen')
    const staffOpening = '.waitlist-service-summary .table-scroll a[href="#waitlist?availability=open&service=cardiology"]'
    const refreshWaitlist = '[data-refresh-waitlist-snapshot]'
    await click(refreshWaitlist)
    await visible(staffOpening)
    assert.equal(await page('location.hash'), '#overview')
    assert.equal(await page(`document.activeElement === ${query(refreshWaitlist)}`), true)
    assert.equal(await page("document.querySelector('[data-scheduling-count=matching]').textContent"), '1')
    assert.equal(await page(`${query(staffOpening)}.textContent`), '1')
    const waitlistCSV = '[data-waitlist-csv]'
    const waitlistSnapshot = await page("document.querySelector('[data-waitlist-snapshot]').dateTime")
    assert.ok(Date.parse(waitlistSnapshot) > Date.parse(waitingSnapshot))
    await verifyDownload(waitlistCSV, 'careops-waitlist-by-service.csv',
      header + 'cardiology,1,1,0,' + waitlistSnapshot + ',,0\r\n')
    await click(staffOpening)
    await visible('[data-waitlist-availability=open][aria-current=page]')
    assert.equal(await page(`${query(serviceFilter)}.value`), 'cardiology')
    await visible(`${bookingLayout} [data-schedule-action=book][data-referral="${referral}"]`)
    const waitlistSort = '#waitlist-filters select[name=sort]'
    assert.equal(await page(`${query(waitlistSort)}.value`), '')
    await fill(waitlistSort, 'earliest')
    await submit('#waitlist-filters')
    await wait("location.hash === '#waitlist?availability=open&service=cardiology&sort=earliest' && document.querySelector('#view[aria-busy=false] [data-waitlist-availability=open][aria-current=page]')")
    await click('[data-waitlist-availability=all]')
    await wait("location.hash === '#waitlist?service=cardiology&sort=earliest' && document.querySelector('#view[aria-busy=false] [data-waitlist-availability=all][aria-current=page]')")
    assert.equal(await page(`${query(waitlistSort)}.value`), 'earliest')
    const referenceFilter = '#waitlist-filters [name=ref]'
    const shortReference = referral.slice(0, 8)
    const wrongReference = (shortReference.startsWith('0') ? '1' : '0') + shortReference.slice(1)
    await fill(referenceFilter, '#' + wrongReference.toUpperCase())
    await submit('#waitlist-filters')
    await visible('.schedule-card .empty')
    await fill(referenceFilter, '#' + shortReference.toUpperCase())
    await submit('#waitlist-filters')
    await visible(`${bookingLayout} [data-schedule-action=book][data-referral="${referral}"]`)
    assert.equal(await page('location.hash'), '#waitlist?service=cardiology&sort=earliest&ref=' + shortReference)
    const waitlistReferralDetails = `${bookingLayout} [data-open="${referral}"]`
    await openDialog(waitlistReferralDetails, '.referral-summary')
    assert.equal(await page("document.querySelector('#dialog .referral-summary .ref').title"), referral)
    await close()
    await wait(`!document.querySelector('#dialog').open && document.activeElement === ${query(waitlistReferralDetails)}`)
    assert.equal(await page('location.hash'), '#waitlist?service=cardiology&sort=earliest&ref=' + shortReference)
    assert.equal(await page(`${query(referenceFilter)}.value`), shortReference)
    await signOut()
    await signIn('patient')
    await go('waitlist?availability=open&service=cardiology', waitlistEntry)
    await visible('[data-waitlist-availability=open][aria-current=page]')
    await visible(waitlistEntry)
    await click(waitlistEntry)
    await visible('#selected-waitlist-title')
    const timeSelector = '#dialog select[name=slot]'
    await openDialog(`${bookingLayout} [data-schedule-action=book][data-referral="${referral}"]`, '.schedule-form select[name=slot]')
    assert.equal(await page(`${query(timeSelector)}.value`), openSlots[0].id)
    await close()
    const waitlistOpening = '[data-patient-waitlist-opening]'
    const waitlistBook = `${waitlistOpening} [data-schedule-action=book][data-referral="${referral}"]`
    await go('overview', waitlistBook)
    await visible(waitlistOpening + ' time')
    const shownTime = await page(`${query(waitlistOpening + ' time')}.dateTime`)
    const offeredSlot = await page(`fetch('/api/appointment-slots?referral=' + ${quote(referral)})
      .then(response => response.json()).then(data => data.rows.find(row => row.starts === ${quote(shownTime)})?.id)`)
    assert.ok(offeredSlot)
    await page(`${query(waitlistBook)}.dataset.preferredStart = '2099-01-01T08:00:00.000Z'`)
    await openDialog(waitlistBook, '[data-waitlist-alternatives]')
    assert.equal(await page(`${query(timeSelector)}.value`), '')
    await close()
    await page(`${query(waitlistBook)}.dataset.preferredStart = ${quote(shownTime)}`)
    await openDialog(waitlistBook, '.schedule-form select[name=slot]')
    assert.equal(await page(`${query(timeSelector)}.value`), offeredSlot)
    await changeSlot(offeredSlot, 'close')
    await submit('#dialog .schedule-form')
    await visible('#dialog[open] [data-schedule-refreshed]')
    assert.equal(await page(`${query(timeSelector)}.value`), '')
    assert.equal(await page(`Array.from(${query(timeSelector)}.options).some(option => option.value === ${quote(offeredSlot)})`), false)
    await fill(timeSelector, newSlot)
    await submit('#dialog .schedule-form')
    await visible(`${bookingLayout} [data-appointment-calendar]`)
    const patientBooked = await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')")
    await changeSlot(offeredSlot, 'reopen')
    await go('overview', '.next-appointment [data-dashboard-appointment]')
    assert.equal(await page(`Boolean(${query(waitlistOpening)})`), false)
    await page(`(async () => {
      for (const [path, data] of [
        ['/api/appointments', { action: 'cancel', id: ${quote(patientBooked)}, referral: ${quote(referral)} }],
        ['/api/appointment-waitlist', { action: 'join', referral: ${quote(referral)} }]
      ]) {
        const response = await fetch(path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
        })
        if (!response.ok) throw new Error('Waitlist booking fixture failed: ' + response.status)
      }
    })()`)
    await signOut()
    await signIn('coordinator')
    const staffQueue = 'waitlist?availability=open&service=cardiology&ref=' + shortReference
    const staffBook = `${bookingLayout} [data-schedule-action=book][data-referral="${referral}"]`
    await go(staffQueue, staffBook)
    const staffTime = await page(`${query(staffBook)}.dataset.preferredStart`)
    const staffSlot = await page(`fetch('/api/appointment-slots?referral=' + ${quote(referral)})
      .then(response => response.json()).then(data => data.rows.find(row => row.starts === ${quote(staffTime)}).id)`)
    await openDialog(staffBook, '.schedule-form select[name=slot]')
    assert.equal(await page(`${query(timeSelector)}.value`), staffSlot)
    await submit('#dialog .schedule-form')
    await visible('.schedule-card .empty')
    await wait("document.activeElement === document.querySelector('#waitlist-filters button[type=submit]')")
    assert.equal(await page('location.hash'), '#' + staffQueue)
    assert.equal(await page(`${query(referenceFilter)}.value`), shortReference)
    await signOut()
  }
}

async function replyQueuePagination() {
  await start('en', 1440, 1000)
  await signIn('patient')
  const fixturePrefix = await page(`(async () => {
    const post = async (url, payload) => {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload) })
      if (response.status !== 201) throw new Error('Synthetic reply queue setup failed: ' + response.status)
    }
    const prefix = crypto.randomUUID().slice(0, 8)
    for (let index = 0; index < 14; index++) {
      const id = prefix + crypto.randomUUID().slice(8)
      await post('/api/referrals', { id, service: 'cardiology', reason: 'Synthetic pagination referral' })
      await post('/api/referrals/' + id + '/messages', { id: crypto.randomUUID(), text: 'Synthetic pagination question' })
    }
    return prefix
  })()`)
  await signOut()
  await signIn('reviewer')
  const queue = 'queue?q=' + fixturePrefix + '&service=cardiology&attention=reply&sort=oldest'
  const queueReply = '.referrals-table [data-referral-messages]'
  await go(queue + '&page=2', '#view[aria-busy=false] ' + queueReply)
  const waitForPage = (hash, count) => wait(`location.hash === ${quote('#' + hash)} &&
    document.querySelector('#view[aria-busy=false]') && !document.querySelector('#dialog').open &&
    document.querySelectorAll(${quote(queueReply)}).length === ${count} &&
    document.activeElement === document.querySelector(${quote(queueReply)})`)
  for (const [hash, count] of [[queue + '&page=2', 1], [queue, 12]]) {
    await openDialog(queueReply, '#message-form')
    await fill('#message-form textarea', 'Synthetic pagination reply')
    await submit('#message-form')
    await waitForPage(hash, count)
  }
  await checkpoint('reply-queue-pagination')
}

async function backlogOrdering() {
  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = async (url, options) => {
      const response = await fetchNormally(url, options)
      if (url !== '/api/operations' || !response.ok) return response
      const data = await response.json()
      const snapshot = Date.parse(data.appointmentQuestionsAsOf)
      data.unassignedAppointmentQuestionsByService = [
        { service: 'cardiology', pending: 3, overdue: 3, pendingBookings: 3, overdueBookings: 3,
          earliestReplyDueAt: new Date(snapshot - 3600_000).toISOString() },
        { service: 'neurology', pending: 1, overdue: 1, pendingBookings: 1, overdueBookings: 1,
          earliestReplyDueAt: new Date(snapshot - 7200_000).toISOString() }
      ]
      return Response.json(data)
    }
  })()`)
  const route = 'overview?replyDays=7&appointmentScope=unassigned&appointmentStatus=overdue'
  const volumeSort = '[data-appointment-order=volume]'
  const deadlineSort = '[data-appointment-order=deadline]'
  const csvLink = '[data-appointment-questions-csv]'
  const csvServices = () => page(`decodeURIComponent(${query(csvLink)}.href.split(',')[1])
    .trimEnd().split('\\r\\n').slice(2).map(row => row.split(',')[3])`)
  await go(route, volumeSort + '[aria-current=page]')
  assert.deepEqual(await csvServices(), ['cardiology', 'neurology'])
  await click(deadlineSort)
  await visible(deadlineSort + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#' + route + '&appointmentOrder=deadline')
  const serviceLinks = '.appointment-service-summary .table-scroll tbody a[href*="service="]'
  assert.ok((await page(`${query(serviceLinks)}.hash`)).includes('service=neurology'))
  assert.deepEqual(await csvServices(), ['neurology', 'cardiology'])
  const refresh = '[data-refresh-appointment-snapshot]'
  await click(refresh)
  await wait(`${query(refresh)}?.getAttribute('aria-disabled') === null`)
  await visible(deadlineSort + '[aria-current=page]')
  assert.deepEqual(await csvServices(), ['neurology', 'cardiology'])
  await click(volumeSort)
  await visible(volumeSort + '[aria-current=page]')
  assert.equal(await page('location.hash'), '#' + route)
  assert.deepEqual(await csvServices(), ['cardiology', 'neurology'])
  const serviceForm = '#appointment-backlog-filters'
  const serviceFilter = serviceForm + ' select'
  await fill(serviceFilter, 'neurology')
  await submit(serviceForm)
  const neurologyExport = csvLink + '[download="careops-appointment-questions-unassigned-overdue-neurology.csv"]'
  await visible(neurologyExport)
  assert.equal(await page('location.hash'), '#' + route + '&appointmentService=neurology')
  assert.deepEqual(await page(`decodeURIComponent(${query(csvLink)}.href.split(',')[1])
    .trimEnd().split('\\r\\n').slice(1).map(row => row.split(',')[3])`), ['neurology'])
  assert.equal(await page("document.querySelectorAll('.appointment-service-summary tbody tr').length"), 1)
  await click(refresh)
  await wait(`${query(refresh)}?.getAttribute('aria-disabled') === null`)
  assert.equal(await page(`${query(serviceFilter)}.value`), 'neurology')
  await fill(serviceFilter, '')
  await submit(serviceForm)
  await visible(csvLink + '[download="careops-appointment-questions-unassigned-overdue.csv"]')
  assert.deepEqual(await csvServices(), ['cardiology', 'neurology'])
  await checkpoint('appointment-backlog-ordering')
  const overdueDeadline = '.appointment-service-summary .table-scroll a:has([data-backlog-reply-due])[href*="service=cardiology"]'
  await visible(overdueDeadline + ' + [data-backlog-overdue]')
  assert.ok((await page(`${query(overdueDeadline)}.getAttribute('aria-label')`)).includes('Overdue'))
  await click(overdueDeadline)
  await wait("location.hash === '#queue?service=cardiology&ownership=unassigned&attention=appointment-overdue&sort=oldest' && document.querySelector('#view[aria-busy=false] #queue-filters')")
  await click('[data-appointment-backlog-link]')
  await visible(csvLink + '[download="careops-appointment-questions-unassigned-overdue-cardiology.csv"]')
  assert.equal(await page(`${query(serviceFilter)}.value`), 'cardiology')
}

async function shareBacklog() {
  const route = 'overview?section=appointment-backlog&appointmentScope=unassigned&appointmentStatus=overdue&appointmentOrder=deadline&appointmentService=cardiology'
  const copyLink = '[data-copy-appointment-backlog-link]'
  await go(route, copyLink)
  await page(`(() => {
    const url = new URL(location.href)
    url.searchParams.set('localView', 'private')
    url.hash += '&referral=00000000-0000-0000-0000-000000000000'
    history.replaceState(null, '', url)
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async text => { window.copiedBacklog = text } } })
  })()`)
  await click(copyLink)
  await wait("document.querySelector('#notice.visible')?.textContent.includes('Appointment backlog link copied.')")
  const copied = await page('window.copiedBacklog')
  assert.equal(copied, origin + '/#' + route)
  await page(`navigator.clipboard.writeText = async () => { throw new Error('Clipboard unavailable') }`)
  const manualLink = '[data-appointment-backlog-url]'
  await openDialog(copyLink, manualLink)
  assert.equal(await page(`${query(manualLink)}.value`), copied)
  assert.equal(await page(`${query(manualLink)}.selectionEnd`), copied.length)
  await close()
  await signOut()
  await command('Page.navigate', { url: copied })
  const context = '[data-sign-backlog-context]'
  await visible(context)
  const contextLabels = () => page(`Array.from(${query(context)}.querySelectorAll('li'), item => item.textContent)`)
  assert.deepEqual(await contextLabels(), ['Cardiology', 'Unassigned', 'Overdue only', 'Earliest reply deadline'])
  await wait("document.querySelector('.sign-photo')?.naturalWidth > 0")
  await checkpoint('en-shared-backlog-signin', true)
  await click('[data-language]')
  await visible(context)
  assert.deepEqual(await contextLabels(), ['أمراض القلب', 'غير مسندة', 'المتأخرة فقط', 'أقرب موعد نهائي للرد'])
  await click('[data-language]')
  await click('[name=audience][value=patient]')
  assert.equal(await page(`${query(context)}.checkVisibility()`), false)
  await signIn('reviewer')
  await visible('[data-appointment-order=deadline][aria-current=page]')
  assert.equal(await page('location.hash'), '#' + route)
  assert.equal(await page("document.querySelector('#appointment-backlog-filters select').value"), 'cardiology')
  assert.equal(await page('document.activeElement.id'), 'appointment-service-title')
  await checkpoint('share-appointment-backlog')
}

async function catalogRemaining() {
  const remainingTile = '[data-catalog-coverage=remaining]'
  const resultRows = '.capability-results tbody tr'
  await go('capabilities', remainingTile)
  assert.equal(await page(`${query(remainingTile + ' strong')}.textContent`), '476')
  await click(remainingTile)
  await visible(remainingTile + '[aria-current=page]')
  assert.equal(await page("document.querySelector('#catalog-filters [name=coverage]').value"), 'remaining')
  assert.equal(await page(`document.querySelectorAll(${quote(resultRows)}).length`), 476)
  assert.equal(await page(`document.querySelectorAll(${quote(resultRows + ' .supported')}).length`), 0)
  await fill('#catalog-filters [name=size]', '24')
  await submit('#catalog-filters')
  await wait("location.hash.includes('size=24') && document.querySelector('#view[aria-busy=false]')")
  const areaSummary = '[data-catalog-area-summary]'
  await click(areaSummary + ' summary')
  const areaRows = areaSummary + ' .table-scroll tbody tr'
  await visible(areaRows)
  assert.equal(await page(`document.querySelectorAll(${quote(areaRows)}).length`), 12)
  assert.equal(await page(`${query(areaRows + ' a')}.dataset.catalogRemainingArea`), 'facilityOperations')
  await click(areaSummary + ' .table-scroll [data-catalog-remaining-area=patientAccess]')
  await wait("location.hash.includes('area=patientAccess') && document.querySelector('#view[aria-busy=false] .capability-results tbody')")
  assert.equal(await page(`${query(remainingTile + ' strong')}.textContent`), '50')
  assert.equal(await page(`document.querySelectorAll(${quote(resultRows)}).length`), 24)
  const catalogExport = '[data-catalog-csv]'
  const catalogFile = () => page(`(() => {
    const link = ${query(catalogExport)}
    return { filename: link.download, csv: decodeURIComponent(link.href.split(',')[1]) }
  })()`)
  const exported = await catalogFile()
  assert.equal(exported.filename, 'careops-capabilities-patientAccess-remaining.csv')
  const [header, ...rows] = exported.csv.trimEnd().split('\r\n')
  assert.equal(header, 'requirement_id,title,area,coverage,source_page')
  assert.equal(rows.length, 50)
  assert.ok(rows.every(row => /,(partial|planned),\d+$/.test(row)))
  await click('.capability-results [data-page=next]')
  await wait("location.hash.includes('page=2') && document.querySelector('#view[aria-busy=false]')")
  assert.deepEqual(await catalogFile(), exported)
  await verifyDownload(catalogExport, exported.filename, exported.csv)
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
  await click('[data-language]')
  await visible(remainingTile + '[aria-current=page]')
  assert.equal(await page(`${query(remainingTile + ' .badge')}.textContent`), 'المتبقي للتنفيذ')
  await checkpoint('capability-catalog-remaining')
  await go('capabilities?coverage=remaining', areaSummary + ' summary')
  await click(areaSummary + ' summary')
  await visible(areaSummary + ' .activity-list [data-catalog-remaining-area=patientAccess]')
  await checkpoint('capability-catalog-area-summary')
}

async function providerDirectory(lang, width, height) {
  const add = '[data-provider-service=cardiology]:not([data-edit-provider])'
  const form = '#provider-form'
  const name = lang === 'ar' ? 'مقدم رعاية تجريبي للقلب' : 'Synthetic Cardiology Provider'
  const search = '#service-filters [name=q]'
  await start(lang, width, height)
  await signIn('coordinator')
  await go('directory', add)
  await openDialog(add, form)
  await fill(form + ' [name=nameEn]', lang === 'ar' ? 'Synthetic Arabic Directory Provider' : name)
  await fill(form + ' [name=nameAr]', lang === 'ar' ? name : 'طبيب تجريبي')
  await fill(form + ' [name=roleEn]', 'Cardiology specialist')
  await fill(form + ' [name=roleAr]', 'اختصاصي أمراض القلب')
  await click(form + ' [name=published]')
  await submit(form)
  const newProfileFocused = `document.activeElement.matches('[data-edit-provider]') &&
    document.activeElement.closest('[data-directory-provider]').textContent.includes(${quote(name)})`
  await wait(newProfileFocused)
  const id = await page('document.activeElement.dataset.editProvider')
  const provider = `[data-directory-provider="${id}"]`
  await signOut()
  await signIn('patient')
  await go('directory', provider)
  assert.ok((await page(`${query(provider)}.textContent`)).includes(name))
  assert.equal(await page(`Boolean(${query(provider + ' button')})`), false)
  await fill(search, name)
  await page(`${query(search)}.dispatchEvent(new Event('input', { bubbles: true }))`)
  assert.equal(await page("document.querySelectorAll('.service-profile:not([hidden])').length"), 1)
  await checkpoint(`provider-directory-${lang}`, lang === 'en')
  await signOut()
  await signIn('coordinator')
  await go('directory', provider + ' button')
  await openDialog(provider + ' button', form)
  await click(form + ' [name=published]')
  await submit(form)
  await wait(`${query(provider + ' small')} && !document.querySelector('#dialog').open`)
  await signOut()
  await signIn('patient')
  await go('directory', search)
  assert.equal(await page(`Boolean(${query(provider)})`), false)
  console.log(JSON.stringify({ name: 'provider-directory-verified', lang, width }))
}

async function referralRouting(lang, width, height) {
  const summary = '[data-routing-summary]'
  const rule = '[data-routing-service=cardiology]'
  const trigger = summary + ' [data-referral-routing=cardiology]'
  const form = '#referral-routing-form'
  const assignee = form + ' select[name=assignee]'
  const intake = '[data-new][data-service=cardiology]'
  const rows = width < 600 ? '.referral-list' : 'table'
  await start(lang, width, height)
  await signIn('reviewer')
  await go('directory', trigger)
  await openDialog(trigger, form)
  const owner = await page(`Array.from(${query(assignee)}.options).find(option => option.value.endsWith('-coordinator')).value`)
  await fill(assignee, owner)
  await checkpoint(`referral-routing-${lang}`, lang === 'en')
  await submit(form)
  await wait(`!${query('#dialog')}.open`)
  await visible(rule + '[data-routing-status=active]')
  await openDialog(trigger, form)
  assert.equal(await page(`${query(assignee)}.value`), owner)
  await close()
  // Exercise the unavailable-owner presentation while keeping the real intake route active.
  await page(`(() => {
    const original = window.fetch
    window.restoreRoutingFetch = () => { window.fetch = original }
    window.fetch = async (url, options) => {
      const response = await original(url, options)
      if (!response.ok || !['/api/referral-routing/summary', '/api/operations'].includes(url)) return response
      const result = await response.json()
      if (url === '/api/operations') return Response.json({ ...result, unavailableRoutingOwners: 1 })
      return Response.json({ ...result, unavailable: 1, rows: result.rows.map(row => row.service === 'orthopedics'
        ? { ...row, owner: null, status: 'unavailable' } : row) })
    }
  })()`)
  const reminder = 'a[href="#directory?section=routing"]'
  await go('overview', reminder)
  await click(reminder)
  const unavailable = '[data-routing-service=orthopedics]'
  await visible(unavailable + '[data-routing-status=unavailable]')
  assert.equal(await page('document.activeElement.id'), 'referral-routing-summary-title')
  assert.equal(await page(`${query(summary + ' [data-routing-service]')}.dataset.routingService`), 'orthopedics')
  await checkpoint(`routing-overview-${lang}`, lang === 'en')
  await page('window.restoreRoutingFetch()')
  const search = '#service-filters [name=q]'
  await fill(search, 'cardiology')
  await page(`${query(search)}.dispatchEvent(new Event('input', { bubbles: true }))`)
  await click('[data-refresh-referral-routing]')
  await visible(unavailable + '[data-routing-status=unassigned]')
  assert.equal(await page(`${query(search)}.value`), 'cardiology')
  await signOut()
  await signIn('patient')
  await go('queue', rows + ' [data-open]')
  const beforeIntake = await page(`Array.from(document.querySelectorAll(${quote(rows + ' [data-open]')}), row => row.dataset.open)`)
  await go('directory', intake)
  assert.equal(await page(`Boolean(${query(trigger)})`), false)
  await openDialog(intake, '#new-referral')
  await fill('#new-referral textarea', lang === 'ar' ? 'طلب تجريبي لاختبار التوجيه' : 'Synthetic referral routing check')
  await submit('#new-referral')
  await visible(rows + ' [data-open]')
  const reference = await page(`Array.from(document.querySelectorAll(${quote(rows + ' [data-open]')}), row => row.dataset.open)
    .find(id => !${quote(beforeIntake)}.includes(id))`)
  assert.match(reference, /^[a-f0-9-]{36}$/)
  await signOut()
  await signIn('coordinator')
  await go('queue?ownership=mine&q=' + reference, '[data-queue-referral="' + reference + '"]')
  await go('directory', '[data-edit-service=cardiology]')
  assert.equal(await page(`Boolean(${query(trigger)})`), false)
  await signOut()
  await signIn('reviewer')
  await go('directory', trigger)
  await openDialog(trigger, form)
  await fill(assignee, '')
  await submit(form)
  await wait(`!${query('#dialog')}.open`)
  await visible(rule + '[data-routing-status=unassigned]')
  console.log(JSON.stringify({ name: 'referral-routing-verified', lang, width }))
}

async function routingRecovery(demoDb, lang, width, height, useClaim = false) {
  const service = 'endocrinology'
  const rule = `[data-routing-summary] [data-referral-routing=${service}]`
  const routingForm = '#referral-routing-form'
  const defaultOwner = routingForm + ' [name=assignee]'
  const intake = `[data-new][data-service=${service}]`
  const dashboardRoute = '#queue?attention=routing-missed&sort=receivedOldest'
  const route = `#queue?service=${service}&attention=routing-missed&sort=receivedOldest`
  const serviceLink = `[data-routing-recovery-service=${service}]`
  const agedLink = `[data-routing-recovery-24h=${service}]`
  const agedRoute = `#queue?service=${service}&attention=routing-missed-24h&sort=receivedOldest`
  const rows = width < 600 ? '.referral-list' : 'table'
  await start(lang, width, height)
  await signIn('reviewer')
  await go('directory', rule)
  await openDialog(rule, routingForm)
  const coordinator = await page(`Array.from(${query(defaultOwner)}.options).find(option => option.value.endsWith('-coordinator')).value`)
  await fill(defaultOwner, coordinator)
  await submit(routingForm)
  await wait(`!${query('#dialog')}.open`)
  await signOut()
  const db = new DatabaseSync(demoDb, { timeout: 5000 })
  let reference
  try {
    assert.equal(db.prepare('SELECT mode FROM instance').get()?.mode, 'demo')
    if (!useClaim) {
      const historical = db.prepare(`SELECT id,facility,service FROM referrals
        WHERE facility='meridian' AND service=? ORDER BY status='approved' DESC,id LIMIT 2`)
      const [missed, assigned] = historical.all('general')
      const [assignedOrthopedics] = historical.all('orthopedics')
      const earlier = new Date(Date.now() - 35 * 86400000).toISOString()
      const event = db.prepare(`INSERT INTO audit(facility,actor,action,referral,occurred,service)
        VALUES(?,'referral-routing',?,?,?,?)`)
      event.run(missed.facility, 'referral_routing_missed', missed.id, earlier, missed.service)
      for (const row of [assigned, assignedOrthopedics]) {
        event.run(row.facility, 'referral_owner_routed', row.id, earlier, row.service)
      }
    }
    const toggle = db.prepare("UPDATE users SET active=? WHERE id=? AND issuer='demo' AND role='coordinator'")
    assert.equal(toggle.run(0, coordinator).changes, 1)
    try {
      await signIn('patient')
      await go('queue', rows + ' [data-open]')
      const before = await page(`Array.from(document.querySelectorAll(${quote(rows + ' [data-open]')}), row => row.dataset.open)`)
      await go('directory', intake)
      await openDialog(intake, '#new-referral')
      await fill('#new-referral textarea', lang === 'ar' ? 'إحالة تجريبية لقائمة الاسترداد' : 'Synthetic missed routing referral')
      await submit('#new-referral')
      await visible(rows + ' [data-open]')
      reference = await page(`Array.from(document.querySelectorAll(${quote(rows + ' [data-open]')}), row => row.dataset.open)
        .find(id => !${quote(before)}.includes(id))`)
      assert.match(reference, /^[a-f0-9-]{36}$/)
      const received = new Date(Date.now() - 25 * 3600000).toISOString()
      assert.equal(db.prepare('UPDATE referrals SET created=? WHERE id=?').run(received, reference).changes, 1)
      await signOut()
    } finally {
      toggle.run(1, coordinator)
    }
  } finally {
    db.close()
  }
  await signIn('reviewer')
  await go('directory', rule)
  await openDialog(rule, routingForm)
  const reviewer = await page(`Array.from(${query(defaultOwner)}.options).find(option => option.value.endsWith('-reviewer')).value`)
  const reviewerName = await page(`Array.from(${query(defaultOwner)}.options).find(option => option.value === ${quote(reviewer)}).textContent.split('·')[0].trim()`)
  await fill(defaultOwner, reviewer)
  await submit(routingForm)
  await wait(`!${query('#dialog')}.open`)
  const shortcut = `a[href="${dashboardRoute}"]`
  await go('overview', shortcut)
  const report = '[data-routing-report]'
  const reportRows = width < 600 ? '.activity-list li' : 'tbody tr'
  const entry = `${report} ${reportRows}:has([data-routing-report-service=${service}])`
  await visible(entry)
  if (!useClaim) {
    await go('overview?replyDays=7&replyService=cardiology', report + ' [data-routing-period="30"][aria-current=page]')
    const header = 'service,routed_at_intake,missed_at_intake,misses_cleared,misses_open,period_days,from_utc,as_of_utc,previous_missed_at_intake,change_in_misses,previous_from_utc,previous_until_utc_exclusive,previous_routed_at_intake,miss_rate_percent,previous_miss_rate_percent'
    for (const days of [7, 90, 30]) {
      const period = report + ` [data-routing-period="${days}"]`
      await click(period)
      await wait(`${query(period)}?.getAttribute('aria-current') === 'page' && document.activeElement === ${query(period)}`)
      await visible(entry)
      const exported = '[data-routing-report-csv]'
      const filename = `careops-routing-outcomes-${days}d.csv`
      assert.equal(await page(`${query(exported)}.download`), filename)
      assert.equal(await page("new URLSearchParams(location.hash.split('?')[1]).get('replyService')"), 'cardiology')
      const selection = await page(`(() => {
        const panel = ${query(report)}
        const [from, asOf, previousFrom, previousUntil] = Array.from(panel.querySelectorAll('time'), item => item.dateTime)
        const records = Array.from(panel.querySelectorAll(${quote(reportRows)}), row => {
          const service = row.querySelector('[data-routing-report-service]').dataset.routingReportService
          const counts = ['routed', 'missed', 'cleared', 'open'].map(key => Number(row.querySelector('[data-routing-report-' + key + ']').textContent))
          const [previous, change] = ['previous', 'change'].map(key => Number(row.querySelector('[data-routing-report-' + key + ']').textContent))
          const priorRouted = ${days} === 30 && ['general', 'orthopedics'].includes(service) ? 1 : 0
          const percent = (missed, attempts) => attempts ? (missed / attempts * 100).toFixed(1) : ''
          const currentRate = percent(counts[1], counts[0] + counts[1])
          const previousRate = percent(previous, priorRouted + previous)
          return [service, ...counts, ${days}, from, asOf, previous, change, previousFrom, previousUntil,
            priorRouted, currentRate, previousRate].join(',')
        })
        return { from, asOf, previousFrom, previousUntil, records }
      })()`)
      assert.equal(Date.parse(selection.asOf) - Date.parse(selection.from), days * 86400000)
      assert.equal(selection.previousUntil, selection.from)
      assert.equal(Date.parse(selection.previousUntil) - Date.parse(selection.previousFrom), days * 86400000)
      if (days === 30) {
        assert.ok(selection.records.includes([
          'general', 0, 0, 0, 0, days, selection.from, selection.asOf, 1, -1, selection.previousFrom, selection.previousUntil, 1, '', '50.0'
        ].join(',')))
        assert.ok(selection.records.includes([
          'orthopedics', 0, 0, 0, 0, days, selection.from, selection.asOf, 0, 0, selection.previousFrom, selection.previousUntil, 1, '', '0.0'
        ].join(',')))
        const summary = key => page(`${query(`[data-routing-rate=${key}]`)}.textContent.trim()`)
        assert.equal(await summary('previous'), '33.3%')
        await checkpoint('routing-miss-rates-en', true, report)
      }
      const expectedCsv = [header, ...selection.records].join('\r\n') + '\r\n'
      await verifyDownload(exported, filename, expectedCsv)
    }
    const serviceForm = '#routing-report-filters'
    const servicePicker = serviceForm + ' select'
    const general = `${report} ${reportRows}:has([data-routing-report-service=general])`
    await fill(servicePicker, 'general')
    await submit(serviceForm)
    await wait(`location.hash.includes('routingService=general') && document.activeElement === ${query(servicePicker)}`)
    await visible(general)
    assert.equal(await page(`document.querySelectorAll(${quote(report + ' ' + reportRows)}).length`), 1)
    const csvLink = '[data-routing-report-csv]'
    const selected = await page(`(() => {
      const link = ${query(csvLink)}
      const [from, asOf, previousFrom] = Array.from(${query(report)}.querySelectorAll('time'), item => item.dateTime)
      return { filename: link.download, from, asOf, previousFrom }
    })()`)
    const generalCsv = [header, ['general', 0, 0, 0, 0, 30, selected.from, selected.asOf, 1, -1,
      selected.previousFrom, selected.from, 1, '', '50.0'].join(',')].join('\r\n') + '\r\n'
    assert.equal(await page(`${query('[data-routing-rate=current]')}.textContent.trim()`), 'No attempts')
    assert.equal(await page(`${query('[data-routing-rate=previous]')}.textContent.trim()`), '50%')
    assert.equal(await page(`${query(general + ' [data-service-rate=previous]')}.textContent.trim()`), '50%')
    assert.equal(selected.filename, 'careops-routing-outcomes-30d-general.csv')
    await verifyDownload(csvLink, selected.filename, generalCsv)
    await checkpoint('routing-report-service-en', true, report)
    const quarter = '[data-routing-period="90"]'
    await click(quarter)
    await wait(`${query(quarter)}?.getAttribute('aria-current') === 'page'`)
    assert.equal(await page(`${query(servicePicker)}.value`), 'general')
    assert.equal(await page(`${query(csvLink)}.download`), 'careops-routing-outcomes-90d-general.csv')
    await fill(servicePicker, '')
    await submit(serviceForm)
    await visible(entry)
    assert.equal(await page(`${query(servicePicker)}.value`), '')
  }
  const reportValue = key => page(`${query(entry + ' [data-routing-report-' + key + ']')}.textContent.trim()`)
  const localized = value => page(`new Intl.NumberFormat(document.documentElement.lang).format(${value})`)
  assert.equal(await reportValue('open'), await localized(1))
  const priorCleared = await reportValue('cleared')
  const missed = await reportValue('missed')
  if (lang === 'ar') {
    const period = report + ' [data-routing-period="90"]'
    await click(period)
    await wait(`${query(period)}?.getAttribute('aria-current') === 'page'`)
    assert.equal(await page(`${query('[data-routing-report-csv]')}.download`), 'careops-routing-outcomes-90d.csv')
    await visible('[data-routing-rate=current]')
    assert.equal(await page(`getComputedStyle(${query('[data-routing-rate=current]')}).direction`), 'rtl')
  }
  await checkpoint(`routing-report-${lang}`, lang === 'en' && !useClaim, report)
  const drilldown = entry + ' a[data-routing-report-open]'
  const reportWindow = await page(`Array.from(${query('[data-routing-current-window]')}.querySelectorAll('time'), time => time.dateTime)`)
  await click(drilldown)
  const queueWindow = '[data-routing-queue-window]'
  await visible(queueWindow)
  assert.deepEqual(await page(`Array.from(${query(queueWindow)}.querySelectorAll('time'), time => time.dateTime)`), reportWindow)
  assert.equal(await page('document.activeElement.id'), 'routing-recovery-title')
  const queueReference = `${rows} [data-queue-referral="${reference}"]`
  await visible(queueReference)
  await click(queueReference)
  await visible('[data-back-to-queue]')
  await click('[data-back-to-queue]')
  await visible(queueReference)
  await checkpoint(`routing-report-open-misses-${lang}`, lang === 'en' && !useClaim)
  await click('[data-back-to-routing-report]')
  await visible(drilldown)
  assert.equal(await page(`${query('#routing-report-filters select')}.value`), service)
  await visible('[data-routing-count=missed]')
  const agedCount = '[data-routing-count=missed24h]'
  assert.ok(await page(`${query(agedCount)}.textContent.trim() === new Intl.NumberFormat(document.documentElement.lang).format(1)`))
  await go('directory?section=routing', serviceLink)
  assert.equal(await page(`${query(serviceLink)}.getAttribute('href')`), route)
  assert.ok(await page(`${query(serviceLink + ' strong')}.textContent === new Intl.NumberFormat(document.documentElement.lang).format(1)`))
  await checkpoint(`routing-missed-by-service-${lang}`, lang === 'en')
  await visible(agedLink)
  assert.equal(await page(`${query(agedLink)}.getAttribute('href')`), agedRoute)
  const oldestLink = `[data-routing-oldest=${service}]`
  const timestamp = '[data-routing-snapshot]'
  const exporting = '[data-routing-csv]'
  const asOf = await page(`${query(timestamp)}.dateTime`)
  const received = await page(`${query(oldestLink + ' time')}.dateTime`)
  assert.equal(await page(`${query(oldestLink)}.getAttribute('href')`), route + '&referral=' + reference)
  const csv = [
    'service,routing_status,missed_referrals,oldest_received_utc,snapshot_utc,missed_referrals_24h_or_more',
    [service, 'active', 1, received, asOf, 1].join(','),
    ...['cardiology', 'orthopedics', 'neurology', 'general'].map(other => [other, 'unassigned', 0, '', asOf, 0].join(','))
  ].join('\r\n') + '\r\n'
  await verifyDownload(exporting, 'careops-routing-backlog.csv', csv)
  await checkpoint(`routing-backlog-snapshot-${lang}`, lang === 'en')
  await click(serviceLink)
  const affected = `${rows} [data-queue-referral="${reference}"]`
  await visible(affected)
  await checkpoint(`routing-recovery-${lang}`, lang === 'en')
  const returnLink = '[data-back-to-routing-rules]'
  await click(returnLink)
  await visible(oldestLink)
  await click(oldestLink)
  await visible(`[data-referral-panel="${reference}"]`)
  await click(returnLink)
  await visible(agedLink)
  await click(agedLink)
  await visible(affected)
  await checkpoint(`routing-waiting-24h-${lang}`, lang === 'en')
  if (useClaim) {
    const claim = `${rows} [data-claim-referral="${reference}"]`
    await visible(claim)
    await checkpoint(`routing-claim-${lang}`, lang === 'en')
    await click(claim)
  } else {
    await click(affected)
    const recoveryForm = '#routing-recovery-form'
    await visible(recoveryForm + ' button')
    assert.equal(await page(`${query(recoveryForm + ' bdi')}.textContent`), reviewerName)
    await visible('#ownership-form [name=assignee]')
    await checkpoint(`routing-default-recovery-${lang}`, lang === 'en')
    await submit(recoveryForm)
  }
  await wait(`location.hash === ${quote(agedRoute)} && !${query(affected)} &&
    document.activeElement.id === 'routing-recovery-title'`)
  await visible(returnLink)
  await click(returnLink)
  const serviceRow = `[data-routing-service=${service}]`
  await visible(serviceRow + ' [data-routing-recovery-clear]')
  assert.equal(await page(`Boolean(${query(serviceLink)}) || Boolean(${query(oldestLink)}) || Boolean(${query(agedLink)})`), false)
  const afterCsv = await page(`decodeURIComponent(${query(exporting)}.getAttribute('href').split(',')[1])`)
  assert.ok(afterCsv.split('\r\n').includes([service, 'active', 0, '', await page(`${query(timestamp)}.dateTime`), 0].join(',')))
  await go('overview', shortcut)
  await visible(entry)
  assert.equal(await reportValue('open'), await localized(0))
  assert.equal(await reportValue('missed'), missed)
  assert.notEqual(await reportValue('cleared'), priorCleared)
  const count = '[data-routing-count=missed]'
  assert.ok(await page(`${query(count)}.textContent.trim() === new Intl.NumberFormat(document.documentElement.lang).format(0)`))
  await go('queue?q=' + reference + '&ownership=mine', affected)
  const scenario = useClaim ? 'routing-claim-verified' : 'routing-default-recovery-verified'
  console.log(JSON.stringify({ name: scenario, lang, width }))
}

async function guidedReferral(lang, width, height) {
  const started = Date.now()
  const step = name => `[data-guide-stage="${name}"]`
  const guide = 'a[href="#demo-guide"]'
  await start(lang, width, height)
  await click('a[href$="#demo-guide"]')
  await visible('[data-guide-signin]')
  assert.equal(await page("document.querySelector('#demo-form').elements.audience.value"), 'patient')
  await click('[data-demo-continue]')
  await visible(step('create'))
  assert.equal(await page('document.activeElement.id'), 'guide-step-title')
  assert.equal(await page("document.querySelectorAll('[aria-current=step]').length"), 1)
  await click('[data-guide-review-action=start]')
  await visible('[data-guide-review=running]')
  await openDialog('[data-guide-create]', '#new-referral')
  assert.equal(await page("document.querySelector('#new-referral select').value"), 'cardiology')
  assert.ok(await page("document.querySelector('#new-referral textarea').value"))
  await submit('#new-referral')
  await visible(step('clarify'))
  const ref = await page("document.querySelector('[data-guide-reference]').dataset.guideReference")
  const switchRole = async (role, stage) => {
    await click(`[data-guide-switch="${role}"]:not([data-guide-restart])`)
    await visible('[data-guide-signin]')
    assert.equal(await page("document.querySelector('#demo-form').elements.facility.value"), 'meridian')
    assert.equal(await page("document.querySelector('#demo-form').elements.audience.value"), role === 'patient' ? 'patient' : 'staff')
    if (role !== 'patient') assert.equal(await page("document.querySelector('#demo-form').elements.role.value"), role)
    await click('[data-demo-continue]')
    await visible(step(stage))
    assert.equal(await page("document.querySelector('[data-guide-reference]').dataset.guideReference"), ref)
  }
  await switchRole('coordinator', 'clarify')
  await visible('[data-guide-review=running]')
  await click('[data-guide-review-action=flag]')
  await visible('[data-guide-review-action=flag][disabled]')
  assert.equal(await page('document.activeElement.id'), 'guide-review-title')
  await openDialog(step('clarify') + ' [data-open]', 'details:has([data-transition=request_information]) > summary')
  await click('details:has([data-transition=request_information]) > summary')
  const question = lang === 'ar' ? 'ما الوقت المفضل؟' : 'What time do you prefer?'
  await fill('[data-transition=request_information] textarea', question)
  await submit('[data-transition=request_information]')
  await visible(step('reply'))
  const waitingForPatient = 'a:has([data-patient-response-count=pending])'
  await go('overview', waitingForPatient)
  assert.ok(await page(`${query(waitingForPatient + ' strong')}.textContent !== new Intl.NumberFormat(document.documentElement.lang).format(0)`))
  const needsFollowUp = 'a:has([data-patient-followup-count=pending])'
  await click(needsFollowUp)
  const dueFollowUp = `${width < 600 ? '.referral-list' : 'table'} [data-request-follow-up]`
  await visible(dueFollowUp)
  assert.equal(await page('location.hash'), '#queue?attention=patient-followup&sort=oldest')
  const dueRef = await page(`${query(dueFollowUp)}.dataset.referralMessages`)
  await visible('#request-follow-up-title')
  await checkpoint(`staff-requests-needing-follow-up-${lang}`, lang === 'en')
  await openDialog(dueFollowUp, '[data-message-request]')
  await fill('#message-form textarea', lang === 'ar' ? 'يرجى مراجعة الطلب.' : 'Please review the request.')
  await submit('#message-form')
  await wait(`!document.querySelector('#dialog').open && !${query(dueFollowUp + '[data-referral-messages="' + dueRef + '"]')}`)
  assert.equal(await page('location.hash'), '#queue?attention=patient-followup&sort=oldest')
  await go('overview', waitingForPatient)
  await click(waitingForPatient)
  const requestRows = `${width < 600 ? '.referral-list' : 'table'} [data-patient-request-sent]`
  await visible(requestRows)
  assert.equal(await page('location.hash'), '#queue?status=needs_info&sort=oldest')
  const requestTimes = await page(`Array.from(document.querySelectorAll(${quote(requestRows)}), el => el.dateTime)`)
  assert.deepEqual(requestTimes, [...requestTimes].sort())
  assert.ok(await page(`${query(requestRows)}.closest('tr, li').querySelector('[data-patient-response-wait]').textContent.trim()`))
  const requestRefresh = '[data-refresh-patient-requests]'
  const requestChecked = '[data-reply-review-checked]'
  const requestSearch = '#queue-filters [name=q]'
  await fill(requestSearch, 'abc123')
  const beforeRequestRefresh = await page(`${query(requestChecked)}.dateTime`)
  await click(requestRefresh)
  await wait(`${query(requestChecked)}.dateTime > ${quote(beforeRequestRefresh)}`)
  assert.equal(await page(`${query(requestSearch)}.value`), 'abc123')
  const requestSnapshot = await page(`${query(requestChecked)}.dateTime`)
  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = (url, options) => {
      if (!url.startsWith('/api/referrals?')) return fetchNormally(url, options)
      window.fetch = fetchNormally
      return Promise.resolve(new Response('{}', { status: 503 }))
    }
  })()`)
  await click(requestRefresh)
  await visible('#notice.visible.problem')
  await visible(requestRows)
  assert.equal(await page(`${query(requestChecked)}.dateTime`), requestSnapshot)
  const copyRequests = '[data-copy-clarification-queue-link]'
  await page(`(() => {
    history.replaceState(null, '', location.hash + '&q=abc123&page=2&referral=' + ${quote(ref)})
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async text => { window.copiedRequests = text } } })
  })()`)
  await click(copyRequests)
  const copiedRequests = await page('window.copiedRequests')
  assert.equal(copiedRequests, origin + '/#queue?status=needs_info&sort=oldest')
  await checkpoint(`staff-information-request-refresh-${lang}`, lang === 'en', requestRefresh)
  await signOut()
  await command('Page.navigate', { url: copiedRequests })
  await visible('[data-sign-reply-queue-context]')
  await signIn('coordinator')
  await visible(requestRows)
  assert.equal(await page('location.hash'), '#queue?status=needs_info&sort=oldest')
  await go(`queue?q=${ref}&status=needs_info&sort=oldest&referral=${ref}`, '[data-open-patient-request]')
  const waitingPanel = '[data-open-patient-request]'
  assert.equal(await page(`${query(waitingPanel + ' .entered')}.textContent`), question)
  assert.equal(await page(`${query(waitingPanel + ' time')}.dateTime`), await page(`${query(requestRows)}.dateTime`))
  await checkpoint(`staff-waiting-for-patient-${lang}`, lang === 'en', waitingPanel)
  const followUpQueue = `queue?q=${ref}&status=needs_info&sort=oldest`
  const followUpAction = `${width < 600 ? '.referral-list' : 'table'} [data-request-follow-up][data-referral-messages="${ref}"]`
  await go(followUpQueue, '.review-workspace:not(.has-selection) ' + followUpAction)
  const lastFollowUp = `${width < 600 ? '.referral-list' : 'table'} [data-last-request-follow-up="${ref}"] time`
  assert.equal(await page(`Boolean(${query(lastFollowUp)})`), false)
  await openDialog(followUpAction, '[data-message-request]')
  assert.equal(await page("document.querySelector('[data-message-request] .entered').textContent"), question)
  const message = lang === 'ar' ? 'يرجى مراجعة طلب المعلومات في الإحالة.' : 'Please check the information request in your referral.'
  await fill('#message-form textarea', message)
  await checkpoint(`staff-information-request-follow-up-${lang}`, lang === 'en')
  await submit('#message-form')
  await wait(`document.querySelector('#dialog .message-list')?.textContent.includes(${quote(message)})`)
  assert.equal(await page('location.hash'), '#' + followUpQueue)
  await close()
  await visible(lastFollowUp)
  assert.equal(await page(`document.activeElement === ${query(followUpAction)}`), true)
  const followUpTime = await page(`${query(lastFollowUp)}.dateTime`)
  await click(requestRefresh)
  await wait(`!${query(requestRefresh)}.hasAttribute('aria-disabled')`)
  assert.equal(await page(`${query(lastFollowUp)}.dateTime`), followUpTime)
  await checkpoint(`staff-last-follow-up-${lang}`, lang === 'en', lastFollowUp)
  await go('demo-guide', step('reply'))
  await switchRole('patient', 'reply')
  const deliveredFollowUp = await page(`fetch('/api/referrals/' + ${quote(ref)} + '/messages').then(r => r.json()).then(data => data.rows[0].text)`)
  assert.equal(deliveredFollowUp, message)
  await openDialog(step('reply') + ' [data-open]', '[data-transition=resubmit]')
  await visible('[data-referral-review-stage=needs_info]')
  await visible('[data-referral-appointment-stage=pending]')
  await visible('[data-referral-sharing-stage] .badge.not_granted')
  assert.equal(await page(`${query('#referral-request-text')}.textContent`), question)
  await close()
  await go('overview', '[data-open-referral-reply]')
  assert.equal(await page(`${query('[data-open-referral-reply]')}.dataset.open`), ref)
  await openDialog('[data-open-referral-reply]', '[data-transition=resubmit]')
  assert.equal(await page('document.activeElement.name'), 'response')
  assert.equal(await page("document.getElementById(document.activeElement.getAttribute('aria-describedby')).textContent"), question)
  assert.equal(await page("document.querySelector('#dialog').scrollWidth <= document.querySelector('#dialog').clientWidth"), true)
  await checkpoint(`patient-referral-reply-${lang}`, true)
  const reply = lang === 'ar' ? 'الفترة الصباحية' : 'Morning'
  await fill('[data-transition=resubmit] textarea', reply)
  await submit('[data-transition=resubmit]')
  const confirmation = '#dialog[open] [data-referral-reply-confirmation]'
  await visible(confirmation)
  assert.equal(await page('document.activeElement.id'), 'dialog-title')
  assert.equal(await page(`${query(confirmation + ' .ref')}.title`), ref)
  await checkpoint(`patient-referral-reply-confirmed-${lang}`, lang === 'en')
  await openDialog(confirmation + ' [data-open]', '[data-referral-reply-sent-at] time')
  assert.equal(await page("document.querySelector('#dialog .referral-summary .ref').title"), ref)
  assert.equal(await page("document.querySelector('[data-referral-review-stage]').dataset.referralReviewStage"), 'submitted')
  assert.ok(await page(`document.querySelector('.referral-history .timeline').textContent.includes(${quote(reply)})`))
  await close()
  await wait(`!document.querySelector('#dialog').open && ${query(`[data-open-referral-reply][data-open="${ref}"]`)} === null`)
  await go('demo-guide', step('approve'))
  await switchRole('reviewer', 'approve')
  const demoHeaders = async role => {
    const headers = { Origin: origin, 'Content-Type': 'application/json' }
    const response = await fetch(origin + '/auth/demo', {
      method: 'POST', headers, body: JSON.stringify({ role, facility: 'meridian' })
    })
    assert.equal(response.status, 200)
    return { ...headers, Cookie: response.headers.get('set-cookie').split(';')[0] }
  }
  const patientHeaders = await demoHeaders('patient')
  const coordinatorHeaders = await demoHeaders('coordinator')
  const postFixture = async (path, headers, data, expected = 200) => {
    const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(data) })
    assert.equal(response.status, expected, path)
  }
  const otherReferral = await page('crypto.randomUUID()')
  const otherTransition = '/api/referrals/' + otherReferral + '/transition'
  await postFixture('/api/referrals', patientHeaders, { id: otherReferral, service: 'neurology', reason: 'Synthetic second specialty case' }, 201)
  await postFixture(otherTransition, coordinatorHeaders, { version: 1, action: 'request_information', request: question })
  await postFixture(otherTransition, patientHeaders, { version: 2, action: 'resubmit', response: reply })
  const clarificationQueue = 'a:has([data-clarification-count=pending])'
  await go('overview', clarificationQueue)
  const formattedCount = value => page(`new Intl.NumberFormat(document.documentElement.lang).format(${value})`)
  assert.equal(await page(`${query(clarificationQueue + ' strong')}.textContent`), await formattedCount(2))
  const agedQueue = 'a:has([data-clarification-count=pending24h])'
  assert.equal(await page(`${query(agedQueue + ' strong')}.textContent`), await formattedCount(0))
  await checkpoint(`staff-clarifications-24h-${lang}`, lang === 'en', agedQueue)
  await click(agedQueue)
  await visible('[data-queue-page] .empty')
  assert.equal(await page('location.hash'), '#queue?attention=clarification-24h&sort=oldest')
  assert.equal(await page(`${query('#queue-filters [name=attention]')}.value`), 'clarification-24h')
  await visible('[data-refresh-clarifications]')
  await go('overview', clarificationQueue)
  const bySpecialty = '.clarification-service-summary'
  const serviceLink = service => `${bySpecialty} ${width < 600 ? '.activity-list' : 'table'} [data-clarification-service="${service}"]`
  await visible(serviceLink('cardiology'))
  await visible(serviceLink('neurology'))
  assert.equal(await page(`${query(serviceLink('cardiology'))}.closest('li, tr').querySelector('[data-service-reply-count]').textContent`), await formattedCount(1))
  const snapshot = await page("document.querySelector('[data-clarification-service-snapshot]').dateTime")
  const summaryRows = await Promise.all(['cardiology', 'neurology'].map(service => page(`(() => {
    const row = ${query(serviceLink(service))}.closest('li, tr')
    return row.querySelector('time').dateTime
  })()`)))
  const expectedSummary = [
    'specialty,pending_replies,oldest_reply_utc,oldest_wait_hours,snapshot_utc,pending_replies_24h',
    `cardiology,1,${summaryRows[0]},0,${snapshot},0`,
    `neurology,1,${summaryRows[1]},0,${snapshot},0`,
    ''
  ].join('\r\n')
  await verifyDownload('[data-clarification-service-csv]', 'careops-patient-replies-by-specialty.csv', expectedSummary)
  const agedService = `${bySpecialty} ${width < 600 ? '.activity-list' : 'table'} [data-clarification-service-24h=neurology]`
  assert.equal(await page(`${query(agedService)}.textContent`), await formattedCount(0))
  await checkpoint(`staff-clarification-service-aging-${lang}`, lang === 'en', bySpecialty)
  await click(agedService)
  await visible('[data-queue-page] .empty')
  assert.equal(await page('location.hash'), '#queue?service=neurology&attention=clarification-24h&sort=oldest')
  await go('overview', serviceLink('cardiology'))
  await click(serviceLink('cardiology'))
  await visible('[data-refresh-clarifications]')
  assert.equal(await page('location.hash'), '#queue?service=cardiology&attention=clarification&sort=oldest')
  assert.deepEqual(await page(`Array.from(new Set(Array.from(document.querySelectorAll('[data-queue-page] .ref'), el => el.title)))`), [ref])
  const claim = `${width < 600 ? '.referral-list' : 'table'} [data-claim-referral="${ref}"]`
  await visible(claim)
  await checkpoint(`staff-clarification-claim-${lang}`, lang === 'en', claim)
  await click(claim)
  const claimed = `${width < 600 ? '.referral-list' : 'table'} [data-queue-referral="${ref}"]`
  await wait(`!${query(claim)} && document.activeElement === ${query(claimed)}`)
  assert.equal(await page('location.hash'), '#queue?service=cardiology&attention=clarification&sort=oldest')
  const reviewerName = await page("fetch('/api/session').then(response => response.json()).then(session => session.user.name)")
  assert.equal(await page(`${query(claimed)}.closest('li, tr').querySelector('.queue-owner bdi').textContent`), reviewerName)
  const mine = '[data-clarification-ownership=mine]'
  const unassigned = '[data-clarification-ownership=unassigned]'
  const escalatedReplies = '[data-clarification-ownership=escalated]'
  await postFixture('/api/referrals/' + otherReferral + '/ownership', coordinatorHeaders,
    { version: 0, assignee: null, escalated: true })
  const displayedCount = selector => page(`${query(selector + ' strong')}.textContent`)
  const displayedRefs = () => page("Array.from(new Set(Array.from(document.querySelectorAll('[data-queue-page] .ref'), el => el.title)))")
  await go('overview', mine)
  assert.equal(await displayedCount(mine), await formattedCount(1))
  assert.equal(await displayedCount(unassigned), await formattedCount(1))
  assert.equal(await displayedCount(escalatedReplies), await formattedCount(1))
  await checkpoint(`staff-clarification-escalated-${lang}`, lang === 'en', bySpecialty)
  await click(mine)
  await visible(claimed)
  assert.equal(await page('location.hash'), '#queue?ownership=mine&attention=clarification&sort=oldest')
  assert.deepEqual(await displayedRefs(), [ref])
  await go('overview', unassigned)
  await click(unassigned)
  await visible(`${width < 600 ? '.referral-list' : 'table'} [data-queue-referral="${otherReferral}"]`)
  assert.equal(await page('location.hash'), '#queue?ownership=unassigned&attention=clarification&sort=oldest')
  assert.deepEqual(await displayedRefs(), [otherReferral])
  await go('overview', escalatedReplies)
  await click(escalatedReplies)
  const flaggedRow = width < 600 ? '.referral-list .escalation-tag' : 'table .escalation-tag'
  await visible('[data-queue-page] ' + flaggedRow)
  assert.equal(await page('location.hash'), '#queue?ownership=escalated&attention=clarification&sort=oldest')
  assert.deepEqual(await displayedRefs(), [otherReferral])
  const sharedQueue = 'queue?status=submitted&service=neurology&ownership=escalated&attention=clarification&receivedFrom=2000-01-01&receivedThrough=2099-12-31&sort=oldest'
  const copyQueue = '[data-copy-clarification-queue-link]'
  await go(sharedQueue, copyQueue)
  await page(`(() => {
    const url = new URL(location.href)
    url.searchParams.set('localView', 'private')
    url.hash += '&q=abc123&page=2&referral=' + ${quote(otherReferral)}
    history.replaceState(null, '', url)
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async text => { window.copiedClarifications = text } } })
  })()`)
  await click(copyQueue)
  const copiedQueue = await page('window.copiedClarifications')
  assert.equal(copiedQueue, origin + '/#' + sharedQueue)
  await page("navigator.clipboard.writeText = async () => { throw new Error('Clipboard unavailable') }")
  const manualQueue = '[data-clarification-queue-url]'
  await openDialog(copyQueue, manualQueue)
  assert.equal(await page(`${query(manualQueue)}.value`), copiedQueue)
  assert.equal(await page(`${query(manualQueue)}.selectionEnd`), copiedQueue.length)
  await checkpoint(`staff-clarification-share-${lang}`, lang === 'en')
  await close()
  await signOut()
  await command('Page.navigate', { url: copiedQueue })
  const sharedContext = '[data-sign-reply-queue-context]'
  await visible(sharedContext)
  await click('[name=audience][value=patient]')
  assert.equal(await page(`${query(sharedContext)}.checkVisibility()`), false)
  await signIn('reviewer')
  await visible('[data-queue-page] ' + flaggedRow)
  assert.equal(await page('location.hash'), '#' + sharedQueue)
  assert.deepEqual(await displayedRefs(), [otherReferral])
  await go('overview', '[data-oldest-clarification]')
  const oldestClarification = '[data-oldest-clarification]'
  await visible(oldestClarification)
  const oldestTime = await page(`${query(oldestClarification + ' time')}.dateTime`)
  await checkpoint(`staff-oldest-clarification-${lang}`, lang === 'en', oldestClarification)
  await click(oldestClarification)
  const latest = `[data-referral-panel="${ref}"] [data-latest-clarification]`
  await visible(latest)
  const record = `${width < 600 ? '.referral-list' : 'table'} a[href*="referral=${ref}"]`
  const queueTime = await page(`${query(record)}.closest('tr, li').querySelector('[data-clarification-received]').dateTime`)
  assert.ok(await page(`${query(record)}.closest('tr, li').querySelector('[data-clarification-wait]').textContent.trim()`))
  assert.equal(queueTime, oldestTime)
  assert.deepEqual(await page(`Array.from(${query(latest)}.querySelectorAll('.entered'), item => item.textContent)`), [question, reply])
  assert.equal(await page(`${query(latest + ' time')}.dateTime`), queueTime)
  await checkpoint(`staff-clarification-review-${lang}`, lang === 'en', latest)
  const filteredQueue = 'queue?service=cardiology&attention=clarification&sort=oldest'
  const refresh = '[data-refresh-clarifications]'
  const checked = '[data-reply-review-checked]'
  await go(filteredQueue, '.review-workspace:not(.has-selection) ' + refresh)
  const beforeRefresh = await page(`${query(checked)}.dateTime`)
  const search = '#queue-filters [name=q]'
  await fill(search, 'deadbeef')
  const nextReferral = await page('crypto.randomUUID()')
  const nextTransition = '/api/referrals/' + nextReferral + '/transition'
  await postFixture('/api/referrals', patientHeaders, { id: nextReferral, service: 'cardiology', reason: 'Synthetic review queue case' }, 201)
  await postFixture(nextTransition, coordinatorHeaders, { version: 1, action: 'request_information', request: question })
  await postFixture(nextTransition, patientHeaders, { version: 2, action: 'resubmit', response: reply })

  const nextRecord = `${width < 600 ? '.referral-list' : 'table'} a[href*="referral=${nextReferral}"]`
  assert.equal(await page(`Boolean(${query(nextRecord)})`), false)
  await click(refresh)
  await visible(nextRecord)
  const afterRefresh = await page(`${query(checked)}.dateTime`)
  assert.ok(afterRefresh > beforeRefresh)
  assert.equal(await page(`${query(search)}.value`), 'deadbeef')
  assert.equal(await page('location.hash'), '#' + filteredQueue)
  assert.equal(await page(`document.activeElement === ${query(refresh)}`), true)
  await checkpoint(`staff-clarification-refresh-${lang}`, lang === 'en', refresh)

  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = (url, options) => {
      if (!url.startsWith('/api/referrals?')) return fetchNormally(url, options)
      window.fetch = fetchNormally
      return Promise.resolve(new Response('{}', { status: 503 }))
    }
  })()`)
  await click(refresh)
  await visible('#notice.visible.problem')
  await visible(nextRecord)
  assert.equal(await page(`${query(checked)}.dateTime`), afterRefresh)
  assert.equal(await page(`${query(search)}.value`), 'deadbeef')
  await go(filteredQueue + '&referral=' + ref, latest)
  await click('[data-transition=approve] input')
  await submit('[data-transition=approve]')
  const nextReplyLink = '[data-next-clarification]'
  await visible(nextReplyLink)
  assert.equal(await page('location.hash'), '#' + filteredQueue)
  assert.equal(await page('document.activeElement.id'), 'clarification-outcome-title')
  assert.equal(await page(`${query('[data-clarification-outcome] .ref')}.title`), ref)
  assert.equal(await page(`${query(nextReplyLink)}.hash`), '#' + filteredQueue + '&referral=' + nextReferral)
  await checkpoint(`staff-clarification-outcome-${lang}`, lang === 'en', '[data-clarification-outcome]')
  await click(nextReplyLink)
  const nextPanel = `[data-referral-panel="${nextReferral}"]`
  await visible(nextPanel + ' [data-latest-clarification]')
  const requestForm = '[data-transition=request_information]'
  const requestText = requestForm + ' textarea'
  const requestToggle = `details:has(${requestForm}) > summary`
  const nextQuestion = lang === 'ar' ? 'أي يوم يناسبك؟' : 'Which day works for you?'
  await click(requestToggle)
  await fill(requestText, nextQuestion)
  if (await page(`${query(refresh)}.checkVisibility()`)) {
    const panelChecked = await page(`${query(checked)}.dateTime`)
    await click(refresh)
    await wait(`${query(checked)}.dateTime > ${quote(panelChecked)}`)
    assert.equal(await page(`${query(requestText)}.value`), nextQuestion)
    await visible(nextPanel + ' ' + requestText)
  }
  const correction = 'Synthetic correction from a second staff session'
  await postFixture(nextTransition, coordinatorHeaders, { version: 3, action: 'correct_service', service: 'neurology', rationale: correction })
  await submit(requestForm)
  const conflict = '[data-referral-conflict]'
  await visible(conflict)
  assert.equal(await page('document.activeElement.id'), 'referral-conflict-message')
  assert.equal(await page(`${query(requestText)}.value`), nextQuestion)
  assert.ok(await page(`Array.from(${query(nextPanel)}.querySelectorAll('.transition button[type=submit]')).every(button => button.disabled)`))
  assert.equal(await page('location.hash'), '#' + filteredQueue + '&referral=' + nextReferral)
  await checkpoint(`staff-referral-conflict-${lang}`, lang === 'en', conflict)
  await click('[data-reload-referral]')
  await wait(`${query(nextPanel + ' .referral-panel-body')}?.textContent.includes(${quote(correction)})`)
  assert.equal(await page('location.hash'), '#' + filteredQueue + '&referral=' + nextReferral)
  assert.equal(await page('document.activeElement.id'), 'referral-panel-title')
  assert.equal(await page(`Boolean(${query(conflict)})`), false)
  assert.equal(await page(`${query(requestText)}.value`), '')
  assert.equal(await page(`${query(requestForm + ' button')}.disabled`), false)
  await click(requestToggle)
  await fill(requestText, nextQuestion)
  await submit(requestForm)
  await visible('[data-clarification-outcome]')
  await visible('.queue-results .empty')
  assert.equal(await page('location.hash'), '#' + filteredQueue)
  assert.equal(await page('document.activeElement.id'), 'clarification-outcome-title')
  assert.equal(await page(`${query('[data-clarification-outcome] .ref')}.title`), nextReferral)
  assert.equal(await page(`Boolean(${query(nextReplyLink)})`), false)
  const refreshSnapshot = '[data-refresh-clarification-snapshot]'
  const snapshotTime = '[data-clarification-service-snapshot]'
  const snapshotCsv = '[data-clarification-service-csv]'
  await go('overview', refreshSnapshot)
  const previousSnapshot = await page(`${query(snapshotTime)}.dateTime`)
  const previousCsv = await page(`${query(snapshotCsv)}.href`)
  assert.equal(await page(`${query(clarificationQueue + ' strong')}.textContent`), await formattedCount(1))
  await postFixture(otherTransition, coordinatorHeaders, { version: 3, action: 'request_information', request: question })
  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = (url, options) => {
      if (url !== '/api/operations') return fetchNormally(url, options)
      window.fetch = fetchNormally
      return Promise.resolve(new Response('{}', { status: 503 }))
    }
  })()`)
  await click(refreshSnapshot)
  await visible('#notice.visible.problem')
  assert.equal(await page(`${query(snapshotTime)}.dateTime`), previousSnapshot)
  assert.equal(await page(`${query(snapshotCsv)}.href`), previousCsv)
  assert.equal(await page(`${query(clarificationQueue + ' strong')}.textContent`), await formattedCount(1))
  await click(refreshSnapshot)
  await visible(bySpecialty + ' .empty')
  assert.equal(await displayedCount(escalatedReplies), await formattedCount(0))
  assert.ok(await page(`${query(snapshotTime)}.dateTime > ${quote(previousSnapshot)}`))
  assert.equal(await page(`Boolean(${query(oldestClarification)} || ${query(snapshotCsv)})`), false)
  assert.equal(await page(`${query(clarificationQueue + ' strong')}.textContent`), await formattedCount(0))
  assert.equal(await page(`document.activeElement === ${query(refreshSnapshot)}`), true)
  await postFixture(otherTransition, patientHeaders, { version: 4, action: 'resubmit', response: reply })
  await click(refreshSnapshot)
  await visible(snapshotCsv)
  await visible(serviceLink('neurology'))
  assert.equal(await page(`${query(clarificationQueue + ' strong')}.textContent`), await formattedCount(1))
  assert.equal(await displayedCount(mine), await formattedCount(0))
  assert.equal(await displayedCount(unassigned), await formattedCount(1))
  assert.equal(await displayedCount(escalatedReplies), await formattedCount(1))
  assert.ok(await page(`${query(oldestClarification)}.hash.endsWith(${quote('referral=' + otherReferral)})`))
  const newSnapshot = await page(`${query(snapshotTime)}.dateTime`)
  const newOldest = await page(`${query(oldestClarification + ' time')}.dateTime`)
  await verifyDownload(snapshotCsv, 'careops-patient-replies-by-specialty.csv', [
    'specialty,pending_replies,oldest_reply_utc,oldest_wait_hours,snapshot_utc,pending_replies_24h',
    `neurology,1,${newOldest},0,${newSnapshot},0`, ''
  ].join('\r\n'))
  await postFixture(otherTransition, coordinatorHeaders, { version: 5, action: 'request_information', request: question })
  await go('demo-guide', step('book'))
  await switchRole('patient', 'book')
  await click(step('book') + ' summary')
  await visible(step('book') + ' details[open] p')
  await openDialog(step('book') + ' [data-schedule-action=book]', 'select[name=slot]')
  const select = '#dialog select[name=slot]'
  const firstSlot = await page(`${query(select)}.options[1].value`)
  const changeSlot = action => fetch(origin + '/api/appointment-slots', {
    method: 'POST', headers: coordinatorHeaders, body: JSON.stringify({ id: firstSlot, action })
  })
  assert.equal((await changeSlot('close')).status, 200)
  await fill(select, firstSlot)
  await submit('#dialog .schedule-form')
  await visible('[data-schedule-refreshed]')
  assert.equal(await page(`Array.from(${query(select)}.options).some(option => option.value === ${quote(firstSlot)})`), false)
  const replacement = await page(`${query(select)}.options[1].value`)
  await fill(select, replacement)
  await submit('#dialog .schedule-form')
  await visible('#selected-appointment-title')
  assert.equal((await changeSlot('reopen')).status, 200)
  const booked = await page("new URLSearchParams(location.hash.split('?')[1]).get('appointment')")
  const layout = width > 600 ? 'table' : '.referral-list'
  const patientReferral = `${layout} [data-open="${ref}"]`
  await go('queue', patientReferral)
  await openDialog(patientReferral, '[data-referral-appointment-stage=booked]')
  await visible('[data-referral-review-stage=approved]')
  assert.equal(await page("document.querySelector('#dialog').scrollWidth <= document.querySelector('#dialog').clientWidth"), true)
  await checkpoint(`patient-referral-progress-${lang}`, true)
  await click('[data-referral-booking-link]')
  await visible('#selected-appointment-title')
  assert.equal(await page('location.hash'), '#appointments?appointment=' + booked)
  await click(guide)
  await visible(step('consent'))
  await openDialog(step('consent') + ' [data-guide-exchange]', '#exchange-form')
  await click('#exchange-form input')
  await submit('#exchange-form')
  await visible('#dialog .badge.granted')
  await openDialog('#dialog [data-open]', '[data-referral-sharing-stage] .badge.granted')
  await close()
  await visible(step('deliver'))
  await switchRole('reviewer', 'deliver')
  await click(step('deliver') + ' summary')
  await visible(step('deliver') + ' details[open] p')
  await openDialog(step('deliver') + ' [data-guide-exchange]', '#exchange-form')
  await click('#exchange-form input[required]')
  const practice = '#exchange-form [name=simulateUnconfirmed]'
  await visible(practice)
  if (lang === 'en') {
    await click(practice)
    await submit('#exchange-form')
    await visible('#dialog .badge.retryable')
    assert.equal(await page(`Boolean(${query(practice)})`), false)
    await close()
    const filteredQueue = 'exchange?status=retryable&ref='
    const exactLink = step('deliver') + ` a[href="#${filteredQueue}${ref}"]`
    await visible(exactLink)
    await click(exactLink)
    const referralInQueue = `.table-scroll [data-referral-exchange="${ref}"]`
    await visible(referralInQueue)
    const refFilter = '#exchange-filters input[name=ref]'
    assert.equal(await page(`${query(refFilter)}.value`), ref)
    await go(filteredQueue + ref + '&page=2', '[data-page=previous]:enabled')
    await click('[data-page=previous]')
    await visible(referralInQueue)
    assert.equal(await page('location.hash'), '#' + filteredQueue + ref)
    const notice = '[data-delivery-attention] a[href="#exchange?status=retryable"]'
    const consentNotice = value => `[data-delivery-attention] a[href="#exchange?status=retryable&consent=${value}"]`
    const consentCount = value => page(`Number(${query(`[data-exchange-consent-count=${value}]`)}.textContent)`)
    await go('overview', consentNotice('granted'))
    assert.deepEqual([await consentCount('granted'), await consentCount('needed')], [1, 0])
    await click(consentNotice('granted'))
    await visible(referralInQueue)
    assert.equal(await page('location.hash'), '#exchange?status=retryable&consent=granted')
    await go('overview', notice)
    await click(notice)
    await visible(referralInQueue)
    const shortRef = ref.slice(0, 8)
    await fill(refFilter, '#' + shortRef.toUpperCase())
    await submit('#exchange-filters')
    await wait(`location.hash === ${quote('#' + filteredQueue + shortRef)} && document.querySelector('#view[aria-busy=false]')`)
    await visible(referralInQueue)
    assert.equal(await page(`${query('[data-clear-exchange-ref]')}.hash`), '#exchange?status=retryable')
    const consentSelect = '#exchange-filters select[name=consent]'
    const patientHeaders = { Origin: origin, 'Content-Type': 'application/json' }
    const patientSession = await fetch(origin + '/auth/demo', {
      method: 'POST', headers: patientHeaders, body: JSON.stringify({ role: 'patient', facility: 'meridian' })
    })
    assert.equal(patientSession.status, 200)
    patientHeaders.Cookie = patientSession.headers.get('set-cookie').split(';')[0]
    const exchange = origin + '/api/referrals/' + ref + '/exchange'
    const consentSnapshot = await fetch(exchange, { headers: patientHeaders })
    assert.equal(consentSnapshot.status, 200)
    const { recipient, consent } = await consentSnapshot.json()
    const changeConsent = async (action, version) => {
      const response = await fetch(exchange, {
        method: 'POST', headers: patientHeaders,
        body: JSON.stringify({ action, version, recipient: recipient.key, confirm: true })
      })
      assert.equal(response.status, 200)
      return response.json()
    }
    const refreshDeliveries = '[data-refresh-exchange-snapshot]'
    const checkedTime = '[data-exchange-snapshot-time]'
    await go('overview', consentNotice('granted'))
    const priorChecked = await page(`${query(checkedTime)}.dateTime`)
    const reportFilter = '#reply-service-filters select[name=replyService]'
    await fill(reportFilter, 'neurology')
    const withdrawn = await changeConsent('withdraw', consent.version)
    await page(`(() => {
      const fetchNormally = window.fetch
      window.fetch = (url, options) => {
        if (url !== '/api/exchange/summary') return fetchNormally(url, options)
        window.fetch = fetchNormally
        return Promise.resolve(Response.json({ error: 'server_error' }, { status: 503 }))
      }
    })()`)
    await click(refreshDeliveries)
    await visible('#notice.visible.problem')
    assert.equal(await page(`${query(checkedTime)}.dateTime`), priorChecked)
    assert.deepEqual([await consentCount('granted'), await consentCount('needed')], [1, 0])
    await click(refreshDeliveries)
    await wait(`${query(checkedTime)}?.dateTime > ${quote(priorChecked)} && document.activeElement === ${query(refreshDeliveries)}`)
    assert.equal(await page('location.hash'), '#overview')
    assert.equal(await page(`${query(reportFilter)}.value`), 'neurology')
    assert.deepEqual([await consentCount('granted'), await consentCount('needed')], [0, 1])
    const oldestLink = '[data-oldest-unconfirmed-link]'
    const oldestOnDashboard = await page(`${query(oldestLink + ' time')}.dateTime`)
    await checkpoint('guided-exchange-consent-dashboard', true, '[data-delivery-attention]')
    await click(oldestLink)
    await visible(referralInQueue)
    const sortControl = '#exchange-filters select[name=sort]'
    assert.equal(await page('location.hash'), '#exchange?status=retryable&sort=oldest')
    assert.equal(await page(`${query(sortControl)}.value`), 'oldest')
    assert.equal(await page("document.querySelector('.table-scroll tbody tr time').dateTime"), oldestOnDashboard)
    await go('overview', consentNotice('needed'))
    await click(consentNotice('needed'))
    await visible(referralInQueue)
    assert.equal(await page('location.hash'), '#exchange?status=retryable&consent=needed')
    await fill(refFilter, shortRef)
    await fill(sortControl, 'oldest')
    await submit('#exchange-filters')
    const neededRoute = '#' + filteredQueue + shortRef + '&consent=needed&sort=oldest'
    await wait(`location.hash === ${quote(neededRoute)} && document.querySelector('#view[aria-busy=false] .table-scroll .badge.withdrawn')`)
    await checkpoint('guided-exchange-consent-needed', true, '.table-scroll')
    await openDialog(referralInQueue, '[data-exchange-consent-block]')
    assert.equal(await page("Boolean(document.querySelector('#exchange-form'))"), false)
    await changeConsent('grant', withdrawn.version)
    await openDialog('#dialog [data-referral-exchange]', '#exchange-form')
    assert.equal(await page("Boolean(document.querySelector('[data-exchange-consent-block]'))"), false)
    await close()
    await submit('#exchange-filters')
    await visible('[data-exchange-all-consent]')
    assert.equal(await page('location.hash'), neededRoute)
    await fill(consentSelect, 'granted')
    await submit('#exchange-filters')
    const grantedRoute = '#' + filteredQueue + shortRef + '&consent=granted&sort=oldest'
    await wait(`location.hash === ${quote(grantedRoute)} && document.querySelector('#view[aria-busy=false] .table-scroll .badge.granted')`)
    await checkpoint('guided-unconfirmed-delivery', true, '.table-scroll')
    await openDialog(referralInQueue, '#exchange-form')
    await click('#exchange-form input[required]')
    await submit('#exchange-form')
    await visible('#dialog .badge.delivered')
    await close()
    await visible('[data-exchange-all-states]')
    assert.equal(await page('location.hash'), grantedRoute)
    await click('[data-exchange-all-states]')
    await visible(referralInQueue)
    assert.equal(await page('location.hash'), '#exchange?ref=' + shortRef + '&consent=granted&sort=oldest')
    await click(guide)
  } else {
    await submit('#exchange-form')
    await visible('#dialog .badge.delivered')
    await close()
  }
  await visible(step('audit'))
  await checkpoint(`guided-${lang}-${width}`, true)
  await click(step('audit') + ' a')
  await wait(`location.hash === '#audit?ref=' + ${quote(ref)} && document.querySelector('#view[aria-busy=false]')`)
  const events = await page(`fetch('/api/audit?size=25&ref=' + ${quote(ref)}).then(response => response.json())`)
  const deliveryEvents = events.rows.map(event => event.action).filter(action => action.startsWith('fhir_dispatch_'))
  assert.deepEqual(deliveryEvents, lang === 'en'
    ? ['fhir_dispatch_delivered', 'fhir_dispatch_started', 'fhir_dispatch_unconfirmed', 'fhir_dispatch_started']
    : ['fhir_dispatch_delivered', 'fhir_dispatch_started'])
  await visible('[data-guide-review-action=complete]')
  await click('[data-guide-review-action=complete]')
  const reviewExport = '[data-guide-review=completed] [data-guide-review-csv]'
  await visible(reviewExport)
  const csv = await page(`decodeURIComponent(${query(reviewExport)}.href.split(',')[1])`)
  assert.match(csv, new RegExp('^language,outcome,elapsed_seconds,last_stage,stages_requiring_help\\r\\n' +
    lang + ',completed,[0-9]+,audit,clarify\\r\\n$'))
  assert.equal(csv.includes(ref), false)
  await verifyDownload(reviewExport, 'careops-demo-review.csv', csv)
  await checkpoint(`timed-review-${lang}-${width}`, true, '[data-guide-review=completed]')
  await go('audit', '#audit-filters')
  assert.equal(await page("Boolean(document.querySelector('[data-guide-review]'))"), false)
  await click(guide)
  await visible('[data-guide-review=completed]')
  await click('[data-guide-restart]')
  await visible('[data-guide-signin]')
  await click('[data-demo-continue]')
  await visible(step('create'))
  await click('[data-guide-review-action=start]')
  await visible('[data-guide-review=running]')
  await click('[data-guide-review-action=stop]')
  await visible('[data-guide-review=stopped] [data-guide-review-csv]')
  const stopped = await page(`decodeURIComponent(${query('[data-guide-review-csv]')}.href.split(',')[1])`)
  assert.match(stopped, new RegExp(lang + ',stopped,[0-9]+,create,'))
  await signOut()
  await signIn('reviewer')
  await go('overview', '.operations-center')
  assert.equal(await page("Boolean(document.querySelector('[data-delivery-attention]'))"), false)
  await page(`(() => {
    const fetchNormally = window.fetch
    window.fetch = async (url, options) => {
      const response = await fetchNormally(url, options)
      if (url !== '/api/operations') return response
      window.fetch = fetchNormally
      const data = await response.json()
      return Response.json({ ...data, exchange: { ...data.exchange, retryable: 2, retryableConsentGranted: 1, retryableConsentNeeded: 1, rejected: 1 } })
    }
  })()`)
  await go('overview?section=scheduling', '[data-delivery-attention]')
  await visible('[data-delivery-attention] a[href="#exchange?status=retryable"]')
  await visible('[data-delivery-attention] a[href="#exchange?status=rejected"]')
  const queueCount = status => page(`Number(${query(`[data-exchange-count=${status}]`)}.textContent)`)
  assert.deepEqual([await queueCount('retryable'), await queueCount('rejected')], [2, 1])
  await click('[data-refresh-exchange-snapshot]')
  await wait("document.querySelector('[data-exchange-snapshot]') && !document.querySelector('[data-delivery-attention]')")
  assert.deepEqual([await queueCount('retryable'), await queueCount('rejected')], [0, 0])
  assert.equal(await page("Boolean(document.querySelector('[data-oldest-unconfirmed-link]'))"), false)
  await visible('[data-refresh-exchange-snapshot]')
  console.log(JSON.stringify({ name: 'guided-referral-verified', lang, width, elapsedMs: Date.now() - started }))
}

try {
  await command('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Dubai' })
  const scenarios = [['en', 1440, 1000], ['ar', 390, 844], ['ar', 1440, 1000], ['en', 390, 844]]
  if (mode === 'walkthrough') await journey('en', 1440, 900)
  else if (mode === 'guided') {
    await guidedReferral(...scenarios[0])
    await guidedReferral(...scenarios[1])
    await providerDirectory(...scenarios[0])
    await providerDirectory(...scenarios[1])
    await referralRouting(...scenarios[0])
    await referralRouting(...scenarios[1])
    if (process.env.CAREOPS_BROWSER_DEMO_DB) {
      await routingRecovery(process.env.CAREOPS_BROWSER_DEMO_DB, ...scenarios[0])
      await routingRecovery(process.env.CAREOPS_BROWSER_DEMO_DB, ...scenarios[0], true)
      await routingRecovery(process.env.CAREOPS_BROWSER_DEMO_DB, ...scenarios[1], true)
    }
  } else for (const scenario of scenarios) await (mode === 'journey' ? journey : screens)(...scenario)
  if (mode === 'journey') {
    await replyQueuePagination()
    await backlogOrdering()
    await shareBacklog()
    await catalogRemaining()
  }
} finally {
  socket.close()
}
