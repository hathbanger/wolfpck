import { snapshotTranscripts } from './snapshot-transcript.ts'
import { snapshotSections } from './snapshot-sections.ts'
import type { iosPush } from './apns.ts'
import { buildInfo } from '../runtime/version.ts'
import { snapshotStats } from '../runtime/pack-revisions.ts'
import { slowQueries } from '../runtime/store.ts'
import { messageReactionSnapshot, withMessageReactionActor } from '../runtime/message-reactions.ts'
import { listFolder, PathPolicyError, withRemotePaths } from '../runtime/path-policy.ts'
import type { appFrames } from './app-frames.ts'
import { fileDownloadRoutes } from './file-downloads.ts'
import { commandError } from '../runtime/host.ts'
import { fullAccess, setFullAccess } from '../runtime/full-access.ts'
import { runtimeCommands, shellCommands } from '../runtime/command-surface.ts'
import { ownerIntent } from '../runtime/extensions/registry.ts'
import type { backups } from './backup.ts'
import { atLeast, isRole, type Device, type Devices, type Role } from './devices.ts'
import type { Audit } from './audit.ts'
import { relyingParty, type Passkeys } from './passkeys.ts'
import type { Limiter } from './limits.ts'
import { mayRun, readCommands, roleFor } from './roles.ts'
import type { eventHub } from './events.ts'
import type { Telemetry } from './telemetry.ts'
import { compressedJson, HttpError, json, log, readJson, type Handler, type Req, type Route } from './http.ts'
import type { desktopRelay } from './relay.ts'
import type { InterviewStore } from './interviews/store.ts'
import type { ServerUpdates } from './update.ts'
import { needsPlan, setupFrom, SetupError, type Plan } from './interviews/planner.ts'

type AuthedHandler = (...args: [...Parameters<Handler>, Device]) => ReturnType<Handler>
export type SecuredRoute = [method: string, path: RegExp, handle: AuthedHandler]
type Command = (action: string, args: Record<string, unknown>, attachmentSession?: string) => Promise<unknown>
type Deps = {
  pageOpens?: (tokens: string[]) => Record<string, number>
  frames?: ReturnType<typeof appFrames>
  push?: ReturnType<typeof iosPush>
  version: string
  started: number
  backup: ReturnType<typeof backups>
  devices: Devices
  controlDeviceId: string
  browseRoots?: () => string[]
  events: ReturnType<typeof eventHub>
  relay: ReturnType<typeof desktopRelay>
  command: Command
  resume: () => void
  interviews: InterviewStore
  planInterview?: Plan
  publicUrl: () => string | undefined
  apiAddress?: () => string | undefined
  health: () => 'starting' | 'ready' | 'failed'
  prListener?: () => { listening: number; wanted: number; problem?: string } | undefined
  telemetry?: Telemetry
  audit?: Audit
  limits?: Limiter
  passkeys?: Passkeys
  passkeyDomains?: () => string[]
  update?: ServerUpdates
}

const loopbackHost = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
const first = (v: string | string[] | undefined) => [v].flat()[0]?.split(',')[0]?.trim() || undefined

// A request is remote when a proxy (Cloudflare Tunnel, Tailscale Serve) forwarded it or it names a non-loopback host.
export function requestSource(req: Req) {
  const forwarded = first(req.headers['cf-connecting-ip']) ?? first(req.headers['x-forwarded-for'])
  const host = req.headers.host
  const remote = !!forwarded || (!!host && !loopbackHost.test(host))
  return { remote, source: forwarded ?? (remote ? 'remote' : 'local') }
}

