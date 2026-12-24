import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { installedRoot } from './launch-agent.ts'

const serverRoot = (home: string) => join(home, '.wolfpack', 'server-root')

// --root, then the loaded LaunchAgent, then the fallback the bundled `wolfpack` command names (the desktop profile).
// `installs` covers install and import, which must not follow an already loaded LaunchAgent.
export function cliRoot(
  flag: string | undefined,
  installs: boolean,
  {
    installed = installedRoot as () => string | undefined,
    fallback = process.env.WOLFPACK_DEFAULT_ROOT,
    home = homedir(),
  } = {},
) {
  return resolve(flag ?? (installs ? undefined : installed()) ?? (fallback || serverRoot(home)))
}

const alive = (pid: unknown) => {
  if (!Number.isSafeInteger(pid) || (pid as number) <= 0) return false
  try {
    process.kill(pid as number, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// A crash leaves server.json behind, so require a live daemon or supervisor.
export function serving(root: string) {
  const file = join(root, 'server', 'server.json')
  if (!existsSync(file)) return false
  try {
    const { pid, primary } = JSON.parse(readFileSync(file, 'utf8'))
    return alive(pid) || alive(primary)
  } catch {
    return false
  }
}

// Names the servers running on the other roots Wolfpack itself uses. A server on a hand-picked root is not found.
export function otherServerHint(
  root: string,
  {
    installed = installedRoot as () => string | undefined,
    fallback = process.env.WOLFPACK_DEFAULT_ROOT,
    home = homedir(),
  } = {},
) {
  let agent: string | undefined
  // The hint is best effort: a failed launchctl call must not replace the error it decorates.
  try {
    agent = installed()
  } catch {}
  const known = [agent, fallback, join(home, 'Library', 'Application Support', 'wolfpack-desktop'), serverRoot(home)]
  const running = [...new Set(known.flatMap((other) => (other ? [resolve(other)] : [])))].filter(
    (other) => other !== resolve(root) && serving(other),
  )
  return running.map((other) => `\nA server is running for ${other}. Use --root "${other}".`).join('')
}
