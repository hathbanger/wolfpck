import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HttpError, type Route } from './http.ts'

const appId = /^[A-Z0-9]{10}\.[A-Za-z0-9.-]{1,155}$/

// iOS reads this file from the passkey site (the rpId, for example wolfpck.dev) before it lets a native app
// use that site's passkeys. The app IDs come from <root>/server/apple-app.json: {"apps":["TEAMID.bundle.id"]}.
export function appleAppIds(dir: string): string[] {
  try {
    const apps = JSON.parse(readFileSync(join(dir, 'apple-app.json'), 'utf8')).apps
    return Array.isArray(apps) ? apps.filter((a): a is string => typeof a === 'string' && appId.test(a)) : []
  } catch {
    return []
  }
}

export function appleAppRoutes(dir: string): Route[] {
  return [['GET', /^\/\.well-known\/apple-app-site-association$/, (_req, res) => {
    const apps = appleAppIds(dir)
    if (!apps.length) throw new HttpError(404, 'Not found')
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' })
    res.end(JSON.stringify({ webcredentials: { apps } }))
  }]]
}
