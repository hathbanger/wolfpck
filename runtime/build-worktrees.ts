import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { commandPolicy, run } from './sandbox.ts'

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
const safe = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false']

// Outside the sandbox: never run repository hooks or a filesystem monitor.
function hostGit(cwd: string, args: string[]) {
  return execFileSync(gitBinary(), [...safe, ...args], {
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
        argv: [file, ...safe, ...args],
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
  const parent = join(root, '.worktrees')
  const path = join(parent, name)
  const branch = 'build/' + name
  const add = `git worktree add .worktrees/${name}`
  const base = start ?? step('git rev-parse --verify HEAD', () => hostGit(root, ['rev-parse', '--verify', 'HEAD']))
  step(add, () => {
    refuseLink(parent)
    refuseLink(path)
    if (existsSync(path)) {
      if (!isWorktree(root, path)) throw Error(path + ' already exists and is not a git worktree of this homebase.')
      return
    }
    const common = commonDir(root)
    for (const dir of ['worktrees', 'refs/heads/build', 'logs/refs/heads/build']) refuseLink(join(common, dir))
    mkdirSync(parent, { recursive: true })
    try {
      writeFileSync(join(parent, '.gitignore'), '*\n', { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    hostGit(root, ['worktree', 'prune'])
    const known = hostGit(root, ['branch', '--list', branch])
    hostGit(root, ['worktree', 'add', '--no-checkout', ...(known ? [path, branch] : ['-b', branch, path, base])])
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
  })
  return { path, branch: step(add, () => hostGit(path, ['branch', '--show-current'])), base }
}
