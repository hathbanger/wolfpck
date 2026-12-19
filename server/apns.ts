import { createHash, createPrivateKey, sign } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { connect, type ClientHttp2Session } from 'node:http2'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Devices } from './devices.ts'

export type PushEnvironment = 'development' | 'production'
export type PushRegistration = { device: string; token: string; environment: PushEnvironment }
const topic = 'dev.wolfpck.app'
const days = 86_400_000
const hosts = { development: 'api.sandbox.push.apple.com', production: 'api.push.apple.com' }
const reportLifetime = days
type Destination = { pack: string; thread: string; event: string; attention?: boolean; report?: string }
type ReportDelivery = PushRegistration & Destination & { report: string; attempts: number }

export function pushRegistrations(file: string, now = Date.now) {
  const db = new DatabaseSync(file)
  db.exec(`pragma busy_timeout = 5000;
    create table if not exists ios_push (
      device text primary key, token text not null unique, environment text not null, updated integer not null
    );
    create table if not exists report_push_receipts (
      report text not null, device text not null, pack text not null, thread text not null, event text not null,
      created integer not null, next_at integer not null, attempts integer not null default 0,
      status text not null default 'pending', accepted integer, primary key(report,device)
    );
    create index if not exists report_push_due on report_push_receipts(status,next_at);`)
  const active = db.prepare(`select p.device, p.token, p.environment from ios_push p
    join devices d on d.id = p.device where d.revoked is null and p.updated > ?`)
  const remove = db.prepare('delete from ios_push where device = ?')
  const forget = db.prepare('delete from ios_push where device = ? and token = ? and environment = ?')
  const discard = db.prepare("update report_push_receipts set status='unregistered' where device=? and status='pending'")
  return {
    register(device: string, token: string, environment: PushEnvironment) {
      db.prepare('insert or replace into ios_push values (?, ?, ?, ?)').run(device, token, environment, now())
    },
    remove(device: string) {
      discard.run(device)
      return remove.run(device)
    },
    forget(row: PushRegistration) {
      const result = forget.run(row.device, row.token, row.environment)
      if (result.changes) discard.run(row.device)
      return result
    },
    active: () => active.all(now() - 30 * days) as PushRegistration[],
    enqueueReport(destination: Destination & {report:string}) {
      const at = now()
      // Report alerts belong to the instance owner. Do not send Chief or private
      // Pack report existence to viewer or operator devices.
      db.prepare(`insert or ignore into report_push_receipts(report,device,pack,thread,event,created,next_at)
        select ?,p.device,?,?,?,?,? from ios_push p join devices d on d.id=p.device
        where d.revoked is null and d.role='admin' and p.updated>?`).run(
        destination.report,destination.pack,destination.thread,destination.event,at,at,at-30*days)
    },
    nextReport(): ReportDelivery | undefined {
      const at = now()
      db.prepare(`update report_push_receipts set status='expired' where status='pending' and created<?`).run(at-reportLifetime)
      db.prepare(`update report_push_receipts set status='unregistered' where status='pending'
        and not exists(select 1 from ios_push p join devices d on d.id=p.device
          where p.device=report_push_receipts.device and d.revoked is null and d.role='admin' and p.updated>?)`).run(at-30*days)
      return db.prepare(`select r.report,r.pack,r.thread,r.event,r.attempts,p.device,p.token,p.environment
        from report_push_receipts r join ios_push p on p.device=r.device join devices d on d.id=p.device
        where r.status='pending' and r.next_at<=? and d.revoked is null and d.role='admin' and p.updated>?
        order by r.next_at,r.created,r.report limit 1`).get(at,at-30*days) as ReportDelivery | undefined
    },
    reportResult(row: ReportDelivery, status?: number) {
      const at = now()
      const finished = status === 200 ? 'accepted' : status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429 ? 'rejected' : 'pending'
      const next = at + Math.min(60_000,1000 * 2 ** Math.min(row.attempts,6))
      db.prepare(`update report_push_receipts set status=?,accepted=?,attempts=attempts+1,next_at=?
        where report=? and device=? and status='pending'`).run(finished,finished==='accepted' ? at : null,next,row.report,row.device)
    },
    close: () => db.close(),
  }
}

const digest = (ids: string[]) => createHash('sha256').update(JSON.stringify(ids)).digest('hex')
export function pushPayload(destination: Destination) {
  const group = digest([destination.pack, destination.thread])
  const collapse = destination.report ? digest([destination.pack,destination.report]) : destination.attention ? digest([destination.pack, destination.thread, destination.event]) : group
  return { group, collapse, body: JSON.stringify({
    aps: { alert: { title: 'Wolfpack', body: destination.report ? 'A report is ready.' : destination.attention ? 'A decision needs your attention.' : 'You have a new message.' }, sound: 'default', 'thread-id': group },
    wolfpack: { pack: destination.pack, thread: destination.thread, event: destination.event, ...(destination.report && {kind:'report'}) },
  }) }
}

