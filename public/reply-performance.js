export function replyPerformanceCsv(report) {
  const headers = ['period', 'scope', 'service', 'window_days', 'from_utc', 'through_utc',
    'target_hours', 'replies_measured', 'median_reply_seconds', 'within_target', 'missed_target', 'within_target_percent']
  const row = (period, scope, service, window, metrics) => [
    period, scope, service, report.periodDays, window.fromUtc, window.throughUtc,
    report.responseHours, metrics.answered, metrics.medianSeconds, metrics.withinTarget,
    metrics.answered - metrics.withinTarget, metrics.answered ? (100 * metrics.withinTarget / metrics.answered).toFixed(1) : ''
  ]
  const service = report.service ?? ''
  const scope = service ? 'service' : 'facility'
  const rows = [
    headers,
    row('current', scope, service, report, report),
    row('previous', scope, service, report.previous, report.previous),
    ...(!service ? report.byService.map(metrics => row('current', 'service', metrics.service, report, metrics)) : [])
  ]
  const cell = value => {
    const text = String(value ?? '')
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
  }
  return rows.map(fields => fields.map(cell).join(',')).join('\r\n') + '\r\n'
}
