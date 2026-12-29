import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { hostPathExecutable } from '../runtime/toolkit/host-executable.ts'
import { HttpError, json, log, readJson, type Route } from './http.ts'

export const listenedEvents = [
  'com.github.pull_request.head.changed.v1',
  'com.github.pull_request.merge_conflict.v1',
  'com.github.pull_request.review.submitted.v1',
  'com.github.pull_request.state.changed.v1',
]
const mostListeners = 20
// GitHub allows 100 subscriptions for the whole account. The rest are for other work.
const accountShare = 80
const minute = 60_000
const longestWait = 60 * minute

export type ListenerProblem = 'gh_missing' | 'gh_too_old' | 'signed_out' | 'not_enabled' | 'limit'
const problems: Record<ListenerProblem, string> = {
  gh_missing: 'gh is not installed',
  gh_too_old: 'gh is older than 2.105.0',
  signed_out: 'gh is not signed in',
  not_enabled: 'GitHub has not enabled event subscriptions for this account',
  limit: 'too many event subscriptions on this GitHub account',
}
export const problemText = (problem: string) => problems[problem as ListenerProblem] ?? problem

const repositories = z
  .array(
    z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .max(200)
      .toLowerCase(),
  )
  .max(20)
const saved = z.object({ repositories, subscriptions: z.record(z.string(), z.string()).default({}) })
const subscriptions = z.array(z.object({ id: z.string(), resourceUrl: z.string(), eventTypes: z.array(z.string()) }))

