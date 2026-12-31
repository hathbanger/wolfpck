import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { commandPolicy, run } from './sandbox.ts'
import { plainGit } from './process-hygiene.ts'

// Wolfpack creates Build worktrees itself because the command sandbox denies the
// pointer files `git worktree add` writes. Those rules stay as they are.

const commandLineGit = '/Library/Developer/CommandLineTools/usr/bin/git'
export const gitBinary = () => (existsSync(commandLineGit) ? commandLineGit : '/usr/bin/git')
// Paths the command sandbox never lets an agent read or write.
const sealed =
  /(^|\/)([.]env([.][^/]*)?|[.]npmrc|[.]netrc|[.]pypirc|[.]git-credentials|[.]ssh|[.]gnupg|[.]aws|credentials[.]json|[^/]*[.](pem|p12|key))(\/|$)/

const env = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
})

// Outside the sandbox: never run repository hooks or a filesystem monitor.
function hostGit(cwd: string, args: string[]) {
  return execFileSync(gitBinary(), [...plainGit, ...args], {
    cwd,
    env: env(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  }).trim()
}

// Checkout can run configured filters, so it stays inside the command sandbox.
export const sandbox = {
  git(root: string, common: string, cwd: string, args: string[], input = ''): string {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-worktree-')))
    try {
      const file = gitBinary()
      const policy = commandPolicy(file, scratch, { root, excluded: [], gitDirs: [common] })
      return run(policy, {
        argv: [file, ...plainGit, ...args],
        launch: (command, argv) =>
          execFileSync(command, argv, {
            cwd,
            env: { ...env(), HOME: scratch, TMPDIR: scratch },
            input,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            maxBuffer: 32 * 1024 * 1024,
            timeout: 60_000,
          }),
      })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  },
}

export class WorktreeBlocked extends Error {
  command: string
  constructor(command: string, reason: string) {
    super(reason)
    this.command = command
  }
}

function step<T>(command: string, work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof WorktreeBlocked) throw error
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    throw new WorktreeBlocked(command, (stderr || (error as Error).message).slice(0, 300))
  }
}

function refuseLink(path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error(path + ' is a symbolic link, so Wolfpack will not write through it.')
}

const commonDir = (cwd: string) => realpathSync(resolve(cwd, hostGit(cwd, ['rev-parse', '--git-common-dir'])))

// Undefined when this host or homebase has no git checkout to share.
export function buildRepository(homebase: string | null | undefined) {
  if (process.platform !== 'darwin' || !homebase || !existsSync(join(homebase, '.git'))) return
  return realpathSync(homebase)
}

export function memberWorktreeName(member: { id: string; name: string }) {
  const slug = member.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return (slug || 'member') + '-' + member.id.slice(0, 8)
}

function isWorktree(root: string, path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return false
  if (!lstatSync(join(path, '.git'), { throwIfNoEntry: false })?.isFile()) return false
  return realpathSync(hostGit(path, ['rev-parse', '--show-toplevel'])) === path && commonDir(path) === commonDir(root)
}

export function existingWorktree(root: string, name: string) {
  const path = join(root, '.worktrees', name)
  try {
    refuseLink(join(root, '.worktrees'))
    if (!isWorktree(root, path)) return
    return { path, branch: hostGit(path, ['branch', '--show-current']) }
  } catch {
    return
  }
}

export function memberWorktree(root: string, name: string, start?: string) {
  const path = join(root, '.worktrees', name)
  const branch = 'build/' + name
  const add = `git worktree add .worktrees/${name}`
  const base = start ?? step('git rev-parse --verify HEAD', () => hostGit(root, ['rev-parse', '--verify', 'HEAD']))
  step(add, () => {
    if (openWorktree(root, path)) return
    hostGit(root, ['worktree', 'prune'])
    const known = hostGit(root, ['branch', '--list', branch])
    checkOut(root, path, branch, known ? [path, branch] : ['-b', branch, path, base])
  })
  return { path, branch: step(add, () => hostGit(path, ['branch', '--show-current'])), base }
}

