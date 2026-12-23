const tones = { open: 'submitted', submitted: 'needs_info', verified: 'approved' }

export function correctiveActions({ t, escape, option, number, request, modal, commit, notify, render, go, reviewer, frame }) {
  const endpoint = '/api/corrective-actions'
  const reference = id => '#' + id.slice(0, 8).toUpperCase()
  const label = status => t('corrective_' + status)
  const badge = status => `<span class="badge ${tones[status]}">${label(status)}</span>`
  const date = value => `<time datetime="${escape(value)}"><bdi>${escape(value)}</bdi></time>`
  function link(filters) {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
    return 'correctiveActions' + (query.size ? '?' + query : '')
  }

  async function view() {
    const query = new URLSearchParams(location.hash.split('?')[1])
    const incident = query.get('incident') || ''
    const status = query.get('status') || ''
    const page = Number(query.get('page') ?? 1)
    const { rows, statuses, counts, hasNext } = await request(endpoint + '?' + new URLSearchParams({ incident, status, page }))
    const totals = new Map(counts.map(row => [row.status, row.count]))
    const filter = (key, title) => `<a class="button ${status === key ? 'primary' : 'secondary'}"
      href="#${escape(link({ incident, status: key }))}"${status === key ? ' aria-current="true"' : ''}>${t(title)}</a>`
    const pageLink = (target, title) => `<a class="button secondary" href="#${escape(link({ incident, status, page: target }))}">${t(title)}</a>`
    return `<p class="page-intro">${t(reviewer() ? 'correctiveReviewerIntro' : 'correctiveAssigneeIntro')}</p>
      <div class="case-metrics">${statuses.map(key => `<a class="card metric overview-metric" href="#${escape(link({ incident, status: key }))}">
        <div><h2>${label(key)}</h2><strong>${number(totals.get(key) ?? 0)}</strong></div></a>`).join('')}</div>
      <section class="card">
        <div class="card-head incident-pattern-actions">
          <div><h2>${t('correctiveActionQueue')}</h2>${incident ? `<p class="muted">${t('incidentReference')} <bdi>${escape(reference(incident))}</bdi></p>` : ''}</div>
          <div class="operations-actions">${filter('', 'allCorrectiveActions')}${filter('overdue', 'corrective_overdue')}
            ${reviewer() ? filter('unassigned', 'corrective_needsOwner') : ''}
            ${incident ? `<a class="button text" href="#correctiveActions">${t('clearIncidentFilter')}</a>` : ''}</div>
        </div>
        ${rows.length ? `<div class="table-scroll"><table><thead><tr>
          ${['reference', 'incidentReference', 'assignedTo', 'correctiveDueDate', 'status', 'action']
            .map(key => `<th scope="col">${t(key)}</th>`).join('')}
        </tr></thead><tbody>${rows.map(row => `<tr>
          <td class="ref"><bdi>${escape(reference(row.id))}</bdi></td>
          <td class="ref"><bdi>${escape(reference(row.incident))}</bdi></td>
          <td><bdi>${escape(row.assigneeName)}</bdi>
            ${row.needsOwner ? `<span class="escalation-tag">${label('needsOwner')}</span>` : ''}</td><td>${date(row.dueDate)}</td>
          <td>${badge(row.status)} ${row.overdue ? `<span class="escalation-tag">${label('overdue')}</span>` : ''}</td>
          <td><button type="button" class="button text" data-open-corrective-action="${escape(row.id)}"
            aria-label="${t('view')} ${escape(reference(row.id))}">${t('view')}</button></td>
        </tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('correctiveActionsEmpty')}</p>`}
        ${page > 1 || hasNext ? `<div class="pager">${page > 1 ? pageLink(page - 1, 'previous') : ''}
          <span>${t('page')} ${number(page)}</span>${hasNext ? pageLink(page + 1, 'next') : ''}</div>` : ''}
      </section>`
  }

  function assignmentFields(assignees, assignee = '', dueDate = '') {
    return `<label>${t('assignedTo')}<select name="assignee" required>${option('', t('choose'), assignee)}
      ${assignees.map(staff => option(staff.id, staff.name + ' · ' + t(staff.role), assignee)).join('')}
      </select></label>
      <label>${t('correctiveDueDate')}<input type="date" name="dueDate" value="${escape(dueDate)}" required></label>`
  }

  function bindSave(dialog, selector, current, path, payload, onSaved = render) {
    dialog.querySelector(selector)?.addEventListener('submit', event => {
      event.preventDefault()
      const form = event.currentTarget
      const values = Object.fromEntries(new FormData(form))
      commit(form, async () => {
        await request(path, { ...values, ...payload })
        if (!form.isConnected || !dialog.open || frame() !== current) return
        dialog.close()
        notify(t('correctiveActionSaved'))
        onSaved()
      })
    })
  }

  async function load(title, path, content, bind) {
    const current = frame()
    const dialog = modal(title, `<p role="status">${t('loading')}</p>`)
    let row
    try { row = await request(path) } catch (error) {
      if (!dialog.open || frame() !== current) return
      dialog.close()
      throw error
    }
    if (!dialog.open || frame() !== current) return
    modal(title, content(row))
    bind(dialog, row, current)
  }

  async function create(incident) {
    if (!reviewer()) return
    const id = crypto.randomUUID()
    return load('createCorrectiveAction', '/api/incidents/' + encodeURIComponent(incident) + '/action-options', row => `
      <p class="muted">${t('incidentReference')} <bdi class="ref">${escape(reference(incident))}</bdi></p>
      <form class="stack" id="corrective-create">
        ${assignmentFields(row.assignees)}
        <label>${t('correctiveDescription')}<textarea name="description" maxlength="2000" required rows="4" dir="auto"></textarea></label>
        <button type="submit" class="button primary">${t('createCorrectiveAction')}</button>
      </form>`, (dialog, _, current) => bindSave(dialog, '#corrective-create', current, endpoint, { id, incident },
        () => go(link({ incident }))))
  }

  function textForm(id, field, title, button) {
    return `<form id="${id}" class="stack case-review">
      <label>${t(title)}<textarea name="${field}" maxlength="2000" required rows="3" dir="auto"></textarea></label>
      <button type="submit" class="button secondary">${t(button)}</button>
    </form>`
  }

  async function open(id) {
    const path = endpoint + '/' + encodeURIComponent(id)
    return load('correctiveActionDetails', path, row => `
      <div class="detail-meta"><bdi class="ref">${escape(reference(row.id))}</bdi>${badge(row.status)}</div>
      <dl class="detail"><div><dt>${t('assignedTo')}</dt><dd><bdi>${escape(row.assigneeName)}</bdi>
        ${row.assigneeActive ? '' : ` <span class="escalation-tag">${t('inactiveAssignee')}</span>`}</dd></div>
        <div><dt>${t('correctiveDueDate')}</dt><dd>${date(row.dueDate)}</dd></div></dl>
      <div class="operations-actions"><span>${t('incidentReference')} <bdi class="ref">${escape(reference(row.incident))}</bdi></span>
        ${reviewer() ? `<button class="button text" type="button" data-open-incident="${escape(row.incident)}">${t('viewIncident')}</button>` : ''}</div>
      <h3>${t('correctiveDescription')}</h3><p class="entered" dir="auto">${escape(row.description)}</p>
      ${row.evidence ? `<h3>${t('correctiveEvidence')}</h3><p class="entered" dir="auto">${escape(row.evidence)}</p>` : ''}
      ${row.reviewNote ? `<h3>${t('correctiveReviewNote')}</h3><p class="entered" dir="auto">${escape(row.reviewNote)}</p>` : ''}
      ${row.canSubmit ? textForm('corrective-submit', 'evidence', 'correctiveEvidence', 'submitCorrectiveEvidence') : ''}
      ${row.assignees ? `<details><summary>${t('reassignCorrectiveAction')}</summary>
        <form id="corrective-reassign" class="stack case-review">${assignmentFields(row.assignees, row.assignee, row.dueDate)}
          <button type="submit" class="button secondary">${t('saveCorrectiveAssignment')}</button></form></details>` : ''}
      ${reviewer() && row.status === 'submitted' ? `<form id="corrective-verify" class="case-review">
        <button type="submit" class="button primary">${t('verifyCorrectiveAction')}</button></form>
        ${textForm('corrective-return', 'reviewNote', 'correctiveReviewNote', 'returnCorrectiveAction')}` : ''}
    `, (dialog, row, current) => {
      for (const action of ['submit', 'verify', 'return', 'reassign']) {
        bindSave(dialog, '#corrective-' + action, current, path, { action, version: row.version })
      }
    })
  }

  return { view, create, open }
}
