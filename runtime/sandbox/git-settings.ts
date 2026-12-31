import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { appleDeveloperGit } from '../toolkit/host-executable.ts'

// The owner's Git runs outside the sandbox and does what a repository's settings say: hooks, programs to start, other
// folders to use. Commands may write everything Git needs for commits, branches, merges and rebases, but nothing Git
// takes settings from. Seatbelt sees one name per change and never what a moved folder holds. So the folders that lead
// to settings cannot be created, moved, replaced or linked either.

const text = (path: string) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}
const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return
  }
}
const folders = (path: string) => {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(path, entry.name))
  } catch {
    return []
  }
}

// The sandbox compares names as the disk does, so other letter case and lookalike letters need no rule of their own.
const matches = (pattern: string) => '(regex ' + JSON.stringify(pattern) + ')'
const refuse = (where: string[]) => (where.length ? ['(deny file-write* ' + where.join(' ') + ')'] : [])
// A new folder, a moved one and a link that stands in for one.
const refuseFolder = (where: string[]) =>
  where.length
    ? [
        '(deny file-write* (require-all (require-any (vnode-type DIRECTORY) (vnode-type SYMLINK)) (require-any ' +
          where.join(' ') +
          ')))',
      ]
    : []

const quoted = (path: string) => path.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
const inside = (dir: string) => '^' + quoted(dir) + '/'
const any = (where: string[]) => '(require-any ' + where.join(' ') + ')'
const except = (left: string[], where: string[]) =>
  '(require-all ' + any(where) + (left.length ? ' (require-not ' + any(left) + ')' : '') + ')'

/** Patterns for many paths below one folder. A rule per path makes a command start slowly, and a pattern may have 1022 characters. */
function together(dir: string, paths: string[], end = '') {
  const groups: string[][] = []
  let size = Infinity
  for (const name of new Set(paths.map((path) => quoted(relative(dir, path))))) {
    if ((size += Buffer.byteLength(name) + 1) > 900) {
      groups.push([])
      size = Buffer.byteLength(inside(dir) + name)
    }
    groups.at(-1)!.push(name)
  }
  return groups.map((names) => matches(inside(dir) + '(' + names.join('|') + ')' + end))
}

/** `submodules` are the Git folders below this one's `modules` that were there before the command. */
function gitFolder(dir: string, submodules: string[]) {
  const at = inside(dir)
  // Each worktree and submodule has a Git folder of its own inside this one.
  const own = at + '(worktrees/[^/]+/)?(modules/.+/)?'
  // Branch names may be anything, so they are left out.
  const refs = '(worktrees/[^/]+/)?(refs|logs)/'
  const branches = [matches(at + refs), ...together(dir, submodules, '/' + refs)]
  // A Git folder stored anywhere else below `modules` would pass for a submodule's. Submodules inside a submodule are
  // below its `modules` too, so each depth has rules of its own.
  const depths = Map.groupBy(submodules, (path) => submodules.filter((other) => path.startsWith(other + sep)).length)
  const data = [...depths.values()].map((paths) =>
    except(together(dir, paths, '/modules(/|$)'), together(dir, paths, '/')),
  )
  return [
    ...refuse([
      except(branches, [
        matches(own + '(config|config[.]worktree|commondir|gitdir|info/attributes|objects/info/(http-)?alternates)$'),
        // Git still reads remotes from the last two, its first way to store them.
        matches(own + '(hooks|remotes|branches)(/|$)'),
      ]),
    ]),
    ...refuseFolder([
      except(branches, [matches(own + '(worktrees|modules|info|objects|objects/info)$')]),
      matches(at + 'worktrees/[^/]+$'),
      except(data, [matches(at + '(worktrees/[^/]+/)?modules/.+$')]),
    ]),
    '(deny file-write* (require-all (vnode-type SYMLINK) ' + matches(at) + '))',
  ]
}

// Every folder between the project and this path, because moving one of them moves the path.
function above(root: string, path: string) {
  const found: string[] = []
  for (let dir = dirname(path); dir.startsWith(root + sep); dir = dirname(dir)) found.push(dir)
  return found
}

/** An inner repository that the index names, with the Git folders its `.git` leads to. */
export type Indexed = { path: string; gitDirs: string[] }
export type InnerRepositories = {
  /** Checkouts inside the project whose `.git` file points at one of the project's Git folders. */
  checkouts: string[]
  submodules: string[]
  worktrees: string[]
  /** Checkouts of the same repository that the project is inside. */
  around: string[]
  indexed: Indexed[]
}