/** True when the worktree is already there. Otherwise its place is ready. */
function openWorktree(root: string, path: string) {
  const parent = dirname(path)
  refuseLink(parent)
  refuseLink(path)
  if (existsSync(path)) {
    if (!isWorktree(root, path)) throw Error(path + ' already exists and is not a git worktree of this homebase.')
    return true
  }
  mkdirSync(parent, { recursive: true })
  try {
    writeFileSync(join(parent, '.gitignore'), '*\n', { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return false
}

function checkOut(root: string, path: string, branch: string, args: string[]) {
  const common = commonDir(root)
  const refs = 'refs/heads/' + dirname(branch)
  for (const dir of ['worktrees', refs, 'logs/' + refs]) refuseLink(join(common, dir))
  hostGit(root, ['worktree', 'add', '--no-checkout', ...args])
  try {
    const git = (command: string, args: string[], input?: string) =>
      step(command, () => sandbox.git(root, common, path, args, input))
    git('git read-tree HEAD', ['read-tree', 'HEAD'])
    const hidden = git('git ls-files', ['ls-files', '-z'])
      .split('\0')
      .filter((file) => file && sealed.test(file))
    if (hidden.length)
      git(
        'git update-index --skip-worktree',
        ['update-index', '--skip-worktree', '-z', '--stdin'],
        hidden.join('\0') + '\0',
      )
    git('git checkout-index --all', ['checkout-index', '--all'])
  } catch (error) {
    hostGit(root, ['worktree', 'remove', '--force', path])
    throw error
  }
}

// An agent's own worktree is not the one it gets in a Build, because a Build merges that branch into the homebase.

type Member = { id: string; name: string }

const removing = /-removing(-\d+)?$/

function works(root: string, path: string) {
  try {
    return isWorktree(root, path)
  } catch {
    return false
  }
}

const freeName = (parent: string, name: string) => {
  let free = name
  for (let n = 2; lstatSync(join(parent, free), { throwIfNoEntry: false }); n++) free = `${name}-${n}`
  return free
}

/** Found by ID, so it stays the agent's after a new name. A folder that is no worktree any more is passed over. */
function ownWorktree(root: string, member: Member) {
  const parent = join(root, '.worktrees')
  step('git worktree list', () => refuseLink(parent))
  const id = member.id.slice(0, 8)
  const find = (name: RegExp) =>
    (existsSync(parent) ? readdirSync(parent) : []).filter(
      (entry) => name.test(entry) && works(root, join(parent, entry)),
    )
  // Wolfpack stopped in the middle of a removal.
  for (const name of find(new RegExp(`(^|-)${id}-own(-\\d+)?-removing(-\\d+)?$`)))
    step('git worktree move', () => {
      hostGit(root, ['worktree', 'repair', join(parent, name)])
      putBack(root, join(parent, name))
    })
  const [name] = find(new RegExp(`(^|-)${id}-own(-\\d+)?$`))
  return join(parent, name ?? freeName(parent, memberWorktreeName(member) + '-own'))
}

function putBack(root: string, aside: string) {
  const parent = dirname(aside)
  const path = join(parent, freeName(parent, basename(aside).replace(removing, '')))
  hostGit(root, ['worktree', 'move', aside, path])
  return path
}

const count = (text: string) => text.split('\0').filter(Boolean).length

/** Folders of installed packages in the homebase that fit this worktree, because both have the same lock files. */
function packagesFor(root: string, path: string) {
  const files = hostGit(path, ['ls-files', '-z', '--', '*package.json', '*package-lock.json', '*-lock.yaml', '*.lock'])
    .split('\0')
    .filter(Boolean)
  const same = (file: string) => {
    const [here, there] = [path, root].map((at) => join(at, file))
    return existsSync(there) && existsSync(here) && readFileSync(here).equals(readFileSync(there))
  }
  if (!files.filter((file) => !file.endsWith('package.json')).every(same)) return []
  return files
    .filter((file) => /(^|\/)package\.json$/.test(file))
    .map((file) => join(dirname(file), 'node_modules'))
    .filter((dir) => existsSync(join(root, dir)) && !existsSync(join(path, dir)))
}

export function addOwnWorktree(root: string, member: Member, from?: string) {
  const path = ownWorktree(root, member)
  const add = `git worktree add .worktrees/${basename(path)}`
  return step(add, () => {
    const existed = openWorktree(root, path)
    if (!existed) {
      const start = hostGit(root, ['rev-parse', '--verify', '--end-of-options', (from ?? 'HEAD') + '^{commit}'])
      // An older branch may hold work, so it is never reset.
      const branches = new Set(hostGit(root, ['branch', '--format=%(refname:short)']).split('\n'))
      const name = 'agent/' + memberWorktreeName(member)
      let branch = name
      for (let n = 2; branches.has(branch); n++) branch = `${name}-${n}`
      // Forced only for a folder that is gone while Git still lists it.
      checkOut(root, path, branch, ['--force', '--no-track', '-b', branch, path, start])
    }
    const status = sandbox.git(root, commonDir(root), path, ['status', '--porcelain', '-z'])
    return {
      path,
      existed,
      branch: hostGit(path, ['branch', '--show-current']),
      commit: hostGit(path, ['rev-parse', 'HEAD']),
      changes: count(status),
      packages: packagesFor(root, path),
    }
  })
}

/** Other repositories inside a folder. Installed packages are not searched. */
function repositoriesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '.git') return [dir]
    return entry.isDirectory() && entry.name !== 'node_modules' ? repositoriesIn(join(dir, entry.name)) : []
  })
}

