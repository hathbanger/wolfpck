import { connectedMessageResolver, connectedMessageSender } from './connected-message.ts'
import { publicMetrics } from './public-metrics.ts'
import { roomRoutes } from './rooms.ts'
import { setupRoomRoutes } from './setup-rooms.ts'
import { loadExtensions, roomVerifier, startExtensionServers } from '../runtime/extensions/registry.ts'
import { slackBridge } from './slack.ts'
import { prListener } from './pr-listener.ts'
import { telegramBridge } from './telegram.ts'
import { iosPush } from './apns.ts'
import { isLaunchAgentRoot } from './launch-agent.ts'
import { approvedRoots } from '../runtime/path-policy.ts'
import { appFrames } from './app-frames.ts'
import { inspectAppLayout } from '../runtime/apps/layout.ts'
import { shareAssetRoutes } from './share-metadata.ts'
import { spawn } from 'node:child_process'
import cluster from 'node:cluster'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Server as NetServer, type AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { broker, brokerOps } from '../runtime/broker.ts'
import { localHost } from '../runtime/host.ts'
import { masterKey } from '../runtime/master-key.ts'
import { secretStore, type SecretStore } from '../runtime/secrets.ts'
import { apiRoutes } from './api.ts'
import { passkeys } from './passkeys.ts'
import { backups } from './backup.ts'
import { devices as openDevices } from './devices.ts'
import { audit } from './audit.ts'
import { limiter } from './limits.ts'
import { eventHub } from './events.ts'
import { log, router } from './http.ts'
import { interviewer } from './interviews/interviewer.ts'
import { planner } from './interviews/planner.ts'
import { interviewRoutes } from './interviews/routes.ts'
import { interviewStore } from './interviews/store.ts'
import { exclusiveLock } from './lock.ts'
import { desktopRelay } from './relay.ts'
import { rendererRoutes } from './renderer.ts'
import { secretRoutes } from './secrets.ts'
import { agentMailService } from './agentmail.ts'
import { AgentMailError } from '../runtime/agentmail.ts'
import { checkForWake } from './wake.ts'
import { loadAnthropicCredential } from './credentials.ts'
import { consoleAgent, type ConsoleAgent } from './console/agent.ts'
import { installationHook, serverUpdates } from './update.ts'
import { engineer } from './console/engineer.ts'
import { consoleAssets, consoleRoutes, logRing } from './console/routes.ts'
import { packStats } from './pack-stats.ts'
import { pageRoutes, pageStore } from './pages/routes.ts'
import { viewerAuth } from './viewer-auth/routes.ts'
import { viewerAuthStore } from './viewer-auth/store.ts'
import { insights } from './insights.ts'
import { processMetrics } from './process-metrics.ts'
import { watchStalls } from './stalls.ts'
import { telemetry } from './telemetry.ts'
import { councilGuestRoutes } from './council/routes.ts'
import { councilWatch } from './council/watch.ts'
import { mcpConnections } from './mcp-connections.ts'
import { appleAppRoutes } from './apple-app.ts'
import { buildInfo } from '../runtime/version.ts'
import { hostPermissions, registerHostPermissions } from '../runtime/host-permissions.ts'
import { registerFullAccess } from '../runtime/full-access.ts'
import { usageTaps, type UsageEvent } from '../runtime/model-usage.ts'
import { handoffClient, type HandoffClient } from './supervisor.ts'

export type ServerOptions = {
  root: string
  host?: string
  port?: number
  publicPort?: number
  tunnel?: boolean
  funnel?: boolean
  runtime?: boolean
  masterKey?: () => Buffer
  handoff?: HandoffClient
}

const build = buildInfo()
const version = build.version

const listen = (server: Server, port: number, host: string) =>
  new Promise<number>((ok, bad) => server.once('error', bad).listen(port, host, () => ok((server.address() as AddressInfo).port)))

export function allowsExtensionServers(publicUrl: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return publicUrl.startsWith('https://') || env.WOLFPACK_ALLOW_LOCAL_EXTENSION_SERVERS === '1'
}

