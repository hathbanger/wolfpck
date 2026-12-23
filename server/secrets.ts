import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { commandError } from '../runtime/host.ts'
import { HttpError, json, readJson } from './http.ts'
import type { SecuredRoute } from './api.ts'
import { isXAccountSecret, type SecretStore } from '../runtime/secrets.ts'

type EnvRow = { id: string; scope: string; name: string; status: string }
const { verifyKey, envCandidates } = createRequire(import.meta.url)('../runtime/env-keys.cjs') as {
  verifyKey: (scope: string, value: string) => Promise<string>
  envCandidates: () => {
    list: (key: string, file: string) => EnvRow[]
    stage: (key: string, values: unknown) => EnvRow[]
    check: (key: string, ids: unknown, values?: unknown) => Promise<EnvRow[]>
    approvedValue: (key: string, id: unknown, scope: string, values?: unknown) => string
  }
}

type Command = (action: string, args: Record<string, unknown>) => Promise<any>

class AccountSecretError extends HttpError {}
const providerScopes = ['openai', 'anthropic', 'openrouter', 'vercel-token-pass']
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const keyPattern = /^[\x21-\x7e]{1,8192}$/
const shownErrors = [
  'The key changed. Choose the file and check it again.',
  'Enter a value up to 64 KiB',
  'Check this key with its provider first.',
  'Choose a .env file with supported provider keys.',
  'Select the key for this provider again.',
]

export function secretRoutes(store: () => SecretStore, runtime: Command, packs: string, controlDeviceId: string): SecuredRoute[] {
  const saving = new Set<string>()
  const envKeys = envCandidates()
  const command: Command = (action, args) =>
    runtime(action, args).catch((e) => {
      throw new HttpError(400, commandError(e))
    })

  async function save(pack: unknown, id: unknown, value: unknown, device: string) {
    if (typeof id !== 'string') throw new HttpError(400, 'Select a credential request.')
    if (saving.has(id)) throw new HttpError(409, 'Save in progress')
    saving.add(id)
    try {
      const metadata = await command('secretMetadata', { pack, id })
      if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 65536) throw Error('Enter a value up to 64 KiB')
      if (isXAccountSecret(metadata.scope)) {
        if (device !== controlDeviceId) throw new AccountSecretError(403, 'The desktop control credential is required.')
        if (metadata.scope === 'account.x.chat-pin' && !/^\d{4}$/.test(value))
          throw new AccountSecretError(400, 'Enter the four-digit X Chat PIN.')
        if (metadata.scope === 'account.x.password' && (value.length > 1024 || /[\r\n\0]/.test(value)))
          throw new AccountSecretError(400, 'Enter the X account password.')
      }

      store().seal(metadata, value)
      return await command('secretStored', { pack, id })
    } catch (e) {
      if (e instanceof AccountSecretError) throw e
      if (e instanceof Error && shownErrors.includes(e.message)) throw new HttpError(400, e.message)
      throw new HttpError(400, 'Secure save unavailable. Check the request status and Keychain access.')
    } finally {
      saving.delete(id)
    }
  }

  // Store fingerprints and return opaque candidate IDs. A client-supplied value
  // must match the same selection and successful server-side check to be sealed.
  async function env(a: Record<string, any>, device: string) {
    if (typeof a.pack !== 'string' || !uuid.test(a.pack)) throw Error('Select a Pack.')
    if (typeof a.id !== 'string' || !uuid.test(a.id)) throw Error('Select a credential request.')
    const metadata = await command('secretMetadata', { pack: a.pack, id: a.id })
    if (!providerScopes.includes(metadata.scope)) throw Error('Select a provider credential request.')
    const key = device + '/' + a.pack + '/' + a.id
    if (a.action === 'validate') return true
    if (a.action === 'import') return envKeys.stage(key, a.values)
    if (a.action === 'check') return envKeys.check(key, a.ids, a.values)
    if (a.action === 'scan') {
      const file = join(packs, a.pack, '.env')
      return existsSync(file) ? envKeys.list(key, file) : envKeys.stage(key, {})
    }
    if (a.action === 'list') {
      if (typeof a.path !== 'string' || !isAbsolute(a.path)) throw Error('Choose a .env file.')
      return envKeys.list(key, a.path)
    }
    if (a.action === 'save') {
      let value
      try {
        value = envKeys.approvedValue(key, a.candidate, metadata.scope, a.values)
      } catch (e) {
        if (e instanceof Error && shownErrors.includes(e.message)) throw e
        throw Error('Secure save unavailable. Check the request status and Keychain access.')
      }
      return save(a.pack, a.id, value, device)
    }
    throw Error('Unavailable operation')
  }

  return [
    ['POST', /^\/v1\/secrets\/env$/, async (req, res, _params, _url, device) => {
      const a = await readJson(req, 64 * 1024)
      if (a.action === 'list' && device.id !== controlDeviceId) throw new HttpError(403, 'The desktop control credential is required')
      try {
        json(res, 200, { result: await env(a, device.id) })
      } catch (e) {
        if (e instanceof HttpError) throw e
        throw new HttpError(400, e instanceof Error ? e.message : 'Unavailable operation')
      }
    }],
    ['POST', /^\/v1\/secrets$/, async (req, res, _params, _url, device) => {
      const a = await readJson(req, 200_000)
      json(res, 200, { result: await save(a.pack, a.id, a.value, device.id) })
    }],
    ['POST', /^\/v1\/secrets\/verify$/, async (req, res) => {
      const a = await readJson(req)
      const metadata = await command('secretMetadata', { pack: a.pack, id: a.id })
      if (!providerScopes.includes(metadata.scope) || typeof a.value !== 'string' || !keyPattern.test(a.value))
        throw new HttpError(400, 'Enter a provider API key.')
      json(res, 200, { result: await verifyKey(metadata.scope, a.value) })
    }],
    ['POST', /^\/v1\/secrets\/share-token-pass$/, async (req, res, _params, _url, device) => {
      const a = await readJson(req)
      if (device.id !== controlDeviceId) throw new HttpError(403, 'The desktop control credential is required')
      const { grant, members } = await command('tokenPassSharePlan', { pack: a.pack })
      const shares = (members as string[]).map((member) => ({ ref: randomUUID(), member }))
      try {
        const { value } = store().open({ pack: a.pack, ref: grant.ref, member: grant.member }, grant.scope)
        for (const share of shares)
          if (!store().seal({ pack: a.pack, ...share, scope: grant.scope }, value)) throw Error('Secret reference already used')
      } catch {
        throw new HttpError(400, 'Protected storage unavailable')
      }
      if (shares.length) await command('tokenPassShared', { pack: a.pack, from: grant.ref, shares })
      json(res, 200, { result: { added: shares.length } })
    }],
    ['POST', /^\/v1\/secrets\/check$/, async (req, res) => {
      const a = await readJson(req)
      const grant = await command('credentialCheckGrant', { pack: a.pack, id: a.id })
      let stored
      try {
        stored = store().open({ pack: a.pack, ref: grant.ref, member: grant.member }, grant.scope)
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : 'Protected storage unavailable')
      }
      json(res, 200, { result: await verifyKey(grant.scope, stored.value) })
    }],
  ]
}
