import { runSpec } from './coding/playwright-test.ts'
import { restrictPreview } from './coding/preview-policy.cjs'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { storedWorkspace } from '../pack-config.ts'
import { config } from './coding/settings.ts'
import { KitError, type Row, type Principal } from './contracts.ts'
import type { Pack } from '../store.ts'
import { hostExecutable, hostPathExecutable } from './host-executable.ts'
export function previewOrigin(raw: string) {
  if (!raw) return ''
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new KitError(
      'failed',
      'Enter a loopback preview origin, including its port.',
    )
  }
  if (
    u.protocol !== 'http:' ||
    u.hostname !== '127.0.0.1' ||
    !u.port ||
    u.origin !== raw.replace(/\/$/, '')
  )
    throw new KitError(
      'failed',
      'Use http://127.0.0.1 with the dedicated preview port.',
    )
  return u.origin
}
let playwright: typeof import('playwright-core') | undefined
const chromium = () => (playwright ??= createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core')).chromium
export function browserBinary(custom = '', workspaces: string[] = []) {
  if (custom) return existsSync(custom) ? custom : undefined
  return hostExecutable([chromium().executablePath()], workspaces) ??
    hostPathExecutable(
      ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'],
      workspaces,
      process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : [],
    )
}
/** What to install when neither the browser this Playwright asks for nor Google Chrome is on the host. */
export function browserMissing(custom = '') {
  if (custom) return `The browser set in Edit Pack is not at ${custom}. Correct the path, or clear it to use the one on this computer.`
  const [build = 'Chromium'] = /chromium-\d+/.exec(chromium().executablePath()) ?? []
  const { version } = createRequire(import.meta.url)('playwright-core/package.json') as { version: string }
  return (
    `The browser is missing: neither Playwright’s ${build} nor Google Chrome is on this computer. Install it with ` +
    `PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright-core@${version} install chromium, or set another executable in Edit Pack.`
  )
}
export const browserInstalled = () => !!browserBinary()
const launches = new Map<string, Promise<Browser>>()
type Session = {
  context: BrowserContext
  page: Page
  busy: boolean
  allowWrites: boolean
  replacing: boolean
  owner?: string
  idle?: NodeJS.Timeout
  used: number
}
const sessions = new Map<string, Session>()
const controllers = new Map<
  string,
  { run: string; abort: AbortController; done: Promise<void> }
>()

export function closeBrowsers(pack: string, member?: string) {
  for (const [key, lease] of controllers)
    if (key.startsWith(pack + '/' + (member ? member + '/' : '')))
      lease.abort.abort()
  for (const [key, s] of sessions)
    if (key.startsWith(pack + '/' + (member ? member + '/' : ''))) {
      clearTimeout(s.idle)
      sessions.delete(key)
      void s.context.close().catch(() => {})
    }
}
export async function closeAllBrowsers() {
  for (const lease of controllers.values()) lease.abort.abort()
  await Promise.allSettled([...controllers.values()].map((l) => l.done))
  for (const s of sessions.values()) clearTimeout(s.idle)
  await Promise.allSettled(
    [...launches.values()].map(async (browser) => (await browser).close()),
  )
  launches.clear()
  sessions.clear()
}
export async function launchChromium(custom = '') {
  const executablePath = browserBinary(custom)
  if (!executablePath)
    throw new KitError('setup_required', browserMissing(custom))
  let launch = launches.get(executablePath)
  if (!launch) {
    launch = chromium()
      .launch({
        executablePath,
        headless: true,
        chromiumSandbox: true,
        env: {
          HOME: process.env.HOME,
          PATH: '/usr/bin:/bin',
          TMPDIR: process.env.TMPDIR,
        },
        args: [
          '--disable-background-networking',
          '--disable-quic',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      })
      .then((b) => {
        b.on('disconnected', () => {
          if (launches.get(executablePath) === launch)
            launches.delete(executablePath)
        })
        return b
      })
      .catch(() => {
        launches.delete(executablePath)
        throw new KitError(
          'setup_required',
          'Chromium could not start. Check the local browser installation.',
        )
      })
    launches.set(executablePath, launch)
  }
  return launch
}
async function create(origin: string, interact: boolean, custom = '') {
  const context = await (await launchChromium(custom)).newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
    viewport: { width: 1040, height: 700 },
  })
  await restrictPreview(context, origin, () => interact && session.allowWrites)
  const session = {
    allowWrites: false,
    context,
    page: await context.newPage(),
    replacing: false,
    busy: false,
    used: Date.now(),
  }
  context.on('page', (popup) => {
    if (
      session.replacing &&
      session.page.isClosed() &&
      context.pages().length === 1
    ) {
      session.replacing = false
      session.page = popup
    } else if (popup !== session.page) void popup.close().catch(() => {})
  })
  return session
}
export async function checkBrowser(
  origin: string,
  executable: string,
  signal: AbortSignal,
) {
  if (!previewOrigin(origin))
    throw new KitError(
      'setup_required',
      'Set the dedicated local preview origin in Toolkit settings.',
    )
  signal.throwIfAborted()
  const session = await create(origin, false, executable)
  const stop = () => {
    void session.context.close().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    await session.page.setContent('<button>Wolfpack preview check</button>')
    if (
      (await session.page
        .getByRole('button', { name: 'Wolfpack preview check' })
        .count()) !== 1
    )
      throw new KitError(
        'failed',
        'The Chromium page did not pass the preview check.',
      )
    signal.throwIfAborted()
    return session.context.browser()!.version()
  } finally {
    signal.removeEventListener('abort', stop)
    await session.context.close().catch(() => {})
  }
}
export async function verify(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  artifact: (kind: string, bytes: Buffer) => string,
  source?: Row,
  onDestinations?: (paths: string[]) => void,
) {
  const task =
    c.actor === 'agent'
      ? p.rows(
          'select task from segments where id=? and thread=?',
          c.run,
          c.session,
        )[0]?.task
      : c.root
  const owner = [p.id, c.member, c.session, task ?? c.root].join('/')
  const run = c.actor === 'agent' ? c.run : 'owner'
  const previous = controllers.get(owner)
  if (previous) {
    if (previous.run === run)
      throw new KitError(
        'limited',
        'Another verification is using this session.',
      )
    previous.abort.abort()
    await previous.done
    if (controllers.has(owner))
      throw new KitError(
        'limited',
        'Another controller took this browser lease.',
      )
  }
  signal.throwIfAborted()
  const abort = new AbortController(),
    done = Promise.withResolvers<void>()
  controllers.set(owner, { run, abort, done: done.promise })
  try {
    return await verifyOwned(
      p,
      c,
      a,
      AbortSignal.any([signal, abort.signal]),
      artifact,
      owner,
      source,
      onDestinations,
    )
  } finally {
    controllers.delete(owner)
    done.resolve()
  }
}
async function verifyOwned(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  artifact: (kind: string, bytes: Buffer) => string,
  owner: string,
  source?: Row,
  onDestinations?: (paths: string[]) => void,
) {
  const started = Date.now()
  const provenance = {
    tool: 'browser.verify',
    pack: p.id,
    member: c.member,
    run: c.run,
    task:
      c.actor === 'agent'
        ? p.one(
            'select task from segments where id=? and thread=?',
            c.run,
            c.session,
          ).task
        : null,
  }
  const settings = p.one('select origin,interactions from kit_settings')
  const origin = previewOrigin(settings.origin)
  if (!origin)
    throw new KitError(
      'setup_required',
      'Set the dedicated preview origin in Toolkit settings.',
    )
  const workspaces = [storedWorkspace(p).homebase, source?.location].filter(
    (path): path is string => typeof path === 'string',
  )
  const { executable: custom } = config(p, 'browser.verify')
  const exe = browserBinary(custom, workspaces)
  if (!exe)
    throw new KitError('setup_required', browserMissing(custom))
  if (a.spec) {
    if (a.path || a.steps || a.close || a.screenshot !== undefined)
      throw new KitError(
        'failed',
        'Supply the maintained spec path on its own.',
      )
    const executable = exe
    const verification = await runSpec(
      p,
      c,
      a.spec,
      origin,
      !!settings.interactions,
      executable,
      signal,
      onDestinations,
    )
    const data = {
      ...provenance,
      durationMs: Date.now() - started,
      status: null,
      outline: verification.passed
        ? 'Maintained test passed'
        : 'Maintained test failed',
      trace: [] as { event: string; at: number; status?: number }[],
      version: verification.version,
      executable,
      verification,
      revision: verification.revision,
      source: verification.source,
      worktree: source?.location ?? null,
    }
    return {
      data,
      artifacts: [
        artifact('application/json', Buffer.from(JSON.stringify(data))),
      ],
    }
  }
  if (!a.path)
    throw new KitError('failed', 'Supply a preview path or a maintained spec.')
  if (a.steps?.length && !settings.interactions)
    throw new KitError(
      'denied',
      'Enable preview interaction for this Pack first.',
    )
  const url = new URL(a.path, origin)
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new KitError(
      'denied',
      'Use a path on the approved preview without credentials or query parameters.',
    )
  const key =
    owner +
    '/' +
    JSON.stringify([
      c.actor === 'agent' ? c.run : 'owner',
      storedWorkspace(p).homebase,
      origin,
      settings.interactions,
      exe,
    ])
  for (const [k, old] of sessions)
    if (k !== key && old.owner === owner) {
      clearTimeout(old.idle)
      sessions.delete(k)
      await old.context.close().catch(() => {})
    }
  for (const [k, s] of sessions)
    if (!s.busy && s.used < Date.now() - 300000) {
      sessions.delete(k)
      void s.context.close().catch(() => {})
    }
  const existing = sessions.get(key)
  if (existing?.busy)
    throw new KitError('limited', 'Another verification is using this session.')
  const session: Session =
    existing ?? (await create(origin, !!settings.interactions, exe))
  if (!existing && sessions.has(key)) {
    await session.context.close()
    throw new KitError('limited', 'Another verification is using this session.')
  }
  session.owner = owner
  clearTimeout(session.idle)
  session.busy = true
  sessions.set(key, session)
  const { page } = session,
    trace: { event: string; at: number; status?: number }[] = []
  const record = (event: string, status?: number) => {
    if (trace.length < 120) trace.push({ event, status, at: Date.now() })
  }
  const error = () => record('Page error'),
    consoleError = (msg: { type: () => string }) => {
      if (msg.type() === 'error') record('Console error')
    },
    failure = () => record('Request failed'),
    response = (res: { status: () => number }) => {
      if (res.status() >= 400) record('HTTP error', res.status())
    }
  const stop = () => {
    if (sessions.get(key) === session) sessions.delete(key)
    clearTimeout(session.idle)
    void session.context.close().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  page.on('pageerror', error)
  page.on('console', consoleError)
  page.on('requestfailed', failure)
  page.on('response', response)
  let acting = false
  let phase: 'navigation' | 'click' | 'fill' | 'capture' = 'navigation'
  try {
    signal.throwIfAborted()
    const res = await page.goto(url.href, {
      waitUntil: 'domcontentloaded',
      timeout: 8000,
    })
    record('Navigation', res?.status())
    for (const step of a.steps ?? []) {
      signal.throwIfAborted()
      phase = step.action
      if (step.action === 'click') {
        const button = page.getByRole('button', {
          name: step.label,
          exact: true,
        })
        await button.waitFor({ state: 'visible', timeout: 3000 })
        session.allowWrites = acting = true
        await button.click({ timeout: 3000 })
      } else {
        const field = page.getByRole('textbox', {
          name: step.label,
          exact: true,
        })
        if (
          !(await field.evaluate(
            (el) =>
              el instanceof HTMLTextAreaElement ||
              (el instanceof HTMLInputElement &&
                ['text', 'search'].includes(el.type)),
            undefined,
            { timeout: 3000 },
          ))
        )
          throw new KitError('denied', 'Select a plain text field.')
        session.allowWrites = acting = true
        await field.fill(step.value ?? '', { timeout: 3000 })
      }
      record(step.action)
    }
    // Store a redacted accessibility report, and mask sensitive viewport elements.
    // This excludes raw DOM, form values, cookies, request bodies and native traces.
    phase = 'capture'
    const snapshot = await page.locator('body').ariaSnapshot({ timeout: 3000 })
    const { scrub } = await import('./contracts.ts')
    const outline = scrub(snapshot)
      .replace(/(textbox|searchbox)([^\n]*?):[^\n]*/g, '$1$2: [hidden]')
      .replace(/\/url:[^\n]*/g, '/url: [hidden]')
      .slice(0, 6000)
    signal.throwIfAborted()
    const data = {
      ...provenance,
      durationMs: Date.now() - started,
      worktree: source?.location ?? null,
      source: source?.id as string | undefined,
      revision: source?.revision ?? null,
      version: '1.65.1 · ' + session.context.browser()?.version(),
      executable: exe,
      status: res?.status() ?? null,
      outline,
      trace,
    }
    const ids = [
      artifact('application/json', Buffer.from(JSON.stringify(data))),
    ]
    if (a.screenshot !== false) {
      // Capture the actual viewport. Mask fields, embedded media, and credential-shaped text.
      const mask = page.locator(
        'input,textarea,[contenteditable],img,svg,canvas,video,iframe,[data-private],[data-sensitive]',
      )
      const sensitive = page.getByText(
        /PRIVATE KEY|Bearer\s+\S+|(?:ctx7sk-|sk-|github_pat_|ghp_|AKIA|xox[baprs]-)[\w-]{10,}|(?:password|secret|api[_-]?key|access[_-]?token|credential|authorization)\s*[:=]/i,
      )
      const png = await page.screenshot({
        mask: [mask, sensitive],
        animations: 'disabled',
        style: '* {background-image:none!important}',
        timeout: 3000,
      })
      signal.throwIfAborted()
      ids.push(artifact('image/png', png))
    }
    return { data, artifacts: ids }
  } catch (err) {
    signal.throwIfAborted()
    if (acting)
      throw new KitError(
        'unknown',
        'The browser action may have taken effect. Inspect the preview before repeating it.',
      )
    if (err instanceof KitError) throw err
    // Chromium may commit its own error page after goto rejects. Retire just
    // this tab so a retry uses a clean page in the same cookie context.
    if (phase === 'navigation') {
      await page.close().catch(() => {})
      session.replacing = true
      try {
        await session.context.newPage()
      } catch {
        stop()
      } finally {
        session.replacing = false
      }
    }
    const message =
      phase === 'navigation'
        ? `The preview at ${origin} did not load. Check that the server is responding and retry.`
        : phase === 'capture'
          ? 'The preview loaded, but evidence capture failed. Retry the check.'
          : `The preview loaded, but the ${phase === 'click' ? 'button could not be clicked' : 'text field could not be filled'}. Check its accessible label and retry.`
    throw new KitError('failed', message)
  } finally {
    signal.removeEventListener('abort', stop)
    page.off('pageerror', error)
    page.off('console', consoleError)
    page.off('requestfailed', failure)
    page.off('response', response)
    session.allowWrites = false
    session.busy = false
    session.used = Date.now()
    if (a.close || signal.aborted) {
      stop()
      await session.context.close().catch(() => {})
    } else session.idle = setTimeout(stop, 300000).unref()
  }
}