export async function startServer(o: ServerOptions) {
  log('start')
  const root = resolve(o.root)
  const desktop = !!process.send && !cluster.isWorker
  if (desktop && isLaunchAgentRoot(root))
    throw Error('The Wolfpack LaunchAgent owns this server root.')
  if (!desktop && existsSync(join(root, '.wolfpack-profile-import-v1'))) {
    throw Error('A desktop profile cannot be used as a standalone server root')
  }
  const dir = join(root, 'server')
  const serverHelper = process.env.WOLFPACK_SERVER_HELPER?.startsWith('/') ? process.env.WOLFPACK_SERVER_HELPER : undefined
  delete process.env.WOLFPACK_SERVER_HELPER
  const supervisorPid = Number(process.env.WOLFPACK_SUPERVISOR_PID) || (serverHelper ? process.ppid : 0)
  delete process.env.WOLFPACK_SUPERVISOR_PID
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const runtimeModule = o.runtime === false ? undefined : import('../runtime/service.ts')
  let handleApi: (req: IncomingMessage, res: ServerResponse) => unknown = () => {}
  let handleSite: (req: IncomingMessage, res: ServerResponse) => unknown = () => {}
  let shuttingDown = false
  let retiring = false
  let forwarding = false
  const active = new Set<ServerResponse>()
  const routed = Promise.withResolvers<void>()
  const address = o.host ?? '127.0.0.1'
  const ports = { port: 0, publicPort: 0 }
  const serve = (handle: () => typeof handleApi, port: () => number, host: string, refuse: boolean) => (req: IncomingMessage, res: ServerResponse) => {
    if (forwarding) return forward(req, res, port(), host)
    if (refuse && shuttingDown) {
      res.writeHead(503, { 'content-type': 'application/json', connection: 'close', 'x-wolfpack-restarting': '1' })
      return res.end(JSON.stringify({ error: 'wolfpackd is restarting' }))
    }
    if (retiring) res.setHeader('connection', 'close')
    active.add(res)
    res.once('close', () => active.delete(res))
    void routed.promise.then(() => handle()(req, res))
  }
  const api = createServer(serve(() => handleApi, () => ports.port, address, true))
  const site = createServer(serve(() => handleSite, () => ports.publicPort, '127.0.0.1', false))
  const bind = async () => {
    const port = await listen(api, o.port ?? 4318, address)
    const pinned = o.publicPort === 0 ? savedPublicPort(dir) : undefined
    const publicPort = pinned
      ? await listen(site, pinned, '127.0.0.1').catch(() => {
          log('public_port.unavailable', { port: pinned })
          return listen(site, 0, '127.0.0.1')
        })
      : await listen(site, o.publicPort ?? 4319, '127.0.0.1')
    Object.assign(ports, { port, publicPort })
  }
  if (o.handoff) {
    await runtimeModule
    await o.handoff.warm()
    await bind()
    o.handoff.listening()
  }
  const lock = () => exclusiveLock(join(dir, 'wolfpackd.lock'))
  const release = o.handoff ? await o.handoff.lock(lock) : lock()
  if (!desktop && (process.env.WOLFPACK_INSTALLATION_HOOK === '1' || isLaunchAgentRoot(root))) installationHook(resolve(import.meta.dirname, '..'), root)
  await loadExtensions(root).catch((e) => console.error('Extensions:', e instanceof Error ? e.message : 'could not load'))
  const started = Date.now()
  const logs = logRing()
  const t = await telemetry({ version, store: join(dir, 'telemetry.sqlite') })
  const usageTap = (e: UsageEvent) => {
    const labels = { provider: e.provider, model: e.model, surface: e.surface, tier: e.tier }
    t.count('wolfpack.model.calls', { ...labels, outcome: e.outcome }, 1, e.outcome !== 'ok')
    if (e.ms !== undefined) t.record('wolfpack.model.duration', e.ms, labels, e.outcome !== 'ok')
    for (const kind of ['input', 'cached', 'output', 'reasoning'] as const)
      if (e.tokens?.[kind]) t.count('wolfpack.model.tokens', { ...labels, kind }, e.tokens[kind])
  }
  usageTaps.add(usageTap)
  const stopProcessMetrics = processMetrics(t)
  const stopStalls = watchStalls(stall => console.error(JSON.stringify({ event: 'server.stall', ...stall })))
  loadAnthropicCredential()
  const backup = backups(root)
  const auditLog = audit(join(dir, 'server.sqlite'))
  const deviceHooks: { revoked?: (id: string) => void } = {}
  const devices = openDevices(join(dir, 'server.sqlite'), Date.now, {
    onEvent: (e) => {
      const { type, device, ...detail } = e as { type: string; device?: string } & Record<string, string>
      auditLog.record('device.' + type, device ?? null, detail)
      if (e.type === 'revoked') deviceHooks.revoked?.(e.device)
    },
  })
  const tokenFile = join(dir, 'control.token')
  let token = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : ''
  let controlDeviceId = devices.localControlDevice(token)?.id
  if (!controlDeviceId) {
    const control = devices.add('wolfpackctl', 'admin')
    token = control.token
    controlDeviceId = control.id
    writeFileSync(tokenFile, token, { mode: 0o600 })
    for (const old of devices.prunable(control.id)) if (old.reason === 'superseded_control') devices.revoke(old.id)
  }
  devices.setRole(controlDeviceId, 'admin', true)
  const passkeyStore = passkeys(join(dir, 'server.sqlite'))
  const limits = limiter()
  const events = eventHub()
  const push = iosPush(dir, devices, (event, status) => log(event, status === undefined ? undefined : { status }))
  const relay = desktopRelay(events.latestDesktop)
  let sealed: SecretStore | undefined
  const secrets = () => (sealed ??= secretStore(join(root, 'sealed'), (o.masterKey ?? masterKey)()))
  const agentMail = agentMailService(join(dir, 'agentmail.sqlite'), secrets)
  const credential: Parameters<typeof brokerOps>[0] = (a, scope) => secrets().open(a, scope)
  let runtime: 'starting' | 'ready' | 'failed' = 'starting'
  const timedOps = <T extends Record<string, (args: any, signal: AbortSignal) => unknown>>(ops: T) =>
    Object.fromEntries(Object.entries(ops).map(([op, run]) => [op, (args: any, signal: AbortSignal) => t.timed('wolfpack.broker.duration', { op }, () => run(args, signal), 'broker ' + op)])) as T
  t.gauge('wolfpackd.event_clients', () => events.size, { help: 'Connected event-stream clients' })
  t.gauge('wolfpackd.runtime_ready', () => (runtime === 'ready' ? 1 : 0), { help: '1 when the runtime is ready' })

  const insight = insights(dir)
  const watch = councilWatch({ packs: join(root, 'packs'), dist: join(import.meta.dirname, '..', 'dist', 'council-watch'), publicUrl: () => publicUrl, hosts: () => councilHosts(dir), insights: insight })
  const connections = ()=>[telegram.outbound,slack.outbound]
  const sendConnected = connectedMessageSender(join(dir,'server.sqlite'),connections,async request=>
    !!request.authorization && await host.command('connectedMessageGuard',request)===true)
  const resolveConnected = connectedMessageResolver(connections)
  const mcp = mcpConnections({ dir: join(root, 'connections'), masterKey: () => (o.masterKey ?? masterKey)(), publicUrl: () => publicUrl, command: (action, args) => host.command(action, args) })
  const host = localHost({
    broker: broker(timedOps({
      ...mcp.ops,
      ...brokerOps(credential),
      connectedMessageSend: sendConnected,
      connectedMessageResolve: resolveConnected,
      slackResolveReportChannel: (args,signal) => slack.resolveReportChannel?.(args,signal) ??
        Promise.resolve({failure:'The Pack’s Slack connector is unavailable.'}),
      slackDirectMessage: (args,signal) => slack.directMessage?.(args,signal) ??
        Promise.resolve({failure:'The Pack’s Slack connector is unavailable.'}),
      slackMessageAction: (args,signal) => slack.messageAction?.(args,signal) ??
        Promise.resolve({failure:'The Pack’s Slack connector is unavailable.'}),
      slackChannelPost: (args,signal) => slack.channelPost?.(args,signal) ??
        Promise.resolve({failure:'The Pack’s Slack connector is unavailable.'}),
      pageAccess: args => viewers.agentAccess(args),
      slackOwnerChannel: (args,signal) => slack.ownerChannel?.(args,signal) ??
        Promise.resolve({failure:'The Pack’s Slack connector is unavailable.'}),
      slackAlertWatch: async args => slack.alertWatch?.(args) ?? {failure:'The Pack’s Slack connector is unavailable.'},
      agentMailAdmin: agentMail.admin,
      agentMailUse: async (args,signal) => {
        try {
          return await agentMail.use(args,signal)
        } catch (error) {
          if (error instanceof AgentMailError) return {failure:'failed',message:error.message}
          throw error
        }
      },
      desktopCapture: (args, signal) => relay.call('desktopCapture', args, signal),
      desktopPreviewShow: (args,signal) => relay.call('desktopPreviewShow',args,signal),
      desktopPreviewConfirm: (args,signal) => relay.call('desktopPreviewConfirm',args,signal),
      desktopPreviewClose: (args,signal) => relay.call('desktopPreviewClose',args,signal),
      desktopApp: (args, signal) => {
        const { sealedCredential, ...request } = args
        const scope = request.action === 'sign_in' ? 'account.x.password'
          : request.action === 'unlock_chat' ? 'account.x.chat-pin' : undefined
        const take = request.app === 'x-browser' && request.browser === 'dedicated' && !request.delegation && scope && sealedCredential
          ? () => credential({pack:request.pack,ref:sealedCredential.ref,member:sealedCredential.member},scope).value : undefined
        return relay.call('desktopApp', request, signal, take)
      },
      appLayout: (args, signal) => inspectAppLayout(args.views, signal),
    }), () => log('broker.failed')),
    notice: (notice) => {
      const {iosPushContext, ...desktopNotice} = notice
      if (notice.pushOnly !== true) events.notice({ type: 'notice', notice: desktopNotice })
      push.notify({...desktopNotice,iosPushContext})
    },
    chiefNotice: (target) => events.chiefNotice({ type: 'chiefNotice', target }),
    changed: (pack, rev) => {
      events.publish({ type: 'changed', pack, rev })
      watch.changed(pack)
      slack.changed(pack)
      chiefSlack.changed(pack)
    },
    data: (pack) => events.publish({ type: 'data', pack }),
  })
  push.setReportAuthorResolver(async (destination) => {
    const {pack,thread,event,report} = destination
    const result = await host.command('reportNotificationAuthorRead',{pack,thread,event,report})
    if (!result || typeof result!=='object') return
    const receipt = result as Record<string,unknown>
    if (receipt.pack===pack && receipt.thread===thread && receipt.event===event && receipt.report===report)
      return {sender:receipt.sender,title:typeof receipt.title==='string' ? receipt.title : undefined}
  })
  push.setAnswerResolver(async (destination,mode) => {
    const result = await host.command('answerNotificationRead',{pack:destination.pack,thread:destination.thread,event:destination.event,manual:mode==='manual'})
    if (!result || typeof result!=='object') return null
    const answer = result as Record<string,unknown>
    if (answer.pack!==destination.pack || answer.thread!==destination.thread || answer.event!==destination.event || answer.answerMode!==mode ||
        typeof answer.title!=='string' || typeof answer.body!=='string') return null
    return {title:answer.title,body:answer.body,sender:answer.sender}
  })
  const chatConnectorAllowed = () => {
    const { remote, lockdown } = devices.settings()
    return remote && !lockdown
  }
  const slack = slackBridge(dir,host.command,chatConnectorAllowed)
  const telegram = telegramBridge(dir,host.command,chatConnectorAllowed,false,events.externalChanged)
  const chiefSlack = slackBridge(dir,host.command,chatConnectorAllowed,true)
  const chiefTelegram = telegramBridge(dir,host.command,chatConnectorAllowed,true)
  const pulls = prListener(dir, host.command)
  const settled = Promise.withResolvers<void>()
  if (runtimeModule) {
    const { startRuntime } = await runtimeModule
    log('runtime.start', { pid: process.pid })
    void startRuntime(join(root, 'packs'), host, (code) => log('runtime.child.exit', { code })).catch(() => {
      runtime = 'failed'
      log('runtime.failed')
      process.exitCode = 1
      settled.resolve()
    })
  } else host.ready()
  void host.started.then(() => {
    if (runtime === 'starting') runtime = 'ready'
    settled.resolve()
  })

  const wake = setInterval(checkForWake(() => {
    log('resume')
    host.resume()
  }), 5_000)
  wake.unref()

  const backupTimer = setInterval(() => {
    if (runtime === 'ready') void backup.run()
  }, 60_000)
  backupTimer.unref()

  let publicUrl: string | undefined
  const metrics = publicMetrics(join(dir, 'public-metrics.sqlite'), {
    tapEnabled: () => roomVerifier(() => publicUrl ?? '')?.protocol === 'tap',
    activity: () => ({
      publicHttpResponses: t.totalCount('http.server.duration', {server:'public'}),
      modelCalls: t.totalCount('wolfpack.model.calls'),
    }),
  })
  const interviews = interviewStore(join(root, 'interviews'))
  const turn = interviewer(interviews, undefined, (i, file) => {
    log('interview.seat')
    events.publish({ type: 'seat', interview: i.id, name: i.name, file })
  })

  const packs = packStats(join(root, 'packs'))
  let agent: ConsoleAgent | undefined
  const consoleApi = consoleRoutes(
    {
      root, version, started, telemetry: t, packs, devices, interviews,
      info: () => ({ pid: process.pid, ...ports, publicUrl }),
      health: () => runtime,
      eventClients: () => events.size,
      command: host.command,
      resume: host.resume,
      agent: () => agent!,
    },
    logs,
  )
  const update = serverUpdates({
    repo: join(import.meta.dirname, '..'),
    root,
    command: host.command,
    log,
    supervised: () => (!!process.send && process.connected) || process.env.XPC_SERVICE_NAME === 'com.wolfpack.wolfpackd',
    restart: ({ cold }) => {
      log('update.restart')
      return requestRestart(cold)
    },
  })
  const updateTimer = setInterval(() => void update.check(), 10 * 60_000)
  updateTimer.unref()
  setTimeout(() => void update.check(), 20_000).unref()
  engineer({
    root,
    packs: join(root, 'packs'),
    supervised: () => (!!process.send && process.connected) || process.env.XPC_SERVICE_NAME === 'com.wolfpack.wolfpackd',
    restart: () => {
      log('engineer.restart')
      void requestRestart(false)?.catch(() => {})
    },
  })
  agent = consoleAgent(join(root, 'console', 'chats'), {
    telemetry: t, packs,
    overview: consoleApi.overview,
    packList: consoleApi.packList,
    logs: logs.recent,
  })

  const frames = appFrames()
  deviceHooks.revoked = (id) => {
    frames.revoke(id)
    events.revokeDevice(id)
    push.remove(id)
  }
  const viewers = viewerAuth(viewerAuthStore(dir, (o.masterKey ?? masterKey)), { publicUrl: () => publicUrl })
  handleApi = router([...consoleAssets(join(import.meta.dirname, '..', 'dist')), ...apiRoutes(
    { pageOpens: viewers.pageOpens, frames, push, version, started, backup, health: () => runtime, prListener: pulls.health, devices, controlDeviceId, browseRoots: () => approvedRoots(root), events, relay, interviews, planInterview: planner(), command: host.command, resume: host.resume, publicUrl: () => publicUrl, apiAddress: () => apiAddress(dir), telemetry: t, audit: auditLog, passkeys: passkeyStore, passkeyDomains: () => passkeyDomains(dir), limits, update },
    secretRoutes(secrets, host.command, join(root, 'packs'), controlDeviceId),
    [...consoleApi.routes, ...pulls.routes],
    viewers.ownerRoutes(host.command),
  ), ...frames.routes, ...rendererRoutes()], { telemetry: t, name: 'api' })
  const pages = pageStore(join(root, 'packs'))
  handleSite = router([...metrics.routes, ...mcp.routes, ...shareAssetRoutes(), ...interviewRoutes(interviews, turn, () => publicUrl, insight), ...pageRoutes(pages, () => publicUrl, insight, viewers, host.command, undefined, metrics.record), ...viewers.dossierRoutes(root), ...insight.routes, ...councilGuestRoutes(root), ...roomRoutes(host.command, () => publicUrl ?? '', undefined, metrics.record), ...setupRoomRoutes(host.command, () => publicUrl ?? '', undefined, metrics.record), ...appleAppRoutes(dir), ...watch.routes], { telemetry: t, name: 'public' })
  if (o.handoff) {
    const handoff = o.handoff
    void Promise.race([settled.promise, delay(30_000)]).then(() => {
      routed.resolve()
      handoff.ready()
    })
  } else {
    routed.resolve()
    await bind()
  }
  const { port, publicPort } = ports
  publicUrl = `http://127.0.0.1:${publicPort}`

  let ngrok: ReturnType<typeof spawn> | undefined
  const expose = exposure(dir, o)
  if (expose.url) publicUrl = expose.url
  else if (expose.mode === 'funnel') {
    const f = await funnel(publicPort)
    ngrok = f.process
    publicUrl = f.url ?? publicUrl
  } else if (expose.mode === 'ngrok') {
    const t = await tunnel(publicPort)
    ngrok = t.process
    publicUrl = t.url ?? publicUrl
  }
  process.env.WOLFPACK_PAGE_BASE = publicUrl
  const rooms = allowsExtensionServers(publicUrl)
    ? startExtensionServers({ command: host.command, publicUrl: () => publicUrl })
    : undefined
  const info = { pid: process.pid, ...(supervisorPid && { supervisor: supervisorPid }), ...(cluster.isWorker && { primary: process.ppid }), version, commit: build.commit, dirty: build.dirty, port, publicPort, publicUrl, root }
  writeFileSync(join(dir, 'server.json'), JSON.stringify(info), { mode: 0o600 })
  log('listening', { port, publicPort })
  const permissions = hostPermissions({ helper: serverHelper, file: join(dir, 'permissions.json') })
  registerHostPermissions(permissions)
  registerFullAccess(join(dir, 'full-access.json'))
  if (serverHelper) void permissions.start().then(
    (p) => log('permissions', p.supported ? { missing: p.missing } : { supported: false }),
    () => log('permissions.failed'),
  )
  void host.started.then(() => {
    if (runtime !== 'ready') return
    log('ready')
    // A deploy request can fail before restart. Record the build that actually came up.
    try {
      const row = { at: Date.now(), commit: build.commit, dirty: build.dirty }
      appendFileSync(join(dir, 'deployments.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 })
    } catch {
      log('deployment.record.failed')
    }
  })

  const teardown = async () => {
    slack.close()
    telegram.close()
    chiefSlack.close()
    chiefTelegram.close()
    await host.shutdown()
    agentMail.close()
    push.close()
    stopProcessMetrics()
    stopStalls()
    logs.close()
    await t.close()
    metrics.close()
    devices.close()
    auditLog.close()
  }
  const stopTimers = () => {
    pulls.close()
    clearInterval(wake)
    clearInterval(backupTimer)
    clearInterval(updateTimer)
    ngrok?.kill()
    rooms?.stop()
    usageTaps.delete(usageTap)
  }
  const retire = async (onReleased: () => void) => {
    log('handoff.retire', { pid: process.pid })
    retiring = true
    const drained = Promise.all([api, site].map((s) => new Promise((r) => NetServer.prototype.close.call(s, r))))
    events.close(true)
    stopTimers()
    for (const end = Date.now() + 30_000; Date.now() < end;) {
      await delay(20)
      if (!active.size) break
    }
    forwarding = true
    for (const res of active) res.destroy()
    pages.close()
    watch.close()
    await teardown()
    release()
    log('handoff.released', { pid: process.pid })
    onReleased()
    await Promise.race([drained, delay(api.keepAliveTimeout + 1000)])
    api.closeAllConnections()
    site.closeAllConnections()
  }
  let closing: Promise<void> | undefined
  const close = (handoff?: { released: () => void }) =>
    (closing ??= handoff ? retire(handoff.released) : (async () => {
      log('stopping')
      shuttingDown = true
      events.close()
      stopTimers()
      pages.close()
      watch.close()
      const drained = Promise.all([new Promise((r) => api.close(r)), new Promise((r) => site.close(r))])
      api.closeIdleConnections()
      site.closeIdleConnections()
      await Promise.race([drained, new Promise((r) => setTimeout(r, 2000).unref())])
      api.closeAllConnections()
      site.closeAllConnections()
      await drained
      await teardown()
      rmSync(join(dir, 'server.json'), { force: true })
      release()
    })())
  return { ...info, token, close, command: host.command, started: host.started }
}

function requestRestart(cold: boolean) {
  if (!cluster.isWorker || !process.send) {
    process.kill(process.pid, 'SIGTERM')
    return
  }
  const send = process.send.bind(process)
  return new Promise<void>((_, fail) => {
    const failed = (message: unknown) => {
      if ((message as { wolfpack?: unknown } | null)?.wolfpack !== 'handoff-failed') return
      process.off('message', failed)
      fail(Error('The replacement wolfpackd did not start, so the running one kept serving.'))
    }
    process.on('message', failed)
    send({ wolfpack: cold ? 'restart' : 'handoff' })
  })
}

function forward(req: IncomingMessage, res: ServerResponse, port: number, address: string) {
  const host = address === '0.0.0.0' ? '127.0.0.1' : address === '::' ? '::1' : address
  const upstream = request({ host, port, method: req.method, path: req.url, headers: req.headers, agent: false }, (reply) => {
    res.writeHead(reply.statusCode ?? 502, { ...reply.headers, connection: 'close' })
    reply.pipe(res)
  })
  upstream.once('error', () => res.destroy())
  req.pipe(upstream)
}

function savedPublicPort(dir: string) {
  try {
    const port = JSON.parse(readFileSync(join(dir, 'public.json'), 'utf8')).port
    return Number.isInteger(port) && port > 0 && port < 65536 ? (port as number) : undefined
  } catch {
    return undefined
  }
}

// The hostname a tunnel or proxy serves the private API on. Read each time, so setting it needs no restart.
export function apiAddress(dir: string) {
  try {
    const url = new URL(JSON.parse(readFileSync(join(dir, 'public.json'), 'utf8')).api)
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : undefined
  } catch {
    return undefined
  }
}

function exposure(dir: string, o: ServerOptions): { mode: 'off' | 'funnel' | 'ngrok'; url?: string } {
  const env = process.env.WOLFPACK_PUBLIC_URL?.replace(/\/+$/, '')
  if (env && /^https?:\/\//.test(env)) return { mode: 'off', url: env }
  if (o.funnel || process.env.WOLFPACK_FUNNEL === '1') return { mode: 'funnel' }
  if (o.tunnel) return { mode: 'ngrok' }
  try {
    const saved = JSON.parse(readFileSync(join(dir, 'public.json'), 'utf8'))
    if (typeof saved.url === 'string' && /^https?:\/\//.test(saved.url)) return { mode: 'off', url: saved.url.replace(/\/+$/, '') }
    if (saved.expose === 'funnel' || saved.expose === 'ngrok') return { mode: saved.expose }
  } catch {}
  return { mode: 'off' }
}

export function funnelUrl(status: { Self?: { DNSName?: string } }) {
  const name = status.Self?.DNSName?.replace(/\.$/, '')
  return name ? `https://${name}` : undefined
}

async function funnel(port: number) {
  const process = spawn('tailscale', ['funnel', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const url = await new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 15_000)
    const scan = (chunk: Buffer) => {
      const found = chunk.toString().match(/https:\/\/[a-z0-9.-]+\.ts\.net/i)?.[0]
      if (found) {
        clearTimeout(timer)
        resolve(found)
      }
    }
    process.stdout!.on('data', scan)
    process.stderr!.on('data', scan)
    process.on('error', () => resolve(undefined))
    process.on('exit', () => resolve(undefined))
  })
  if (!url) log('funnel.unavailable')
  return { process, url }
}

async function tunnel(port: number) {
  const process = spawn('ngrok', ['http', `127.0.0.1:${port}`, '--log', 'stdout', '--log-format', 'json'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const url = await new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 15_000)
    let buffer = ''
    process.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      for (const line of buffer.split('\n').slice(0, -1)) {
        try {
          const url = JSON.parse(line).url
          if (typeof url === 'string' && url.startsWith('https://')) {
            clearTimeout(timer)
            resolve(url)
          }
        } catch {}
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1)
    })
    process.on('error', () => resolve(undefined))
    process.on('exit', () => resolve(undefined))
  })
  if (!url) log('tunnel.unavailable')
  return { process, url }
}

