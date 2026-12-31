import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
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
const literal = (path: string) => '(literal ' + JSON.stringify(path) + ')'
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

function gitFolder(dir: string) {
  const at = '^' + dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') + '/'
  // Each worktree and submodule has a Git folder of its own inside this one.
  const own = at + '(worktrees/[^/]+/)?(modules/.+/)?'
  const except = (left: string, where: string) => '(require-all ' + where + ' (require-not ' + matches(left) + '))'
  // Branch names may be anything, so they are left out. Submodules keep their data in the second list.
  const branches = at + '(worktrees/[^/]+/)?(refs|logs)/'
  const data = '/(objects/[^/]+|refs|logs|rebase-merge|rebase-apply|sequencer|rr-cache|lfs)(/|$)'
  return [
    ...refuse([
      except(
        branches,
        matches(own + '(config|config[.]worktree|commondir|gitdir|info/attributes|objects/info/(http-)?alternates)$'),
      ),
      // Git still reads remotes from the last two, its first way to store them.
      except(branches, matches(own + '(hooks|remotes|branches)(/|$)')),
    ]),
    ...refuseFolder([
      except(branches, matches(own + '(worktrees|modules|info|objects|objects/info)$')),
      matches(at + 'worktrees/[^/]+$'),
      except(data, matches(at + '(worktrees/[^/]+/)?modules/.+$')),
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

/** Checkouts inside the project whose `.git` file points at one of these Git folders. */
function innerCheckouts(root: string, dirs: string[]) {
  const found = new Set<string>()
  const add = (path: string | undefined) => {
    if (path?.startsWith(root + sep)) found.add(path)
  }
  const submodules = (dir: string) => {
    for (const child of folders(dir)) {
      if (!existsSync(join(child, 'HEAD'))) {
        submodules(child)
        continue
      }
      const tree = /^\s*worktree\s*=\s*"?(.+?)"?\s*$/im.exec(text(join(child, 'config')))?.[1]
      if (tree) add(real(resolve(child, tree)))
      submodules(join(child, 'modules'))
    }
  }
  for (const dir of dirs) {
    submodules(join(dir, 'modules'))
    for (const tree of folders(join(dir, 'worktrees'))) {
      const pointer = text(join(tree, 'gitdir')).trim()
      if (pointer) add(real(dirname(resolve(tree, pointer))))
      submodules(join(tree, 'modules'))
    }
  }
  return [...found]
}

/** Files in the project that the repository's settings include. A missing one counts: a command could add it. */
function includedFiles(root: string, dirs: string[]) {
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
        cwd: root,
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
      root,
      dirname(resolve(root, parts[i].replace(/^file:/, ''))),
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
export function gitSettings(root: string, gitDirs: string[]) {
  const main = join(root, '.git')
  const own = [main, ...gitDirs].filter((path) => existsSync(path))
  const dirs = own.filter((path) => statSync(path).isDirectory())
  const checkouts = innerCheckouts(root, dirs)
  const included = includedFiles(root, dirs)
  const fixed = [
    ...checkouts.flatMap((path) => [path, ...above(root, path)]),
    ...included.flatMap((path) => above(root, path)),
  ]
  return [
    ...refuse([...own, ...checkouts.map((path) => join(path, '.git')), ...included].map(literal)),
    ...refuseFolder([...new Set(fixed)].map(literal)),
    ...dirs.flatMap(gitFolder),
  ]
}
