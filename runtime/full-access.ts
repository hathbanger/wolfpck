// The owner's "Full computer access" switch. Off until the owner turns it on in the Mac app.
// While on, computer.run skips the sandbox for work started by the owner's own app message.
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import type { Pack } from './store.ts'

let file: string | undefined
export const registerFullAccess = (path: string | undefined) => {
  file = path
}

export function fullAccess() {
  const supported = !!file && process.platform === 'darwin'
  let enabled = false
  if (supported)
    try {
      enabled = JSON.parse(readFileSync(file!, 'utf8')).enabled === true
    } catch {
      /* Missing or unreadable means off. */
    }
  return { supported, enabled }
}

export function setFullAccess(enabled: unknown) {
  if (typeof enabled !== 'boolean') throw Error('Choose on or off.')
  if (!fullAccess().supported) throw Error('Full access needs wolfpackd on macOS.')
  writeFileSync(file!, JSON.stringify({ enabled }), { mode: 0o600 })
  return fullAccess()
}

// peopleOwner is set only by the authenticated API boundary for the owner's desktop and iPhone apps.
// Slack, shared-in content, routines and teammate handoffs do not carry it.
export function fullAccessRun(
  p: Pick<Pack, 'rows'>,
  c: { actor: string; run: string; session: string; scheduled?: unknown },
) {
  if (c.actor !== 'agent' || c.scheduled || !fullAccess().enabled) return false
  return (
    p.rows(
      `select 1 from segments s join events e on e.task=s.task and e.thread=s.thread
    where s.id=? and s.thread=? and e.author='owner' and e.kind='text'
    and json_extract(e.body,'$.peopleOwner')=1 limit 1`,
      c.run,
      c.session,
    ).length > 0
  )
}

export const ownerDirectories = () => ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin')]

// The owner's login, without copying the server's own environment (which can hold its secrets).
export function fullAccessEnv(directories: string[], scratch: string): Record<string, string> {
  const user = process.env.USER || basename(homedir())
  const inherited = ['TMPDIR', 'SSH_AUTH_SOCK', 'LANG'].flatMap((key) =>
    process.env[key] ? [[key, process.env[key]!]] : [],
  )
  return {
    TMPDIR: scratch,
    ...Object.fromEntries(inherited),
    HOME: homedir(),
    USER: user,
    LOGNAME: user,
    SHELL: process.env.SHELL || '/bin/zsh',
    PATH: [...new Set([...directories, ...ownerDirectories(), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(
      delimiter,
    ),
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
}