const help = `wolfpackd: the Wolfpack server

  node server/main.ts [--root <dir>] [--port <n>] [--public-port <n>] [--host <addr>] [--funnel | --tunnel]

  --root         Data folder (default ~/.wolfpack/server-root). Packs live in <root>/packs.
  --port         API port (default 4318). Use 0 for any free port.
  --public-port  Public port for interview and report pages (default 4319). The only port --funnel or --tunnel exposes.
  --host         API bind address (default 127.0.0.1).
  --funnel       Expose the public port through Tailscale Funnel (https://<machine>.<tailnet>.ts.net).
  --tunnel       Expose the public port through ngrok.

  The public address can also come from WOLFPACK_PUBLIC_URL, WOLFPACK_FUNNEL=1, or
  <root>/server/public.json: {"expose":"funnel"} or {"url":"https://..."}.

Operate it with: node server/ctl.ts --help`

export async function runDaemon() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string', default: join(homedir(), '.wolfpack', 'server-root') },
      port: { type: 'string', default: '4318' },
      'public-port': { type: 'string', default: '4319' },
      host: { type: 'string', default: '127.0.0.1' },
      tunnel: { type: 'boolean', default: false },
      funnel: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) {
    console.log(help)
    process.exit(0)
  }
  const { prepareRuntimeProcess } = await import('../runtime/service.ts')
  prepareRuntimeProcess()
  const handoff = cluster.isWorker && process.env.WOLFPACK_HANDOFF === '1' ? handoffClient() : undefined
  delete process.env.WOLFPACK_HANDOFF
  const orphaned = () => process.exit(1)
  if (cluster.isWorker) process.once('disconnect', orphaned)
  const server = await startServer({
    root: values.root,
    host: values.host,
    port: Number(values.port),
    publicPort: Number(values['public-port']),
    tunnel: values.tunnel,
    funnel: values.funnel,
    handoff,
  })
  let stopping = false
  const stop = async (retire = false) => {
    if (stopping) return
    stopping = true
    await server.close(retire ? { released: () => process.send?.({ wolfpack: 'released' }) } : undefined)
    // Node can block its main thread joining a filesystem worker during exit.
    // Start the fallback only once the listeners, stores and runtime have closed.
    const watchdog = spawn(process.execPath, [join(import.meta.dirname, 'exit-watchdog.ts'), String(process.pid)], {
      env: {},
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    watchdog.unref()
    watchdog.once('error', (error) => {
      log('shutdown.watchdog_unavailable', { code: (error as NodeJS.ErrnoException).code })
      process.exit(0)
    })
    watchdog.once('spawn', () => process.exit(0))
  }
  process.on('SIGTERM', () => stop())
  process.on('SIGINT', () => stop())
  process.off('disconnect', orphaned)
  if (process.send) process.once('disconnect', () => stop())
  if (cluster.isWorker) process.on('message', (message: { wolfpack?: unknown } | null) => {
    if (message?.wolfpack === 'retire') void stop(true)
  })
}

function councilHosts(dir: string): string[] {
  try {
    const hosts = JSON.parse(readFileSync(join(dir, 'council.json'), 'utf8')).hosts
    if (Array.isArray(hosts)) return hosts.filter((h): h is string => typeof h === 'string' && /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(h))
  } catch {}
  return passkeyDomains(dir).map(domain => 'council.' + domain)
}

// Domains whose HTTPS subdomains may register and use passkeys, from server/passkeys.json. localhost always may.
function passkeyDomains(dir: string): string[] {
  try {
    const domains = JSON.parse(readFileSync(join(dir, 'passkeys.json'), 'utf8')).domains
    return Array.isArray(domains) ? domains.filter((d): d is string => typeof d === 'string' && /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(d)) : []
  } catch {
    return []
  }
}
