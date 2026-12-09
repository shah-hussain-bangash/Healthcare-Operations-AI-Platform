export const coverageStates = ['supported', 'partial', 'planned']
export const coverageFilters = [...coverageStates, 'remaining']

// Requirement IDs follow the source specification. Each belongs to one area.
const areaRequirements = {
  identityPrivacy: [
    1, 2, 3, 4, 5, 6, 14, 15, 19, 142, 149, 150, 151, 152, 153, 208, 220,
    221, 222, 223, 224, 225, 430, 455, 456, 457, 458, 459, 460
  ],
  connectionsData: [
    7, 8, 9, 10, 11, 12, 13, 190, 219, 226, 227, 231, 309, 310, 311, 312, 315,
    316, 355, 356, 361
  ],
  patientAccess: [
    16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33,
    72, 74, 75, 79, 84, 154, 155, 195, 197, 199, 200, 201, 207, 251, 252, 253, 254,
    255, 256, 257, 258, 259, 261, 274, 293, 294, 295, 296, 297, 298, 299, 300, 327, 342,
    343, 346, 354, 442
  ],
  careDelivery: [
    34, 35, 36, 37, 38, 39, 40, 41, 49, 50, 51, 52, 53, 54, 55, 56, 63,
    66, 70, 71, 76, 77, 78, 80, 81, 85, 189, 192, 218, 262, 263, 265, 266, 267,
    268, 271, 272, 301, 302, 303, 304, 305, 306, 307, 308, 344, 345, 384, 385, 386, 404,
    431, 432, 433, 434, 435, 436, 437, 473, 475
  ],
  diagnosticsImaging: [
    42, 43, 44, 45, 46, 47, 48, 181, 182, 183, 184, 185, 186, 239, 240, 241, 242,
    243, 244, 245, 246, 260, 269, 275, 313, 314, 333, 334, 335, 336, 337, 338, 375, 376,
    377, 378, 380, 381, 382, 383, 405, 406, 407, 408, 409, 410, 411, 412, 461, 462, 463,
    464, 465, 469, 470
  ],
  medicationSafety: [
    57, 58, 59, 60, 61, 62, 69, 73, 162, 191, 193, 264, 285, 324, 325, 369, 370,
    371, 372, 373, 374, 449, 471, 472, 474, 476
  ],
  specialtyCare: [
    156, 157, 158, 159, 160, 161, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173,
    174, 175, 176, 177, 178, 179, 180, 194, 247, 248, 249, 250, 339, 340, 341, 379, 438,
    439, 440, 441, 466, 467, 468
  ],
  facilityOperations: [
    65, 67, 68, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99,
    100, 101, 102, 113, 187, 188, 196, 198, 205, 206, 217, 232, 270, 273, 276, 277, 278,
    279, 317, 318, 319, 320, 321, 322, 323, 347, 348, 349, 350, 351, 352, 353, 360, 401,
    402, 403, 413, 414, 415, 416, 417, 428, 450, 477, 478, 479, 480, 481, 482, 483, 484
  ],
  financeInsurance: [
    103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 114, 358, 387, 388, 389, 390, 391,
    392, 429, 451, 452
  ],
  qualityPublicHealth: [
    64, 82, 83, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 202, 203, 204, 214,
    215, 216, 237, 238, 424, 425, 426, 427, 443, 444, 445, 446, 447, 448, 453, 454
  ],
  researchEvidence: [
    125, 126, 127, 128, 209, 210, 211, 212, 213, 280, 281, 282, 283, 284, 357, 359, 418,
    419, 420, 421, 422, 423
  ],
  aiGovernance: [
    129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 143, 144, 145, 146,
    147, 148, 228, 229, 230, 233, 234, 235, 236, 286, 287, 288, 289, 290, 291, 292, 326,
    328, 329, 330, 331, 332, 362, 363, 364, 365, 366, 367, 368, 393, 394, 395, 396, 397,
    398, 399, 400, 485, 486, 487, 488, 489, 490
  ],
}

export const capabilityAreas = Object.keys(areaRequirements)
const areaById = new Map()
for (const [area, requirements] of Object.entries(areaRequirements)) {
  for (const id of requirements) areaById.set(id, area)
}

