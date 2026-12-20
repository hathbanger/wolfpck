// Candidate values are hashed at selection and verified by the daemon on request.
const { createHmac, randomBytes, randomUUID } = require('node:crypto')
const { providerNames, readProviderEnvFile } = require('./provider-env-file.cjs')

const providers = {
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models?limit=1',
  openrouter: 'https://openrouter.ai/api/v1/key',
  'vercel-token-pass': 'https://ai-gateway.vercel.sh/v1/credits',
}

async function verifyKey(scope, value, request = fetch) {
  const headers =
    scope === 'anthropic'
      ? { 'x-api-key': value, 'anthropic-version': '2023-06-01' }
      : { authorization: 'Bearer ' + value }
  try {
    const response = await request(providers[scope], {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    await response.body?.cancel()
    if (response.ok) return 'Accepted'
    return (
      {
        401: 'Rejected',
        402: 'Billing required',
        403: 'Access denied',
        429: 'Rate limited',
      }[response.status] || 'Couldn’t verify'
    )
  } catch {
    return 'Couldn’t verify'
  }
}
function envCandidates(request = fetch) {
  const groups = new Map(),
    pepper = randomBytes(32)
  const fingerprint = (v) =>
    createHmac('sha256', pepper).update(v).digest('hex')
  const names = Object.values(providerNames)
  function listValues(pack, values, path) {
    const rows = Object.entries(providerNames)
      .filter(([, name]) => Object.hasOwn(values, name))
      .map(([scope, name]) => ({
        id: randomUUID(), scope, tag: fingerprint(values[name]), status: 'Unchecked',
      }))
    groups.set(pack, { path, rows })
    return rows.map(({ id, scope, status }) => ({
      id,
      scope,
      name: providerNames[scope],
      status,
    }))
  }
  function list(pack, path) {
    return listValues(pack, readProviderEnvFile(path), path)
  }
  function validated(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values) ||
        Object.entries(values).some(([name, value]) => !names.includes(name) ||
          typeof value !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(value)))
      throw Error('Choose a .env file with supported provider keys.')
    return values
  }
  function stage(pack, values) {
    return listValues(pack, validated(values))
  }
  function lookup(pack, id, scope, values) {
    const group = groups.get(pack),
      row = group?.rows.find((x) => x.id === id)
    if (!row || (scope && scope !== row.scope))
      throw Error('Select the key for this provider again.')
    const keys = group.path ? readProviderEnvFile(group.path) : validated(values)
    const value = keys[providerNames[row.scope]]
    if (!value || fingerprint(value) !== row.tag)
      throw Error('The key changed. Choose the file and check it again.')
    return { row, value }
  }
  async function check(pack, ids, values) {
    if (
      !Array.isArray(ids) ||
      ids.length > Object.keys(providerNames).length ||
      !ids.length ||
      new Set(ids).size !== ids.length
    )
      throw Error('Select the detected keys to check.')
    return Promise.all(
      ids.map(async (id) => {
        const { row, value } = lookup(pack, id, undefined, values)
        row.status = await verifyKey(row.scope, value, request)
        return {
          id,
          scope: row.scope,
          name: providerNames[row.scope],
          status: row.status,
        }
      }),
    )
  }
  function approvedValue(pack, id, scope, values) {
    const { row, value } = lookup(pack, id, scope, values)
    if (row.status !== 'Accepted')
      throw Error('Check this key with its provider first.')
    return value
  }
  return { list, stage, check, approvedValue }
}
module.exports = { envCandidates, verifyKey }
