import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export const launchAgentLabel = 'com.wolfpack.wolfpackd'

export function launchctl(args: string[]) {
  const result = spawnSync('/bin/launchctl', args, { encoding: 'utf8', timeout: 10_000 })
  if (result.error) throw result.error
  return { ok: result.status === 0, error: result.stderr.trim(), output: result.stdout }
}

export const supervisorStdout = (root: string) => join(root, 'server', 'wolfpackd.stdout.log')

export type Launchctl = (args: string[]) => { ok: boolean; error: string; output?: string }

export const supervisor = () => ({ uid: process.getuid?.(), platform: process.platform, run: launchctl as Launchctl })

export function launchAgent(root: string, options: ReturnType<typeof supervisor>) {
  if (options.platform !== 'darwin' || !options.uid) return
  const service = `gui/${options.uid}/${launchAgentLabel}`
  const job = options.run(['print', service])
  if (!job.ok) return
  const fields = job.output?.split('\n').map(line => line.trimStart()) ?? []
  const paths = fields.filter(line => line.startsWith('stdout path = '))
  if (paths.length !== 1 || paths[0] !== `stdout path = ${supervisorStdout(root)}`) return
  const pids = fields.filter(line => line.startsWith('pid = '))
  return { service, pid: pids.length === 1 ? Number(pids[0].slice('pid = '.length)) : undefined }
}

// The root the loaded LaunchAgent serves, from the stdout path wolfpackctl install gives it.
export function installedRoot(options = supervisor()) {
  if (options.platform !== 'darwin' || !options.uid) return
  const job = options.run(['print', `gui/${options.uid}/${launchAgentLabel}`])
  const paths = job.ok ? job.output?.split('\n').map(line => line.trimStart()).filter(line => line.startsWith('stdout path = ')) ?? [] : []
  const suffix = join('server', 'wolfpackd.stdout.log')
  const path = paths.length === 1 ? paths[0].slice('stdout path = '.length) : ''
  return path.endsWith('/' + suffix) ? path.slice(0, -suffix.length - 1) : undefined
}

// A loaded KeepAlive job owns its root while launchd has it scheduled, even
// between processes when neither the PID nor server.json is available.
export function isLaunchAgentRoot(root: string, options = supervisor()) {
  return !!launchAgent(root, options)
}
