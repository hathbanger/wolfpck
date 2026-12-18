import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Req, Res, Route } from './http.ts'

export type InsightKind = 'pages' | 'watch' | 'interview'
export type Insights = { frame(kind: InsightKind): string; frameSrc(): string; routes: Route[] }

const policy = "default-src 'none'; script-src https://static.cloudflareinsights.com; connect-src https://cloudflareinsights.com; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

export function insights(dir: string): Insights {
  const beacon = () => {
    try {
      const value = JSON.parse(readFileSync(join(dir, 'web-analytics.json'), 'utf8'))?.beacon
      return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value) ? value : undefined
    } catch {
      return undefined
    }
  }
  const serve = (_req: Req, res: Res) => {
    const token = beacon()
    if (!token) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      return res.end('Not found\n')
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': policy,
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'x-content-type-options': 'nosniff',
    })
    res.end(`<!doctype html><meta charset="utf-8"><title>wolfpck</title><script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${token}"}'></script>`)
  }
  return {
    frame: kind => beacon() ? `<iframe src="/insights/${kind}" hidden title="" aria-hidden="true" tabindex="-1"></iframe>` : '',
    frameSrc: () => beacon() ? "; frame-src 'self'" : '',
    routes: [['GET', /^\/insights\/(pages|watch|interview)$/, serve]],
  }
}
