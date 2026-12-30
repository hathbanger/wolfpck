import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { constants, setPriority } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { yieldToServer } from '../agent-priority.ts'
import { checkoutRemotes } from '../team-evidence.ts'
import { environment } from './github-repository.ts'

// Each Pack keeps a copy of a repository's history for its disposable checkouts. It holds only what the homebase has
// fetched from GitHub for the branches pull requests go into. The homebase is only read, so nothing that happens there
// reaches a running job. Only this file writes to a copy, and a copy a job uses is never deleted or repacked.
//
// Never fetch with a filter into a checkout that reads a copy. Git then copies the local history that the new objects
// point to into the checkout, which took 33 CPU seconds and 170 MB for each merge on a large repository.

const buildLimit = 15 * 60_000
const updateLimit = 60_000
const hour = 60 * 60_000
const idleLimit = 7 * 24 * hour
const packLimit = 50
/** A network failure looks the same as a copy that does not work, but not on this many jobs in a row. */
const failureLimit = 3
/** A copy that outgrows this is replaced by a new one. */
const sizeLimit = (built: number) => 2 * built + 500_000_000

/** Written last. A copy without it was never finished, or is no longer used. */
const record = 'complete.json'
type Contents = { built: number; packs: Record<string, number> }
type Copy = { path: string; uses: number; retired: boolean; failures: number }
type Repository = { copy?: Copy; failed: number; last: Promise<unknown> }
type Folder = { opened: Promise<void>; cleaned: number; repositories: Map<string, Repository> }

export type SharedHistory = {
  objects: string
  commits: string[]
  shallow?: string
  /** The job is over. */
  release: () => void
  /** The job's checkout is there. */
  worked: () => void
  /** The job could not make its checkout with it, and could without it. `damaged`: Git named an object it could not read. */
  failed: (damaged: boolean, why: string) => void
}

const folders = new Map<string, Folder>()
const background = new Set<Promise<void>>()
let building = false

const later = (work: Promise<void>) => {
  const done = work.finally(() => background.delete(done))
  background.add(done)
}
/** Resolves once nothing is being copied or cleaned up. */
export async function historiesSettled() {
  while (background.size) await Promise.all(background)
}
const note = (repository: string, what: string, error?: unknown) =>
  console.error(
    `Pull request history of ${repository}: ${what}`,
    error instanceof Error ? error.message : (error ?? ''),
  )

const exec = promisify(execFile)
function run(cwd: string, timeout: number, args: string[], lowest = false) {
  const running = exec(
    '/usr/bin/git',
    [
      ...['core.hooksPath=/dev/null', 'maintenance.auto=false', 'init.templateDir='].flatMap((value) => ['-c', value]),
      // Every update is one pack, so the record can name everything a copy holds.
      ...['fetch.unpackLimit=1', ...(lowest ? ['pack.threads=1'] : [])].flatMap((value) => ['-c', value]),
      ...args,
    ],
    { cwd, timeout, maxBuffer: 4 * 1024 * 1024, env: { ...environment(), GIT_ALLOW_PROTOCOL: 'file' } },
  )
  yieldToServer(running.child)
  if (lowest && running.child.pid)
    try {
      setPriority(running.child.pid, constants.priority.PRIORITY_LOW)
    } catch {
      /* It already ended. */
    }
  return running.then(({ stdout }) => stdout.trim())
}

const packsOf = async (path: string) => {
  const folder = join(path, 'objects', 'pack')
  const names = (await fs.readdir(folder)).filter((name) => /\.(?:pack|idx)$/.test(name))
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, (await fs.stat(join(folder, name))).size] as const)),
  )
}
const total = (packs: Record<string, number>) => Object.values(packs).reduce((sum, size) => sum + size, 0)
const read = async (path: string): Promise<Contents | undefined> =>
  JSON.parse(await fs.readFile(join(path, record), 'utf8').catch(() => 'null')) ?? undefined
async function write(path: string, built?: number) {
  const packs = await packsOf(path)
  const draft = join(path, record + '.new')
  await fs.writeFile(draft, JSON.stringify({ built: built ?? total(packs), packs } satisfies Contents), { mode: 0o600 })
  await fs.rename(draft, join(path, record))
  return packs
}

