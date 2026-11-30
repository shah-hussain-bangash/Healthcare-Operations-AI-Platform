import { audit, services, transaction } from './database.js'
import { allow, HttpError } from './referrals.js'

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