export function innerRepositories(root: string, gitDirs: string[]): InnerRepositories {
  const dirs = [...new Set([join(root, '.git'), ...gitDirs])].filter((path) =>
    statSync(path, { throwIfNoEntry: false })?.isDirectory(),
  )
  const checkouts = new Set<string>()
  const around = new Set<string>()
  const submodules: string[] = []
  const worktrees: string[] = []
  const add = (path: string | undefined) => {
    if (path?.startsWith(root + sep)) checkouts.add(path)
    else if (path && root.startsWith(path + sep)) around.add(path)
  }
  const walk = (dir: string) => {
    for (const child of folders(dir)) {
      if (!existsSync(join(child, 'HEAD'))) {
        walk(child)
        continue
      }
      submodules.push(child)
      const tree = /^\s*worktree\s*=\s*"?(.+?)"?\s*$/im.exec(text(join(child, 'config')))?.[1]
      if (tree) add(real(resolve(child, tree)))
      walk(join(child, 'modules'))
    }
  }
  for (const dir of dirs) {
    if (basename(dir) === '.git') add(real(dirname(dir)))
    walk(join(dir, 'modules'))
    for (const tree of folders(join(dir, 'worktrees'))) {
      worktrees.push(tree)
      const pointer = text(join(tree, 'gitdir')).trim()
      if (pointer) add(real(dirname(resolve(tree, pointer))))
      walk(join(tree, 'modules'))
    }
  }
  return { checkouts: [...checkouts], submodules, worktrees, around: [...around], indexed: [] }
}

/** Files in the project that the repository's settings include. A missing one counts: a command could add it. */
function includedFiles(root: string, cwd: string, dirs: string[]) {
  const settings = [
    ...dirs.flatMap((dir) => [join(dir, 'config'), join(dir, 'config.worktree')]),
    join(process.env.HOME ?? '', '.gitconfig'),
  ]
  if (!settings.some((file) => /include/i.test(text(file)))) return []
  let listed = ''
  try {
    listed = execFileSync(
      appleDeveloperGit() ?? '/usr/bin/git',
      ['config', '--show-origin', '-z', '--type=path', '--get-regexp', String.raw`^include(if\..*)?\.path$`],
      {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      },
    )
  } catch {}
  const parts = listed.split('\0')
  const found = new Set<string>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const file = resolve(
      cwd,
      dirname(resolve(cwd, parts[i].replace(/^file:/, ''))),
      parts[i + 1].slice(parts[i + 1].indexOf('\n') + 1),
    )
    // The folder may be reached through a link, and the file may be one.
    const place = real(dirname(file))
    for (const path of [file, place && join(place, relative(dirname(file), file)), real(file)])
      if (path?.startsWith(root + sep)) found.add(path)
  }
  return [...found]
}

/** Rules for a command that may write `root`. Put them after the rules that allow writing. */
export function gitSettings(root: string, gitDirs: string[], inner = innerRepositories(root, gitDirs)) {
  const isFolder = (path: string) => !!statSync(path, { throwIfNoEntry: false })?.isDirectory()
  const indexed = inner.indexed.filter(({ path }) => path.startsWith(root + sep))
  const stored = [...new Set(indexed.flatMap((at) => at.gitDirs))].filter((path) => path.startsWith(root + sep))
  const own = [...new Set([join(root, '.git'), ...gitDirs, ...stored])].filter((path) => existsSync(path))
  const dirs = own.filter(isFolder)
  const included = [
    ...includedFiles(root, root, [join(root, '.git'), ...gitDirs].filter(isFolder)),
    ...indexed.flatMap((at) => includedFiles(root, at.path, at.gitDirs)),
  ]
  const checkouts = [...new Set([...inner.checkouts, ...indexed.map((at) => at.path)])]
  const fixed = [
    ...checkouts.flatMap((path) => [path, ...above(root, path)]),
    ...[...included, ...stored].flatMap((path) => above(root, path)),
  ]
  const files = [...own, ...checkouts.map((path) => join(path, '.git')), ...included]
  const within = (path: string) => path.startsWith(root + sep)
  return [
    ...refuse([
      ...together(root, files.filter(within), '$'),
      ...files.filter((path) => !within(path)).map((path) => matches('^' + quoted(path) + '$')),
    ]),
    ...refuseFolder(together(root, fixed, '$')),
    ...dirs.flatMap((dir) =>
      gitFolder(
        dir,
        inner.submodules.filter((path) => path.startsWith(dir + sep)),
      ),
    ),
  ]
}
