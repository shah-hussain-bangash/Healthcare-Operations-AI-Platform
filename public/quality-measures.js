const keys = {
  incidentClassification: ['qualityClassification', 'qualityClassificationBasis'],
  actionVerification: ['qualityVerification', 'qualityVerificationBasis'],
  auditCaseReview: ['qualityAuditReview', 'qualityAuditReviewBasis']
}

export function safetyQualityMeasures({ t, escape, number, percent, request, go }) {
  const endpoint = '/api/quality-measures'
  const route = filters => 'qualityMeasures?' + new URLSearchParams(filters)
  const ref = value => '#' + value.slice(0, 8).toUpperCase()

  function source(row, key) {
    const title = t('qualityOpenRecord') + ' ' + ref(row.reference)
    if (key === 'auditCaseReview') {
      return `<a class="button text" href="#auditSamples?sample=${encodeURIComponent(row.record)}"
        aria-label="${escape(title)}">${t('qualityOpenRecord')}</a>`
    }
    const attribute = key === 'incidentClassification' ? 'data-open-incident' : 'data-open-corrective-action'
    return `<button type="button" class="button text" ${attribute}="${escape(row.record)}"
      aria-label="${escape(title)}">${t('qualityOpenRecord')}</button>`
  }

  function evidenceTable(evidence, period) {
    const { key, page, rows, hasNext } = evidence
    const [title, basis] = keys[key]
    const pageLink = (target, text) => `<a class="button secondary"
      href="#${escape(route({ ...period, measure: key, page: target }))}">${t(text)}</a>`
    return `<section class="card quality-evidence" aria-labelledby="quality-evidence">
      <div class="card-head incident-pattern-actions">
        <div><h2 id="quality-evidence">${t(title)}</h2><p class="muted">${t(basis)}</p></div>
        <button type="button" class="button secondary" data-quality-export="${key}"
          data-from="${escape(period.from)}" data-through="${escape(period.through)}">${t('qualityExport')}</button>
      </div>
      ${rows.length ? `<div class="table-scroll"><table><thead><tr>
        ${['reference', 'qualityCohortDate', 'status', 'action'].map(name => `<th scope="col">${t(name)}</th>`).join('')}
      </tr></thead><tbody>${rows.map(row => `<tr>
        <td><bdi class="ref">${escape(ref(row.reference))}</bdi></td>
        <td><time datetime="${escape(row.cohortDate)}"><bdi>${escape(row.cohortDate)}</bdi></time></td>
        <td><span class="badge ${row.met ? 'approved' : 'needs_info'}">${t(row.met ? 'qualityMet' : 'qualityOutstanding')}</span></td>
        <td>${source(row, key)}</td>
      </tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('qualityNoEvidence')}</p>`}
      ${page > 1 || hasNext ? `<div class="pager">${page > 1 ? pageLink(page - 1, 'previous') : ''}
        <span>${t('page')} ${number(page)}</span>${hasNext ? pageLink(page + 1, 'next') : ''}</div>` : ''}
    </section>`
  }

  async function view() {
    const query = new URLSearchParams(location.hash.split('?')[1])
    const { from, through, results, evidence } = await request(endpoint + '?' + query)
    const period = { from, through }
    const today = new Date().toISOString().slice(0, 10)
    return `<p class="page-intro">${t('qualityMeasuresIntro')}</p>
      <section class="card">
        <form id="quality-measure-filters" class="filters catalog-filters">
          <label>${t('auditSampleFrom')}<input type="date" name="from" value="${escape(from)}" max="${today}" required></label>
          <label>${t('auditSampleThrough')}<input type="date" name="through" value="${escape(through)}" max="${today}" required></label>
          ${evidence ? `<input type="hidden" name="measure" value="${escape(evidence.key)}">` : ''}
          <button type="submit" class="button secondary">${t('applyFilters')}</button>
        </form>
      </section>
      <div class="case-metrics">${results.map(({ key, numerator, denominator }) => `<a class="card metric quality-metric"
        href="#${escape(route({ ...period, measure: key }))}"${evidence?.key === key ? ' aria-current="true"' : ''}>
        <h2>${t(keys[key][0])}</h2>
        <strong>${denominator ? percent(numerator / denominator) : '—'}</strong>
        <p>${number(numerator)} / ${number(denominator)} ${t('qualityRecords')}</p>
        <small>${t(keys[key][1])}</small>
      </a>`).join('')}</div>
      ${evidence ? evidenceTable(evidence, period) : ''}`
  }

  function bind(view) {
    view.querySelector('#quality-measure-filters')?.addEventListener('submit', event => {
      event.preventDefault()
      go(route(Object.fromEntries(new FormData(event.currentTarget))))
    })
  }

  async function download(control) {
    const { qualityExport: measure, from, through } = control.dataset
    control.disabled = true
    try {
      const file = await request(endpoint + '/evidence?' + new URLSearchParams({ measure, from, through }), undefined, true)
      const url = URL.createObjectURL(file)
      const link = Object.assign(document.createElement('a'), { href: url, download: 'careops-quality-evidence.json' })
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } finally {
      control.disabled = false
    }
  }

  return { view, bind, download }
}
