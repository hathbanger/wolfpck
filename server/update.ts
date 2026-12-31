import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { run } from './console/tools.ts'
import { plainGit } from '../runtime/process-hygiene.ts'

export type UpdateCommit = { sha: string; subject: string }
export type UpdateRun = { from: string; to: string; started: number; step: string }
export type UpdateResult = { ok: boolean; from: string; to: string; at: number; error?: string }
export type UpdateStatus = {
  commit: string | null
  latest: string | null
  behind: number
  contained: boolean
  dirty: boolean
  dependencies: boolean
  commits: UpdateCommit[]
  checked: number | null
  error: string | null
  running: UpdateRun | null
  last: UpdateResult | null
  supervised: boolean
}

type Command = (action: string, args: Record<string, unknown>) => Promise<unknown>
type Options = {
  repo: string
  root: string
  command: Command
  restart: (o: { cold: boolean }) => void | Promise<void>
  supervised: () => boolean
  log?: (event: 'update.start' | 'update.done' | 'update.failed', fields: { from: string; to: string }) => void
  remote?: string
  branch?: string
  build?: [string, string[]]
  install?: [string, string[]]
  drainTimeout?: number
  /** How long running work may finish by itself before the update pauses it. */
  grace?: number
  poll?: number
}

const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' }

// A Changesets release edits three copies of the package's own version.
// Dependency versions, scripts, lock integrity and all other fields remain significant.
function withoutReleaseVersion(manifestText: string, lockText: string) {
  const manifest = JSON.parse(manifestText)
  const lock = JSON.parse(lockText)
  const root = lock?.packages?.['']
  if (typeof manifest?.name !== 'string' || typeof manifest.version !== 'string'
      || lock?.name !== manifest.name || root?.name !== manifest.name
      || lock.version !== manifest.version || root.version !== manifest.version) {
    throw Error('Package release metadata is inconsistent.')
  }
  delete manifest.version
  delete lock.version
  delete root.version
  return { manifest, lock }
}

export function idleCheck(packs: string) {
  const busy: string[] = []
  if (!existsSync(packs)) return busy
  for (const id of readdirSync(packs)) {
    const file = join(packs, id, 'state.sqlite')
    if (!existsSync(file)) continue
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      db.exec('pragma busy_timeout = 5000')
      const name = (db.prepare('select name from pack limit 1').get() as { name?: string } | undefined)?.name ?? id
      const tasks = (db.prepare("select count(*) n from tasks where state in ('running','executing','claimed')").get() as { n: number }).n
      const turns = (db.prepare("select count(*) n from conversation_turns where state='running'").get() as { n: number }).n
      if (tasks || turns) busy.push(`${name} (${tasks + turns} running)`)
    } finally {
      db.close()
    }
  }
  return busy
}

