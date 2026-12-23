import { ar, en } from '../public/copy.js'
import { handoverConfiguration, selectHandover, recordedHandoverEvents } from '../src/handover.js'

const development = [
  { name: 'initial referral', status: 'submitted', events: ['referral_submitted'], required: [1] },
  { name: 'booking after approval', status: 'approved',
    events: ['appointment_booked', 'referral_approved', 'referral_submitted'], required: [1, 2] }
]
const evaluation = [
  { name: 'awaiting patient response', status: 'needs_info',
    events: ['information_requested', 'referral_submitted'], required: [1] },
  { name: 'returned for review', status: 'submitted',
    events: ['referral_resubmitted', 'information_requested', 'referral_submitted'], required: [1] },
  { name: 'rescheduled after approval', status: 'approved',
    events: ['appointment_rescheduled', 'appointment_booked', 'referral_approved', 'referral_submitted'], required: [1] },
  { name: 'consent withdrawn after delivery', status: 'approved',
    events: ['sharing_withdrawn', 'fhir_dispatch_delivered', 'sharing_granted', 'referral_approved'], required: [1, 2] },
  { name: 'cancelled after rescheduling', status: 'approved',
    events: ['appointment_cancelled', 'referral_message_sent', 'appointment_rescheduled', 'appointment_booked',
      'referral_approved', 'referral_resubmitted', 'information_requested'], required: [1] },
  { name: 'repeated contacts after waitlist', status: 'approved',
    events: ['referral_message_sent', 'referral_message_sent', 'appointment_waitlisted', 'referral_approved',
      'referral_submitted'], required: [3] },
  { name: 'legacy record with no eligible event', status: 'submitted', events: [], required: [] }
]

const suite = process.argv[2]
if (!['development', 'evaluation'].includes(suite)) throw new Error('Pass development or evaluation')
const config = handoverConfiguration(process.env)
if (!config) throw new Error('Configure the loopback model before running the evaluation')
const results = []
for (const { name, status, events, required } of suite === 'development' ? development : evaluation) {
  const started = performance.now()
  let selections = []
  let error = null
  try { selections = await selectHandover(config, status, events) } catch (failure) { error = failure.message }
  const selected = selections.map(source => ({ source, action: events[source - 1] }))
  const display = (event, dictionary) => ({ ...event, label: dictionary[event.action] ?? null })
  const recorded = recordedHandoverEvents(events)
  results.push({
    name, status, events, required, selections,
    omittedRequired: required.filter(source => !selections.includes(source)),
    recorded,
    omittedFromCombined: required.filter(source => !selections.includes(source) && !recorded.includes(source)),
    repeatedTypes: selected.length - new Set(selected.map(event => event.action)).size,
    english: selected.map(event => display(event, en)),
    arabic: selected.map(event => display(event, ar)),
    abstained: !error && selections.length === 0,
    durationMs: Math.round(performance.now() - started),
    error
  })
}
console.log(JSON.stringify({ suite, model: config.model, results }, null, 2))