function provider(dir: string, connectTo: (authority: string) => ClientHttp2Session) {
  const config = join(dir, 'apns.json')
  if (!existsSync(config)) return
  const { teamId, keyId } = JSON.parse(readFileSync(config, 'utf8'))
  if (!/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId)) throw Error('Invalid APNs key or team ID')
  const path = join(dir, 'apns-key.p8')
  if ((statSync(path).mode & 0o077) !== 0) throw Error('APNs key permissions must be private')
  const key = createPrivateKey(readFileSync(path))
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error('Invalid APNs signing key')
  const connections = new Map<PushEnvironment, ClientHttp2Session>()
  let cached = ''
  let issued = 0
  function jwt() {
    const now = Math.floor(Date.now() / 1000)
    if (cached && now >= issued && now - issued < 45 * 60) return cached
    issued = now
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const claims = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: now })}`
    cached = claims + '.' + sign('sha256', Buffer.from(claims), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    return cached
  }
  function session(environment: PushEnvironment) {
    const existing = connections.get(environment)
    if (existing && !existing.closed && !existing.destroyed) return existing
    const client = connectTo(`https://${hosts[environment]}`)
    connections.set(environment, client)
    client.on('error', () => client.destroy())
    client.on('close', () => { if (connections.get(environment) === client) connections.delete(environment) })
    client.on('goaway', () => client.close())
    return client
  }
  return {
    send(registration: PushRegistration, payload: ReturnType<typeof pushPayload>, lifetimeSeconds = 3600) {
      return new Promise<number>((resolve, reject) => {
        const request = session(registration.environment).request({
          ':method': 'POST', ':path': '/3/device/' + registration.token,
          authorization: 'bearer ' + jwt(), 'apns-topic': topic, 'apns-push-type': 'alert',
          'apns-collapse-id': payload.collapse, 'apns-expiration': String(Math.floor(Date.now() / 1000) + lifetimeSeconds),
          'content-type': 'application/json',
        })
        let status = 0
        request.on('response', (headers) => { status = Number(headers[':status'] ?? 0) })
        request.on('error', reject)
        request.on('close', () => resolve(status))
        request.setTimeout(8_000, () => request.destroy(new Error('APNs request timed out')))
        request.resume()
        request.end(payload.body)
      })
    },
    close() { for (const client of connections.values()) client.destroy() },
  }
}

export function iosPush(
  dir: string, devices: Devices, report: (event: 'push.configuration_failed' | 'push.delivery_failed', status?: number) => void,
  connectTo: (authority: string) => ClientHttp2Session = connect,
) {
  const storage = pushRegistrations(join(dir, 'server.sqlite'))
  let apns: ReturnType<typeof provider>
  try { apns = provider(dir, connectTo) } catch { report('push.configuration_failed') }
  const pending = new Map<string, Destination>()
  let delivering = false
  let closed = false
  const allowed = () => {
    const access = devices.settings()
    return access.remote && !access.lockdown
  }
  async function deliver() {
    if (delivering || !apns) return
    delivering = true
    try {
      while (!closed) {
        const reportDelivery = allowed() ? storage.nextReport() : undefined
        if (reportDelivery) {
          try {
            const status = await apns.send(reportDelivery,pushPayload(reportDelivery),reportLifetime/1000)
            if (closed) return
            storage.reportResult(reportDelivery,status)
            if (status===410) storage.forget(reportDelivery)
            if (status!==200) report('push.delivery_failed',status)
          } catch {
            if (!closed) {
              storage.reportResult(reportDelivery)
              report('push.delivery_failed')
            }
          }
          continue
        }
        if (!pending.size) break
        const [key, destination] = pending.entries().next().value!
        pending.delete(key)
        const payload = pushPayload(destination)
        if (!allowed()) continue
        await Promise.all(storage.active().map(async (registration) => {
          try {
            const status = await apns.send(registration, payload)
            if (closed) return
            if (status === 410) storage.forget(registration)
            if (status !== 200) report('push.delivery_failed', status)
          } catch { if (!closed) report('push.delivery_failed') }
        }))
      }
    } finally { delivering = false }
  }
  const retryReports = setInterval(() => void deliver().catch(() => report('push.delivery_failed')),5000)
  retryReports.unref()
  void deliver().catch(() => report('push.delivery_failed'))
  return {
    configured: !!apns,
    register: storage.register,
    remove: storage.remove,
    notify(notice: Record<string, unknown>) {
      const { pack, thread, event } = notice
      if (closed || notice.push === false || typeof pack !== 'string' || typeof thread !== 'string' || typeof event !== 'string') return
      if (typeof notice.report === 'string' && /^[a-f0-9]{64}$/.test(notice.report)) {
        storage.enqueueReport({pack,thread,event,report:notice.report})
        void deliver().catch(() => report('push.delivery_failed'))
        return
      }
      if (!apns) return
      const attention = notice.attention === true
      pending.set(JSON.stringify(attention ? [pack, thread, event] : [pack, thread]), { pack, thread, event, attention })
      if (pending.size > 200) pending.delete(pending.keys().next().value!)
      void deliver().catch(() => report('push.delivery_failed'))
    },
    close() {
      closed = true
      clearInterval(retryReports)
      pending.clear()
      apns?.close()
      storage.close()
    },
  }
}
