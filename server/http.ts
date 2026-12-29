import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { Telemetry } from './telemetry.ts'

export type Req = IncomingMessage
export type Res = ServerResponse
export type Params = string[]
export type Handler = (req: Req, res: Res, params: Params, url: URL) => unknown
export type Route = [method: string, path: RegExp, handle: Handler]

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type LogEvent =
  | [event: 'start' | 'ready' | 'runtime.failed' | 'broker.failed' | 'resume' | 'interview.seat' | 'interview.turn' | 'interview.error' | 'page.preview.unavailable' | 'page.open.unrecorded' | 'stopping' | 'tunnel.unavailable' | 'funnel.unavailable' | 'console.page.revoked' | 'console.light_model' | 'console.prices' | 'error']
  | [event: 'listening', fields: { port: number; publicPort: number }]
  | [event: 'public_port.unavailable', fields: { port: number }]
  | [event: 'command.failed' | 'auth.failed', fields: { status: number }]
  | [event: 'telegram.configuration_failed' | 'telegram.connection_failed' | 'telegram.connected' | 'telegram.delivery_failed' | 'telegram.owner_configuration_failed' | 'telegram.owner_delivery_failed' | 'telegram.owner_enabled' | 'telegram.conversation_record_failed' | 'telegram.conversation_notice_failed']
  | [event: `chief-${'slack' | 'telegram'}.${'configuration_failed' | 'connected' | 'connection_failed' | 'delivery_failed'}`]
  | [event: 'slack.configuration_failed' | 'slack.connection_failed' | 'slack.connected' | 'slack.delivery_failed' | 'slack.ingress_failed' | 'chief-slack.ingress_failed' | 'slack.sentry_reply_unconfirmed']
  | [event: `${'' | 'chief-'}${'slack' | 'telegram'}.reaction_failed`]
  | [event: `${'' | 'chief-'}slack.${'image_unavailable' | 'files_scope_missing' | 'reactions_scope_missing' | 'alert_watch_paused' | 'alert_watch_resumed'}`]
  | [event: 'push.configuration_failed' | 'push.delivery_failed', fields?: { status: number }]
  | [event: 'runtime.child.exit', fields: { code: number | null }]
  | [event: 'runtime.start' | 'handoff.retire' | 'handoff.released', fields: { pid: number }]
  | [event: 'shutdown.watchdog_unavailable', fields: { code?: string }]
  | [event: 'console.resume' | 'console.heap_snapshot' | 'console.agent.failed' | 'engineer.restart']
  | [event: 'console.pack.paused', fields: { paused: boolean }]
  | [event: 'console.profile', fields: { seconds: number }]
  | [event: 'console.agent.approval', fields: { approved: boolean }]
  | [event: 'spend.budget_exceeded', fields: { budgetUsd: number; billedUsd: number }]
  | [event: 'permissions', fields: { missing: readonly string[] } | { supported: false }]
  | [event: 'permissions.failed' | 'deployment.record.failed']
  | [event: 'update.restart']
  | [event: 'pr_listener.unavailable' | 'pr_listener.resumed']
  | [event: 'pr_listener.paused', fields: { problem: string }]
  | [event: 'update.start' | 'update.done' | 'update.failed', fields: { from: string; to: string }]

export type LogEntry = { at: string; event: string } & Record<string, unknown>
export const logTaps = new Set<(entry: LogEntry) => void>()

export function log(...[event, fields]: LogEvent) {
  // Construct each record explicitly. Never serialize the input object wholesale.
  const at = new Date().toISOString()
  const record: LogEntry = event === 'listening' ? { at, event, port: fields.port, publicPort: fields.publicPort }
    : (event === 'push.configuration_failed' || event === 'push.delivery_failed') && fields?.status !== undefined ? { at, event, status: fields.status }
    : event === 'public_port.unavailable' ? { at, event, port: fields.port }
    : event === 'command.failed' || event === 'auth.failed' ? { at, event, status: fields.status }
    : event === 'runtime.child.exit' ? { at, event, code: fields.code }
    : event === 'runtime.start' || event === 'handoff.retire' || event === 'handoff.released' ? { at, event, pid: Number(fields.pid) }
    : event === 'shutdown.watchdog_unavailable' ? { at, event, code: fields.code }
    : event === 'pr_listener.paused' ? { at, event, problem: fields.problem }
    : event === 'console.pack.paused' ? { at, event, paused: fields.paused === true }
    : event === 'console.profile' ? { at, event, seconds: Number(fields.seconds) }
    : event === 'console.agent.approval' ? { at, event, approved: fields.approved === true }
    : event === 'permissions' ? ('missing' in fields ? { at, event, missing: fields.missing.filter((id) => /^[a-zA-Z]+$/.test(id)) } : { at, event, supported: false })
    : event === 'update.start' || event === 'update.done' || event === 'update.failed' ? { at, event, from: /^[0-9a-f]{7}$/.test(fields.from) ? fields.from : '?', to: /^[0-9a-f]{7}$/.test(fields.to) ? fields.to : '?' }
    : event === 'spend.budget_exceeded' ? { at, event, budgetUsd: Number(fields.budgetUsd), billedUsd: Number(fields.billedUsd) }
    : { at, event }
  process.stdout.write(JSON.stringify(record) + '\n')
  for (const tap of logTaps) tap(record)
}

