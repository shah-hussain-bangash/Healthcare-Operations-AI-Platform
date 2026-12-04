export function clinicalAuditSamples({ t, escape, option, number, date, request, modal, commit, notify, render, go, frame }) {
  const endpoint = '/api/audit-samples'
  const findings = { met: 'auditFindingMet', follow_up: 'auditFindingFollowUp' }
  const ref = id => `<bdi class="ref">#${escape(id.slice(0, 8).toUpperCase())}</bdi>`
  const period = row => `<bdi>${escape(row.dateFrom)} – ${escape(row.dateThrough)}</bdi>`
  const sampleRoute = id => 'auditSamples?sample=' + encodeURIComponent(id)

  async function samples(page) {
    const { rows, hasNext } = await request(endpoint + '?page=' + page)
    return `<p class="page-intro">${t('auditSamplesIntro')}</p>
      <section class="card">
        <div class="card-head"><h2>${t('savedAuditSamples')}</h2>
          <button type="button" class="button primary" data-new-audit-sample>${t('createAuditSample')}</button></div>
        ${rows.length ? `<div class="table-scroll"><table><thead><tr>
          ${['reference', 'auditSamplePeriod', 'auditSamplePopulation', 'auditSampleReviewed', 'auditSampleFindings', 'created', 'action']
            .map(key => `<th scope="col">${t(key)}</th>`).join('')}
        </tr></thead><tbody>${rows.map(row => `<tr>
          <td>${ref(row.id)}</td><td>${period(row)}</td><td>${number(row.population)}</td>
          <td>${number(row.reviewed)} / ${number(row.sampled)}</td><td>${number(row.followUp)}</td>
          <td>${date(row.created)}</td><td><a class="button text" href="#${sampleRoute(row.id)}">${t('view')}</a></td>
        </tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('auditSamplesEmpty')}</p>`}
        ${page > 1 || hasNext ? `<div class="pager">
          ${page > 1 ? `<a class="button secondary" href="#auditSamples?page=${page - 1}">${t('previous')}</a>` : ''}
          <span>${t('page')} ${number(page)}</span>
          ${hasNext ? `<a class="button secondary" href="#auditSamples?page=${page + 1}">${t('next')}</a>` : ''}
        </div>` : ''}
      </section>`
  }

  async function details(id) {
    const row = await request(endpoint + '/' + encodeURIComponent(id))
    const reviewed = row.items.filter(item => item.finding).length
    return `<section class="card">
      <div class="card-head incident-pattern-actions">
        <div><h2>${t('auditSampleCases')} ${ref(row.id)}</h2><p class="muted">${t('auditSamplePeriod')} ${period(row)}</p></div>
        <a class="button secondary" href="#auditSamples">${t('backToAuditSamples')}</a>
      </div>
      <div class="catalog-note">
        <span>${t('auditSamplePopulation')} <strong>${number(row.population)}</strong></span>
        <span>${t('auditSampleReviewed')} <strong>${number(reviewed)} / ${number(row.items.length)}</strong></span>
      </div>
      <div class="table-scroll"><table><thead><tr>
        ${['incidentReference', 'incidentDate', 'incidentCategory', 'auditFindingOutcome', 'correctiveActions', 'action']
          .map(key => `<th scope="col">${t(key)}</th>`).join('')}
      </tr></thead><tbody>${row.items.map(item => `<tr>
        <td><button type="button" class="button text" data-open-incident="${escape(item.incident)}"
          aria-label="${t('viewIncident')} ${escape(item.incident.slice(0, 8))}">${ref(item.incident)}</button></td>
        <td><time datetime="${escape(item.eventDate)}"><bdi>${escape(item.eventDate)}</bdi></time></td>
        <td>${t('incident_' + item.category)}</td>
        <td>${t(findings[item.finding] ?? 'auditFindingPending')}</td>
        <td><a class="button text" href="#correctiveActions?incident=${encodeURIComponent(item.incident)}"
          aria-label="${t('correctiveActions')} ${escape(item.incident.slice(0, 8))}">
          ${number(item.verifiedActions)} / ${number(item.actions)} ${t('corrective_verified')}</a></td>
        <td><button type="button" class="button secondary" data-audit-finding="${escape(item.incident)}"
          data-audit-sample="${escape(row.id)}">${t('recordAuditFinding')}</button></td>
      </tr>`).join('')}</tbody></table></div>
    </section>`
  }

  async function view() {
    const query = new URLSearchParams(location.hash.split('?')[1])
    const id = query.get('sample')
    return id ? details(id) : samples(Number(query.get('page') ?? 1))
  }

  function bindSave(dialog, current, save, after) {
    dialog.querySelector('#audit-sample-form').addEventListener('submit', event => {
      event.preventDefault()
      const form = event.currentTarget
      const values = Object.fromEntries(new FormData(form))
      commit(form, async () => {
        await save(values)
        if (!form.isConnected || !dialog.open || frame() !== current) return
        dialog.close()
        after()
      })
    })
  }

  function create() {
    const current = frame()
    const id = crypto.randomUUID()
    const day = new Date().toISOString().slice(0, 10)
    const dialog = modal('createAuditSample', `
      <p class="muted">${t('auditSampleMethod')}</p>
      <form id="audit-sample-form" class="stack">
        <label>${t('auditSampleFrom')}<input type="date" name="from" max="${day}" required></label>
        <label>${t('auditSampleThrough')}<input type="date" name="through" max="${day}" value="${day}" required></label>
        <label>${t('auditSampleSize')}<input type="number" name="size" min="1" max="25" step="1" value="10" required></label>
        <button type="submit" class="button primary">${t('createAuditSample')}</button>
      </form>`)
    bindSave(dialog, current, values => request(endpoint, { id, from: values.from, through: values.through, size: Number(values.size) }),
      () => { notify(t('auditSampleCreated')); go(sampleRoute(id)) })
  }

  async function finding(sampleId, incident) {
    const current = frame()
    const path = endpoint + '/' + encodeURIComponent(sampleId)
    const dialog = modal('recordAuditFinding', `<p role="status">${t('loading')}</p>`)
    let item
    try {
      const row = await request(path)
      item = row.items.find(entry => entry.incident === incident)
      if (!item) throw new Error('not_found')
    } catch (error) {
      if (frame() !== current || !dialog.open) return
      dialog.close()
      throw error
    }
    if (frame() !== current || !dialog.open) return
    modal('recordAuditFinding', `
      <p>${t('incidentReference')} ${ref(incident)}</p>
      <form id="audit-sample-form" class="stack">
        <label>${t('auditFindingOutcome')}<select name="finding" required>${option('', t('choose'), item.finding ?? '')}
          ${Object.entries(findings).map(([key, label]) => option(key, t(label), item.finding)).join('')}</select></label>
        <label>${t('auditFindingNotes')}<textarea name="notes" maxlength="2000" rows="4" dir="auto">${escape(item.notes)}</textarea></label>
        <button type="submit" class="button primary">${t('saveAuditFinding')}</button>
      </form>`)
    bindSave(dialog, current, values => request(path + '/' + encodeURIComponent(incident), { ...values, version: item.version }),
      () => { notify(t('auditFindingSaved')); render() })
  }

  return { view, create, finding }
}
