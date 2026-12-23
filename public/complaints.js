const badgeTone = { received: 'submitted', in_review: 'needs_info', resolved: 'approved' }

export function patientComplaints({ t, escape, option, number, date, request, modal, commit, notify, render, go, weekChart, patient, frame }) {
  const endpoint = '/api/complaints'
  const label = key => t('complaint_' + key)
  const languageLabel = key => label(key === 'other' ? 'other_language' : key)
  const reference = id => '#' + id.slice(0, 8).toUpperCase()
  const badge = status => `<span class="badge ${badgeTone[status]}">${label(status)}</span>`

  function url(filters) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) {
      if (value && !(key === 'page' && Number(value) === 1)) query.set(key, value)
    }
    return 'complaints' + (query.size ? '?' + query : '')
  }

  function categoryField(categories, current = '') {
    return `<label>${t('complaintCategory')}<select name="category" required>
      ${option('', t('complaintChoose'), current)}${categories.map(key => option(key, label(key), current)).join('')}
    </select></label>`
  }

  async function view() {
    const query = new URLSearchParams(location.hash.split('?')[1])
    const filters = { status: query.get('status') || '', category: query.get('category') || '', page: Number(query.get('page') ?? 1) }
    const staff = !patient()
    if (staff) Object.assign(filters, { channel: query.get('channel') || '', language: query.get('language') || '',
      period: query.get('period') || '7' })
    const { rows, statuses, categories, counts, groups, hasNext, days, channels, languages, periods, breakdown } =
      await request(endpoint + '?' + new URLSearchParams(filters))
    const totalByStatus = new Map(counts.map(item => [item.status, item.count]))
    const hasPages = filters.page > 1 || hasNext
    return `<p class="page-intro">${t(patient() ? 'complaintsPatientIntro' : 'complaintsStaffIntro')}</p>
      <div class="case-metrics">${statuses.map(status => `<a class="card metric overview-metric" href="#${escape(url({ status }))}">
        <div><h2>${label(status)}</h2><strong>${number(totalByStatus.get(status) ?? 0)}</strong></div>
      </a>`).join('')}</div>
      ${!patient() ? `<div class="charts">${filters.period === '7' ? weekChart('complaintVolume', days) : ''}
        <section class="card complaint-breakdown">
        <div class="card-head"><h2>${t('complaintBreakdown')}</h2></div>
        ${groups.length ? `<ul>${groups.map(group => `<li><a href="#${escape(url({ category: group.category }))}">
          ${label(group.category)} <strong>${number(group.count)}</strong></a></li>`).join('')}</ul>
          ` : `<p class="empty">${t('complaintsEmpty')}</p>`}
        </section>
        <section class="card complaint-breakdown">
          <div class="card-head"><h2>${t('complaintTrends')}</h2></div>
          <div class="list-body"><p class="muted">${t('complaintPeriod_' + filters.period)}</p>
          ${breakdown.length ? `<div class="table-scroll"><table><thead><tr>
            ${['complaintChannel', 'complaintLanguage', 'complaintCurrentPeriod', 'complaintPreviousPeriod', 'complaintChange'].map(key => `<th scope="col">${t(key)}</th>`).join('')}
            </tr></thead><tbody>${breakdown.map(item => `<tr>
            <td>${label(item.channel)}</td><td>${languageLabel(item.language)}</td><td>${number(item.count)}</td>
            <td>${number(item.previous)}</td><td><bdi>${item.change > 0 ? '+' : ''}${number(item.change)}</bdi></td></tr>`).join('')}</tbody></table></div>
            ` : `<p class="empty">${t('complaintsEmpty')}</p>`}</div>
        </section></div>` : ''}
      <section class="card">
        <div class="card-head"><h2>${t('complaintCases')}</h2>
          <button type="button" class="button primary" data-new-complaint>${t(staff ? 'recordComplaint' : 'newComplaint')}</button></div>
        <form id="complaint-filters" class="filters catalog-filters">
          <label>${t('status')}<select name="status">${option('', t('allStatuses'), filters.status)}
            ${statuses.map(key => option(key, label(key), filters.status)).join('')}</select></label>
          <label>${t('complaintCategory')}<select name="category">${option('', t('allComplaintCategories'), filters.category)}
            ${categories.map(key => option(key, label(key), filters.category)).join('')}</select></label>
          ${staff ? `<label>${t('complaintChannel')}<select name="channel">
            ${option('', t('complaintAllChannels'), filters.channel)}${channels.map(key => option(key, label(key), filters.channel)).join('')}</select></label>
          <label>${t('complaintLanguage')}<select name="language">
            ${option('', t('complaintAllLanguages'), filters.language)}${languages.map(key => option(key, languageLabel(key), filters.language)).join('')}</select></label>
          <label>${t('complaintTrendPeriod')}<select name="period">
            ${periods.map(key => option(String(key), t('complaintPeriod_' + key), filters.period)).join('')}</select></label>` : ''}
          <button class="button secondary" type="submit">${t('applyFilters')}</button>
        </form>
        ${rows.length ? `<div class="table-scroll"><table><thead><tr>
          ${['reference', 'complaintCategory', ...(staff ? ['complaintChannel', 'complaintLanguage'] : []), 'status', 'updated', 'action'].map(key => `<th scope="col">${t(key)}</th>`).join('')}
          </tr></thead><tbody>${rows.map(row => `<tr><td class="ref"><bdi>${escape(reference(row.id))}</bdi></td>
            <td>${label(row.category)}</td>${staff ? `<td>${label(row.channel)}</td><td>${languageLabel(row.language)}</td>` : ''}<td>${badge(row.status)}</td>
            <td><time datetime="${escape(row.updated)}">${date(row.updated)}</time></td>
            <td><button type="button" class="button text" data-open-complaint="${escape(row.id)}"
              aria-label="${t('view')} ${escape(reference(row.id))}">${t('view')}</button></td></tr>`).join('')}</tbody></table></div>`
          : `<p class="empty">${t('complaintsEmpty')}</p>`}
        ${hasPages ? `<div class="pager">${filters.page > 1 ? `<a class="button secondary" href="#${escape(url({ ...filters, page: filters.page - 1 }))}">${t('previous')}</a>` : ''}
          <span>${t('page')} ${number(filters.page)}</span>
          ${hasNext ? `<a class="button secondary" href="#${escape(url({ ...filters, page: filters.page + 1 }))}">${t('next')}</a>` : ''}
        </div>` : ''}
      </section>`
  }

  function bind(view) {
    view.querySelector('#complaint-filters')?.addEventListener('submit', event => {
      event.preventDefault()
      go(url(Object.fromEntries(new FormData(event.currentTarget))))
    })
  }

  async function show(title, load, content, attach) {
    const current = frame()
    const dialog = modal(title, `<p role="status">${t('loading')}</p>`)
    let data
    try {
      data = await load()
    } catch (error) {
      if (current !== frame() || !dialog.open) return
      dialog.close()
      throw error
    }
    if (current !== frame() || !dialog.open) return
    modal(title, content(data))
    attach(dialog, data, current)
  }

  function bindSave(dialog, current, key, save, onSuccess = render) {
    const form = dialog.querySelector('#complaint-form')
    if (!form) return
    form.addEventListener('submit', event => {
      event.preventDefault()
      const values = new FormData(form)
      const action = event.submitter?.value
      commit(form, async () => {
        await save(values, action)
        if (current !== frame() || !dialog.open || !form.isConnected) return
        dialog.close()
        notify(t(key))
        onSuccess()
      })
    })
  }

  async function create(referral) {
    const staff = !patient()
    const id = crypto.randomUUID()
    return show(staff ? 'recordComplaint' : 'newComplaint', () => request(endpoint), ({ categories, channels, languages }) => `
      <p class="muted">${t(staff ? 'complaintStaffIntake' : 'complaintUse')}</p>
      <form id="complaint-form" class="stack">
        ${categoryField(categories)}
        ${staff ? `<label>${t('complaintChannel')}<select name="channel" required>
          ${option('', t('complaintChoose'), '')}${channels.filter(key => key !== 'portal').map(key => option(key, label(key), '')).join('')}</select></label>
          <label>${t('complaintFullReferral')}<input name="referral" required maxlength="36" dir="ltr" autocomplete="off" value="${escape(referral || '')}"></label>` : ''}
        <label>${t('complaintLanguage')}<select name="language" required>
          ${option('', t('complaintChoose'), '')}${languages.map(key => option(key, languageLabel(key), '')).join('')}</select></label>
        <label>${t('complaintDescription')}<textarea name="description" rows="5" maxlength="2000" required dir="auto"></textarea></label>
        <button class="button primary" type="submit">${t('submit')}</button>
      </form>`, (dialog, _, current) => bindSave(dialog, current, 'complaintSent',
        values => {
          if (staff) values.set('referral', values.get('referral').trim().toLowerCase())
          return request(endpoint, { id, ...Object.fromEntries(values) })
        }, () => go('complaints')))
  }

  function reviewForm(row) {
    const reviewing = row.status === 'in_review'
    return `<form id="complaint-form" class="stack case-review">
      ${categoryField(row.categories, row.category)}
      <button class="button secondary" type="submit" value="review">
        ${t(reviewing ? 'saveComplaintCategory' : 'startComplaintReview')}</button>
      ${reviewing ? `<label>${t('complaintResponse')}<textarea name="resolution" rows="4" maxlength="2000" dir="auto"></textarea></label>
        <button class="button primary" type="submit" value="resolve">${t('resolveComplaint')}</button>` : ''}
    </form>`
  }

  async function open(id) {
    const path = endpoint + '/' + encodeURIComponent(id)
    return show('complaintDetails', () => request(path), row => `
      <div class="detail-meta"><bdi class="ref">${escape(reference(row.id))}</bdi>${badge(row.status)}</div>
      <dl class="detail"><div><dt>${t('complaintCategory')}</dt><dd>${label(row.category)}</dd></div>
        <div><dt>${t('complaintChannel')}</dt><dd>${label(row.channel)}</dd></div>
        <div><dt>${t('complaintLanguage')}</dt><dd>${languageLabel(row.language)}</dd></div>
        <div><dt>${t('updated')}</dt><dd><time datetime="${escape(row.updated)}">${date(row.updated)}</time></dd></div></dl>
      <h3>${t('complaintDescription')}</h3><p class="entered" dir="auto">${escape(row.description)}</p>
      ${row.resolution ? `<h3>${t('complaintResponse')}</h3><p class="entered" dir="auto">${escape(row.resolution)}</p>` : ''}
      ${!patient() && row.status !== 'resolved' ? reviewForm(row) : ''}
    `, (dialog, row, current) => bindSave(dialog, current, 'complaintUpdated',
      (values, action) => request(path, { ...Object.fromEntries(values), action: action || 'review', version: row.version })))
  }

  return { view, bind, create, open }
}
