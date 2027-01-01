import { stageCompiler } from './side-compiler.ts'
import { yieldToServer } from '../agent-priority.ts'
import { browserCache, commandPolicy, run, type LinuxPolicy } from '../sandbox.ts'
import { watchBuildOutput, type BuildOutput } from '../issue-builder-view.ts'
import { spawn } from 'node:child_process'
import { constants, existsSync, promises as fs, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { catalog, KitError } from './contracts.ts'
import { cleanCommandOutput, previewCommandOutput, type CommandLog } from './command-output.ts'
import { quietGit } from '../process-hygiene.ts'
import { hostExecutable } from './host-executable.ts'
import { fullAccessEnv, keepBrowsers, ownerDirectories } from '../full-access.ts'
import type { InnerRepositories } from '../sandbox/git-settings.ts'
import { sandboxGithubNotice } from './sandbox-github.ts'

const commandName = /^[a-zA-Z0-9_][a-zA-Z0-9_+.@-]{0,119}$/
const directories = () => [
  ...new Set(
    (process.env.PATH ?? '')
      .split(delimiter)
      .filter(isAbsolute)
      .flatMap((dir) =>
        dir === '/usr/bin' && process.platform === 'darwin'
          ? ['/Library/Developer/CommandLineTools/usr/bin', dir]
          : [dir],
      ),
  ),
]
async function executable(dir: string, name: string) {
  const path = join(dir, name)
  try {
    await fs.access(path, constants.X_OK)
    if ((await fs.stat(path)).isFile()) return await fs.realpath(path)
  } catch {
    /* PATH entries may disappear after login. */
  }
}

export async function listCommands(
  query: string,
  offset: number,
  signal: AbortSignal,
) {
  const found = new Set<string>()
  const filter = query.toLowerCase()
  for (const dir of directories()) {
    signal.throwIfAborted()
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter(
      (n) =>
        commandName.test(n) &&
        n.toLowerCase().includes(filter) &&
        !found.has(n),
    )
    for (let i = 0; i < names.length; i += 32) {
      signal.throwIfAborted()
      await Promise.all(
        names.slice(i, i + 32).map(async (name) => {
          if (await executable(dir, name)) found.add(name)
        }),
      )
    }
  }
  const names = [...found].sort()
  return {
    commands: names.slice(offset, offset + 80),
    total: names.length,
    next: names.length > offset + 80 ? offset + 80 : null,
  }
}

export type CommandWorkspace = { root: string; excluded: string[]; readOnly?: boolean; gitDirs?: string[]; inner?: InnerRepositories; full?: boolean }

let identity: Promise<Record<string, string>> | undefined
function gitIdentity() {
  identity ??= Promise.all(['user.name', 'user.email'].map(key => new Promise<string>(resolve => {
    const child = spawn('/usr/bin/git', ['config', '--global', '--get', key], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', data => { out += data })
    child.once('error', () => resolve(''))
    child.once('close', () => resolve(out.trim().replace(/[\x00-\x1f<>]/g, '').slice(0, 200)))
  }))).then(([name, email]) => {
    const author = name || 'Wolfpack', address = email || 'wolfpack@users.noreply.github.com'
    return { GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: address, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: address }
  })
  return identity
}

export async function gitDirectories(root: string) {
  const pointer = await fs.readFile(join(root, '.git'), 'utf8').catch(() => '')
  const match = /^gitdir: (.+)$/m.exec(pointer)
  if (!match) return []
  const gitdir = await fs.realpath(isAbsolute(match[1].trim()) ? match[1].trim() : join(root, match[1].trim())).catch(() => '')
  if (!gitdir) return []
  const common = (await fs.readFile(join(gitdir, 'commondir'), 'utf8').catch(() => '')).trim()
  const commonDir = common ? await fs.realpath(isAbsolute(common) ? common : join(gitdir, common)).catch(() => '') : ''
  return [...new Set([gitdir, commonDir].filter(dir => dir && /\/\.git(\/|$)/.test(dir)))]
}

const linuxCommandDirectories = ['/usr/local/bin', '/usr/bin', '/bin']

function linuxExecutable(command: string) {
  for (const dir of linuxCommandDirectories) {
    const file = hostExecutable([join(dir, command)])
    if (!file) continue
    try {
      const target = realpathSync(file)
      if (target.startsWith('/usr/') || target.startsWith('/bin/')) return file
    } catch { /* The executable disappeared between discovery and inspection. */ }
  }
}

export function commandSetupError(useWorkspace = false) {
  if (process.platform === 'darwin') return
  if (process.platform !== 'linux') return 'Local commands have no supported sandbox on this host.'
  if (useWorkspace) return 'Linux commands cannot mount the live homebase. Use location=inputs with revision-pinned files or stdin.'
  if (!hostExecutable(['/usr/bin/bwrap'])) return 'Install Bubblewrap at /usr/bin/bwrap to run commands on temporary Linux inputs.'
}

export function finishedElsewhere(command: string, result: { stdout: string; stderr: string; exitCode: number }) {
  const [out, diag] = [result.stdout, result.stderr].map((text) => cleanCommandOutput([Buffer.from(text)]))
  return { command, ...previewCommandOutput(out, diag, 6000, 1500), exitCode: result.exitCode }
}

export async function runCommand(
  command: string,
  args: string[],
  stdin: string,
  signal: AbortSignal,
  files: { path: string; body: string }[] = [],
  workspace?: CommandWorkspace,
  output?: BuildOutput,
  beforeManagedCheck?: () => void,
) {
  signal.throwIfAborted()
  const setup = commandSetupError(!!workspace)
  if (setup) throw new KitError('setup_required', setup)
  if (!commandName.test(command))
    throw new KitError(
      'denied',
      'Choose an executable by name from computer.tools.',
    )
  const linux = process.platform === 'linux'
  const compiler = beforeManagedCheck && command === 'tsc' ? workspace : undefined
  let file = linux ? linuxExecutable(command) : undefined
  if (!linux && !compiler) {
    for (const dir of [...directories(), ...(workspace?.full ? ownerDirectories() : [])]) {
      file = await executable(dir, command)
      if (file) break
    }
  }
  if (!file && !compiler)
    throw new KitError(
      'setup_required',
      command + (linux ? ' was not found on the trusted Linux system PATH.' : ' was not found on the desktop host PATH.'),
    )
  signal.throwIfAborted()
  const scratch = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), 'wolfpack-command-')),
  )
  try {
    const executableFile = compiler ? await stageCompiler(scratch, compiler.root) : file!
    if (!linux && existsSync('/usr/bin/mktemp')) {
      await fs.mkdir(join(scratch, '.wolfpack-bin'))
      await fs.writeFile(join(scratch, '.wolfpack-bin', 'mktemp'), '#!/bin/sh\nexec /usr/bin/mktemp -p "$TMPDIR" "$@"\n', { mode: 0o500 })
    }
    for (const input of files) {
      if (
        input.path
          .split('/')
          .some((part) => !part || part === '..' || part === '.')
      )
        throw new KitError('denied', 'Choose a relative indexed file path.')
      const path = join(scratch, input.path)
      await fs.mkdir(dirname(path), { recursive: true })
      await fs.writeFile(path, input.body, { flag: 'wx', mode: 0o400 })
    }
    signal.throwIfAborted()
    const git = workspace && !workspace.readOnly ? await gitIdentity() : {}
    const full = !linux && !!workspace?.full
    const policy: string | LinuxPolicy = linux
      ? { backend: 'bubblewrap', workspace: scratch, access: 'write', network: 'offline' }
      : full ? '' : commandPolicy(executableFile, scratch, workspace, true)
    return await new Promise<{
      command: string
      stdout: string
      stderr: string
      exitCode: number
      truncated: boolean
      log?: CommandLog
    }>((resolve, reject) => {
      const deadline = AbortSignal.any([
        signal,
        AbortSignal.timeout(catalog['computer.run'].timeoutMs),
      ])
      const launch = (command: string, argv: string[]) => spawn(command, argv, {
          cwd: workspace?.root ?? scratch,
          env: full ? fullAccessEnv(directories(), scratch) : {
            HOME: scratch,
            TMPDIR: scratch,
            ...(existsSync('/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk') ? {
              DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
              SDKROOT: '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',
            } : {}),
            PATH: [...(!linux ? [join(scratch, '.wolfpack-bin')] : []), ...directories()].join(delimiter),
            LC_ALL: 'en_US.UTF-8',
            NO_COLOR: '1',
            PYTHONNOUSERSITE: '1',
            PYTHONDONTWRITEBYTECODE: '1',
            GIT_TERMINAL_PROMPT: '0',
            GIT_CONFIG_NOSYSTEM: '1',
            ...quietGit,
            ...keepBrowsers,
            ...(!linux && workspace && !workspace.readOnly ? { PLAYWRIGHT_BROWSERS_PATH: browserCache } : {}),
            ...git,
          },
          detached: true,
          stdio: 'pipe',
      })
      beforeManagedCheck?.()
      const child = full ? launch(executableFile, args) : run(policy, { argv: [executableFile, ...args], launch })
      yieldToServer(child)
      const stdout: Buffer[] = [],
        stderr: Buffer[] = []
      let bytes = 0
      const stop = () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            /* Group already exited. */
          }
        }
        // A process that left the group can hold the pipes open for as long as it lives.
        if (deadline.aborted)
          setTimeout(() => {
            child.stdout.destroy()
            child.stderr.destroy()
          }, 1000).unref()
      }
      const collect = (chunks: Buffer[], data: Buffer) => {
        bytes += data.length
        if (bytes > 4 * 1024 * 1024) stop()
        else chunks.push(data)
      }
      child.stdout.on('data', (data) => collect(stdout, data))
      child.stderr.on('data', (data) => collect(stderr, data))
      watchBuildOutput(child,output)
      deadline.addEventListener('abort', stop, { once: true })
      if (deadline.aborted) stop()
      child.once('error', () => {
        deadline.removeEventListener('abort', stop)
        reject(
          new KitError(
            linux ? 'setup_required' : 'failed',
            linux ? 'Bubblewrap could not start the temporary Linux command.' : 'The desktop could not start ' + command + '.',
          ),
        )
      })
      // A CLI that leaves background workers must not outlive its tool invocation.
      child.once('exit', stop)
      child.once('close', (code, reason) => {
        deadline.removeEventListener('abort', stop)
        if (deadline.aborted) return reject(deadline.reason)
        if (bytes > 4 * 1024 * 1024)
          return reject(
            new KitError(
              'limited',
              'Command output exceeded 4 MB. Narrow the output and retry.',
            ),
          )
        if (code === null)
          return reject(
            new KitError('failed', command + ' stopped on ' + reason + '.'),
          )
        const clean = (chunks: Buffer[]) => cleanCommandOutput(chunks).replaceAll(scratch, '[work directory]')
        const out = clean(stdout),
          diag = clean(stderr)
        if (linux && code !== 0 && !out && diag.startsWith('bwrap:'))
          return reject(new KitError('setup_required', 'Bubblewrap could not start the temporary input sandbox. Check the sandbox and command setup.'))
        const preview = previewCommandOutput(out,diag,6000,1500)
        resolve({
          command,
          ...preview,
          stderr: preview.stderr + sandboxGithubNotice(command, code, diag, full),
          exitCode: code,
        })
      })
      child.stdin?.on('error', () => {})
      child.stdin?.end(stdin)
    })
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
}