export function serverUpdates(o: Options) {
  const remote = o.remote ?? 'origin'
  const branch = o.branch ?? 'main'
  const upstream = `${remote}/${branch}`
  const file = join(o.root, 'server', 'update.json')
  const deploys = join(o.root, 'console', 'engineer', 'deploys.jsonl')
  const log = o.log ?? (() => {})
  const saved = (() => {
    try { return JSON.parse(readFileSync(file, 'utf8')) as UpdateResult } catch { return null }
  })()
  const state: UpdateStatus = {
    commit: null, latest: null, behind: 0, contained: true, dirty: false, dependencies: false,
    commits: [], checked: null, error: null, running: null, last: saved, supervised: o.supervised(),
  }
  let checking: Promise<UpdateStatus> | undefined
  let cold = false

  const git = async (args: string[], timeout = 60_000, cap = 200_000) => {
    const r = await run('git', [...plainGit, ...args], timeout, cap, o.repo, env)
    if (r.code !== 0) throw Error(`git ${args[0]} failed: ${r.output.trim().slice(-500)}`)
    return r.output.trim()
  }
  const ancestor = async (a: string, b: string) => (await run('git', [...plainGit, 'merge-base', '--is-ancestor', a, b], 30_000, 2_000, o.repo, env)).code === 0

  async function packageDependenciesChanged(from: string, to: string) {
    try {
      const readRelease = async (commit: string) => {
        const [manifest, lock] = await Promise.all([
          git(['show', commit + ':package.json'], 60_000, 8 * 1024 * 1024),
          git(['show', commit + ':package-lock.json'], 60_000, 8 * 1024 * 1024),
        ])
        return withoutReleaseVersion(manifest, lock)
      }
      const [before, after] = await Promise.all([readRelease(from), readRelease(to)])
      return !isDeepStrictEqual(before, after)
    } catch {
      // If either manifest cannot be read or parsed, retain the dependency guard.
      return true
    }
  }

  async function inspect(fetch: boolean) {
    if (fetch) await git(['fetch', '--quiet', remote, branch], 120_000)
    const commit = await git(['rev-parse', 'HEAD'])
    const latest = await git(['rev-parse', upstream])
    const contained = await ancestor(commit, latest)
    const behind = contained ? Number(await git(['rev-list', '--count', `${commit}..${latest}`])) : 0
    const commits = behind
      ? (await git(['log', '--format=%h%x09%s', '-20', `${commit}..${latest}`])).split('\n').filter(Boolean).map((line) => {
          const [sha, ...rest] = line.split('\t')
          return { sha, subject: rest.join('\t') }
        })
      : []
    const changed = behind ? (await git(['diff', '--name-only', `${commit}..${latest}`])).split('\n') : []
    const dirty = !!(await git(['status', '--porcelain', '--untracked-files=no']))
    cold = changed.includes('server/main.ts') || changed.includes('server/supervisor.ts')
    Object.assign(state, {
      commit, latest, contained, behind, commits, dirty,
      dependencies: (changed.includes('package-lock.json') || changed.includes('package.json'))
        && await packageDependenciesChanged(commit, latest),
      checked: Date.now(), error: null, supervised: o.supervised(),
    })
    return status()
  }

  function status(): UpdateStatus {
    return { ...state, commits: [...state.commits], running: state.running && { ...state.running } }
  }

  function check(fetch = true) {
    return (checking ??= inspect(fetch)
      .catch((e: Error) => {
        state.error = e.message
        state.checked = Date.now()
        return status()
      })
      .finally(() => { checking = undefined }))
  }

  function save(result: UpdateResult) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(result), { mode: 0o600 })
  }

  function finish(result: UpdateResult) {
    state.last = result
    state.running = null
    save(result)
    log(result.ok ? 'update.done' : 'update.failed', { from: result.from.slice(0, 7), to: result.to.slice(0, 7) })
  }

  async function drain(step: (s: string) => void) {
    const grace = o.grace ?? 2 * 60_000
    await o.command('deploymentDrain', { mode: 'begin', pauseAfter: grace })
    const started = Date.now()
    const deadline = started + (o.drainTimeout ?? 10 * 60_000)
    while (Date.now() < deadline) {
      if (Date.now() - started >= grace) step('Pausing work until after the update')
      const s = (await o.command('deploymentDrain', { mode: 'status' })) as { ready?: boolean }
      if (s.ready) {
        const busy = ['packs', 'oracles'].flatMap((folder) => idleCheck(join(o.root, folder)))
        if (!busy.length) return
      }
      await delay(o.poll ?? 3_000)
    }
    const busy = idleCheck(join(o.root, 'packs'))
    throw Error(`Work did not finish in time${busy.length ? ': ' + busy.join(', ') : ''}. Nothing was changed; try again when the Pack is quiet.`)
  }

  async function install() {
    const [cmd, args] = o.install ?? ['npm', ['ci', '--include=dev', '--no-audit', '--no-fund']]
    return run(cmd, args, 15 * 60_000, 6_000, o.repo, env)
  }

  async function apply(from: string, to: string, dependencies: boolean) {
    const step = (s: string) => {
      if (state.running) state.running.step = s
    }
    let moved = false
    let recorded = false
    try {
      step('Waiting for running work to finish')
      await drain(step)
      step('Checking out ' + to.slice(0, 7))
      if (await git(['rev-parse', 'HEAD']) !== from) throw Error('The live checkout moved while waiting; check again.')
      if (await git(['status', '--porcelain', '--untracked-files=no'])) throw Error('The live checkout has uncommitted changes.')
      await git(['merge', '--ff-only', to])
      moved = true
      if (dependencies) {
        step('Installing packages')
        const installed = await install()
        if (installed.code !== 0) throw Error('Installing packages failed:\n' + installed.output.slice(-2000))
      }
      step('Building')
      const [cmd, args] = o.build ?? ['npm', ['run', 'build']]
      const built = await run(cmd, args, 15 * 60_000, 6_000, o.repo, env)
      if (built.code !== 0) throw Error('The build failed:\n' + built.output.slice(-2000))
      if (existsSync(join(o.repo, 'private', 'deploy.mjs'))) {
        step('Running private/deploy.mjs')
        const hook = await run(process.execPath, ['private/deploy.mjs'], 15 * 60_000, 6_000, o.repo, { ...env, WOLFPACK_ROOT: o.root })
        if (hook.code !== 0) throw Error('private/deploy.mjs failed:\n' + hook.output.slice(-2000))
      }
      mkdirSync(dirname(deploys), { recursive: true })
      appendFileSync(deploys, JSON.stringify({ from, to, at: Date.now() }) + '\n', { mode: 0o600 })
      recorded = true
      step('Restarting')
      const result = { ok: true, from, to, at: Date.now() }
      save(result)
      await delay(250)
      await o.restart({ cold })
      finish(result)
    } catch (e) {
      let error = (e as Error).message
      if (moved) {
        try {
          await git(['reset', '--hard', from])
          const restored = dependencies ? await install() : undefined
          if (restored && restored.code !== 0) error += '\nReinstalling the previous packages failed:\n' + restored.output.slice(-1000)
          const [cmd, args] = o.build ?? ['npm', ['run', 'build']]
          const rebuilt = await run(cmd, args, 15 * 60_000, 2_000, o.repo, env)
          error += rebuilt.code === 0 ? `\nThe live checkout is back on ${from.slice(0, 7)}.` : `\nThe checkout is back on ${from.slice(0, 7)}, but rebuilding it failed too.`
          if (recorded) appendFileSync(deploys, JSON.stringify({ from: to, to: from, at: Date.now() }) + '\n', { mode: 0o600 })
        } catch (r) {
          error += `\nCould not put the checkout back on ${from.slice(0, 7)}: ${(r as Error).message}`
        }
      }
      await o.command('deploymentDrain', { mode: 'cancel' }).catch(() => {})
      finish({ ok: false, from, to, at: Date.now(), error })
    }
  }

  async function start() {
    if (state.running) throw Error('An update is already running.')
    if (!o.supervised()) throw Error('wolfpackd is not supervised by launchd or the desktop app, so nothing would start it again after the update.')
    const s = await check()
    if (s.error) throw Error(`Could not check ${upstream}: ${s.error}`)
    if (!s.contained) throw Error(`The live server runs ${s.commit!.slice(0, 7)}, which is not on ${upstream}. Merge it into ${branch} first so nothing deployed is lost.`)
    if (s.dirty) throw Error('The live checkout has uncommitted changes.')
    if (!s.behind) throw Error(`The live server already runs the latest ${branch}.`)
    const from = s.commit!, to = s.latest!
    state.running = { from, to, started: Date.now(), step: 'Starting' }
    log('update.start', { from: from.slice(0, 7), to: to.slice(0, 7) })
    const done = apply(from, to, s.dependencies)
    return { status: status(), done }
  }

  return { status, check, start }
}

