import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { plainGit } from '../process-hygiene.ts'
import { innerRepositories, type InnerRepositories } from '../sandbox/git-settings.ts'
import { appleDeveloperGit } from './host-executable.ts'

// `git status` looks inside every repository the index names and does what that one's settings say. Commands may make
// repositories in the project, so an index entry that leads to one would let its settings run outside the sandbox.
// After each command Wolfpack takes out the entries that lead to such a repository and did not before. The settings of
// those that did are locked, like the project's own.

type Checkout = { path: string; gitDir: string; index: string }
type Before = Checkout & { leading: Set<string>; entries: Set<string> }
type Run = { before: Promise<Before[]> }

const active = new Set<Run>()
/** What each index named when it last changed. */
const known = new Map<string, { stamp: string; entries: Set<string> }>()
/** Entries that should be out but could not be taken out yet. */
const waiting = new Map<string, Set<string>>()

function git(cwd: string, args: string[], input = '') {
  return new Promise<string>((done, fail) => {
    const child = execFile(
      appleDeveloperGit() ?? '/usr/bin/git',
      [...plainGit, ...args],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        timeout: 20_000,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: process.env.HOME,
          LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_OPTIONAL_LOCKS: '0',
        },
      },
      (error, stdout) => (error ? fail(error) : done(stdout)),
    )
    child.stdin!.on('error', () => {}).end(input)
  })
}