const named = /^history-([0-9a-f]{16})-[0-9a-f]{8}\.git$/

/** Nothing from an earlier process is still running, so what it left unfinished or locked can go. */
async function open(root: string, folder: Folder) {
  for (const name of await fs.readdir(root)) {
    const key = named.exec(name)?.[1]
    if (!key) continue
    const path = join(root, name)
    if (!existsSync(join(path, record)) || folder.repositories.get(key)?.copy) {
      await fs.rm(path, { recursive: true, force: true })
      continue
    }
    for (const file of await fs.readdir(path, { recursive: true }))
      if (file.endsWith('.lock')) await fs.rm(join(path, file), { force: true })
    folder.repositories.set(key, {
      copy: { path, uses: 0, retired: false, failures: 0 },
      failed: 0,
      last: Promise.resolve(),
    })
  }
}

/** Deletes a copy that was replaced once no job uses it, and one no job has asked for in a week. */
async function clean(folder: Folder) {
  for (const repository of folder.repositories.values()) {
    const { copy } = repository
    if (!copy || copy.uses) continue
    const used = (await fs.stat(join(copy.path, record)).catch(() => undefined))?.mtimeMs ?? 0
    if (!copy.uses && Date.now() - used > idleLimit) retire(repository, copy)
  }
}
function retire(repository: Repository, copy: Copy) {
  if (repository.copy === copy) repository.copy = undefined
  copy.retired = true
  // Without its record it is not used again after a restart either.
  later(
    fs
      .rm(join(copy.path, record), { force: true })
      .then(() => drop(copy))
      .catch(() => {}),
  )
}
const drop = async (copy: Copy) => {
  if (copy.retired && !copy.uses) await fs.rm(copy.path, { recursive: true, force: true })
}

/**
 * The history a checkout may read, brought up to date with the homebase. The first job on a repository starts a copy
 * and does not wait for it. Until there is one, checkouts fetch a short history from GitHub. Never throws, except when
 * the job is stopped.
 */
export async function sharedHistory(
  root: string,
  repository: string,
  homebase: string,
  branch: string,
  signal: AbortSignal,
  limit = sizeLimit,
): Promise<SharedHistory | undefined> {
  try {
    return await find(root, repository.toLowerCase(), homebase, branch, signal, limit)
  } catch (error) {
    signal.throwIfAborted()
    note(repository, 'not used for this job.', error)
  }
}

async function find(
  root: string,
  name: string,
  homebase: string,
  branch: string,
  signal: AbortSignal,
  limit: typeof sizeLimit,
) {
  let folder = folders.get(root)
  if (!folder) {
    folder = { opened: Promise.resolve(), cleaned: Date.now(), repositories: new Map() }
    folders.set(root, folder)
    folder.opened = open(root, folder)
    later(folder.opened.then(() => clean(folder!)).catch((error) => note(root, 'cleanup failed.', error)))
  }
  await folder.opened
  if (Date.now() - folder.cleaned > hour) {
    folder.cleaned = Date.now()
    later(clean(folder).catch((error) => note(root, 'cleanup failed.', error)))
  }
  const key = createHash('sha256').update(name).digest('hex').slice(0, 16)
  const repository = folder.repositories.get(key) ?? { failed: 0, last: Promise.resolve() }
  folder.repositories.set(key, repository)

  const remote = (await checkoutRemotes(homebase, signal)).find(({ github }) => github?.toLowerCase() === name)?.name
  const tracked = `refs/remotes/${remote}/${branch}`
  const tip = remote
    ? await run(homebase, updateLimit, ['rev-parse', '--verify', '--quiet', tracked + '^{commit}']).catch(() => '')
    : ''
  const copy = repository.copy
  if (!copy) {
    // One at a time for all Packs, because it keeps a processor busy for a minute or two.
    if (tip && !building && Date.now() - repository.failed > hour) {
      building = true
      const path = join(root, `history-${key}-${randomUUID().slice(0, 8)}.git`)
      later(
        build(path, homebase, `+${tracked}:refs/known/${branch}`)
          .then(() => void (repository.copy = { path, uses: 0, retired: false, failures: 0 }))
          .catch(async (error) => {
            repository.failed = Date.now()
            note(name, 'could not be copied. Jobs fetch from GitHub instead.', error)
            await fs.rm(path, { recursive: true, force: true }).catch(() => {})
          })
          .finally(() => (building = false)),
      )
    }
    return
  }

  copy.uses++
  let released = false
  const release = () => {
    if (released) return
    released = true
    copy.uses--
    if (copy.retired) later(drop(copy).catch(() => {}))
  }
  try {
    // One job at a time looks at it and brings it up to date.
    const ready = repository.last.then(() => refresh(name, repository, copy, homebase, branch, tracked, tip, limit))
    repository.last = ready.catch(() => {})
    const found = await ready.catch((error) => {
      note(name, 'cannot be read. Jobs fetch from GitHub until there is a new copy.', error)
      retire(repository, copy)
    })
    signal.throwIfAborted()
    if (!found) return void release()
    const worked = () => void (copy.failures = 0)
    const failed = (damaged: boolean, why: string) => {
      copy.failures++
      if (!damaged && copy.failures < failureLimit)
        return note(name, `a job went on without the copy, which is kept (${copy.failures} in a row). ${why}`)
      note(name, 'did not work for a job, which went on without it. A new copy will be made in an hour. ' + why)
      repository.failed = Date.now()
      retire(repository, copy)
    }
    return { objects: join(copy.path, 'objects'), ...found, release, worked, failed }
  } catch (error) {
    release()
    throw error
  }
}