export function apiRoutes(d: Deps, secured: SecuredRoute[] = [], control: Route[] = [], admin: Route[] = []): Route[] {
  const transcripts = snapshotTranscripts()
  const sections = snapshotSections()
  const deny = (status: number, error: string): never => {
    log('auth.failed', { status })
    throw new HttpError(status, error)
  }
  // The control credential is a file on this computer. It never works through a tunnel or proxy, even with remote on.
  const gate = (req: Req, device?: Device) => {
    if (device?.id === d.controlDeviceId) {
      if (requestSource(req).remote) deny(403, 'control_local_only')
      return
    }
    const access = d.devices.settings()
    if (access.lockdown) deny(403, 'lockdown')
    if (requestSource(req).remote && !access.remote) deny(403, 'remote_disabled')
  }
  const limit = (res: Parameters<Handler>[1], key: string, cost = 1) => {
    const taken = d.limits?.take(key, cost)
    if (taken && !taken.ok) {
      res.setHeader('retry-after', String(taken.retryAfter))
      deny(429, 'rate_limited')
    }
  }
  const authed = (handle: AuthedHandler, need: Role | 'control' = 'viewer'): Handler => (req, res, params, url) => {
    const header = req.headers.authorization ?? ''
    const checked = d.devices.check(header.startsWith('Bearer ') ? header.slice(7) : undefined, d.controlDeviceId)
    if (checked && 'expired' in checked) return deny(401, 'token_expired')
    if (!checked) return deny(401, 'Pair this device with wolfpackd first')
    const device = checked.device
    gate(req, device)
    const control = device.id === d.controlDeviceId
    if (need === 'control' && !control) deny(403, 'The desktop control credential is required')
    if (need !== 'control' && !control && !atLeast(device.role, need)) deny(403, `This device's role (${device.role}) cannot do that`)
    if (!control) limit(res, 'device:' + device.id)
    return handle(req, res, params, url, device)
  }
  const shareAuth = (req: Req, allowSession = false) => {
    const header = req.headers.authorization ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : undefined
    const share = d.devices.checkShare(token)
    const normal = allowSession && !share ? d.devices.check(token) : null
    if (normal && 'expired' in normal) return deny(401, 'token_expired')
    const device = share ?? (normal && 'device' in normal ? normal.device : null)
    if (!device) return deny(401, 'share_session_unavailable')
    gate(req, device)
    if (device.id === d.controlDeviceId || !atLeast(device.role, 'member')) return deny(403, 'share_session_unavailable')
    return device
  }
  const widgetAuth = (req: Req) => {
    const header = req.headers.authorization ?? ''
    const device = d.devices.checkWidget(header.startsWith('Bearer ') ? header.slice(7) : undefined)
    if (!device) return deny(401, 'widget_session_unavailable')
    gate(req, device)
    if (device.id === d.controlDeviceId) return deny(403, 'widget_session_unavailable')
    return device
  }
  const currentOwner = (id: string) => {
    const current = d.devices.get(id)
    return id === d.controlDeviceId && current?.role === 'admin' && current.revoked === null
  }
  const audited = (device: Device, event: string, detail: Record<string, string | number | boolean | null> = {}) =>
    d.audit?.record(event, device.id, detail)
  const revokeDevice = (device: Device, id: string, cause?: string, keepPasskey: (passkey: string) => boolean = () => false) => {
    if (!d.devices.revoke(id, true)) return false
    d.frames?.revoke(id)
    d.events.revokeDevice(id)
    d.push?.remove(id)
    audited(device, 'device.revoke', cause ? { target: id, cause } : { target: id })
    for (const passkey of d.passkeys?.registeredBy(id) ?? []) {
      if (keepPasskey(passkey)) continue
      d.passkeys!.revoke(passkey)
      for (const signedIn of d.devices.revokeSignedIn(passkey)) { d.frames?.revoke(signedIn); d.events.revokeDevice(signedIn) }
      audited(device, 'passkey.revoke', { passkey, cause: 'device revoked' })
    }
    return true
  }
  const interviewLink = (id: string) => (d.publicUrl() ?? '') + '/i/' + id
  const listInterviews = () => d.interviews.list().map((i) => ({
    id: i.id, name: i.name, created: i.created, started: i.messages.length > 0,
    seat: i.seat?.file ?? null, link: interviewLink(i.id), usage: i.usage,
    roles: i.setup?.roles ?? [], minutes: i.setup?.minutes ?? null, background: i.setup?.background ?? '', plan: i.plan ?? null,
  }))
  const createInterview = async (a: Record<string, unknown>) => {
    const name = String(a.name ?? '').trim()
    if (!name) throw new HttpError(400, 'Give the person a name')
    let setup
    try { setup = setupFrom(a) } catch (e) {
      if (e instanceof SetupError) throw new HttpError(400, e.message)
      throw e
    }
    let plan: string | undefined
    if (needsPlan(setup)) {
      if (!d.planInterview) throw new HttpError(503, 'Interview planning is not available on this server.')
      try { plan = await d.planInterview(name, setup) } catch (e) {
        throw new HttpError(502, `Couldn't generate the interview: ${(e as Error).message}`)
      }
    }
    const i = d.interviews.create(name, setup, plan)
    return { id: i.id, name: i.name, link: interviewLink(i.id), roles: setup?.roles ?? [], minutes: setup?.minutes ?? null, plan: plan ?? null }
  }
  const updates = () => d.update ?? deny(404, 'Updates are not available on this server.')
  const serverCommands: Record<string, (args: Record<string, unknown>) => unknown> = {
    interviewList: () => listInterviews(),
    interviewCreate: createInterview,
    fullAccess: () => fullAccess(),
    fullAccessSet: (a) => setFullAccess(a.enabled),
    serverUpdate: () => updates().status(),
    serverUpdateCheck: () => updates().check(),
    serverUpdateRun: async () => {
      try { return (await updates().start()).status }
      catch (e) { throw new HttpError(409, (e as Error).message) }
    },
  }
  const pathActions = new Set(['previewPackWorkspace', 'createPack', 'editPack', 'workshopCreate', 'toolkitMount', 'packSetup'])
  const runCommand = (commands: ReadonlySet<string>): AuthedHandler => async (req, res, _params, _url, device) => {
    try {
      const { action, args } = await readJson(req, 64_000_000)
      if (typeof action !== 'string' || !commands.has(action)) throw new HttpError(403, 'Unavailable operation')
      const control = device.id === d.controlDeviceId
      if (action === 'ownerPageRead' || action === 'ownerPageAsk') res.setHeader('cache-control', 'no-store')
      if (!control && action === 'message' && ownerIntent(undefined, args?.text)?.adminOnly && device.role !== 'admin')
        deny(403, 'Only the owner can start this request.')
      if (!control && action === 'toolkitTest' && (args?.tool === 'agentmail.read' || args?.tool === 'agentmail.send'))
        deny(403, 'The desktop control credential is required to test an AgentMail inbox')
      if (!control && device.role !== 'admin' && action === 'toolkitTest' && args?.tool === 'desktop.verify' && args?.input?.showPreview === true)
        deny(403, 'Only the owner can open an interactive desktop preview.')
      if (!control && !mayRun(device.role, action, args?.pack)) {
        audited(device, 'command.denied', { action, need: roleFor(action, args?.pack) })
        deny(403, `This device's role (${device.role}) cannot run ${action}`)
      }
      if (!control && action === 'fullAccessSet') deny(403, 'Turn full access on or off in the Wolfpack app on the Mac that runs the server.')
      const write = !control && !readCommands.has(action)
      const serverCommand = Object.hasOwn(serverCommands, action) ? serverCommands[action] : undefined
      if (serverCommand) {
        try {
          const result = await serverCommand(args && typeof args === 'object' ? args : {})
          if (write) audited(device, 'command', { action, ok: true })
          return json(res, 200, { result })
        } catch (e) {
          if (write) audited(device, 'command', { action, ok: false })
          throw e
        }
      }
      try {
        const input = args && typeof args === 'object' ? args : {}
        // Set by this authenticated boundary, not by the requesting client.
        if (action === 'wateringHole' || action === 'wateringHoleView') {
          input.wateringDevice = device.id
          input.wateringBase = d.publicUrl()
          res.setHeader('cache-control','no-store')
        }
        if (action === 'packSetup' || action === 'packSetupView') {
          input.setupBase = d.publicUrl()
          res.setHeader('cache-control', 'no-store')
        }
        if (action === 'packs') {
          // Shipped iPhones also request the plain directory during startup, without a client field.
          const nativePhone = /^Wolfpack\/\S+ CFNetwork\//i.test(req.headers['user-agent'] ?? '')
          input.ownerChatDirectory = device.role === 'admin' && (input.client === 'ios' || nativePhone)
        }
        if (action === 'ownerPageRead' || action === 'ownerPageAsk') input.ownerPageDeviceRead = !control
        if (action === 'message' || action === 'chiefMessage' || action === 'answerInput' || action === 'taughtLesson' || action === 'routineCreate' || action === 'routineRewrite' || action === 'workshopHome' || action === 'workshopBlueprintReplies' || action === 'workshopBlueprintPreview' || action === 'workshopEvidence' || action === 'workshopFeedbackCases' || action === 'workshopFeedbackStep' || action === 'workshopDeliverables' || action === 'workshopDeliveryReview' || action === 'workshopAct' || action === 'startPullRequestWatch' || action === 'setPullRequestWatchPaused') input.connectedOwner = control || device.role==='admin'
        // Sessions and scripts on this computer hold the same control credential as the app, so it alone does not say the
        // owner is there. The desktop app names itself. A paired device signs in with its own credential.
        if (action === 'answerInput' || action === 'taughtLesson' || action === 'profileTuningChange')
          input.signedInOwner = control ? req.headers['x-wolfpack-client'] === 'desktop' : device.role === 'admin'
        if (action === 'librarianAsk') input.librarianTravels = control || device.role === 'admin'
        if (action === 'attachFiles') input.peopleOwner = control || device.role==='admin'
        // An operator send counts as passed on by the owner only from the computer that runs the server.
        if (action === 'personalChat') input.operatorHere = control
        if (action === 'message') delete input.operatorHere
        if (action === 'message') {
          input.peopleOwner = control || device.role === 'admin'
          if (input.client === 'ios') input.desktopConnected = !!d.events.latestDesktop()
        }
        const remote = device && device.id !== d.controlDeviceId && pathActions.has(action)
        const attachmentSession = action === 'attachFiles' || action === 'attachmentSendStatus' ? device.id : undefined
        const run = () => (remote ? withRemotePaths(d.browseRoots?.() ?? [], () => d.command(action, input)) : d.command(action, input, attachmentSession))
        const execute = () => action === 'setMessageReaction' ? withMessageReactionActor(device.id, run) : run()
        const sectionRequest = action === 'snapshot' ? sections.prepare(input, JSON.stringify([device.id, device.role])) : undefined
        if (action === 'snapshot') transcripts.prepare(input)
        const result = await (d.telemetry ? d.telemetry.timed('wolfpack.command.duration', { action }, execute, 'command ' + action) : execute())
        d.frames?.changed(action, input)
        // Whoever switches an Oracle on is told which devices can open it.
        if (action === 'oracleSetting')
          Object.assign(result as object, { seenBy: d.devices.list().filter((x) => x.role === 'admin' && !x.revoked).map((x) => x.name) })
        // The historical Telegram view also projects linked, visible Pack messages.
        if (action === 'messageVisibility') d.events.externalChanged(true)
        if (write) audited(device, 'command', { action, ok: true })
        if (action === 'snapshot') {
          const full = !sectionRequest && input.transcriptVersion === undefined && !!result && typeof result === 'object' && !('unchanged' in result)
          const body = () => ({ result: sections.project(transcripts.project(messageReactionSnapshot(result, device.id), input.transcriptVersion), sectionRequest) })
          return await compressedJson(req, res, 200, full ? body : body(), full ? { owner: result, variant: device.id } : undefined)
        }
        if (action === 'commandCenter' && input.workLibrary === true && d.pageOpens &&
            result && typeof result === 'object' && 'recentReports' in result && Array.isArray(result.recentReports)) {
          const reports = result.recentReports
          const opens = d.pageOpens(reports.filter(row => row.kind === 'page').map(row => row.id))
          return json(res, 200, { result: { ...result, recentReports: reports.map(row =>
            row.kind === 'page' ? { ...row, viewCount: opens[row.id] ?? 0 } : row) } })
        }
        json(res, 200, { result })
      } catch (e) {
        if (write) audited(device, 'command', { action, ok: false })
        throw new HttpError(400, commandError(e))
      }
    } catch (e) {
      log('command.failed', { status: e instanceof HttpError ? e.status : 500 })
      if (!(e instanceof HttpError)) return json(res, 500, { error: 'Server error' })
      throw e
    }
  }
  const passkeyStore = () => d.passkeys ?? deny(404, 'Passkeys unavailable')
  const party = (req: Req) => relyingParty([req.headers.origin].flat()[0], d.passkeyDomains?.() ?? []) ?? deny(400, 'origin_not_allowed')

  return [
    ['GET', /^\/healthz$/, (_req, res) =>
    {
      const runtime = d.health()
      const lag = d.telemetry?.gauges().find(g => g.name === 'process.event_loop.delay_p99')?.value
      json(res, runtime === 'ready' ? 200 : 503, { ok: runtime === 'ready', runtime, version: d.version, commit: buildInfo().commit, uptime: Math.round((Date.now() - d.started) / 1000), ...(typeof lag === 'number' ? { lagMs: Math.round(lag) } : {}), ...(d.prListener?.() ? { prListener: d.prListener() } : {}) })
    }],

    ['GET', /^\/v1\/perf$/, authed((_req, res) => {
      const t = d.telemetry
      const gauges = Object.fromEntries((t?.gauges() ?? []).filter(g => /^process\.(cpu|memory\.rss|memory\.heap_used|event_loop|gc\.ms)/.test(g.name)).map(g => [g.name, typeof g.value === 'number' ? Math.round(g.value * 10) / 10 : g.value]))
      const series = (name: string) => (t?.series(name) ?? []).map(s => ({ ...s.labels, count: s.count, errors: s.errors, perMinute: s.perMinute, p50: s.p50, p95: s.p95, max: s.max }))
      const slowest = (name: string) => series(name).sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0)).slice(0, 15)
      const failing = (t?.series('wolfpack.command.duration') ?? []).filter(s => s.errors).sort((a, b) => b.errors - a.errors).slice(0, 15)
        .map(s => ({ action: s.labels.action, count: s.count, errors: s.errors }))
      json(res, 200, { runtime: d.health(), uptime: Math.round((Date.now() - d.started) / 1000), gauges, commands: slowest('wolfpack.command.duration'), failing, slowQueries: slowQueries(10), http: slowest('http.server.duration'), snapshots: snapshotStats() })
    }, 'admin')],

    ['POST', /^\/v1\/pair$/, async (req, res) => {
      gate(req)
      const { source } = requestSource(req)
      limit(res, 'pair:' + source, 10)
      const a = await readJson(req, 4096)
      const device = d.devices.pair(String(a.code ?? ''), String(a.name ?? ''), source)
      if (!device) deny(403, 'That pairing code is wrong or expired')
      json(res, 200, device)
    }],

    ['POST', /^\/v1\/devices\/refresh$/, async (req, res) => {
      gate(req)
      limit(res, 'refresh:' + requestSource(req).source, 5)
      const a = await readJson(req, 4096)
      const session = d.devices.refresh(String(a.refresh ?? ''))
      if ('error' in session) deny(401, session.error)
      json(res, 200, session)
    }],

    ['POST', /^\/v1\/device\/share$/, authed(async (_req, res, _params, _url, device) => {
      if (device.id === d.controlDeviceId) return deny(403, 'share_session_unavailable')
      const recipients = await d.command('iosShareCatalog', { chief: device.role === 'admin' })
      if (d.devices.get(device.id)?.role !== device.role) return deny(403, 'share_session_unavailable')
      const share = d.devices.issueShare(device.id)
      if (!share) return deny(403, 'share_session_unavailable')
      json(res, 200, { ...share, recipients })
    }, 'member')],
    ['DELETE', /^\/v1\/device\/share$/, authed((_req, res, _params, _url, device) => {
      d.devices.revokeShare(device.id)
      json(res, 200, { revoked: true })
    })],
    ['POST', /^\/v1\/device\/widget$/, authed((_req, res, _params, _url, device) => {
      const widget = device.id === d.controlDeviceId ? null : d.devices.issueWidget(device.id)
      if (!widget) return deny(403, 'widget_session_unavailable')
      json(res, 200, widget)
    }, 'operator')],
    ['DELETE', /^\/v1\/device\/widget$/, authed((_req, res, _params, _url, device) => {
      d.devices.revokeWidget(device.id)
      json(res, 200, { revoked: true })
    })],
    ['GET', /^\/v1\/widget$/, async (req, res) => {
      const device = widgetAuth(req)
      limit(res, 'device:' + device.id)
      const summary = await d.command('iosWidgetSummary', {})
      if (widgetAuth(req).id !== device.id) return deny(401, 'widget_session_unavailable')
      json(res, 200, summary)
    }],
    ['GET', /^\/v1\/share$/, async (req, res) => {
      const device = shareAuth(req)
      limit(res, 'device:' + device.id)
      const recipients = await d.command('iosShareCatalog', { chief: device.role === 'admin' })
      if (shareAuth(req).role !== device.role) return deny(403, 'share_session_unavailable')
      json(res, 200, { recipients })
    }],
    ['POST', /^\/v1\/share$/, async (req, res) => {
      const initial = shareAuth(req, true)
      limit(res, 'device:' + initial.id)
      const input = await readJson(req, 17_000_000)
      const device = shareAuth(req, true)
      if (device.id !== initial.id) return deny(401, 'share_session_unavailable')
      try {
        const result = await d.command('iosShareDelivery', {
          device: device.id, chief: device.role === 'admin', input,
          desktopConnected: !!d.events.latestDesktop(),
        }, device.id)
        audited(device, 'command', { action: 'iosShareDelivery', ok: true })
        json(res, 200, { result })
      } catch (e) {
        audited(device, 'command', { action: 'iosShareDelivery', ok: false })
        throw new HttpError(400, commandError(e))
      }
    }],

    ['POST', /^\/v1\/passkeys\/login\/options$/, async (req, res) => {
      gate(req)
      limit(res, 'passkey:' + requestSource(req).source, 5)
      const store = passkeyStore()
      json(res, 200, await store.loginOptions(party(req)))
    }],
    ['POST', /^\/v1\/passkeys\/login\/verify$/, async (req, res) => {
      gate(req)
      const { source } = requestSource(req)
      limit(res, 'passkey:' + source, 5)
      const store = passkeyStore()
      const rp = party(req)
      const a = await readJson(req, 65_536)
      const result = await store.login(a.flow, a.response, rp.origin)
      if ('error' in result) {
        if (result.error === 'passkey_cloned' && result.passkey) {
          store.revoke(result.passkey)
          d.devices.revokeSignedIn(result.passkey)
        }
        d.audit?.record('passkey.failed', null, { error: result.error, passkey: result.passkey ?? null, source })
        return deny(401, result.error)
      }
      json(res, 200, d.devices.signIn(String(a.name ?? ''), result.passkey.role, result.passkey.id))
    }],

    ['GET', /^\/v1\/backup$/, authed((_req, res) => json(res, 200, d.backup.status()), 'admin')],
    ['POST', /^\/v1\/backup$/, authed(async (_req, res) => {
      if (d.health() !== 'ready') throw new HttpError(503, 'Wait for wolfpackd to be ready')
      const ok = await d.backup.run(true)
      const status = d.backup.status()
      if (!ok) throw new HttpError(500, !status.enabled ? 'Backups are not configured for this root' :
        status.lastAttempt?.error ?? status.statusError ?? 'Backup failed')
      json(res, 200, status)
    }, 'admin')],

    ['GET', /^\/v1\/session$/, authed((_req, res, _p, _u, device) => {
      const { remote, lockdown } = d.devices.settings()
      json(res, 200, { device: { id: device.id, name: device.name, role: device.role, control: device.id === d.controlDeviceId }, access: { remote, lockdown } })
    })],
    ['GET', /^\/v1\/device\/push$/, authed((_req, res, _p, _u, device) => {
      const answerPreviews = d.push?.answerPreviews(device.id)
      json(res, 200, { configured: d.push?.configured === true && d.devices.settings().remote, ...(answerPreviews !== undefined && {answerPreviews}) })
    })],
    ['PUT', /^\/v1\/device\/push$/, authed(async (req, res, _p, _u, device) => {
      if (!d.push?.configured || !d.devices.settings().remote) throw new HttpError(503, 'push_unavailable')
      const { token, environment, answerPreviews } = await readJson(req, 2048)
      if (typeof token !== 'string' || token.length < 2 || token.length > 512 || token.length % 2 !== 0 || !/^[0-9a-f]+$/.test(token) ||
          (environment !== 'development' && environment !== 'production') || (answerPreviews!==undefined && typeof answerPreviews!=='boolean')) throw new HttpError(400, 'Invalid APNs registration')
      if (d.devices.get(device.id)?.revoked !== null) throw new HttpError(401, 'Pair this device with wolfpackd first')
      d.push.register(device.id, token, environment, device.role==='admin' ? answerPreviews : false)
      json(res, 200, { ok: true })
    })],
    ['DELETE', /^\/v1\/device\/push$/, authed((_req, res, _p, _u, device) => {
      d.push?.remove(device.id)
      json(res, 200, { ok: true })
    })],
    ['POST', /^\/v1\/command$/, authed(runCommand(runtimeCommands))],
    ['POST', /^\/v1\/files$/, authed(async (req, res) => {
      const input = await readJson(req, 16_384)
      try {
        json(res, 200, listFolder(d.browseRoots?.() ?? [], input?.path, input?.kind))
      } catch (e) {
        if (e instanceof PathPolicyError) throw new HttpError(403, e.message)
        throw e
      }
    }, 'operator')],
    ['POST', /^\/v1\/apps\/frame$/, authed(async (req, res, _params, _url, device) => {
      if (!d.frames) throw new HttpError(404, 'App frames unavailable')
      const { action, args } = await readJson(req)
      if (action !== 'appsOpen' && action !== 'appsInstall') throw new HttpError(403, 'Unavailable operation')
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (!mayRun(device.role, action, input.pack)) deny(403, 'This device cannot access that Pack')
      const result = await d.command(action, input).catch(e => { throw new HttpError(400, commandError(e)) })
      if ((result as { retired?: string }).retired) return json(res, 200, { result })
      try {
        // Revocation can happen while the compiler/runtime is opening the view.
        if (!d.devices.list().some(d => d.id === device.id && d.revoked === null)) throw new HttpError(401, 'Pair this device with wolfpackd first')
        json(res, 200, { result: d.frames.publish(device.id, input.pack, input.thread, result) })
      } catch (e) {
        const token = (result as { token?: string })?.token
        if (token) await d.command('appsClose', { pack: input.pack, token }).catch(() => {})
        throw e
      }
    }, 'member')],
    ['POST', /^\/v1\/apps\/command$/, authed(async (req, res, _params, _url, device) => {
      if (!d.frames) throw new HttpError(404, 'App frames unavailable')
      const { action, args } = await readJson(req)
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (!mayRun(device.role, action, input.pack)) deny(403, 'This device cannot access that Pack')
      if (action !== 'appsList') {
        if (action !== 'appsCall' && action !== 'appsAction' && action !== 'appsClose')
          throw new HttpError(403, 'Unavailable operation')
        if (!d.frames.owns(device.id, input)) throw new HttpError(404, 'App frame not found')
      }
      const result = await d.command(action, input).catch(e => { throw new HttpError(400, commandError(e)) })
      d.frames.changed(action, input)
      json(res, 200, { result })
    }, 'member')],
    ['POST', /^\/v1\/desktop\/command$/, authed(runCommand(shellCommands), 'control')],

    ['GET', /^\/v1\/chief-notification-target$/, authed(async (_req, res, _p, _url, device) => {
      if (!currentOwner(device.id)) deny(403, 'Chief requires current owner access')
      const target = await d.command('chiefNotificationTarget', {})
      if (!currentOwner(device.id)) deny(403, 'Chief requires current owner access')
      json(res, 200, { result: target })
    }, 'control')],

    ['GET', /^\/v1\/events$/, authed((req, res, _p, url, device) =>
      d.events.subscribe(res, {
        deviceId: device.id,
        desktop: device.id === d.controlDeviceId && url.searchParams.get('desktop') === '1',
        chief: device.id === d.controlDeviceId && url.searchParams.get('desktop') === '1' ? () => currentOwner(device.id) : undefined,
        external: device.role === 'admin' && url.searchParams.get('external') === '1' ? () => {
          const current = d.devices.get(device.id)
          return current?.role === 'admin' && current.revoked === null
        } : undefined,
        presence: url.searchParams.get('presence') === '1',
        lastEventId: [req.headers['last-event-id']].flat()[0],
      }))],

    ['POST', /^\/v1\/broker\/([0-9a-f-]{36})$/, authed(async (req, res, [id]) => {
      const reply = await readJson(req, 64_000_000)
      json(res, d.relay.settle(id, reply) ? 200 : 404, {})
    }, 'control')],
    ['POST', /^\/v1\/broker\/([0-9a-f-]{36})\/credential$/, authed((_req, res, [id]) => {
      const value = d.relay.takeCredential(id)
      if (value === undefined) throw new HttpError(404, 'Credential use unavailable')
      res.setHeader('Cache-Control', 'no-store')
      json(res, 200, { value })
    }, 'control')],

    ['POST', /^\/v1\/resume$/, authed((_req, res) => {
      d.resume()
      json(res, 200, {})
    }, 'member')],

    ['POST', /^\/v1\/pairing-codes$/, authed(async (req, res, _p, _u, device) => {
      const a = req.headers['content-type'] ? await readJson(req, 4096) : {}
      const role = a.role === undefined ? 'operator' : a.role
      if (!isRole(role)) throw new HttpError(400, 'role must be viewer, member, operator or admin')
      if (device.id !== d.controlDeviceId && !atLeast(device.role, role)) deny(403, 'A device cannot grant a role above its own')
      const code = d.devices.pairingCode(role)
      audited(device, 'pairing_code', { role })
      const access = d.devices.settings()
      const address = access.remote && !access.lockdown ? d.apiAddress?.() : undefined
      json(res, 200, { ...code, ...(address && { address }) })
    }, 'admin')],
    ['GET', /^\/v1\/devices$/, authed((_req, res) =>
      json(res, 200, d.devices.list().map((x) => ({ ...x, control: x.id === d.controlDeviceId }))), 'admin')],
    ['PATCH', /^\/v1\/devices\/([0-9a-f-]{36})$/, authed(async (req, res, [id], _u, device) => {
      const { role } = await readJson(req, 4096)
      if (!isRole(role)) throw new HttpError(400, 'role must be viewer, member, operator or admin')
      if (id === d.controlDeviceId) deny(403, 'The desktop control credential keeps the admin role')
      if (device.id !== d.controlDeviceId && !atLeast(device.role, role)) deny(403, 'A device cannot grant a role above its own')
      if (!d.devices.setRole(id, role, true)) throw new HttpError(404, 'No such device')
      audited(device, 'device.role', { target: id, role })
      json(res, 200, d.devices.get(id))
    }, 'admin')],
    ['DELETE', /^\/v1\/devices\/([0-9a-f-]{36})$/, authed((_req, res, [id], _u, device) => {
      if (id === d.controlDeviceId) deny(403, 'Revoke the desktop control credential by deleting control.token')
      if (!revokeDevice(device, id)) throw new HttpError(404, 'No such device')
      json(res, 200, {})
    }, 'admin')],
    ['POST', /^\/v1\/devices\/prune$/, authed(async (req, res, _p, _u, device) => {
      const a = req.headers['content-type'] ? await readJson(req, 4096) : {}
      if (a.idleDays !== undefined && !(Number.isFinite(a.idleDays) && a.idleDays >= 1)) throw new HttpError(400, 'idleDays must be a number of days, at least 1')
      const found = d.devices.prunable(d.controlDeviceId, a.idleDays === undefined ? undefined : a.idleDays * 86_400_000)
      const dryRun = a.dryRun === true
      const pruned = new Set(found.map((x) => x.id))
      const inUse = (passkey: string) => d.devices.signedIn(passkey).some((id) => !pruned.has(id))
      const passkeys = found.flatMap((x) => (d.passkeys?.registeredBy(x.id) ?? []).map((id) => ({ id, registeredBy: x.id, kept: inUse(id) })))
      if (!dryRun) for (const x of found) revokeDevice(device, x.id, x.reason, inUse)
      json(res, 200, { devices: found, passkeys, revoked: !dryRun })
    }, 'admin')],
    ['POST', /^\/v1\/passkeys\/register\/options$/, authed(async (req, res, _p, _u, device) => {
      const store = passkeyStore()
      const rp = party(req)
      const a = req.headers['content-type'] ? await readJson(req, 4096) : {}
      const role = a.role === undefined ? (device.id === d.controlDeviceId ? 'operator' : device.role) : a.role
      if (!isRole(role)) throw new HttpError(400, 'role must be viewer, member, operator or admin')
      if (device.id !== d.controlDeviceId && !atLeast(device.role, role)) deny(403, 'A device cannot grant a role above its own')
      const name = String(a.name ?? '').trim().slice(0, 80) || 'Passkey'
      json(res, 200, await store.registrationOptions(rp, device.id, name, role))
    }, 'viewer')],
    ['POST', /^\/v1\/passkeys\/register\/verify$/, authed(async (req, res, _p, _u, device) => {
      const store = passkeyStore()
      const rp = party(req)
      const a = await readJson(req, 65_536)
      const result = await store.register(a.flow, a.response, rp.origin)
      if ('error' in result) return deny(400, result.error)
      if (result.device !== device.id) {
        store.revoke(result.passkey.id)
        deny(403, 'Finish registering a passkey on the device that started it')
      }
      audited(device, 'passkey.register', { passkey: result.passkey.id, role: result.passkey.role, rpId: result.passkey.rpId })
      json(res, 200, result.passkey)
    }, 'viewer')],
    ['GET', /^\/v1\/passkeys$/, authed((_req, res) => json(res, 200, passkeyStore().list()), 'admin')],
    ['DELETE', /^\/v1\/passkeys\/([A-Za-z0-9_-]{16,1400})$/, authed((_req, res, [id], _u, device) => {
      const store = passkeyStore()
      if (!store.revoke(id)) throw new HttpError(404, 'No such passkey')
      const signedIn = d.devices.revokeSignedIn(id)
      audited(device, 'passkey.revoke', { target: id, devices: signedIn.length })
      json(res, 200, { devices: signedIn })
    }, 'admin')],

    ['GET', /^\/v1\/access$/, authed((_req, res) => json(res, 200, d.devices.settings()), 'admin')],
    ['POST', /^\/v1\/access$/, authed(async (req, res, _p, _u, device) => {
      const a = await readJson(req, 4096)
      const patch: Record<string, boolean> = {}
      for (const key of ['remote', 'lockdown', 'legacyTokens'])
        if (a[key] !== undefined) {
          if (typeof a[key] !== 'boolean') throw new HttpError(400, key + ' must be true or false')
          patch[key] = a[key]
        }
      const next = d.devices.configure(patch)
      if (patch.lockdown) for (const x of d.devices.list()) if (x.id !== d.controlDeviceId) d.events.revokeDevice(x.id)
      audited(device, 'access', patch)
      json(res, 200, next)
    }, 'admin')],
    ['GET', /^\/v1\/audit$/, authed((_req, res, _p, url) => {
      if (!d.audit) throw new HttpError(404, 'Audit log unavailable')
      const after = Number(url.searchParams.get('after') ?? 0) || 0
      const limit = Number(url.searchParams.get('limit') ?? 200) || 200
      json(res, 200, { entries: d.audit.list(after, limit), head: d.audit.head(), verified: d.audit.verify() })
    }, 'admin')],

    ['GET', /^\/v1\/interviews$/, authed((_req, res) => json(res, 200, listInterviews()))],
    ['POST', /^\/v1\/interviews$/, authed(async (req, res) => json(res, 200, await createInterview(await readJson(req, 16_000))), 'member')],

    ...[...secured, ...fileDownloadRoutes(d.command)].map(([method, path, handle]): Route => [method, path, authed(handle, 'member')]),
    ...control.map(([method, path, handle]): Route => [method, path, authed((req, res, params, url) => handle(req, res, params, url), 'control')]),
    ...admin.map(([method, path, handle]): Route => [method, path, authed((req, res, params, url) => handle(req, res, params, url), 'admin')]),
  ]
}