const env = () => ({
  HOME: userInfo().homedir,
  PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
  NO_COLOR: '1',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
})
const findGh = () => hostPathExecutable(['gh'], [], ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'])

function problemIn(text: string, code: unknown): ListenerProblem | undefined {
  if (code === 'ENOENT') return 'gh_missing'
  if (/unknown command/i.test(text)) return 'gh_too_old'
  if (code === 4 || /gh auth login|HTTP 401/i.test(text)) return 'signed_out'
  if (/not enabled for this account/i.test(text)) return 'not_enabled'
  if (/subscription limit/i.test(text)) return 'limit'
}

// The shell waits on a pipe this process holds. When that closes, even after a crash, it stops gh.
const guarded = '"$@" & child=$!; exec >/dev/null 2>&1; read -r _; kill "$child"; wait "$child"'

type Command = (action: string, args: Record<string, unknown>) => Promise<unknown>
type Listener = {
  child?: ChildProcess
  attached: boolean
  started: number
  failures: number
  retryAt: number
  checked: number
  full: boolean
}

export function prListener(dir: string, command: Command, { gh = findGh, every = 15_000, now = Date.now } = {}) {
  const file = join(dir, 'pr-listener.json')
  let settings: z.infer<typeof saved> = { repositories: [], subscriptions: {} }
  try {
    settings = saved.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log('pr_listener.unavailable')
  }
  const listeners = new Map<string, Listener>()
  let wanted: string[] = []
  let problem: ListenerProblem | undefined
  let pauses = 0
  let pausedUntil = 0
  let closed = false
  let working: Promise<void> | undefined

  const save = () => {
    writeFileSync(file + '.tmp', JSON.stringify(settings), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }

  function pause(found: ListenerProblem) {
    if (found !== problem) log('pr_listener.paused', { problem: found })
    problem = found
    pausedUntil = now() + Math.min(5 * minute * 2 ** pauses++, longestWait)
  }

  // Only this pull request waits. Others keep listening, and places that come free are still given back.
  function full(l: Listener) {
    if (![...listeners.values()].some((other) => other.full)) log('pr_listener.paused', { problem: 'limit' })
    l.full = true
    l.retryAt = now() + Math.min(5 * minute * 2 ** l.failures++, longestWait)
  }

  const run = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      const path = gh()
      if (!path) return reject(Object.assign(Error('gh is missing'), { code: 'ENOENT', stderr: '' }))
      execFile(path, args, { env: env(), cwd: '/', timeout: 20_000, maxBuffer: 1024 ** 2 }, (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stderr })) : resolve(stdout),
      )
    })

  const changed = (url: string, event: string) => void command('pullChanged', { url, event }).catch(() => {})

  function listen(url: string, id: string, l: Listener) {
    const child = spawn('/bin/sh', ['-c', guarded, 'sh', gh()!, 'event', 'listen', '--subscription', id, '--follow'], {
      env: env(),
      cwd: '/',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let said = ''
    Object.assign(l, { child, attached: false, started: now() })
    child.stdin.on('error', () => {})
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      try {
        const event = JSON.parse(line)
        if (
          l.child === child &&
          listenedEvents.includes(event.type) &&
          typeof event.id === 'string' &&
          event.id.length <= 200
        )
          changed(url, event.id)
      } catch {}
    })
    lines.on('close', () => child.stdin.end())
    createInterface({ input: child.stderr }).on('line', (line) => {
      said = (said + '\n' + line).slice(-4000)
      if (l.child !== child || !line.startsWith('Listening for events')) return
      l.attached = true
      // Nothing is replayed, so read once whatever happened before this.
      if (now() - l.checked < 5 * minute) return
      l.checked = now()
      changed(url, 'attached:' + randomUUID())
    })
    child.on('error', () => {})
    child.on('close', (code) => {
      if (l.child !== child) return
      l.child = undefined
      l.attached = false
      const found = problemIn(said, code)
      if (found) return pause(found)
      if (now() - l.started > 5 * minute) l.failures = 0
      l.retryAt = now() + Math.min((minute / 2) * 2 ** l.failures++, longestWait)
    })
  }

  function stop(url: string) {
    const child = listeners.get(url)?.child
    listeners.delete(url)
    child?.stdin?.end()
  }

  async function forget(url: string) {
    const id = settings.subscriptions[url]
    delete settings.subscriptions[url]
    save()
    await run(['event', 'subscription', 'delete', id]).catch(() => {})
  }

  async function update() {
    if (settings.repositories.length)
      wanted = ((await command('pullListenTargets', { repositories: settings.repositories })) as string[]).slice(
        0,
        mostListeners,
      )
    else wanted = []
    if (closed) return
    for (const url of listeners.keys()) if (!wanted.includes(url)) stop(url)
    if (now() < pausedUntil) return
    for (const url of Object.keys(settings.subscriptions)) if (!wanted.includes(url)) await forget(url)
    const due = wanted.filter((url) => {
      const l = listeners.get(url)
      return !l || (!l.child && l.retryAt <= now())
    })
    if (!due.length || closed) return
    try {
      const active = subscriptions.parse(
        JSON.parse(
          await run(['event', 'subscription', 'list', '--limit', '100', '--json', 'id,resourceUrl,eventTypes']),
        ),
      )
      let held = active.length
      for (const url of due) {
        if (closed || !settings.repositories.length) return
        const l = listeners.get(url) ?? {
          attached: false,
          started: 0,
          failures: 0,
          retryAt: 0,
          checked: -Infinity,
          full: false,
        }
        listeners.set(url, l)
        // Another listener on this account may use the same one, so only a subscription made here is deleted here.
        let id = active.find(
          (s) => s.resourceUrl.toLowerCase() === url && [...s.eventTypes].sort().join() === listenedEvents.join(),
        )?.id
        if (!id) {
          if (held >= accountShare) {
            full(l)
            continue
          }
          try {
            id = (
              await run(['event', 'subscription', 'create', '--resource', url, '--event', listenedEvents.join()])
            ).trim()
          } catch (error) {
            const { stderr, code } = error as { stderr: string; code: unknown }
            const found = problemIn(stderr, code)
            if (found === 'limit') {
              full(l)
              continue
            }
            if (found) return pause(found)
            l.retryAt = now() + Math.min((minute / 2) * 2 ** l.failures++, longestWait)
            continue
          }
          held++
          settings.subscriptions[url] = id
          save()
        }
        if (closed) return
        l.full = false
        listen(url, id, l)
      }
      if (problem) log('pr_listener.resumed')
      problem = undefined
      pauses = 0
    } catch (error) {
      const { stderr = '', code } = error as { stderr?: string; code?: unknown }
      const found = problemIn(stderr, code)
      if (found) pause(found)
      else pausedUntil = now() + minute
    }
  }

  const tick = () =>
    (working ??= update()
      .catch(() => {})
      .finally(() => (working = undefined)))
  const timer = setInterval(tick, every)
  timer.unref()

  const trouble = () => problem ?? ([...listeners.values()].some((l) => l.full) ? 'limit' : undefined)
  const health = () =>
    settings.repositories.length
      ? {
          listening: [...listeners.values()].filter((l) => l.attached).length,
          wanted: wanted.length,
          ...(trouble() && { problem: trouble() }),
        }
      : undefined
  const summary = () => ({ repositories: settings.repositories, ...health() })

  async function choose(next: string[]) {
    settings.repositories = [...new Set(next)]
    save()
    problem = undefined
    pauses = 0
    pausedUntil = 0
    await working
    await tick()
  }

  const routes: Route[] = [
    ['GET', /^\/v1\/pr-listener$/, (_req, res) => json(res, 200, summary())],
    [
      'PUT',
      /^\/v1\/pr-listener$/,
      async (req, res) => {
        const input = z.object({ repositories }).safeParse(await readJson(req, 8_000))
        if (!input.success) throw new HttpError(400, 'Name each repository as owner/name, at most 20.')
        await choose(input.data.repositories)
        json(res, 200, summary())
      },
    ],
  ]

  return {
    routes,
    health,
    tick,
    choose,
    close() {
      closed = true
      clearInterval(timer)
      for (const url of listeners.keys()) stop(url)
    },
  }
}

type Call = (method: string, path: string, body?: unknown) => Promise<any>

export async function runPrListenerCommand(call: Call, [action, ...names]: string[], flags: { json?: boolean }) {
  const path = '/v1/pr-listener'
  let result
  if (action === undefined) result = await call('GET', path)
  else if (action === 'on' && names.length) result = await call('PUT', path, { repositories: names })
  else if (action === 'off' && !names.length) result = await call('PUT', path, { repositories: [] })
  else throw Error('Usage: wolfpackctl pr-listener [on <owner/repo>... | off]')
  console.log(
    flags.json
      ? JSON.stringify(result)
      : result.repositories.length
        ? `On for ${result.repositories.join(', ')}. ${listenerLine(result)}`
        : 'Off. Pull request checks run on their schedule.',
  )
}

export const listenerLine = (h: { listening: number; wanted: number; problem?: string }) =>
  `Listening to ${h.listening} of ${h.wanted} pull requests${h.problem ? `. Paused: ${problemText(h.problem)}` : ''}`
