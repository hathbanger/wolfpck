import { spawn } from 'node:child_process'
import { lstatSync, mkdirSync, realpathSync, rmdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { installedBinary } from '../runtime/codex-account.ts'

export function serverCodexHome(root: string) {
  return join(root, 'server', 'codex-account')
}

type DeviceLoginCommand = {
  args: string[]
  env: { CODEX_HOME: string; HOME: string }
}

type LoginStatus = 'enrolled' | 'cancelled' | 'failed'

// The launcher must be owner-terminal-only and enforce credential custody before
// starting Codex. It must never forward provider output to Wolfpack. This
// contract does not start a process or grant access to an account directory.
export async function deviceLogin(
  root: string,
  launch: (command: DeviceLoginCommand) => Promise<{ status: number | null; signal: string | null }>,
  home = serverCodexHome(root),
): Promise<LoginStatus> {
  try {
    const { status, signal } = await launch({
      args: ['-c', 'cli_auth_credentials_store="file"', 'login', '--device-auth'],
      env: { CODEX_HOME: home, HOME: home },
    })
    if (signal === 'SIGINT' || status === 130) return 'cancelled'
    return !signal && status === 0 ? 'enrolled' : 'failed'
  } catch {
    // Launch errors may carry arguments, stdout, or stderr from the provider.
    return 'failed'
  }
}

async function ownerTerminalLogin(root: string, home = serverCodexHome(root)): Promise<LoginStatus> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY || !isAbsolute(root) || !isAbsolute(home))
    return 'failed'
  process.umask(0o077)
  const binary = await installedBinary()
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const privatePath = (path: string, dir: boolean, mode: number) => {
    const info = lstatSync(path)
    if (!(dir ? info.isDirectory() : info.isFile() && info.nlink === 1) ||
        info.uid !== process.getuid?.() || (info.mode & mode) !== 0)
      throw Error('Use an owner-only Codex account directory and auth file.')
  }
  privatePath(home, true, 0o077)
  const account = realpathSync(home)
  const auth = join(account, 'auth.json')
  const lock = join(account, '.wolfpack-device-login')
  mkdirSync(lock, { mode: 0o700 })
  try {
    try { privatePath(auth, false, 0o077) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    const result = await deviceLogin(root, ({ args, env }) => new Promise((resolve, reject) => {
      const child = spawn(binary, args, { cwd: account, env: { ...env, PATH: '/usr/bin:/bin' }, stdio: 'inherit' })
      const interrupt = () => { child.kill('SIGINT') }
      process.on('SIGINT', interrupt)
      child.once('error', reject)
      child.once('exit', (status, signal) => resolve({ status, signal }))
      child.once('close', () => process.removeListener('SIGINT', interrupt))
    }), account)
    if (result === 'enrolled') privatePath(auth, false, 0o077)
    return result
  } finally { rmdirSync(lock) }
}

if (import.meta.main) {
  const status = await ownerTerminalLogin(process.argv[2] ?? '', process.argv[3]).catch(() => 'failed')
  if (status === 'enrolled') console.log('Codex is signed in. Return to Wolfpack to check setup.')
  else if (status === 'cancelled') console.log('Codex sign-in cancelled.')
  else console.error('Codex sign-in did not complete. Check the Terminal instructions and try again.')
  process.exitCode = status === 'enrolled' ? 0 : status === 'cancelled' ? 130 : 1
}
