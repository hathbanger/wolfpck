import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const roles = ['viewer', 'member', 'operator', 'admin'] as const
export type Role = (typeof roles)[number]
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (roles as readonly string[]).includes(v)
export const atLeast = (role: Role, need: Role) => roles.indexOf(role) >= roles.indexOf(need)

export type Device = { id: string; name: string; role: Role; created: number; lastSeen: number | null; revoked: number | null }
export type Prunable = Device & { reason: 'superseded_control' | 'idle' }
export type Devices = ReturnType<typeof devices>
export type Session = { access: string; refresh: string; expiresIn: number }
export type Check = { device: Device } | { expired: true } | null
export type AccessSettings = { remote: boolean; lockdown: boolean; legacyTokens: boolean }
export type DeviceEvent =
  | { type: 'paired'; device: string; role: Role; passkey?: string }
  | { type: 'refreshed'; device: string }
  | { type: 'refresh_reused'; device: string }
  | { type: 'revoked'; device: string }
  | { type: 'role'; device: string; role: Role }
  | { type: 'pairing_locked'; source: string }

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const defaults: AccessSettings = { remote: false, lockdown: false, legacyTokens: true }

export type DeviceOptions = {
  pairingTtl?: number
  accessTtl?: number
  refreshIdle?: number
  refreshAbsolute?: number
  shareTtl?: number
  failedPairingLimit?: number
  pairingLockout?: number
  onEvent?: (e: DeviceEvent) => void
}