const unfinished = [
  'rebase-merge',
  'rebase-apply',
  'sequencer',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
]

/** Throws when removing the worktree would lose something. */
function look(root: string, path: string) {
  // Status can run configured filters, so it stays inside the command sandbox.
  const git = (...args: string[]) => sandbox.git(root, commonDir(root), path, args)
  const gitDir = resolve(path, hostGit(path, ['rev-parse', '--git-dir']))
  if (unfinished.some((name) => existsSync(join(gitDir, name))))
    throw Error('A merge, rebase or similar is unfinished there. Finish or abort it first.')
  const changes = count(git('status', '--porcelain', '-z'))
  if (changes)
    throw Error(`${changes} uncommitted ${changes === 1 ? 'change is' : 'changes are'} there. Commit or discard first.`)
  // Git reports no changes in files it was told to skip.
  const skipped = git('ls-files', '-v', '-z')
    .split('\0')
    .filter((line) => /^[a-zS] /.test(line) && existsSync(join(path, line.slice(2))))
  if (skipped.length)
    throw Error(
      `Git was told to ignore changes in ${JSON.stringify(skipped[0].slice(2))}. Undo that with git update-index first.`,
    )
  if (!hostGit(root, ['for-each-ref', '--count=1', '--contains', hostGit(path, ['rev-parse', 'HEAD'])]))
    throw Error('Its latest commit is on no branch. Make one with git switch -c first.')
  const [other] = readdirSync(path).flatMap((name) =>
    name !== '.git' && name !== 'node_modules' && lstatSync(join(path, name)).isDirectory()
      ? repositoriesIn(join(path, name))
      : [],
  )
  if (other) throw Error(`${JSON.stringify(other.slice(path.length + 1))} is another repository. Move it out first.`)
}

/** Removes the agent's own worktree when that loses nothing. Its branches stay. */
export function removeOwnWorktree(root: string, member: Member) {
  const path = ownWorktree(root, member)
  return step(`git worktree remove .worktrees/${basename(path)}`, () => {
    if (!existsSync(path)) throw Error('You have no worktree here.')
    const kept = (error: unknown, where = path) => {
      const why = error instanceof WorktreeBlocked ? `${error.command}: ${error.message}` : (error as Error).message
      return Error(`${why.slice(0, 200)} Nothing was removed.${where === path ? '' : ` It is now at ${where}.`}`)
    }
    try {
      look(root, path)
    } catch (error) {
      throw kept(error)
    }
    // Out of the way first, so a write to the old path fails instead of going with the folder.
    const aside = join(dirname(path), freeName(dirname(path), basename(path) + '-removing'))
    hostGit(root, ['worktree', 'move', path, aside])
    let branch: string
    try {
      look(root, aside)
      branch = hostGit(aside, ['branch', '--show-current'])
    } catch (error) {
      throw kept(error, putBack(root, aside))
    }
    // Forced because Git would otherwise repeat its status check here, outside the sandbox.
    hostGit(root, ['worktree', 'remove', '--force', aside])
    return { path, branch }
  })
}