export const routeLabel = (path: RegExp) =>
  path.source.replace(/^\^|\$$/g, '').replace(/\\\//g, '/').replace(/\((?:[^()]|\([^()]*\))*\)\??/g, ':id').replace(/\\/g, '')

const baseHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
}

function writeJson(res: Res, status: number, body: string | Buffer | undefined, headers: Record<string, string> = {}) {
  if (res.destroyed) return
  if (res.headersSent) return res.end()
  res.writeHead(status, { ...baseHeaders, 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(body)
}

export function json(res: Res, status: number, body: unknown) {
  return writeJson(res, status, JSON.stringify(body))
}

const gzipAsync = promisify(gzip)
const gzipMinimum = 64 * 1024

function acceptsGzip(header = '') {
  const encodings = new Map(header.split(',').map(entry => {
    const [encoding, ...parameters] = entry.split(';').map(part => part.trim().toLowerCase())
    const weight = parameters.find(parameter => parameter.startsWith('q='))?.slice(2)
    return [encoding, weight === undefined ? 1 : Number(weight)] as const
  }))
  const quality = encodings.get('gzip') ?? encodings.get('*') ?? 0
  return quality > 0 && quality <= 1
}

// Large Pack snapshots move over mobile connections. Keep small and conditional
// responses on the immediate path and compress off the request's JS thread.
type Encoded = { raw: string | undefined; gzip?: Promise<Buffer | undefined> }
const encodings = new WeakMap<object, Map<string, Encoded>>()

export async function compressedJson(req: Req, res: Res, status: number, body: unknown, cache?: { owner: object; variant: string }) {
  let variants = cache && encodings.get(cache.owner)
  let encoded = cache && variants?.get(cache.variant)
  if (!encoded) {
    encoded = { raw: JSON.stringify(typeof body === 'function' ? body() : body) }
    if (cache) {
      if (!variants) encodings.set(cache.owner, (variants = new Map()))
      if (variants.size >= 16) variants.delete(variants.keys().next().value!)
      variants.set(cache.variant, encoded)
    }
  }
  const headers = { vary: 'Accept-Encoding' }
  const raw = encoded.raw
  if (raw !== undefined && acceptsGzip(req.headers['accept-encoding'])) {
    const bytes = Buffer.byteLength(raw)
    if (bytes >= gzipMinimum) {
      encoded.gzip ??= gzipAsync(raw, { level: 1 }).catch(() => undefined)
      const packed = await encoded.gzip
      if (packed && packed.length < bytes)
        return writeJson(res, status, packed, { ...headers, 'content-encoding': 'gzip' })
    }
  }
  return writeJson(res, status, raw, headers)
}

export async function readJson(req: Req, limit = 1_000_000): Promise<Record<string, any>> {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON')
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, 'Request too large')
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error()
    return body
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

export function sse(res: Res) {
  res.writeHead(200, { ...baseHeaders, 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no' })
  res.flushHeaders()
  return (event: Record<string, unknown>, id?: string) =>
    res.write(`${id ? `id: ${id}\n` : ''}data: ${JSON.stringify(event)}\n\n`)
}

export function router(routes: Route[], o: { telemetry?: Telemetry; name?: string } = {}) {
  const labelled = routes.map(([method, path, handle]) => [method, path, handle, routeLabel(path)] as const)
  return async (req: Req, res: Res) => {
    const url = new URL(req.url ?? '/', 'http://wolfpackd')
    const started = performance.now()
    let route = 'unmatched'
    const t = o.telemetry
    if (t)
      res.once('close', () => {
        const labels = { server: o.name ?? 'api', method: req.method ?? '', route, status: String(res.statusCode) }
        if (String(res.getHeader('content-type') ?? '').startsWith('text/event-stream')) t.count('http.server.streams', labels)
        else t.record('http.server.duration', performance.now() - started, labels, res.statusCode >= 500)
      })
    let allowed = false
    for (const [method, path, handle, label] of labelled) {
      const match = path.exec(url.pathname)
      if (!match) continue
      if (method !== req.method) {
        allowed = true
        continue
      }
      route = label
      try {
        return await handle(req, res, match.slice(1), url)
      } catch (e) {
        if (e instanceof HttpError) return json(res, e.status, { error: e.message })
        log('error')
        return json(res, 500, { error: 'Server error' })
      }
    }
    json(res, allowed ? 405 : 404, { error: allowed ? 'Method not allowed' : 'Not found' })
  }
}
