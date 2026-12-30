import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import type { Pack } from '../store.ts'
import type { BuildOutput } from '../issue-builder-view.ts'
import { packageTestPolicy, run as runSandbox } from '../sandbox.ts'
import { run as runIsolatedProcess } from './coding/local.ts'
import { failure, KitError, scrub, type Principal } from './contracts.ts'
import { stageNpmTestDependencies, type TrustedPackageLock } from './pr-npm-tests.ts'
import { stagePackageScripts } from './pr-package-tests.ts'
import { packageOf } from './pr-test-command.ts'
import { LeftToCi } from './pr-test-output.ts'

const pushLimit = 20_000
const comparing = 60_000
const day = 86_400_000
const source = /\.(?:[cm]?[jt]sx?|json)$/

export type TypeProblem = { file: string; line: number; code: string; message: string }
export type TypeResult = { state: 'none' | 'clean' | 'errors' | 'left'; errors: TypeProblem[]; why?: string }

/** The version about to be pushed. Nothing here changes the repository it came from. */
export type PushedVersion = {
  repository: string
  tree: string
  /** Files this push changes. */
  changed: () => Promise<string[]>
  /** Writes the version, or only the tracked files these patterns match, into an empty folder. */
  checkout: (root: string, only?: string[]) => Promise<void>
  /** Turns that folder's tracked files into the base branch's. */
  toBase: (root: string) => Promise<void>
  trustedLock: TrustedPackageLock
}

const checkNames = ['typecheck', 'type-check', 'check-types', 'check:types', 'types:check']

/** The package's own commands that check its types. */
export function typeScripts(scripts: Record<string, string>) {
  const compiles = (name: string) => /(?:^|[\s&/])(?:tsc|vue-tsc|tsgo)(?:\s|$)/.test(scripts[name] ?? '')
  const check = checkNames.find((name) => scripts[name]) ?? (compiles('check') ? 'check' : undefined)
  const tests = scripts['test:types'] ? 'test:types' : undefined
  if (check || tests) return [check, tests].filter((name) => name !== undefined)
  return compiles('build') ? ['build'] : []
}

async function readProblems(root: string, dir: string, output: string) {
  const found: TypeProblem[] = []
  for (const text of output.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
    const match =
      /^(\S.*?)\((\d+),\d+\): error (TS\d+): (.+)$/.exec(text.trimEnd()) ??
      /^(\S.*?):(\d+):\d+ - error (TS\d+): (.+)$/.exec(text.trimEnd())
    if (!match) continue
    const path = resolve(dir, match[1]!)
    const file = relative(root, path)
    if (file.startsWith('..') || file.split('/').includes('node_modules')) continue
    if (!(await fs.lstat(path).catch(() => null))?.isFile()) continue
    found.push({ file, line: Number(match[2]), code: match[3]!, message: scrub(match[4]!).replace(/\.$/, '') })
  }
  return found
}

type Home = NonNullable<Awaited<ReturnType<typeof packageOf>>>
type Runner = {
  build: (homes: Home[]) => Promise<unknown>
  script: (home: Home, name: string) => Promise<{ code: number; stdout: string; stderr: string }>
}

async function npmRunner(root: string, signal: AbortSignal, trustedLock: TrustedPackageLock): Promise<Runner> {
  await stageNpmTestDependencies(root, signal, trustedLock)
  const node = await fs.realpath(process.execPath)
  const home = await fs.mkdtemp(join(dirname(root), 'types-home-'))
  await fs.mkdir(join(home, 'bin'))
  await fs.symlink(node, join(home, 'bin/node'))
  const readable = [root, home, '/System', '/usr/lib', '/usr/share', '/bin', '/usr/bin']
  return {
    build: async () => {},
    script: ({ dir, scripts }, name) =>
      runSandbox(packageTestPolicy(node, root, readable, [root, home], false), {
        argv: ['/bin/sh', '-c', scripts[name]!],
        launch: (command, args) =>
          runIsolatedProcess(command, args, dir, signal, false, {
            PATH: [join(dir, 'node_modules/.bin'), join(home, 'bin'), '/usr/bin', '/bin'].join(':'),
            HOME: home,
            TMPDIR: home,
            CI: '1',
            ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          }),
      }),
  }
}

