import { audit, services, transaction } from './database.js'
import { allow, HttpError, referralId } from './referrals.js'

const editors = ['coordinator', 'reviewer']
const profileFields = [
  ['locationEn', 120], ['locationAr', 120],
  ['descriptionEn', 400], ['descriptionAr', 400],
  ['accessEn', 400], ['accessAr', 400]
]
const columns = `service, intake_open AS intakeOpen, location_en AS locationEn, location_ar AS locationAr,
  description_en AS descriptionEn, description_ar AS descriptionAr, access_en AS accessEn, access_ar AS accessAr,
  version, updated`

export function readDirectory(db, user) {
  const stored = db.prepare(`SELECT ${columns} FROM facility_services WHERE facility=?`).all(user.facility)
  const profiles = new Map(stored.map(profile => [profile.service, profile]))
  return {
    canEdit: editors.includes(user.role),
    profiles: services.map(service => {
      const profile = profiles.get(service)
      return profile ? { ...profile, intakeOpen: Boolean(profile.intakeOpen) } : {
        service, intakeOpen: true, version: 0, updated: null,
        ...Object.fromEntries(profileFields.map(([key]) => [key, '']))
      }
    })
  }
}

export function updateServiceProfile(db, user, input) {
  allow(user, ...editors)
  if (!services.includes(input.service) || typeof input.intakeOpen !== 'boolean' ||
      !Number.isSafeInteger(input.version) || input.version < 0) {
    throw new HttpError(400, 'invalid_input')
  }
  const values = profileFields.map(([key, limit]) => {
    const value = input[key]
    if (typeof value !== 'string' || value.length > limit) throw new HttpError(400, 'invalid_input')
    return value.trim()
  })
  return transaction(db, () => {
    const current = db.prepare(`SELECT ${columns} FROM facility_services WHERE facility=? AND service=?`)
      .get(user.facility, input.service)
    if ((current?.version ?? 0) !== input.version) throw new HttpError(409, 'service_changed')
    const intakeOpen = Number(input.intakeOpen)
    const version = input.version + 1
    const updated = new Date().toISOString()
    db.prepare(`INSERT INTO facility_services VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(facility,service) DO UPDATE SET intake_open=excluded.intake_open,
        location_en=excluded.location_en, location_ar=excluded.location_ar,
        description_en=excluded.description_en, description_ar=excluded.description_ar,
        access_en=excluded.access_en, access_ar=excluded.access_ar, version=excluded.version, updated=excluded.updated`)
      .run(user.facility, input.service, intakeOpen, ...values, version, updated)
    audit(db, user, 'service_directory_updated', null, input.service)
    if ((current?.intakeOpen ?? 1) !== intakeOpen) {
      audit(db, user, intakeOpen ? 'service_intake_opened' : 'service_intake_paused', null, input.service)
    }
    return { service: input.service, version, updated }
  })
}

const providerFields = ['nameEn', 'nameAr', 'roleEn', 'roleAr']
const providerColumns = `id, service, name_en AS nameEn, name_ar AS nameAr,
  role_en AS roleEn, role_ar AS roleAr, published, version, updated`

export function readProviders(db, user) {
  const canEdit = editors.includes(user.role)
  const providers = db.prepare(`SELECT ${providerColumns} FROM directory_providers
    WHERE facility=? AND (published=1 OR ?=1) ORDER BY name_en COLLATE NOCASE,name_ar,id`)
    .all(user.facility, Number(canEdit))
  return { canEdit, providers: providers.map(provider => ({ ...provider, published: Boolean(provider.published) })) }
}

export function saveProvider(db, user, input) {
  allow(user, ...editors)
  const { id, service, published, version } = input
  if (typeof id !== 'string' || !referralId.test(id) || !services.includes(service) || typeof published !== 'boolean' ||
      !Number.isSafeInteger(version) || version < 0) throw new HttpError(400, 'invalid_input')
  const values = providerFields.map(key => {
    if (typeof input[key] !== 'string' || input[key].length > 120) throw new HttpError(400, 'invalid_input')
    return input[key].trim()
  })
  if (!values[0] && !values[1]) throw new HttpError(400, 'provider_name_required')

  return transaction(db, () => {
    const current = db.prepare(`SELECT ${providerColumns} FROM directory_providers WHERE id=? AND facility=?`)
      .get(id, user.facility)
    if (!current && version > 0) throw new HttpError(404, 'not_found')
    const visibility = Number(published)
    if (current?.version === version + 1 && current.service === service && current.published === visibility &&
        providerFields.every((key, index) => current[key] === values[index])) {
      return { id, version: current.version, updated: current.updated }
    }
    if ((current?.version ?? 0) !== version) throw new HttpError(409, 'provider_changed')
    const updated = new Date().toISOString()
    const saved = db.prepare(`INSERT INTO directory_providers
      (id,facility,service,name_en,name_ar,role_en,role_ar,published,version,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET service=excluded.service,name_en=excluded.name_en,name_ar=excluded.name_ar,
        role_en=excluded.role_en,role_ar=excluded.role_ar,published=excluded.published,version=excluded.version,
        updated=excluded.updated WHERE directory_providers.facility=excluded.facility`)
      .run(id, user.facility, service, ...values, visibility, version + 1, updated)
    if (!saved.changes) throw new HttpError(409, 'provider_changed')
    audit(db, user, 'directory_provider_updated', null, service, null, null, null, null, id)
    if ((current?.published ?? 0) !== visibility) {
      audit(db, user, published ? 'directory_provider_published' : 'directory_provider_unpublished', null, service, null, null, null, null, id)
    }
    return { id, version: version + 1, updated }
  })
}