export function devices(file: string, now = Date.now, o: DeviceOptions = {}) {
  const pairingTtl = o.pairingTtl ?? 10 * 60_000
  const accessTtl = o.accessTtl ?? 15 * 60_000
  const refreshIdle = o.refreshIdle ?? 30 * 24 * 3_600_000
  const refreshAbsolute = o.refreshAbsolute ?? 90 * 24 * 3_600_000
  const shareTtl = o.shareTtl ?? 7 * 24 * 3_600_000
  const failedPairingLimit = o.failedPairingLimit ?? 10
  const pairingLockout = o.pairingLockout ?? 10 * 60_000
  const emit = (e: DeviceEvent) => o.onEvent?.(e)

  const db = new DatabaseSync(file)
  db.exec(`
    pragma journal_mode = wal;
    pragma busy_timeout = 5000;
    create table if not exists devices (
      id text primary key, name text not null, token_hash text not null unique,
      created integer not null, last_seen integer, revoked integer);
    create table if not exists pairing_codes (code_hash text primary key, expires integer not null);
    create table if not exists access_tokens (
      token_hash text primary key, device text not null, expires integer not null);
    create index if not exists access_tokens_device on access_tokens(device);
    create table if not exists refresh_tokens (
      token_hash text primary key, device text not null, family text not null,
      created integer not null, family_created integer not null, used integer);
    create index if not exists refresh_tokens_device on refresh_tokens(device);
    create table if not exists share_tokens (
      device text primary key, token_hash text not null unique, expires integer not null);
    create table if not exists widget_tokens (
      device text primary key, token_hash text not null unique, expires integer not null);
    create table if not exists access_settings (key text primary key, value text not null);
  `)
  const columns = (table: string) => new Set((db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map((c) => c.name))
  if (!columns('devices').has('role')) db.exec(`alter table devices add column role text not null default 'operator'`)
  if (!columns('devices').has('passkey')) db.exec('alter table devices add column passkey text')
  if (!columns('pairing_codes').has('role')) db.exec(`alter table pairing_codes add column role text not null default 'operator'`)

  const failures = new Map<string, { count: number; until: number }>()
  const seen = new Map<string, number>()
  const row = (r: any): Device => ({ id: r.id, name: r.name, role: isRole(r.role) ? r.role : 'viewer', created: r.created, lastSeen: r.last_seen, revoked: r.revoked })
  const legacyDevice = db.prepare('select * from devices where token_hash = ? and revoked is null')

  function settings(): AccessSettings {
    const stored = Object.fromEntries((db.prepare('select key, value from access_settings').all() as { key: string; value: string }[]).map((r) => [r.key, r.value === 'true']))
    return { ...defaults, ...stored }
  }

  function add(name: string, role: Role = 'operator') {
    const id = randomUUID(),
      token = secret()
    db.prepare('insert into devices (id, name, token_hash, created, role) values (?, ?, ?, ?, ?)').run(id, name, hash(token), now(), role)
    return { id, token, role }
  }

  function issue(device: string, family = randomUUID(), familyCreated = now()): Session {
    const access = secret(),
      refresh = secret()
    // A spent token must keep answering "expired", not "unknown", for as long as its device could still renew.
    db.prepare('delete from access_tokens where expires <= ?').run(now() - refreshIdle)
    db.prepare('insert into access_tokens (token_hash, device, expires) values (?, ?, ?)').run(hash(access), device, now() + accessTtl)
    db.prepare('insert into refresh_tokens (token_hash, device, family, created, family_created) values (?, ?, ?, ?, ?)').run(hash(refresh), device, family, now(), familyCreated)
    return { access, refresh, expiresIn: Math.round(accessTtl / 1000) }
  }

  // Narrow, non-rotating credentials for app extensions. Each table backs one capability,
  // so a share token can never read the widget summary and a widget token can never send.
  function grant(table: 'share_tokens' | 'widget_tokens', need: Role) {
    return {
      issue(device: string) {
        const current = db.prepare('select * from devices where id = ? and revoked is null').get(device)
        if (!current || !atLeast(row(current).role, need)) return null
        const t = now()
        const family = db.prepare(`select max(min(created + ?, family_created + ?)) expiry
          from refresh_tokens where device = ? and used is null`).get(refreshIdle, refreshAbsolute, device)
        const expires = Math.min(t + shareTtl, Number(family?.expiry ?? 0))
        if (expires <= t) return null
        const token = secret()
        db.prepare(`insert into ${table} values (?, ?, ?) on conflict(device) do update
          set token_hash = excluded.token_hash, expires = excluded.expires`).run(device, hash(token), expires)
        return { token, expires }
      },
      check(token: string | undefined) {
        if (!token || token.length > 200) return null
        const current = db.prepare(`select d.* from ${table} s join devices d on d.id = s.device
          where s.token_hash = ? and s.expires > ? and d.revoked is null`).get(hash(token), now())
        return current && atLeast(row(current).role, need) ? row(current) : null
      },
      revoke(device: string) {
        db.prepare(`delete from ${table} where device = ?`).run(device)
      },
    }
  }
  const share = grant('share_tokens', 'member')
  const widget = grant('widget_tokens', 'operator')
  const dropGrants = (device: string) => {
    share.revoke(device)
    widget.revoke(device)
  }

  // Callers that audit the change themselves (the HTTP routes, which know the actor) pass quiet.
  function revoke(id: string, quiet = false) {
    const changed = db.prepare('update devices set revoked = ? where id = ? and revoked is null').run(now(), id).changes > 0
    db.prepare('delete from access_tokens where device = ?').run(id)
    db.prepare('delete from refresh_tokens where device = ?').run(id)
    dropGrants(id)
    if (changed && !quiet) emit({ type: 'revoked', device: id })
    return changed
  }

  function touch(r: any) {
    const last = seen.get(r.id) ?? 0
    if (now() - last > 60_000) {
      seen.set(r.id, now())
      db.prepare('update devices set last_seen = ? where id = ?').run(now(), r.id)
    }
    return row(r)
  }

  function check(token: string | undefined, controlId?: string): Check {
    if (!token || token.length > 200) return null
    const h = hash(token)
    const access = db.prepare('select a.expires, d.* from access_tokens a join devices d on d.id = a.device where a.token_hash = ? and d.revoked is null').get(h) as any
    if (access) return access.expires > now() ? { device: touch(access) } : { expired: true }
    const legacy = legacyDevice.get(h)
    if (!legacy) return null
    if (!settings().legacyTokens && legacy.id !== controlId) return null
    return { device: touch(legacy) }
  }

  return {
    add,
    check,
    issueShare: share.issue,
    checkShare: share.check,
    revokeShare: share.revoke,
    issueWidget: widget.issue,
    checkWidget: widget.check,
    revokeWidget: widget.revoke,
    // Called at startup with the secret read from the local control.token file.
    // HTTP authorization continues to check the resolved control device ID.
    localControlDevice: (token: string) => {
      if (!token || token.length > 200) return null
      const device = legacyDevice.get(hash(token))
      return device?.name === 'wolfpackctl' && device.role === 'admin' ? row(device) : null
    },
    authenticate: (token: string | undefined) => {
      const c = check(token)
      return c && 'device' in c ? c.device : null
    },
    pairingCode(role: Role = 'operator') {
      const bytes = randomBytes(8)
      const code = [...bytes].map((b) => alphabet[b % alphabet.length]).join('')
      const display = code.slice(0, 4) + '-' + code.slice(4)
      const expires = now() + pairingTtl
      db.prepare('delete from pairing_codes where expires <= ?').run(now())
      db.prepare('insert into pairing_codes (code_hash, expires, role) values (?, ?, ?)').run(hash(code), expires, role)
      return { code: display, expires, role }
    },
    pair(code: string, name: string, source = 'local') {
      const lock = failures.get(source)
      if (lock && lock.until > now()) return null
      const clean = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')
      const found = db.prepare('delete from pairing_codes where code_hash = ? and expires > ? returning role').get(hash(clean), now()) as { role: string } | undefined
      if (!found) {
        const count = (lock && lock.until && lock.until <= now() ? 0 : lock?.count ?? 0) + 1
        failures.set(source, { count, until: count >= failedPairingLimit ? now() + pairingLockout : 0 })
        if (count >= failedPairingLimit) emit({ type: 'pairing_locked', source })
        return null
      }
      failures.delete(source)
      const role = isRole(found.role) ? found.role : 'viewer'
      const label = name.trim().slice(0, 80) || 'Device'
      const device = add(label, role)
      emit({ type: 'paired', device: device.id, role })
      const session = issue(device.id)
      return { ...device, name: label, ...session, token: settings().legacyTokens ? device.token : undefined }
    },
    signIn(name: string, role: Role, passkey: string) {
      const label = name.trim().slice(0, 80) || 'Device'
      const device = add(label, role)
      db.prepare('update devices set passkey = ? where id = ?').run(passkey, device.id)
      emit({ type: 'paired', device: device.id, role, passkey })
      return { id: device.id, name: label, role, ...issue(device.id) }
    },
    signedIn(passkey: string) {
      return (db.prepare('select id from devices where passkey = ? and revoked is null').all(passkey) as { id: string }[]).map((r) => r.id)
    },
    revokeSignedIn(passkey: string) {
      const ids = (db.prepare('select id from devices where passkey = ? and revoked is null').all(passkey) as { id: string }[]).map((r) => r.id)
      for (const id of ids) revoke(id)
      return ids
    },
    refresh(token: string): Session | { error: 'refresh_invalid' | 'refresh_reused' } {
      if (!token || token.length > 200) return { error: 'refresh_invalid' }
      const r = db.prepare('select r.*, d.revoked from refresh_tokens r join devices d on d.id = r.device where r.token_hash = ?').get(hash(token)) as any
      if (!r || r.revoked) return { error: 'refresh_invalid' }
      if (r.used !== null) {
        emit({ type: 'refresh_reused', device: r.device })
        revoke(r.device)
        return { error: 'refresh_reused' }
      }
      if (now() - r.created > refreshIdle || now() - r.family_created > refreshAbsolute) return { error: 'refresh_invalid' }
      const claimed = db.prepare('update refresh_tokens set used = ? where token_hash = ? and used is null').run(now(), hash(token)).changes
      if (!claimed) return { error: 'refresh_reused' }
      db.prepare('delete from refresh_tokens where family = ? and used is not null and used < ?').run(r.family, now() - refreshIdle)
      emit({ type: 'refreshed', device: r.device })
      return issue(r.device, r.family, r.family_created)
    },
    get: (id: string) => {
      const r = db.prepare('select * from devices where id = ?').get(id)
      return r ? row(r) : null
    },
    list: () => db.prepare('select * from devices order by created').all().map(row),
    prunable(controlId: string, idleMs?: number): Prunable[] {
      const cutoff = idleMs === undefined ? undefined : now() - idleMs
      const rows = db.prepare(`select d.*, exists(select 1 from refresh_tokens r where r.device = d.id) paired from devices d
        where d.revoked is null and d.id <> ? order by d.created`).all(controlId) as any[]
      return rows.flatMap((r): Prunable[] => {
        if (r.name === 'wolfpackctl' && r.role === 'admin' && !r.paired && !r.passkey) return [{ ...row(r), reason: 'superseded_control' }]
        if (cutoff !== undefined && (r.last_seen ?? r.created) < cutoff) return [{ ...row(r), reason: 'idle' }]
        return []
      })
    },
    setRole(id: string, role: Role, quiet = false) {
      const changed = db.prepare('update devices set role = ? where id = ? and revoked is null and role <> ?').run(role, id, role).changes > 0
      if (changed) dropGrants(id)
      if (changed && !quiet) emit({ type: 'role', device: id, role })
      return changed || !!db.prepare('select 1 from devices where id = ? and revoked is null').get(id)
    },
    revoke,
    settings,
    configure(patch: Partial<AccessSettings>) {
      const set = db.prepare('insert into access_settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value')
      for (const key of Object.keys(defaults) as (keyof AccessSettings)[])
        if (typeof patch[key] === 'boolean') set.run(key, String(patch[key]))
      return settings()
    },
    close: () => db.close(),
  }
}
