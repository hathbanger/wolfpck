import { readFileSync } from 'node:fs'
import type { BrowserContext } from 'playwright-core'
import { launchChromium } from '../toolkit/browser.ts'
import { measure } from './layout-probe.cjs'

let baseStyles: string | undefined
export async function inspectAppLayout(views: unknown, signal: AbortSignal) {
  if (
    !Array.isArray(views) ||
    views.length !== 2 ||
    views.some((v) => typeof v !== 'string' || v.length > 192000)
  )
    throw Error('Invalid preview')

  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  lifetime.throwIfAborted()
  baseStyles ??= ['frame-base.css', 'issue-queue.css']
    .map((name) => readFileSync(new URL(name, import.meta.url), 'utf8'))
    .join('\n')
  const styles = baseStyles
  let context: BrowserContext | undefined
  let closing: Promise<void> | undefined
  const close = () => (closing ??= context?.close().catch(() => {}))
  const { promise, reject } = Promise.withResolvers<never>()
  const stop = () => {
    reject(lifetime.reason)
    void close()
  }
  const inspect = async () => {
    const browser = await launchChromium()
    lifetime.throwIfAborted()
    context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      viewport: { width: 820, height: 800 },
    })
    try {
      lifetime.throwIfAborted()
      // No preview origin, credentials or network access. The shared probe
      // inserts the markup into a sandboxed srcdoc frame with a restrictive CSP.
      await context.route('**/*', (route) => route.abort())
      await context.routeWebSocket('**/*', (socket) => socket.close())
      const page = await context.newPage()
      context.on('page', (popup) => void popup.close().catch(() => {}))
      const result = await page.evaluate(measure, { views, baseStyles: styles })
      lifetime.throwIfAborted()
      return result
    } finally {
      await close()
    }
  }
  lifetime.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([inspect(), promise])
  } finally {
    lifetime.removeEventListener('abort', stop)
  }
}
