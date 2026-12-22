const fields = ['location', 'description', 'access']

const searchText = value => value.normalize('NFKD').replace(/[\p{M}ـ]/gu, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').toLowerCase()

export function facilityDirectory({ t, escape, date, number, serviceNames, request, modal, commit, notify, render, patient, clinicalReviewer, routingRecoveryQueue, clarificationWait, language, frame }) {
  function localized(profile, field) {
    const preferred = language() === 'ar' ? 'Ar' : 'En'
    const fallback = preferred === 'Ar' ? 'En' : 'Ar'
    const variant = profile[field + preferred] ? preferred : fallback
    const value = profile[field + variant]
    return value ? `<bdi lang="${variant.toLowerCase()}">${escape(value)}</bdi>` : ''
  }

  const routingSummaryEndpoint = '/api/referral-routing/summary'
  const routingStatus = {
    unavailable: 'routingOwnerUnavailable', unassigned: 'routingNoDefault'
  }

  function routingSummarySnapshot(summary) {
    if (!summary) return `<p class="empty">${t('routingSummaryUnavailable')}</p>`
    const { asOf } = summary

    const rows = [...summary.rows].sort((a, b) =>
      Number(b.status === 'unavailable') - Number(a.status === 'unavailable') || b.missed - a.missed)
    // These columns contain service codes, status enums, numeric counts, and ISO times.
    const csv = [
      'service,routing_status,missed_referrals,oldest_received_utc,snapshot_utc,missed_referrals_24h_or_more',
      ...rows.map(({ service, status, missed, missed24h, oldest }) =>
        [service, status, missed, oldest?.receivedAt ?? '', asOf, missed24h].join(','))
    ].join('\r\n') + '\r\n'
    return `<div class="routing-snapshot">
      <p class="muted">${t('appointmentSnapshotTime')} · <time data-routing-snapshot datetime="${escape(asOf)}">${date(asOf)}</time></p>
      <a class="button secondary" data-routing-csv download="careops-routing-backlog.csv"
        href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}">${t('downloadRoutingBacklog')}</a>
    </div>
    <ul class="operations-list routing-rules">${rows.map(({ service, owner, status, missed, missed24h, oldest }) =>
      `<li data-routing-service="${escape(service)}" data-routing-status="${escape(status)}">
        <div><strong>${t(service)}</strong>
          ${owner ? `<bdi>${escape(owner.name)}</bdi> · ${t(owner.role)}` : t(routingStatus[status])}
          ${oldest ? `<div class="routing-oldest">
            <a href="#${escape(routingRecoveryQueue({ service, referral: oldest.id }))}" data-routing-oldest="${escape(service)}"
              aria-label="${escape(t('openOldestMissedReferral') + ' · ' + t(service))}">
              ${t('oldestMissedReferral')} · <time datetime="${escape(oldest.receivedAt)}">${date(oldest.receivedAt)}</time></a>
            <small class="muted">${clarificationWait(oldest.receivedAt, asOf)}</small>
          </div>` : ''}
        </div>
        <div class="routing-rule-actions">
          ${missed > 0 ? `<a class="button secondary" href="#${escape(routingRecoveryQueue({ service }))}"
            data-routing-recovery-service="${escape(service)}"
            aria-label="${escape(t('routingMissedCount') + ' · ' + t(service) + ' · ' + number(missed))}">
            ${t('routingMissedCount')} <strong>${number(missed)}</strong></a>`
            : `<span class="muted" data-routing-recovery-clear>${t('routingMissedCount')} · ${number(0)}</span>`}
          ${missed24h > 0 ? `<a class="button secondary" href="#${escape(routingRecoveryQueue({ service, aged: true }))}"
            data-routing-recovery-24h="${escape(service)}"
            aria-label="${escape(t('routingRecovery24hTitle') + ' · ' + t(service) + ' · ' + number(missed24h))}">
            ${t('routingRecovery24hCount')} <strong>${number(missed24h)}</strong></a>` : ''}
          <button type="button" class="button secondary" data-referral-routing="${escape(service)}"
            aria-label="${escape(t('editRoutingRule') + ' · ' + t(service))}">${t('editRoutingRule')}</button>
        </div>
      </li>`).join('')}</ul>`
  }

  function routingSummary(summary) {
    return `<section class="card routing-summary" aria-labelledby="referral-routing-summary-title" data-routing-summary>
      <div class="card-head">
        <h2 id="referral-routing-summary-title" tabindex="-1">${t('routingRulesTitle')}</h2>
        <button type="button" class="button secondary" data-refresh-referral-routing>${t('refreshRoutingRules')}</button>
      </div>
      <div data-routing-rules>${routingSummarySnapshot(summary)}</div>
    </section>`
  }

  let routingRefreshVersion = 0
  async function refreshRouting(panel, { saved = false } = {}) {
    if (!panel?.isConnected || (!saved && panel.getAttribute('aria-busy') === 'true')) return
    const version = ++routingRefreshVersion
    const current = () => panel.isConnected && version === routingRefreshVersion
    const refresh = panel.querySelector('[data-refresh-referral-routing]')
    panel.setAttribute('aria-busy', 'true')
    refresh.setAttribute('aria-disabled', 'true')
    try {
      const summary = await request(routingSummaryEndpoint)
      if (!current()) return
      const rows = panel.querySelector('[data-routing-rules]')
      const active = document.activeElement
      const focused = rows.contains(active) ? active.closest('[data-routing-service]')?.dataset.routingService : null
      const controls = ['data-routing-oldest', 'data-routing-recovery-service', 'data-routing-recovery-24h', 'data-referral-routing', 'data-routing-csv']
      const control = rows.contains(active) && controls.find(attribute => active.hasAttribute(attribute))
      rows.innerHTML = routingSummarySnapshot(summary)
      if (focused) {
        const serviceRow = rows.querySelector(`[data-routing-service="${CSS.escape(focused)}"]`)
        const target = (control && serviceRow?.querySelector(`[${control}]`)) || serviceRow?.querySelector('[data-referral-routing]')
        target?.focus()
      } else if (control === 'data-routing-csv') rows.querySelector('[data-routing-csv]')?.focus()
      if (!saved) notify(t('routingSummaryRefreshed'))
    } catch {
      if (current()) notify(t(saved ? 'routingSavedRefreshFailed' : 'routingSummaryUnavailable'), true)
    } finally {
      if (current()) {
        panel.removeAttribute('aria-busy')
        refresh.removeAttribute('aria-disabled')
      }
    }
  }

  async function view() {
    const reviewer = clinicalReviewer()
    const [{ profiles, canEdit }, { providers }, routing] = await Promise.all([
      request('/api/directory'), request('/api/directory/providers'),
      reviewer ? request(routingSummaryEndpoint).catch(() => null) : null
    ])
    const byService = Map.groupBy(providers, provider => provider.service)
    const intro = canEdit ? 'serviceDirectoryStaffIntro'
      : patient() ? 'serviceDirectoryPatientIntro' : 'serviceDirectoryReadOnlyIntro'
    return `<p class="page-intro">${t(intro)}</p>
      ${reviewer ? routingSummary(routing) : ''}
      <div class="filters card" id="service-filters">
        <label>${t('serviceSearch')}<input type="search" name="q" dir="auto" maxlength="120" autocomplete="off"></label>
        <label class="check"><input type="checkbox" name="open"> ${t('serviceAcceptingOnly')}</label>
      </div>
      <p class="muted" id="service-result-count" role="status">${t('serviceResults')} ${number(profiles.length)}</p>
      <p class="empty" id="service-empty" hidden>${t('serviceNoResults')}</p>
      <div class="service-directory">${profiles.map(profile => {
        const state = profile.intakeOpen ? 'serviceIntakeOpen' : 'serviceIntakePaused'
        const details = fields.map(field => {
          const value = localized(profile, field)
          return value ? `<dt>${t('service_' + field)}</dt><dd>${value}</dd>` : ''
        }).join('')
        const clinicians = byService.get(profile.service) ?? []
        const terms = [profile.service, ...serviceNames(profile.service),
          ...fields.flatMap(field => [profile[field + 'En'], profile[field + 'Ar']]),
          ...clinicians.flatMap(provider => [provider.nameEn, provider.nameAr, provider.roleEn, provider.roleAr])]
        return `<section class="card service-profile" data-find-service="${escape(searchText(terms.join(' ')))}"
          data-intake-open="${profile.intakeOpen}" aria-labelledby="service-${escape(profile.service)}">
          <div class="service-profile-heading"><h2 id="service-${escape(profile.service)}">${t(profile.service)}</h2><span class="badge ${state}">${t(state)}</span></div>
          ${details ? `<dl>${details}</dl>` : `<p class="muted">${t('serviceDetailsEmpty')}</p>`}
          ${clinicians.length ? `<section class="service-providers">
            <h3>${t('directoryProviders')}</h3>
            <ul>${clinicians.map(provider => `<li data-directory-provider="${escape(provider.id)}">
              <span><strong>${localized(provider, 'name')}</strong>
                ${localized(provider, 'role') ? `<small>${localized(provider, 'role')}</small>` : ''}
                ${canEdit && !provider.published ? `<small>${t('providerHidden')}</small>` : ''}</span>
              ${canEdit ? `<button type="button" class="button secondary" data-edit-provider="${escape(provider.id)}"
                data-provider-service="${escape(profile.service)}">${t('editProvider')}</button>` : ''}
            </li>`).join('')}</ul>
          </section>` : ''}
          ${canEdit ? `<div class="service-profile-footer">${profile.updated ? `<span class="muted">${t('updated')} ${date(profile.updated)}</span>` : ''}
            <button type="button" class="button secondary" data-provider-service="${escape(profile.service)}">${t('addProvider')}</button>
            ${clinicalReviewer() ? `<button type="button" class="button secondary"
              data-referral-routing="${escape(profile.service)}">${t('referralRouting')}</button>` : ''}
            <button type="button" class="button secondary" data-edit-service="${escape(profile.service)}">${t('editService')}</button></div>` : ''}
          ${patient() && profile.intakeOpen ? `<div class="service-profile-footer"><button type="button" class="button primary" data-new data-service="${escape(profile.service)}">${t('startServiceReferral')}</button></div>` : ''}
        </section>`
      }).join('')}</div>`
  }

  function bind(view) {
    const filters = view.querySelector('#service-filters')
    if (!filters) return
    filters.addEventListener('input', () => {
      const words = searchText(filters.querySelector('[name=q]').value.trim()).split(/\s+/)
      const openOnly = filters.querySelector('[name=open]').checked
      let visible = 0
      for (const card of view.querySelectorAll('[data-find-service]')) {
        const matches = (!openOnly || card.dataset.intakeOpen === 'true') &&
          words.every(word => card.dataset.findService.includes(word))
        card.hidden = !matches
        if (matches) visible++
      }
      view.querySelector('#service-result-count').textContent = t('serviceResults') + ' ' + number(visible)
      view.querySelector('#service-empty').hidden = visible > 0
    })
  }

  async function edit(service) {
    const current = frame()
    const dialog = modal('editService', `<p role="status">${t('loading')}</p>`)
    let data
    try {
      data = await request('/api/directory')
    } catch (error) {
      dialog.close()
      throw error
    }
    if (frame() !== current || !dialog.open) return
    const profile = data.profiles.find(item => item.service === service)
    if (!data.canEdit || !profile) {
      dialog.close()
      throw new Error('forbidden')
    }
    const groups = fields.map(field => `<fieldset class="service-fields">
      <legend>${t('service_' + field)}</legend>
      ${['En', 'Ar'].map(language => {
        const key = field + language
        return `<label>${t('serviceLang' + language)}
          ${field === 'location' ? `<input name="${key}" maxlength="120" dir="auto" value="${escape(profile[key])}">`
            : `<textarea name="${key}" maxlength="400" rows="2" dir="auto">${escape(profile[key])}</textarea>`}
        </label>`
      }).join('')}
    </fieldset>`).join('')
    modal('editService', `<h3>${t(profile.service)}</h3>
      <form id="service-profile-form" class="stack">
        ${groups}
        <label class="check"><input type="checkbox" name="intakeOpen" ${profile.intakeOpen ? 'checked' : ''}> ${t('acceptReferrals')}</label>
        <p class="muted">${t('pauseIntakeScope')}</p>
        <button type="submit" class="button primary">${t('saveService')}</button>
      </form>`)
    dialog.querySelector('#service-profile-form').addEventListener('submit', event => {
      event.preventDefault()
      const form = event.currentTarget
      const values = Object.fromEntries(new FormData(form))
      commit(form, async () => {
        await request('/api/directory', { ...values, service, version: profile.version, intakeOpen: values.intakeOpen === 'on' })
        if (frame() === current && dialog.open && form.isConnected) {
          dialog.close()
          notify(t('serviceSaved'))
          render()
        }
      })
    })
  }

  async function editProvider(service, id) {
    const current = frame()
    const title = id ? 'editProvider' : 'addProvider'
    const dialog = modal(title, `<p role="status">${t('loading')}</p>`)
    let data
    try {
      data = await Promise.all([request('/api/directory/providers'), request('/api/directory')])
    } catch (error) {
      dialog.close()
      throw error
    }
    if (frame() !== current || !dialog.open) return
    const [{ canEdit, providers }, { profiles }] = data
    const provider = id ? providers.find(item => item.id === id) : {}
    if (!canEdit || !provider) {
      dialog.close()
      throw new Error('forbidden')
    }
    const providerId = id ?? crypto.randomUUID()
    const serviceOptions = profiles.map(({ service: key }) =>
      `<option value="${key}"${key === (provider.service ?? service) ? ' selected' : ''}>${t(key)}</option>`).join('')
    const groups = ['name', 'role'].map(field => `<fieldset class="service-fields">
      <legend>${t(field === 'name' ? 'providerName' : 'providerRole')}</legend>
      ${['En', 'Ar'].map(lang => `<label>${t('serviceLang' + lang)}
        <input name="${field + lang}" maxlength="120" dir="auto" value="${escape(provider[field + lang] ?? '')}">
      </label>`).join('')}
    </fieldset>`).join('')
    modal(title, `<form id="provider-form" class="stack">
      <label>${t('service')}<select name="service">${serviceOptions}</select></label>
      ${groups}
      <p class="muted">${t('provider_name_required')}</p>
      <label class="check"><input type="checkbox" name="published"${provider.published ? ' checked' : ''}> ${t('publishProvider')}</label>
      <button type="submit" class="button primary">${t('saveProvider')}</button>
    </form>`)
    dialog.querySelector('#provider-form').addEventListener('submit', event => {
      event.preventDefault()
      const form = event.currentTarget
      const values = Object.fromEntries(new FormData(form))
      commit(form, async () => {
        await request('/api/directory/providers', {
          ...values, id: providerId, version: provider.version ?? 0, published: values.published === 'on'
        })
        if (frame() === current && dialog.open && form.isConnected) {
          dialog.close()
          notify(t('providerSaved'))
          await render()
          if (frame() === current + 1) {
            const target = document.querySelector(`[data-edit-provider="${providerId}"]`)
            target?.focus()
          }
        }
      })
    })
  }

  async function editRouting(service) {
    const current = frame()
    const panel = document.querySelector('[data-routing-summary]')
    const dialog = modal('referralRouting', `<p role="status">${t('loading')}</p>`)
    const endpoint = '/api/referral-routing'
    let rule
    try {
      rule = await request(endpoint + '?' + new URLSearchParams({ service }))
    } catch (error) {
      if (frame() === current && dialog.open) dialog.close()
      throw error
    }
    if (frame() !== current || !dialog.open) return
    const unavailable = rule.assignee && !rule.eligibleStaff.some(staff => staff.id === rule.assignee)
    modal('referralRouting', `<h3>${t(service)}</h3>
      <form id="referral-routing-form" class="stack">
        <p>${t('referralRoutingScope')}</p>
        ${unavailable ? `<p role="status">${t('referralRouteUnavailable')}</p>` : ''}
        <label>${t('referralDefaultOwner')}<select name="assignee">
          <option value="">${t('referralRoutingUnassigned')}</option>
          ${rule.eligibleStaff.map(staff => `<option value="${escape(staff.id)}"${rule.assignee === staff.id ? ' selected' : ''}>
            ${escape(staff.name)} · ${t(staff.role)}</option>`).join('')}
        </select></label>
        <button type="submit" class="button primary">${t('saveReferralRouting')}</button>
      </form>`)
    dialog.querySelector('#referral-routing-form').addEventListener('submit', event => {
      event.preventDefault()
      const form = event.currentTarget
      const assignee = form.elements.assignee.value || null
      commit(form, async () => {
        await request(endpoint, { service, assignee, version: rule.version })
        if (frame() === current && dialog.open && form.isConnected) {
          dialog.close()
          notify(t('referralRoutingSaved'))
          await refreshRouting(panel, { saved: true })
        }
      })
    })
  }

  return { view, bind, edit, editProvider, editRouting, refreshRouting }
}
