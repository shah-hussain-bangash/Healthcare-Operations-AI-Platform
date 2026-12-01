export const coverageStates = ['supported', 'partial', 'planned']

// Each entry describes what ships today and which workspace can demonstrate it.
const implemented = new Map([
  [1, ['partial', 'capFacility', 'overview']],
  [2, ['supported', 'capIdentity']],
  [4, ['partial', 'capServices', 'directory']],
  [5, ['partial', 'capConsent', 'queue']],
  [8, ['partial', 'capFhir', 'exchange']],
  [13, ['partial', 'capRetries', 'exchange']],
  [16, ['partial', 'capPatientPortal']],
  [17, ['partial', 'capDiscovery', 'directory']],
  [20, ['partial', 'capReferrals', 'queue']],
  [22, ['partial', 'capInfoRequests', 'queue']],
  [23, ['partial', 'capReview', 'queue']],
  [26, ['partial', 'capDelivery', 'exchange']],
  [27, ['supported', 'capAppointments', 'appointments']],
  [28, ['partial', 'capWaitlist', 'appointments']],
  [29, ['partial', 'capReminders']],
  [113, ['partial', 'capQueue', 'queue']],
  [130, ['partial', 'capApproval', 'queue']],
  [141, ['partial', 'capAudit', 'audit']],
  [142, ['partial', 'capSessions']],
  [143, ['partial', 'capRecovery', 'exchange']],
  [148, ['partial', 'capMetrics', 'overview']],
  [153, ['partial', 'capWithdrawal', 'queue']],
  [154, ['partial', 'capPreferences']],
  [155, ['partial', 'capMessages', 'queue']],
  [232, ['partial', 'capReferralOwnership', 'queue']],
  [268, ['partial', 'capUnassignedReferrals', 'queue']]
])

export function capabilityCoverage(id) {
  const [status, detail, route] = implemented.get(id) ?? ['planned', 'capPlanned']
  return { status, detail, route }
}

export function coverageCounts(entries) {
  const counts = { supported: 0, partial: 0, planned: 0 }
  for (const entry of entries) counts[capabilityCoverage(entry.id).status]++
  return counts
}

export function catalogSourcePages(entries) {
  const pages = new Map()
  for (const { page, id } of entries) {
    const group = pages.get(page)
    if (group) group.last = id
    else pages.set(page, { page, first: id, last: id })
  }
  return [...pages.values()]
}

export function selectCapabilities(entries, filters) {
  const query = filters.q.trim().toLocaleLowerCase().replace(/[٠-٩۰-۹]/g, char =>
    String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(char) % 10))
  const exactId = /^#?(\d+)$/.exec(query)
  return entries.filter(entry =>
    (!query || (exactId ? entry.id === Number(exactId[1]) : entry.title.toLocaleLowerCase().includes(query))) &&
    (!filters.coverage || capabilityCoverage(entry.id).status === filters.coverage) &&
    (!filters.source || entry.page === Number(filters.source))
  )
}

const pageSizes = ['all', '24', '48']

export function catalogFilters(params) {
  const page = Number(params.get('page'))
  const source = params.get('source') ?? ''
  const coverage = params.get('coverage') ?? ''
  const size = params.get('size') ?? ''
  return {
    q: (params.get('q') ?? '').slice(0, 140),
    coverage: coverageStates.includes(coverage) ? coverage : '',
    source: /^[1-9][0-9]{0,2}$/.test(source) ? source : '',
    size: pageSizes.includes(size) ? size : pageSizes[0],
    page: Number.isSafeInteger(page) && page > 0 ? page : 1
  }
}

export function catalogURL(filters = {}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value && !(key === 'page' && value === 1) && !(key === 'size' && value === pageSizes[0])) params.set(key, value)
  }
  return '#capabilities' + (params.size ? '?' + params : '')
}