/** With --upload-pack, the homebase's side of the copy also stays on one thread. */
async function build(path: string, homebase: string, refspec: string) {
  await fs.mkdir(path, { mode: 0o700 })
  await run(path, updateLimit, ['init', '--quiet', '--bare'])
  const from = ['--upload-pack', 'git -c pack.threads=1 upload-pack']
  await run(path, buildLimit, [...fetching, ...from, homebase, refspec], true)
  await write(path)
}
const fetching = ['fetch', '--quiet', '--no-tags', '--update-shallow', '--no-write-fetch-head']

async function refresh(
  name: string,
  repository: Repository,
  copy: Copy,
  homebase: string,
  branch: string,
  tracked: string,
  tip: string,
  limit: typeof sizeLimit,
) {
  if (copy.retired) return
  const { path } = copy
  const contents = await read(path).catch(() => undefined)
  const here = await packsOf(path).catch((): Record<string, number> => ({}))
  if (!contents || Object.entries(contents.packs).some(([file, size]) => here[file] !== size)) {
    note(name, 'is damaged. Jobs fetch from GitHub until there is a new copy.')
    return void retire(repository, copy)
  }
  const known = () => run(path, updateLimit, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/known'])
  if (tip && !(await known()).split('\n').includes(`${tip} refs/known/${branch}`))
    try {
      await run(path, updateLimit, [...fetching, homebase, `+${tracked}:refs/known/${branch}`])
      // Other jobs may be reading the packs that would be replaced.
      if (Object.keys(here).length > 2 * packLimit && copy.uses === 1)
        await run(path, updateLimit, ['repack', '-d', '--quiet', '--geometric=2'])
      if (total(await write(path, contents.built)) > limit(contents.built)) retire(repository, copy)
    } catch (error) {
      note(name, 'could not be brought up to date. Jobs use it as it is.', error)
    }
  else await fs.utimes(join(path, record), new Date(), new Date())

  const newest = ['for-each-ref', '--count=8', '--sort=-committerdate', '--format=%(objectname)', 'refs/known']
  const commits = [...new Set((await run(path, updateLimit, newest)).split('\n').filter(Boolean))]
  if (!commits.length) return
  const shallow = await fs.readFile(join(path, 'shallow'), 'utf8').catch(() => undefined)
  return { commits, shallow }
}

/** Gives a new, empty checkout that history to read. Its next fetch tells GitHub it has these commits. */
export async function readSharedHistory(
  git: (...args: string[]) => Promise<string>,
  work: string,
  { objects, commits, shallow }: SharedHistory,
) {
  await fs.writeFile(join(work, '.git', 'objects', 'info', 'alternates'), objects + '\n')
  if (shallow) await fs.writeFile(join(work, '.git', 'shallow'), shallow)
  for (const [index, commit] of commits.entries()) await git('update-ref', 'refs/wolfpack/known/' + index, commit)
}
