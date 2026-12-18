import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

export type KeychainRun = (args: string[], input?: string) => { status: number | null; stdout: string }
type Options = {
  env?: Record<string, string | undefined>
  platform?: string
  service?: string
  account?: string
  run?: KeychainRun
}

const security: KeychainRun = (args, input) => {
  const r = spawnSync('/usr/bin/security', args, { input, encoding: 'utf8', timeout: 15000, env: { PATH: '/usr/bin:/bin' } })
  return { status: r.status, stdout: r.stdout ?? '' }
}

function parse(text: string) {
  const s = text.trim()
  const key = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : /^[A-Za-z0-9+/]{43}=$/.test(s) ? Buffer.from(s, 'base64') : null
  return key?.length === 32 ? key : null
}

export function masterKey(o: Options = {}): Buffer {
  const env = o.env ?? process.env,
    platform = o.platform ?? process.platform,
    service = o.service ?? 'wolfpack-server',
    account = o.account ?? 'master-key',
    run = o.run ?? security
  if (env.WOLFPACK_MASTER_KEY !== undefined) {
    const key = parse(env.WOLFPACK_MASTER_KEY)
    if (!key) throw Error('WOLFPACK_MASTER_KEY must be 32 bytes as 64 hex characters or base64')
    return key
  }
  if (platform !== 'darwin') throw Error('Set WOLFPACK_MASTER_KEY to a 32-byte key. This host has no Keychain to hold one.')
  if (![service, account].every((s) => /^[\w.-]{1,128}$/.test(s))) throw Error('Invalid Keychain item name')
  const find = () => run(['find-generic-password', '-s', service, '-a', account, '-w'])
  const stored = (r: ReturnType<KeychainRun>) => {
    const key = parse(r.stdout)
    if (!key) throw Error('The Keychain item for the Wolfpack master key is not a 32-byte key')
    return key
  }
  const found = find()
  if (found.status === 0) return stored(found)
  if (found.status !== 44) throw Error('Keychain unavailable. Unlock the login Keychain and try again.')
  const added = run(['-i'], `add-generic-password -s ${service} -a ${account} -l "Wolfpack server master key" -w ${randomBytes(32).toString('hex')}\n`)
  const saved = find()
  if (saved.status !== 0) throw Error(added.status === 0 ? 'Keychain did not keep the master key' : 'Keychain unavailable. Unlock the login Keychain and try again.')
  return stored(saved)
}