/** A package comes after the changed packages it uses, whose errors would otherwise look like its own. */
async function inOrder(homes: Home[]) {
  const uses = new Map<Home, Set<string>>()
  for (const home of homes) {
    const manifest = JSON.parse(await fs.readFile(join(home.dir, 'package.json'), 'utf8'))
    uses.set(home, new Set(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })))
  }
  const ordered: Home[] = []
  const visiting = new Set<Home>()
  const visit = (home: Home) => {
    if (visiting.has(home)) return
    visiting.add(home)
    for (const other of homes) if (other.name && uses.get(home)!.has(other.name)) visit(other)
    ordered.push(home)
  }
  homes.forEach(visit)
  return ordered
}

/** The problems the base branch does not have. Lines move, so they are not compared. */
function added(problems: TypeProblem[], known: TypeProblem[]) {
  const key = (one: TypeProblem) => [one.file, one.code, one.message].join('\0')
  const rest = known.map(key)
  return problems.filter((one) => {
    const at = rest.indexOf(key(one))
    if (at < 0) return true
    rest.splice(at, 1)
    return false
  })
}

const left = (why: string): TypeResult => ({ state: 'left', errors: [], why })

const tooSlow = Error('The type check ran out of time.')

/** Runs work for up to the limit. Work that finds errors gets a minute more to compare them with the base branch. */
async function within(
  limit: number,
  signal: AbortSignal,
  work: (signal: AbortSignal, extend: () => void) => Promise<TypeResult>,
) {
  const time = new AbortController()
  let timer = setTimeout(() => time.abort(tooSlow), limit)
  const extend = () => {
    clearTimeout(timer)
    timer = setTimeout(() => time.abort(tooSlow), comparing)
  }
  try {
    return await work(AbortSignal.any([signal, time.signal]), extend)
  } catch (error) {
    signal.throwIfAborted()
    if (time.signal.aborted) return left('It took too long.')
    if (error instanceof LeftToCi) return left(error.why)
    if (error instanceof KitError) return left(error.message)
    return left('The packages could not be prepared here.')
  } finally {
    clearTimeout(timer)
  }
}

/** Milliseconds: getting the packages ready, which every package in a push shares, and the package's own check. */
export type PackageTime = { prepare: number; own: number }
export type PackageTimes = {
  get: (dir: string, lock: string) => PackageTime | undefined
  set: (dir: string, lock: string, time: PackageTime) => void
}

/** The packages whose last times fit in the limit together. One that ran out of time never does. */
function fitting(homes: Home[], limit: number, known: (home: Home) => PackageTime | undefined) {
  const run: Home[] = []
  const slow: Home[] = []
  let prepare = 0
  let planned = 0
  for (const home of homes) {
    const time = known(home)
    prepare = Math.max(prepare, time?.prepare ?? 0)
    // A stopped check is measured a moment short of the limit.
    if (time && prepare + planned + time.own >= limit * 0.95) slow.push(home)
    else {
      planned += time?.own ?? 0
      run.push(home)
    }
  }
  return { run, slow }
}

type CheckOptions = {
  signal: AbortSignal
  limit: number
  times: PackageTimes
  output?: BuildOutput
  extend: () => void
}

export async function checkTypes(version: PushedVersion, options: CheckOptions): Promise<TypeResult> {
  const temp = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'wolfpack-types-'))
  try {
    return await checkIn(temp, version, options)
  } finally {
    // Removing the packages takes longer than some checks, and the push does not need it done.
    void fs.rm(temp, { recursive: true, force: true }).catch(() => {})
  }
}

