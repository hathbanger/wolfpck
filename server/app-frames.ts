import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HttpError, type Handler, type Route } from './http.ts'

export const framePrefix = '/v1/apps/'
const maxBytes = 768_000
const lifetime = 24 * 60 * 60 * 1000
const path = /^\/v1\/apps\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/(frame\.js|bundle\.js)?$/

// A CSP host-source without a scheme inherits the response scheme. Never
// accept a forwarded host, Origin, or characters that could introduce a source.
export function frameAuthority(host: string | undefined) {
  if (!host || !/^(?:[a-z\d][a-z\d.-]*|\[[a-f\d:]+\])(?::\d{1,5})?$/i.test(host)) return null
  try { new URL(`http://${host}`); return host.toLowerCase() } catch { return null }
}

type Frame = { device: string; pack: unknown; thread: unknown; app: string; token: string; bundle: string; expires: number }
const headers = {
  'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff', 'x-dns-prefetch-control': 'off',
}

export function appFrames({
  now = Date.now, loadBootstrap = () => readFile(join(import.meta.dirname, '..', 'dist', 'agent-frame.js')),
} = {}) {
  const entries = new Map<string, Frame>()
  const prune = (remove?: (entry: Frame) => boolean) => {
    const time = now()
    for (const [id, entry] of entries) if (time >= entry.expires || remove?.(entry)) entries.delete(id)
  }
  const serve: Handler = async (req, res, [id, resource]) => {
    prune()
    const entry = entries.get(id)
    const authority = frameAuthority(req.headers.host)
    // Classic scripts execute in an opaque origin. The HTML navigation must
    // be from the same-origin browser shell, not an unrelated embedder.
    const site = req.headers['sec-fetch-site']
    const dest = req.headers['sec-fetch-dest']
    if (!entry || !authority || (!resource && ((site && site !== 'same-origin') || (dest && dest !== 'iframe')))) {
      throw new HttpError(404, 'App frame not found')
    }
    if (resource) {
      const body = resource === 'frame.js' ? await loadBootstrap() : entry.bundle
      if (entries.get(id) !== entry || now() >= entry.expires) throw new HttpError(404, 'App frame not found')
      res.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8' })
      return res.end(body)
    }
    const root = `${framePrefix}${id}/`
    const policy = `default-src 'none'; script-src ${authority}${root}frame.js ${authority}${root}bundle.js; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts`
    res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy })
    return res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script src="frame.js"></script><script src="bundle.js"></script></body></html>')
  }
  return {
    routes: [['GET', path, serve]] satisfies Route[],
    publish(device: string, pack: unknown, thread: unknown, result: unknown) {
      const { bundle, ...view } = result as { bundle: string; app: string; token: string }
      if (typeof bundle !== 'string' || Buffer.byteLength(bundle) > maxBytes) throw new HttpError(400, 'App bundle exceeds the supported size.')
      prune()
      if (entries.size >= 100) throw new HttpError(409, 'Close an unused app view.')
      const id = randomUUID()
      entries.set(id, { device, pack, thread, app: view.app, token: view.token, bundle, expires: now() + lifetime })
      return { ...view, src: `${framePrefix}${id}/` }
    },
    owns(device: string, args: Record<string, unknown>) {
      prune()
      return [...entries.values()].some(frame =>
        frame.device === device && frame.pack === args.pack && frame.thread === args.thread && frame.token === args.token)
    },
    changed(action: string, args: Record<string, unknown>) {
      if (action === 'appsClose') prune(f => f.pack === args.pack && f.token === args.token)
      if (action === 'appsManage' && ['activate', 'rollback', 'disable', 'enable', 'unpin'].some(a => a === args.action)) {
        prune(f => f.pack === args.pack && f.app === args.app && (args.action !== 'unpin' || f.thread === args.thread))
      }
    },
    revoke(device: string) { prune(f => f.device === device) },
  }
}
