import { parseArgs } from 'node:util'
import { publicOrigin } from './server.js'
import { exchangeConfiguration, verifyConditionalCreate } from './exchange.js'
import { HttpError } from './referrals.js'

try {
  const { values } = parseArgs({
    options: { metadata: { type: 'boolean' }, 'expect-receiver': { type: 'string' } }
  })
  const env = process.env
  if (env.APP_MODE !== 'production') throw new HttpError(400, 'production_configuration_required')
  const target = exchangeConfiguration(env, false, publicOrigin(env.APP_ORIGIN, false))
  if (!target) throw new HttpError(400, 'exchange_not_configured')
  const expected = values['expect-receiver']
  if (expected !== undefined && expected !== target.key) throw new HttpError(409, 'receiver_identity_changed')
  if (values.metadata) await verifyConditionalCreate(target)
  console.log(JSON.stringify({
    facility: target.facility,
    recipient: target.name,
    receiverKey: target.key,
    serviceRequestEndpoint: target.endpoint,
    identifierSystem: target.system,
    metadata: values.metadata ? 'conditional_create_advertised' : 'unchecked'
  }, null, 2))
} catch (error) {
  // Keep URLs supplied in invalid configuration, secrets, and remote response data out of errors.
  const reason = error instanceof HttpError ? error.message : 'invalid_configuration_or_arguments'
  console.error(JSON.stringify({ error: reason }))
  process.exitCode = 1
}