async function checkIn(
  temp: string,
  version: PushedVersion,
  { signal, limit, times, output, extend }: CheckOptions,
): Promise<TypeResult> {
  const began = performance.now()
  const changed = (await version.changed()).filter((path) => source.test(path))
  if (!changed.length) return { state: 'none', errors: [] }
  // Enough to know which packages changed, so a slow one is skipped without writing out the repository.
  const outline = join(temp, 'outline')
  await fs.mkdir(outline)
  await version.checkout(outline, [':(glob)**/package.json', 'package-lock.json', 'pnpm-lock.yaml'])
  signal.throwIfAborted()
  const homes = new Map<string, Home>()
  for (const path of changed) {
    const home = await packageOf(outline, path)
    if (home && typeScripts(home.scripts).length) homes.set(home.dir, home)
  }
  if (!homes.size) return { state: 'none', errors: [] }
  if (process.platform !== 'darwin') return left('This host cannot run it.')
  const read = (file: string) => fs.readFile(join(outline, file)).catch(() => undefined)
  const npm = await read('package-lock.json')
  const lockfile = npm ?? (await read('pnpm-lock.yaml'))
  if (!lockfile) return left('The repository has no npm or pnpm lock.')
  const lock = createHash('sha1').update(lockfile).digest('hex')
  const dirOf = (home: Home) => relative(outline, home.dir) || '.'
  const { run, slow } = fitting(await inOrder([...homes.values()]), limit, (home) => times.get(dirOf(home), lock))
  let unfinished = slow.length
    ? `${slow.map((home) => home.name ?? dirOf(home)).join(', ')}: too slow to check at each push.`
    : undefined
  if (!run.length) return left(unfinished!)
  const measured = () => !signal.aborted || signal.reason === tooSlow

  output?.('status', 'Checking types before the push')
  const root = join(temp, 'types')
  await fs.mkdir(root)
  await version.checkout(root)
  signal.throwIfAborted()
  let runner: Runner
  try {
    runner = npm
      ? await npmRunner(root, signal, version.trustedLock)
      : await stagePackageScripts(root, signal, version.trustedLock, output)
  } catch (error) {
    if (signal.reason === tooSlow)
      for (const home of run) times.set(dirOf(home), lock, { prepare: performance.now() - began, own: 0 })
    throw error
  }
  const prepare = performance.now() - began
  for (const planned of run) {
    const home = { ...planned, dir: join(root, relative(outline, planned.dir)) }
    const started = performance.now()
    let timed = false
    const remember = () => {
      if (!timed && measured()) times.set(dirOf(planned), lock, { prepare, own: performance.now() - started })
      timed = true
    }
    try {
      await runner.build([home])
      for (const name of typeScripts(home.scripts)) {
        const ran = await runner.script(home, name)
        if (!ran.code) continue
        const problems = await readProblems(root, home.dir, ran.stdout + '\n' + ran.stderr)
        if (!problems.length) {
          unfinished ??= `${home.name ?? 'The repository'}: ${name} stopped without naming a type error.`
          continue
        }
        remember()
        extend()
        await version.toBase(root)
        const before = await packageOf(root, relative(root, join(home.dir, 'package.json')))
        const known: TypeProblem[] = []
        if (before?.dir === home.dir && before.scripts[name]) {
          await runner.build([before])
          const base = await runner.script(before, name)
          known.push(...(await readProblems(root, home.dir, base.stdout + '\n' + base.stderr)))
          if (base.code && !known.length) return left('The base branch could not be checked to compare.')
        }
        const errors = added(problems, known)
        if (errors.length) return { state: 'errors', errors }
        // The folder now holds the base branch, so nothing after this can be checked in it.
        return left('The base branch has the same type errors, so the rest was not checked.')
      }
    } finally {
      remember()
    }
  }
  return unfinished ? left(unfinished) : { state: 'clean', errors: [] }
}

let last: Promise<unknown> = Promise.resolve()
/** One check at a time on this computer. Waiting for a turn counts towards the limit. */
async function inTurn<T>(signal: AbortSignal, work: () => Promise<T>) {
  const before = last
  const { promise, resolve: done } = Promise.withResolvers<void>()
  last = before.then(() => promise)
  try {
    await new Promise<void>((ready, stop) => {
      signal.addEventListener('abort', () => stop(signal.reason), { once: true })
      void before.then(() => ready())
    })
    signal.throwIfAborted()
    return await work()
  } finally {
    done()
  }
}

