// The owner's "Full computer access" switch. Off until the owner turns it on in the Mac app.
// While on, computer.run skips the sandbox for work started by the owner's own app message.
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { signedMessages } from './side-origin.ts'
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
export function fullAccessRun(p: Pack, c: { actor: string; run: string; session: string; scheduled?: unknown }) {
  if (c.actor !== 'agent' || c.scheduled || !fullAccess().enabled) return false
  const task = p.rows(
    'select t.* from segments s join tasks t on t.id=s.task where s.id=? and s.thread=?',
    c.run,
    c.session,
  )[0]
  return !!task && signedMessages(p, task).length > 0
}

export const ownerDirectories = () => ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin')]

/**
 * Every project on the Mac shares one folder of Playwright browsers. An install otherwise first deletes each build that
 * no registered project uses, even when another project still runs it.
 */
export const keepBrowsers = { PLAYWRIGHT_SKIP_BROWSER_GC: '1' }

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
    ...keepBrowsers,
  }
}
