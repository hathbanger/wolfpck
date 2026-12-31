import { execFile } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { promisify } from 'node:util'

export const quietGit = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' }

// Git that Wolfpack runs itself, outside the sandbox: no hooks, no file monitor, and no look inside other repositories in
// the project, whose settings a command can write.
export const plainGit = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'diff.ignoreSubmodules=all'].flatMap((value) => ['-c', value])

export type Tag = { pack: string; root: string }
export type Group = Tag & { pgid: number; started: number }
export type Proc = { pid: number; pgid: number; age: number; command: string }
export type Sweep = { groups: Group[]; watchers: Proc[] }

const run = promisify(execFile)
let file: string | undefined
let groups: Group[] = []

export function trackProcessGroups(path: string) {
  file = path
  try { groups = (JSON.parse(readFileSync(path, 'utf8')) as Group[]).filter(g => Number.isInteger(g.pgid) && g.pgid > 1) } catch { groups = [] }
}

function save() {
  if (!file) return
  writeFileSync(file + '.tmp', JSON.stringify(groups))
  renameSync(file + '.tmp', file)
}

export function rememberGroup(pgid: number | undefined, tag: Tag | undefined, now = Date.now()) {
  if (!pgid || pgid <= 1 || !tag) return
  groups = [...groups.filter(g => g.pgid !== pgid), { ...tag, pgid, started: now }]
  try { save() } catch { /* The sweep still has the in-memory copy. */ }
}

export const trackedGroups = () => [...groups]

export function seconds(etime: string) {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime]
  const parts = clock.split(':').map(Number)
  while (parts.length < 3) parts.unshift(0)
  return Number(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]
}

export function parseProcesses(text: string): Proc[] {
  return text.split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    return m ? [{ pid: Number(m[1]), pgid: Number(m[2]), age: seconds(m[3]), command: m[4] }] : []
  })
}

export const isWatcher = (p: Proc) => /(^|\/)git fsmonitor--daemon run\b/.test(p.command)

export function members(group: Group, procs: Proc[], now = Date.now()) {
  const since = (now - group.started) / 1000 + 5
  return procs.filter(p => p.pgid === group.pgid && p.age <= since && p.pid !== process.pid)
}

export function planSweep(procs: Proc[], active: (pack: string, root: string) => boolean, o: { minAge?: number; now?: number } = {}) {
  const now = o.now ?? Date.now(), minAge = (o.minAge ?? 3600) * 1000
  const keep: Group[] = [], stop: Group[] = []
  for (const g of groups) {
    if (!members(g, procs, now).length) continue
    if (now - g.started >= minAge && !active(g.pack, g.root)) stop.push(g)
    else keep.push(g)
  }
  return { keep, stop }
}

async function cwds(pids: number[]) {
  if (!pids.length) return new Map<number, string>()
  const { stdout } = await run('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'], { timeout: 20_000, maxBuffer: 8 << 20 }).catch(e => ({ stdout: String(e.stdout ?? '') }))
  const out = new Map<number, string>()
  let pid = 0
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1))
  }
  return out
}

export async function sweepProcesses(active: (pack: string, root: string) => boolean, o: { minAge?: number } = {}): Promise<Sweep> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return { groups: [], watchers: [] }
  const { stdout } = await run('ps', ['-U', String(userInfo().uid), '-o', 'pid=,pgid=,etime=,command='], { timeout: 20_000, maxBuffer: 16 << 20 })
  const procs = parseProcesses(stdout)
  const { keep, stop } = planSweep(procs, active, o)
  for (const g of stop) for (const p of members(g, procs)) { try { process.kill(p.pid, 'SIGTERM') } catch { /* Already gone. */ } }
  groups = keep
  try { save() } catch { /* Retried on the next sweep. */ }
  const watchers = procs.filter(isWatcher)
  const dirs = await cwds(watchers.map(w => w.pid))
  const orphaned = watchers.filter(w => { const d = dirs.get(w.pid); return d !== undefined && !existsSync(d) })
  for (const w of orphaned) { try { process.kill(w.pid, 'SIGTERM') } catch { /* Already gone. */ } }
  return { groups: stop, watchers: orphaned }
}
