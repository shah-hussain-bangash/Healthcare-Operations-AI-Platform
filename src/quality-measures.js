import { allow, HttpError } from './referrals.js'

const pageSize = 12
const evidenceLimit = 5000

// A cohort is tied to the stated date. Completion is evaluated from current case state.
const measures = {
  incidentClassification: {
    source: 'safety_incidents s',
    reference: 's.id', record: 's.id', cohort: 's.event_date', dateBasis: 'incident_date',
    facility: 's.facility', met: 's.category IS NOT NULL'
  },
  actionVerification: {
    source: 'corrective_actions a JOIN safety_incidents s ON s.id=a.incident',
    reference: 'a.id', record: 'a.id', cohort: 'a.due_date', dateBasis: 'action_due_date',
    facility: 's.facility', met: "a.status='verified'"
  },
  auditCaseReview: {
    source: 'clinical_audit_sample_items i JOIN clinical_audit_samples s ON s.id=i.sample',
    reference: 'i.incident', record: 's.id', cohort: 'substr(s.created,1,10)', dateBasis: 'sample_creation_date',
    facility: 's.facility', met: 'i.finding IS NOT NULL'
  }
}

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'invalid_filter')
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new HttpError(400, 'invalid_filter')
  return date
}

function reportingPeriod(query) {
  const today = new Date().toISOString().slice(0, 10)
  const through = query.get('through') || today
  const first = dateValue(through)
  first.setUTCDate(first.getUTCDate() - 29)
  const from = query.get('from') || first.toISOString().slice(0, 10)
  dateValue(from)
  if (from > through || through > today) throw new HttpError(400, 'invalid_filter')
  return { from, through }
}

function cohort(rule) {
  return `FROM ${rule.source} WHERE ${rule.facility}=? AND ${rule.cohort} BETWEEN ? AND ?`
}

function evidenceRows(db, rule, bindings, limit, offset = 0) {
  return db.prepare(`SELECT ${rule.reference} AS reference,${rule.record} AS record,
    ${rule.cohort} AS cohortDate,(${rule.met}) AS met ${cohort(rule)}
    ORDER BY met ASC,cohortDate DESC,reference,record LIMIT ? OFFSET ?`).all(...bindings, limit, offset)
}

export function qualityMeasures(db, user, query) {
  allow(user, 'reviewer')
  const { from, through } = reportingPeriod(query)
  const measurement = query.get('measure') || ''
  const page = Number(query.get('page') ?? 1)
  if ((measurement && !Object.hasOwn(measures, measurement)) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'invalid_filter')
  const bindings = [user.facility, from, through]
  const results = Object.entries(measures).map(([key, rule]) => ({
    key,
    ...db.prepare(`SELECT COUNT(*) AS denominator,COUNT(CASE WHEN ${rule.met} THEN 1 END) AS numerator
      ${cohort(rule)}`).get(...bindings)
  }))
  const output = { from, through, results }
  if (measurement) {
    const rule = measures[measurement]
    const rows = evidenceRows(db, rule, bindings, pageSize + 1, (page - 1) * pageSize)
    output.evidence = { key: measurement, page, rows: rows.slice(0, pageSize), hasNext: rows.length > pageSize }
  }
  return output
}

export function qualityEvidence(db, user, query) {
  allow(user, 'reviewer')
  const { from, through } = reportingPeriod(query)
  const key = query.get('measure')
  if (!Object.hasOwn(measures, key)) throw new HttpError(400, 'invalid_filter')
  const rule = measures[key]
  const rows = evidenceRows(db, rule, [user.facility, from, through], evidenceLimit + 1)
  if (rows.length > evidenceLimit) throw new HttpError(409, 'quality_evidence_too_large')
  return {
    measure: key, facility: user.facility, from, through, dateBasis: rule.dateBasis,
    basis: 'current_state', generatedAt: new Date().toISOString(),
    numerator: rows.reduce((count, row) => count + row.met, 0), denominator: rows.length, rows
  }
}
