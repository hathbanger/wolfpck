import { frameAuthority, framePrefix } from './app-frames.ts'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { HttpError, type Handler, type Route } from './http.ts'

// Electron keeps its file: CSP. Restrict browser frame navigation to the app route.
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; connect-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
const mime = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.png': 'image/png', '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json',
}))

export function rendererRoutes(dist = join(import.meta.dirname, '..', 'dist')): Route[] {
  const file = (name: string, cache: string): Handler => async (req, res, [asset]) => {
    const path = asset ? `${name}/${asset}` : name
    const type = mime.get(extname(path))
    if (!type) throw new HttpError(404, 'Not found')
    const body = await readFile(join(dist, path)).catch(error => {
      if (error.code === 'ENOENT') throw new HttpError(404, 'Renderer file not found')
      throw error
    })
    const host = frameAuthority(req.headers.host)
    const csp = name === 'browser.html' && host
      ? policy.replace("frame-src 'none'", `frame-src ${host}${framePrefix}`) : policy
    res.writeHead(200, {
      'content-type': type, 'content-length': body.length, 'cache-control': cache,
      'content-security-policy': csp, 'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      'cross-origin-resource-policy': 'same-origin',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
  return ['GET', 'HEAD'].flatMap((method): Route[] => [
    [method, /^\/$/, file('browser.html', 'no-cache')],
    [method, /^\/assets\/([\w.-]+-[\w-]{8}\.(?:js|css|woff2?|svg|png|webp))$/, file('assets', 'public, max-age=31536000, immutable')],
    [method, /^\/game-icons\/([a-z0-9-]+\.svg)$/, file('game-icons', 'no-cache')],
    [method, /^\/manifest\.webmanifest$/, file('manifest.webmanifest', 'no-cache')],
    [method, /^\/icons\/([a-z0-9-]+\.png)$/, file('icons', 'public, max-age=86400')],
  ])
}