export function capabilityArea(id) {
  return areaById.get(id)
}

export function capabilityAreaGroups(entries) {
  const groups = new Map(capabilityAreas.map(area => [area, []]))
  for (const entry of entries) groups.get(capabilityArea(entry.id))?.push(entry)
  return groups
}


// Each entry describes what ships today and which workspace can demonstrate it.
const implemented = new Map([
  [1, ['partial', 'capFacility', 'overview']],
  [2, ['supported', 'capIdentity']],
  [4, ['partial', 'capServices', 'directory']],
  [5, ['partial', 'capConsent', 'queue']],
  [8, ['partial', 'capFhir', 'exchange']],
  [13, ['partial', 'capRetries', 'exchange']],
  [16, ['partial', 'capPatientPortal']],
  [17, ['supported', 'capDiscovery', 'directory']],
  [20, ['partial', 'capReferrals', 'queue']],
  [22, ['supported', 'capInfoRequests', 'queue']],
  [23, ['supported', 'capReview', 'queue']],
  [26, ['partial', 'capDelivery', 'exchange']],
  [27, ['supported', 'capAppointments', 'appointments']],
  [28, ['supported', 'capWaitlist', 'appointments']],
  [29, ['partial', 'capReminders']],
  [113, ['partial', 'capQueue', 'queue']],
  [115, ['supported', 'capIncidents', 'incidents']],
  [116, ['supported', 'capIncidentPatterns', 'incidentPatterns']],
  [117, ['supported', 'capComplaints', 'complaints']],
  [118, ['supported', 'capQualityMeasures', 'qualityMeasures']],
  [119, ['supported', 'capClinicalAuditSamples', 'auditSamples']],
  [130, ['partial', 'capApproval', 'queue']],
  [141, ['supported', 'capAudit', 'audit']],
  [142, ['partial', 'capSessions']],
  [143, ['partial', 'capRecovery', 'exchange']],
  [148, ['partial', 'capMetrics', 'overview']],
  [153, ['partial', 'capWithdrawal', 'queue']],
  [154, ['partial', 'capPreferences']],
  [155, ['partial', 'capMessages', 'queue']],
  [232, ['partial', 'capReferralOwnership', 'queue']],
  [268, ['supported', 'capUnassignedReferrals', 'queue']],
  [427, ['supported', 'capComplaintTrends', 'complaints']]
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

export function remainingCapabilitiesByArea(entries) {
  return Array.from(capabilityAreaGroups(entries), ([area, requirements]) => {
    const { partial, planned } = coverageCounts(requirements)
    return { area, partial, planned, remaining: partial + planned }
  }).sort((left, right) => right.remaining - left.remaining)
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
    matchesCoverage(entry, filters.coverage) &&
    (!filters.area || capabilityArea(entry.id) === filters.area) &&
    (!filters.source || entry.page === Number(filters.source))
  )
}

function matchesCoverage(entry, coverage) {
  if (!coverage) return true
  const { status } = capabilityCoverage(entry.id)
  return coverage === 'remaining' ? status === 'partial' || status === 'planned' : status === coverage
}

export function capabilityCatalogCsv(entries, areaLabel) {
  const textCell = value => {
    const text = /^[\t\r\n]|^\s*[=+@-]/u.test(value) ? "'" + value : value
    return '"' + text.replaceAll('"', '""') + '"'
  }
  const rows = entries.map(({ id, title, page }) => [
    id, textCell(title), textCell(areaLabel(capabilityArea(id))), capabilityCoverage(id).status, page
  ].join(','))
  return ['requirement_id,title,area,coverage,source_page', ...rows].join('\r\n') + '\r\n'
}

const pageSizes = ['all', '24', '48']

export function catalogFilters(params) {
  const page = Number(params.get('page'))
  const source = params.get('source') ?? ''
  const coverage = params.get('coverage') ?? ''
  const area = params.get('area') ?? ''
  const size = params.get('size') ?? ''
  return {
    q: (params.get('q') ?? '').slice(0, 140),
    coverage: coverageFilters.includes(coverage) ? coverage : '',
    area: capabilityAreas.includes(area) ? area : '',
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