const read = (path: string) => {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

/** The Git folder that a `.git` leads to, found the way Git finds it. */
function leadsTo(path: string) {
  const at = path + '/.git'
  try {
    const found = statSync(at)
    if (found.isDirectory()) return realpathSync.native(at)
    const pointer = readFileSync(at, 'utf8')
    if (!pointer.startsWith('gitdir: ')) return
    const place = pointer.slice(8).replace(/[\r\n]+$/, '')
    // Not joined: a `..` after a link means the folder above what the link leads to.
    const target = realpathSync.native(place.startsWith('/') ? place : path + '/' + place)
    return statSync(target).isDirectory() ? target : undefined
  } catch {}
}

function checkout(path: string): Checkout | undefined {
  const gitDir = leadsTo(path)
  return gitDir && existsSync(join(gitDir, 'HEAD')) ? { path, gitDir, index: join(gitDir, 'index') } : undefined
}

// A command can set a file's times, but not this one. Git may keep most of an index in a second file.
async function stampOf({ gitDir, index }: Checkout) {
  const shared = await readdir(gitDir).then(
    (names) => names.filter((name) => name.startsWith('sharedindex.')),
    () => [],
  )
  const stamps = [index, ...shared.map((name) => join(gitDir, name))].map((file) =>
    stat(file, { bigint: true }).then(
      (s) => [s.ctimeNs, s.ino, s.size].join(),
      () => 'none',
    ),
  )
  return (await Promise.all(stamps)).join()
}

const repositories = (listed: string) =>
  new Set(
    listed.split('\0').flatMap((line) => (line.startsWith('160000 ') ? [line.slice(line.indexOf('\t') + 1)] : [])),
  )

async function entriesOf(at: Checkout) {
  const stamp = await stampOf(at)
  const hit = known.get(at.index)
  if (hit?.stamp === stamp) return hit.entries
  const entries = !existsSync(at.index)
    ? new Set<string>()
    : repositories(await git(at.path, ['ls-files', '--stage', '-z']))
  // An index that changed while it was read is read again next time.
  if ((await stampOf(at)) === stamp) known.set(at.index, { stamp, entries })
  return entries
}

/** Entries that lead to a repository whose settings a command could have written. */
function leadingOf(at: Checkout, entries: Set<string>, found: InnerRepositories) {
  const locked = new Set([...found.submodules, ...found.worktrees])
  return [...entries].flatMap((path) => {
    const gitDir = leadsTo(at.path + '/' + path)
    return gitDir && !locked.has(gitDir) ? [{ path, gitDir }] : []
  })
}

async function look(root: string, found: InnerRepositories) {
  const before: Before[] = []
  const seen = new Set<string>()
  let paths = [root, ...found.around, ...found.checkouts]
  while (paths.length) {
    const places = paths
      .flatMap((path) => checkout(path) ?? [])
      .filter((at) => !seen.has(at.index) && seen.add(at.index))
    paths = []
    // An index that cannot be read counts as empty: what it names once it can be read again is new.
    const listed = places.map(async (at) => ({ ...at, entries: await entriesOf(at).catch(() => new Set<string>()) }))
    for (const at of await Promise.all(listed)) {
      const late = waiting.get(at.index)
      const leading = leadingOf(at, at.entries, found).filter(({ path }) => !late?.has(path))
      before.push({ ...at, leading: new Set(leading.map(({ path }) => path)) })
      for (const { path, gitDir } of leading) {
        const place = realpathSync.native(at.path + '/' + path)
        const common = readCommon(gitDir)
        found.indexed.push({ path: place, gitDirs: [...new Set([gitDir, common])] })
        // Its own index, worktrees and submodules lead further.
        const more = innerRepositories(root, [common])
        for (const key of ['checkouts', 'submodules', 'worktrees'] as const)
          found[key] = [...new Set([...found[key], ...more[key]])]
        paths.push(place, ...more.checkouts)
      }
    }
  }
  return before
}

function readCommon(gitDir: string) {
  try {
    return realpathSync.native(resolve(gitDir, read(join(gitDir, 'commondir')) || '.'))
  } catch {
    return gitDir
  }
}

const inCommit = async (at: Checkout, path: string) =>
  repositories(await git(at.path, ['--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', path]).catch(() => '')).has(
    path,
  )

async function takeOut(at: Checkout, paths: string[]) {
  // Another command may hold the index for a moment.
  for (let left = 10; ; left--) {
    try {
      await git(at.path, ['update-index', '--force-remove', '-z', '--stdin'], paths.join('\0') + '\0')
      return true
    } catch (error) {
      if (!left || !/index\.lock/.test(String((error as Error).message))) return false
      await new Promise((next) => setTimeout(next, 100))
    }
  }
}

const names = (paths: string[]) =>
  paths
    .slice(0, 3)
    .map((path) => JSON.stringify(path.slice(0, 80)))
    .join(', ') + (paths.length > 3 ? ` and ${paths.length - 3} more` : '')

/** Call before a sandboxed command that may write `root`. `finish` returns what to tell the agent, or nothing. */
export async function watchInnerRepositories(root: string, gitDirs: string[] = []) {
  const found = innerRepositories(root, gitDirs)
  const run: Run = { before: look(root, found) }
  active.add(run)
  try {
    await run.before
  } catch (error) {
    active.delete(run)
    throw error
  }

  async function sweep(before: Before) {
    const entries = await entriesOf(before)
    const fresh = (now: InnerRepositories) =>
      leadingOf(before, entries, now).flatMap(({ path }) => (before.leading.has(path) ? [] : [path]))
    // The owner may have added a submodule meanwhile. Commands cannot.
    const taken = fresh(found).length
      ? fresh(innerRepositories(root, [...gitDirs, ...found.indexed.flatMap((at) => at.gitDirs)]))
      : []
    if (!taken.length) return ''
    const others = (await Promise.all([...active].map((other) => other.before.catch(() => []))))
      .flat()
      .filter((other) => other.index === before.index)
    // A command that is still running and started without the entry may be the one that added it. It checks when it ends.
    const out = taken.filter((path) => !others.some((other) => !other.leading.has(path)))
    if (!out.length) return ''
    const place = before.path.startsWith(root + sep) ? before.path.slice(root.length + 1) : before.path
    const where = before.path === root ? '' : ` of ${JSON.stringify(place)}`
    const late = waiting.get(before.index) ?? new Set<string>()
    waiting.set(before.index, late)
    // It would be new again if one of the others brought it back.
    for (const path of out) {
      late.add(path)
      for (const other of others) other.leading.delete(path)
    }
    if (!(await takeOut(before, out)))
      return ` ${names(out)} in the Git index${where} ${out.length > 1 ? 'are repositories of their own' : 'is a repository of its own'}: take it out with git rm --cached, then ignore the folder or keep that repository outside the project.`
    for (const path of out) late.delete(path)
    const tell = async (paths: string[], back: boolean) => {
      if (!paths.length) return ''
      const [it, they, hold] =
        paths.length > 1 ? ['them', 'they', 'hold other repositories'] : ['it', 'it', 'holds another repository']
      const said = ` Wolfpack took ${names(paths)} out of the Git index${where} because ${they} ${back ? 'now ' : ''}${hold}; the files are still there.`
      if (back)
        return `${said} The entry was there before: to get it back, move that repository out of the project, then run git restore --staged -- ${names(paths.slice(0, 1))}.`
      const committed = (await Promise.all(paths.map((path) => inCommit(before, path)))).some(Boolean)
      return (
        `${said} Ignore the folder, or keep that repository outside the project.` +
        (committed ? ` The latest commit still contains ${it}: commit again to record the removal.` : '')
      )
    }
    const had = (path: string) => before.entries.has(path)
    return (
      (await tell(
        out.filter((path) => !had(path)),
        false,
      )) + (await tell(out.filter(had), true))
    )
  }

  return {
    found,
    async finish() {
      active.delete(run)
      const notes = await Promise.all((await run.before).map((before) => sweep(before).catch(() => '')))
      return notes.some(Boolean) ? '.' + notes.join('') : ''
    },
  }
}