export type ServerUpdates = ReturnType<typeof serverUpdates>

export function installationHook(repo: string, root: string, log: (line: string) => void = console.error) {
  const hook = join(repo, 'private', 'deploy.mjs')
  if (!existsSync(hook)) return 'none' as const
  const tree = spawnSync('git', ['rev-parse', 'HEAD:private'], { cwd: repo, encoding: 'utf8', env })
  const key = tree.status === 0 ? tree.stdout.trim() : String(statSync(hook).mtimeMs)
  const stamp = join(root, 'server', 'installation-hook.json')
  try { if (JSON.parse(readFileSync(stamp, 'utf8')).key === key) return 'current' as const } catch {}
  const run = spawnSync(process.execPath, [hook], { cwd: repo, encoding: 'utf8', timeout: 10 * 60_000, env: { ...env, WOLFPACK_ROOT: root, WOLFPACK_DEPLOY_STARTUP: '1' } })
  if (run.status !== 0) {
    log('private/deploy.mjs failed at startup: ' + (run.stderr || run.error?.message || '').slice(-2000))
    return 'failed' as const
  }
  mkdirSync(dirname(stamp), { recursive: true })
  writeFileSync(stamp, JSON.stringify({ key, at: Date.now() }) + '\n')
  return 'ran' as const
}
