const fields = ['location', 'description', 'access']

export function facilityDirectory({ t, escape, date, request, modal, commit, notify, render, patient, language, frame }) {
  function profileValue(profile, field) {
    const preferred = language() === 'ar' ? 'Ar' : 'En'
    const fallback = preferred === 'Ar' ? 'En' : 'Ar'
    const variant = profile[field + preferred] ? preferred : fallback
    const value = profile[field + variant]
    return value ? `<dd lang="${variant.toLowerCase()}" dir="auto">${escape(value)}</dd>` : ''
  }

  async function view() {
    const { profiles, canEdit } = await request('/api/directory')
    const intro = canEdit ? 'serviceDirectoryStaffIntro'
      : patient() ? 'serviceDirectoryPatientIntro' : 'serviceDirectoryReadOnlyIntro'
    return `<p class="page-intro">${t(intro)}</p>
      <div class="service-directory">${profiles.map(profile => {
        const state = profile.intakeOpen ? 'serviceIntakeOpen' : 'serviceIntakePaused'
        const details = fields.map(field => {
          const value = profileValue(profile, field)
          return value ? `<dt>${t('service_' + field)}</dt>${value}` : ''
        }).join('')
        return `<section class="card service-profile" aria-labelledby="service-${escape(profile.service)}">
          <div class="service-profile-heading"><h2 id="service-${escape(profile.service)}">${t(profile.service)}</h2><span class="badge ${state}">${t(state)}</span></div>
          ${details ? `<dl>${details}</dl>` : `<p class="muted">${t('serviceDetailsEmpty')}</p>`}
          ${canEdit ? `<div class="service-profile-footer">${profile.updated ? `<span class="muted">${t('updated')} ${date(profile.updated)}</span>` : ''}
            <button type="button" class="button secondary" data-edit-service="${escape(profile.service)}">${t('editService')}</button></div>` : ''}
          ${patient() && profile.intakeOpen ? `<div class="service-profile-footer"><button type="button" class="button primary" data-new data-service="${escape(profile.service)}">${t('startServiceReferral')}</button></div>` : ''}
        </section>`
      }).join('')}</div>`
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

  return { view, edit }
}