const count = (n: number) => `${n} type error${n === 1 ? '' : 's'}`
const listed = (errors: TypeProblem[]) =>
  errors
    .slice(0, 3)
    .map((one) => `${one.file}:${one.line} ${one.code} ${one.message.slice(0, 90)}`)
    .join(' | ') + (errors.length > 3 ? ` | ${errors.length - 3} more` : '')

/** What each package's check took here in the last day, for the lock it was measured with. */
function packageTimes(p: Pack, repository: string): PackageTimes {
  return {
    get: (dir, lock) =>
      p.rows(
        'select prepare,own from push_type_times where repository=? and dir=? and lock=? and at>?',
        repository,
        dir,
        lock,
        Date.now() - day,
      )[0] as PackageTime | undefined,
    set: (dir, lock, { prepare, own }) => {
      p.run('delete from push_type_times where at<=?', Date.now() - day)
      p.run(
        'insert or replace into push_type_times(repository,dir,lock,prepare,own,at) values(?,?,?,?,?,?)',
        repository,
        dir,
        lock,
        Math.round(prepare),
        Math.round(own),
        Date.now(),
      )
    },
  }
}

/** Checks a version once. New type errors stop its first push only; what comes back is a line for the result. */
export async function checkPushTypes(
  p: Pack,
  c: Principal,
  version: PushedVersion,
  signal: AbortSignal,
  output?: BuildOutput,
  { check = checkTypes, limit = pushLimit } = {},
): Promise<string | undefined> {
  const repository = version.repository.toLowerCase()
  const root = c.root ?? ''
  const hold = (errors: TypeProblem[]) =>
    failure(
      'type-errors',
      `Nothing was pushed: ${count(errors.length)}. ${listed(errors)}. Fix them and push again. Pushing this same version again publishes it as it is.`,
    )
  const seen = p.rows('select * from push_type_checks where repository=? and tree=?', repository, version.tree)[0]
  if (seen) {
    if (seen.state === 'clean') return 'Types passed on this exact version'
    if (seen.state === 'left') return `Types not fully checked here. ${seen.why} CI still has to prove them.`
    if (seen.state === 'none') return
    const errors: TypeProblem[] = JSON.parse(seen.errors)
    const told: string[] = JSON.parse(seen.told)
    if (told.includes(root)) return `Publishing with ${count(errors.length)} you were shown: ${listed(errors)}`
    p.run(
      'update push_type_checks set told=?,held=held+1 where repository=? and tree=?',
      JSON.stringify([...told, root]),
      repository,
      version.tree,
    )
    throw hold(errors)
  }
  const started = Date.now()
  const times = packageTimes(p, repository)
  const result = await within(limit, signal, (limited, extend) =>
    inTurn(limited, () => check(version, { signal: limited, limit, times, output, extend })),
  )
  p.run(
    `insert or replace into push_type_checks(repository,tree,told,state,errors,why,held,ms,at) values(?,?,?,?,?,?,?,?,?)`,
    repository,
    version.tree,
    JSON.stringify([root]),
    result.state,
    JSON.stringify(result.errors.slice(0, 50)),
    result.why ?? null,
    result.state === 'errors' ? 1 : 0,
    Date.now() - started,
    started,
  )
  if (result.state === 'errors') throw hold(result.errors)
  if (result.state === 'left') return `Types not fully checked here. ${result.why} CI still has to prove them.`
  if (result.state === 'clean') return 'Types passed'
}

/** The commit that published a checked version, so its CI result can be found later. */
export const recordTypedPush = (p: Pack, repository: string, tree: string, head: string) =>
  p.run(
    'update push_type_checks set head=?,pushed=? where repository=? and tree=? and head is null',
    head,
    Date.now(),
    repository.toLowerCase(),
    tree,
  )
