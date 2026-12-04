const tones = { reported: 'submitted', classified: 'needs_info', closed: 'approved' }

export function safetyIncidents({ t, escape, option, number, date, request, modal, commit, notify, render, go, reviewer, frame }) {
  const endpoint = '/api/incidents'
  const label = key => t('incident_' + key)
  const reference = id => '#' + id.slice(0, 8).toUpperCase()
  const badge = status => `<span class="badge ${tones[status]}">${label(status)}</span>`
  const field = (name, title, keys, current, blank, required = false) => `<label>${t(title)}
    <select name="${name}"${required ? ' required' : ''}>${option('', t(blank), current)}
      ${keys.map(key => option(key, label(key), current)).join('')}
    </select></label>`

  function route(filters, view = 'incidents') {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
    return view + (query.size ? '?' + query : '')
  }

  async function view() {
    const query = new URLSearchParams(location.hash.split('?')[1])
    const status = query.get('status') || ''
    const impact = query.get('impact') || ''
    const patternId = query.get('pattern') || ''
    const page = Number(query.get('page') ?? 1)
    const { rows, counts, statuses, impacts, hasNext, pattern } = await request(endpoint + '?' +
      new URLSearchParams({ status, impact, page, pattern: patternId }))
    const totals = new Map(counts.map(row => [row.status, row.count]))
    return `${!pattern ? `<p class="page-intro">${t(reviewer() ? 'incidentsReviewIntro' : 'incidentsReporterIntro')}</p>` : ''}
      <div class="case-metrics">${statuses.map(key => `<a class="card metric overview-metric" href="#${escape(route({ status: key, pattern: patternId }))}">
        <div><h2>${label(key)}</h2><strong>${number(totals.get(key) ?? 0)}</strong></div>
      </a>`).join('')}</div>
      <section class="card">
        <div class="card-head"><div><h2>${t(pattern ? 'matchingIncidentReports' : 'incidentReports')}</h2>
          ${pattern ? `<p class="muted">${label(pattern.category)} · <bdi>${escape(pattern.location)}</bdi></p>` : ''}</div>
          ${pattern ? `<a class="button secondary" href="#incidentPatterns">${t('backToIncidentPatterns')}</a>`
            : `<button type="button" class="button primary" data-new-incident>${t('reportIncident')}</button>`}</div>
        <form id="incident-filters" class="filters catalog-filters">
          ${pattern ? `<input type="hidden" name="pattern" value="${escape(patternId)}">` : ''}
          ${field('status', 'status', statuses, status, 'allStatuses')}
          ${field('impact', 'incidentImpact', impacts, impact, 'allIncidentImpacts')}
          <button class="button secondary" type="submit">${t('applyFilters')}</button>
        </form>
        ${rows.length ? `<div class="table-scroll"><table><thead><tr>
          ${['reference', 'incidentDate', 'incidentCategory', 'incidentImpact', 'status', 'updated', 'action'].map(key => `<th scope="col">${t(key)}</th>`).join('')}
          </tr></thead><tbody>${rows.map(row => `<tr>
            <td class="ref"><bdi>${escape(reference(row.id))}</bdi></td>
            <td><time datetime="${escape(row.eventDate)}"><bdi>${escape(row.eventDate)}</bdi></time></td>
            <td>${row.category ? label(row.category) : '—'}</td><td>${row.impact ? label(row.impact) : '—'}</td>
            <td>${badge(row.status)}</td><td><time datetime="${escape(row.updated)}">${date(row.updated)}</time></td>
            <td><button class="button text" type="button" data-open-incident="${escape(row.id)}"
              aria-label="${t('view')} ${escape(reference(row.id))}">${t('view')}</button></td>
          </tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('incidentsEmpty')}</p>`}
        ${page > 1 || hasNext ? `<div class="pager">${page > 1 ? `<a class="button secondary" href="#${escape(route({ status, impact, pattern: patternId, page: page - 1 }))}">${t('previous')}</a>` : ''}
          <span>${t('page')} ${number(page)}</span>
          ${hasNext ? `<a class="button secondary" href="#${escape(route({ status, impact, pattern: patternId, page: page + 1 }))}">${t('next')}</a>` : ''}
        </div>` : ''}
      </section>`
  }

  async function patterns() {
    const query = new URLSearchParams(location.hash.split('?')[1])
    const kind = query.get('kind') || ''
    const page = Number(query.get('page') ?? 1)
    const { rows, hasNext } = await request('/api/incident-patterns?' + new URLSearchParams({ kind, page }))
    const pageLink = (target, title) => `<a class="button secondary" href="#${escape(route({ kind, page: target }, 'incidentPatterns'))}">${t(title)}</a>`
    return `<p class="page-intro">${t('incidentPatternsIntro')}</p>
      <section class="card">
        <div class="card-head incident-pattern-actions">
          <h2>${t('recurringIncidentGroups')}</h2>
          <div class="operations-actions">
            ${[['', 'allIncidentPatterns'], ['near_miss', 'nearMissPatterns']].map(([value, title]) =>
              `<a class="button ${value === kind ? 'primary' : 'secondary'}" href="#${route({ kind: value }, 'incidentPatterns')}"
                ${value === kind ? 'aria-current="true"' : ''}>${t(title)}</a>`).join('')}
          </div>
        </div>
        ${rows.length ? `<div class="table-scroll"><table><thead><tr>
          ${['incidentCategory', 'incidentLocation', 'incidentPatternCount', 'incidentNearMissCount', 'latestIncident', 'action']
            .map(key => `<th scope="col">${t(key)}</th>`).join('')}
        </tr></thead><tbody>${rows.map(row => `<tr>
          <td>${label(row.category)}</td><td><bdi>${escape(row.location)}</bdi></td>
          <td>${number(row.reports)}</td><td>${number(row.nearMisses)}</td>
          <td><time datetime="${escape(row.latest)}"><bdi>${escape(row.latest)}</bdi></time></td>
          <td><a class="button text" href="#${escape(route({ pattern: row.id }))}">${t('viewIncidentReports')}</a></td>
        </tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('incidentPatternsEmpty')}</p>`}
        ${page > 1 || hasNext ? `<div class="pager">${page > 1 ? pageLink(page - 1, 'previous') : ''}
          <span>${t('page')} ${number(page)}</span>${hasNext ? pageLink(page + 1, 'next') : ''}</div>` : ''}
      </section>`
  }

  function bind(view) {
    view.querySelector('#incident-filters')?.addEventListener('submit', event => {
      event.preventDefault()
      go(route(Object.fromEntries(new FormData(event.currentTarget))))
    })
  }

  function bindForm(dialog, selector, path, current, key, extra = {}, onSaved = render) {
    dialog.querySelector(selector)?.addEventListener('submit', event => {
      event.preventDefault()
      const form = event.currentTarget
      const values = Object.fromEntries(new FormData(form))
      commit(form, async () => {
        await request(path, { ...values, ...extra })
        if (!dialog.open || !form.isConnected || frame() !== current) return
        dialog.close()
        notify(t(key))
        onSaved()
      })
    })
  }

  function create() {
    const current = frame()
    const id = crypto.randomUUID()
    const dialog = modal('reportIncident', `
      <p class="muted">${t('incidentReportingScope')}</p>
      <form id="incident-create" class="stack">
        <label>${t('incidentDate')}<input name="eventDate" type="date" required></label>
        <label>${t('incidentLocation')}<input name="location" maxlength="120" required dir="auto"></label>
        <label>${t('incidentDescription')}<textarea name="description" rows="5" maxlength="2000" required dir="auto"></textarea></label>
        <button class="button primary" type="submit">${t('submit')}</button>
      </form>`)
    bindForm(dialog, '#incident-create', endpoint, current, 'incidentSent', { id }, () => go('incidents'))
  }

  async function open(id) {
    const current = frame()
    const path = endpoint + '/' + encodeURIComponent(id)
    const dialog = modal('incidentDetails', `<p role="status">${t('loading')}</p>`)
    let row
    try { row = await request(path) } catch (error) {
      if (!dialog.open || frame() !== current) return
      dialog.close()
      throw error
    }
    if (!dialog.open || frame() !== current) return
    const canUpdate = reviewer() && row.status !== 'closed'
    modal('incidentDetails', `
      <div class="detail-meta"><bdi class="ref">${escape(reference(row.id))}</bdi>${badge(row.status)}</div>
      <dl class="detail"><div><dt>${t('incidentDate')}</dt><dd><time datetime="${escape(row.eventDate)}"><bdi>${escape(row.eventDate)}</bdi></time></dd></div>
        <div><dt>${t('incidentLocation')}</dt><dd dir="auto">${escape(row.location)}</dd></div></dl>
      ${row.category ? `<dl class="detail"><div><dt>${t('incidentCategory')}</dt><dd>${label(row.category)}</dd></div>
        <div><dt>${t('incidentImpact')}</dt><dd>${label(row.impact)}</dd></div></dl>` : ''}
      <h3>${t('incidentDescription')}</h3><p class="entered" dir="auto">${escape(row.description)}</p>
      ${row.followUp ? `<h3>${t('incidentFollowUp')}</h3><p class="entered" dir="auto">${escape(row.followUp)}</p>` : ''}
      ${row.category ? `<div class="operations-actions">
        <a class="button secondary" href="#correctiveActions?incident=${escape(row.id)}" data-close-modal>${t('correctiveActions')}</a>
        ${reviewer() ? `<button type="button" class="button primary" data-new-corrective-action="${escape(row.id)}">
          ${t('createCorrectiveAction')}</button>` : ''}
      </div>` : ''}
      ${canUpdate ? `<form id="incident-classify" class="stack case-review">
        ${field('category', 'incidentCategory', row.categories, row.category ?? '', 'choose', true)}
        ${field('impact', 'incidentImpact', row.impacts, row.impact ?? '', 'choose', true)}
        <button class="button primary" type="submit">${t('saveIncidentClassification')}</button>
      </form>` : ''}
      ${canUpdate && row.status === 'classified' ? `<form id="incident-close" class="stack case-review">
        <label>${t('incidentFollowUp')}<textarea name="followUp" rows="4" required maxlength="2000" dir="auto"></textarea></label>
        <button class="button secondary" type="submit">${t('closeIncident')}</button>
      </form>` : ''}`)
    bindForm(dialog, '#incident-classify', path, current, 'incidentUpdated', { action: 'classify', version: row.version })
    bindForm(dialog, '#incident-close', path, current, 'incidentClosed', { action: 'close', version: row.version })
  }

  return { view, patterns, bind, create, open }
}
