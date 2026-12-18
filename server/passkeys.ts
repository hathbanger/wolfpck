import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { isRole, type Role } from './devices.ts'

export type Passkey = { id: string; name: string; role: Role; rpId: string; created: number; lastUsed: number | null; revoked: number | null }
export type Passkeys = ReturnType<typeof passkeys>
type Flow = { kind: 'register' | 'login'; challenge: string; rpId: string; origin: string; expires: number; name?: string; role?: Role; device?: string; userId?: string }
export type PasskeyFailure = 'origin_not_allowed' | 'flow_expired' | 'passkey_unknown' | 'passkey_rejected' | 'passkey_cloned'

const flowTtl = 5 * 60_000
const rpName = 'Wolfpack'

// A WebAuthn relying party is a registrable domain or localhost; an IP address never qualifies.
export function relyingParty(origin: string | undefined, domains: string[]) {
  if (!origin) return null
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return null
  }
  const host = url.hostname
  if (host === 'localhost') return url.protocol === 'http:' || url.protocol === 'https:' ? { rpId: 'localhost', origin: url.origin } : null
  if (url.protocol !== 'https:') return null
  const rpId = domains.find((d) => host === d || host.endsWith('.' + d))
  return rpId ? { rpId, origin: url.origin } : null
}

export function passkeys(file: string, now = Date.now) {
  const db = new DatabaseSync(file)
  db.exec(`
    pragma journal_mode = wal;
    pragma busy_timeout = 5000;
    create table if not exists passkeys (
      id text primary key, public_key blob not null, counter integer not null, transports text not null,
      name text not null, role text not null, rp_id text not null, user_id text not null,
      created integer not null, last_used integer, revoked integer);
    create table if not exists passkey_owner (id integer primary key check (id = 1), user_id text not null);
  `)
  if (!(db.prepare('pragma table_info(passkeys)').all() as { name: string }[]).some((c) => c.name === 'device'))
    db.exec('alter table passkeys add column device text')
  const flows = new Map<string, Flow>()
  const row = (r: any): Passkey => ({ id: r.id, name: r.name, role: isRole(r.role) ? r.role : 'viewer', rpId: r.rp_id, created: r.created, lastUsed: r.last_used, revoked: r.revoked })
  const owner = () => {
    const found = db.prepare('select user_id from passkey_owner where id = 1').get() as { user_id: string } | undefined
    if (found) return found.user_id
    const id = Buffer.from(randomUUID().replaceAll('-', ''), 'hex').toString('base64url')
    db.prepare('insert into passkey_owner (id, user_id) values (1, ?)').run(id)
    return id
  }
  const open = (flow: Flow) => {
    for (const [id, f] of flows) if (f.expires <= now()) flows.delete(id)
    const id = randomUUID()
    flows.set(id, flow)
    return id
  }
  const take = (id: unknown, kind: Flow['kind'], origin: string) => {
    const flow = typeof id === 'string' ? flows.get(id) : undefined
    if (flow) flows.delete(id as string)
    if (!flow || flow.kind !== kind || flow.expires <= now() || flow.origin !== origin) return null
    return flow
  }
  const active = (rpId: string) =>
    db.prepare('select id, transports from passkeys where rp_id = ? and revoked is null').all(rpId) as { id: string; transports: string }[]

  return {
    // Each passkey gets its own user handle. Authenticators replace a passkey for the same site and user handle,
    // so a shared handle let a second registration silently overwrite the first.
    async registrationOptions(rp: { rpId: string; origin: string }, device: string, name: string, role: Role) {
      owner()
      const userId = Buffer.from(randomUUID().replaceAll('-', ''), 'hex').toString('base64url')
      const options = await generateRegistrationOptions({
        rpName,
        rpID: rp.rpId,
        userName: 'Wolfpack · ' + name,
        userDisplayName: 'Wolfpack · ' + name,
        userID: Buffer.from(userId, 'base64url'),
        attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: active(rp.rpId).map((c) => ({ id: c.id, transports: JSON.parse(c.transports) as AuthenticatorTransport[] })),
      })
      const flow = open({ kind: 'register', challenge: options.challenge, ...rp, expires: now() + flowTtl, name, role, device, userId })
      return { flow, options }
    },
    async register(flowId: unknown, response: RegistrationResponseJSON, origin: string): Promise<{ passkey: Passkey; device: string } | { error: PasskeyFailure }> {
      const flow = take(flowId, 'register', origin)
      if (!flow) return { error: 'flow_expired' }
      const verified = await verifyRegistrationResponse({
        response,
        expectedChallenge: flow.challenge,
        expectedOrigin: flow.origin,
        expectedRPID: flow.rpId,
        requireUserVerification: true,
      }).catch(() => null)
      if (!verified?.verified || !verified.registrationInfo) return { error: 'passkey_rejected' }
      const { credential } = verified.registrationInfo
      db.prepare(`insert into passkeys (id, public_key, counter, transports, name, role, rp_id, user_id, created, device)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        credential.id, credential.publicKey, credential.counter, JSON.stringify(credential.transports ?? []),
        flow.name!, flow.role!, flow.rpId, flow.userId!, now(), flow.device!)
      return { passkey: row(db.prepare('select * from passkeys where id = ?').get(credential.id)), device: flow.device! }
    },
    async loginOptions(rp: { rpId: string; origin: string }) {
      // Name this server's passkeys, so the browser never offers another localhost app's passkey or a stale one.
      const options = await generateAuthenticationOptions({
        rpID: rp.rpId,
        userVerification: 'required',
        allowCredentials: active(rp.rpId).map((c) => ({ id: c.id, transports: JSON.parse(c.transports) as AuthenticatorTransport[] })),
      })
      return { flow: open({ kind: 'login', challenge: options.challenge, ...rp, expires: now() + flowTtl }), options }
    },
    async login(flowId: unknown, response: AuthenticationResponseJSON, origin: string): Promise<{ passkey: Passkey } | { error: PasskeyFailure; passkey?: string }> {
      const flow = take(flowId, 'login', origin)
      if (!flow) return { error: 'flow_expired' }
      const stored = db.prepare('select * from passkeys where id = ? and rp_id = ? and revoked is null').get(String(response?.id ?? ''), flow.rpId) as any
      if (!stored) return { error: 'passkey_unknown' }
      if (response.response?.userHandle && response.response.userHandle !== stored.user_id) return { error: 'passkey_rejected', passkey: stored.id }
      const verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: flow.challenge,
        expectedOrigin: flow.origin,
        expectedRPID: flow.rpId,
        requireUserVerification: true,
        credential: { id: stored.id, publicKey: new Uint8Array(stored.public_key), counter: stored.counter, transports: JSON.parse(stored.transports) },
      }).catch((e: Error) => (/counter/i.test(e.message) ? 'cloned' : null))
      if (verified === 'cloned') return { error: 'passkey_cloned', passkey: stored.id }
      if (!verified?.verified) return { error: 'passkey_rejected', passkey: stored.id }
      db.prepare('update passkeys set counter = ?, last_used = ? where id = ?').run(verified.authenticationInfo.newCounter, now(), stored.id)
      return { passkey: row(db.prepare('select * from passkeys where id = ?').get(stored.id)) }
    },
    list: () => db.prepare('select * from passkeys order by created').all().map(row),
    get: (id: string) => {
      const r = db.prepare('select * from passkeys where id = ?').get(id)
      return r ? row(r) : null
    },
    revoke: (id: string) => db.prepare('update passkeys set revoked = ? where id = ? and revoked is null').run(now(), id).changes > 0,
    registeredBy: (device: string) =>
      (db.prepare('select id from passkeys where device = ? and revoked is null').all(device) as { id: string }[]).map((r) => r.id),
    count: () => (db.prepare('select count(*) n from passkeys where revoked is null').get() as { n: number }).n,
    close: () => db.close(),
  }
}
