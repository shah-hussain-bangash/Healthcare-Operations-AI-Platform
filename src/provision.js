import { randomUUID } from 'node:crypto'
import { audit, openDatabase, roles, transaction } from './database.js'

process.umask(0o077)
if (process.env.APP_MODE !== 'production' || !process.env.DB_PATH) {
  throw new Error('Provisioning requires APP_MODE=production and DB_PATH')
}
const [operation, ...args] = process.argv.slice(2)
const db = openDatabase(process.env.DB_PATH, 'production')
const required = (value, limit, label) => {
  if (!value?.trim() || value.length > limit) throw new Error(`Invalid ${label}`)
  return value.trim()
}

try {
  transaction(db, () => {
    if (operation === 'facility') {
      const [id, name, system] = args
      if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(id ?? '')) throw new Error('Invalid facility slug')
      const systemUrl = new URL(required(system, 255, 'patient identifier system'))
      if (systemUrl.protocol !== 'https:' || systemUrl.username || systemUrl.password || systemUrl.search || systemUrl.hash) {
        throw new Error('Patient identifier system must be a canonical HTTPS URL')
      }
      db.prepare('INSERT INTO facilities VALUES(?,?,?)').run(id, required(name, 120, 'facility name'), systemUrl.href)
      audit(db, { facility: id, id: 'provisioning-cli' }, 'facility_created')
    } else if (operation === 'user') {
      const [facility, role, subject, name] = args
      const issuer = required(process.env.OIDC_ISSUER, 255, 'OIDC_ISSUER')
      if (!roles.includes(role)) throw new Error('Invalid role')
      const patientIdentifier = role === 'patient' ? required(process.env.PATIENT_IDENTIFIER, 100, 'PATIENT_IDENTIFIER') : null
      const id = randomUUID()
      db.prepare('INSERT INTO users(id,issuer,subject,facility,name,role,patient_identifier) VALUES(?,?,?,?,?,?,?)')
        .run(id, issuer, required(subject, 255, 'OIDC subject'), facility, required(name, 120, 'display name'), role, patientIdentifier)
      audit(db, { facility, id: 'provisioning-cli' }, 'account_created')
    } else if (operation === 'disable') {
      const [subject] = args
      const issuer = required(process.env.OIDC_ISSUER, 255, 'OIDC_ISSUER')
      const user = db.prepare('UPDATE users SET active=0 WHERE issuer=? AND subject=? AND active=1 RETURNING id, facility')
        .get(issuer, required(subject, 255, 'OIDC subject'))
      if (!user) throw new Error('Active account was not found')
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id)
      audit(db, { facility: user.facility, id: 'provisioning-cli' }, 'account_disabled')
    } else {
      throw new Error('Expected facility, user, or disable')
    }
  })
  console.log('Provisioning change committed')
} finally {
  db.close()
}
