import { inspectFootprints } from './worktree-footprint.ts'
import { execFile } from 'node:child_process'
import { lstat, realpath, statfs } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { plainGit } from '../process-hygiene.ts'

const run = promisify(execFile)
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await run('git', ['--no-optional-locks', ...plainGit, '-C', cwd, ...args], { timeout: 2000, maxBuffer: 32 * 1024 * 1024 })
  return stdout
}

// NUL delimiting preserves newlines and spaces in registered paths and lock reasons.
export async function worktreePreview(home: string, active: ReadonlySet<string> = new Set([home])) {
  const marker = await lstat(join(home, '.git')).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e })
  if (!marker || marker.isSymbolicLink()) return
  const registry = (await git(home, 'worktree', 'list', '--porcelain', '-z')).split('\0\0').filter(Boolean)
  if (registry.length < 2) return
  const base = (await git(home, 'rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').catch(() => '')).trim()
  const volume = await statfs(home)
  const rows: string[] = []
  const candidates = new Map<string, number>()
  const protectedRoots = new Set(active)
  const started = Date.now()
  for (const [i, record] of registry.slice(0, 25).entries()) {
    if (Date.now() - started > 5000) break
    const fields = record.split('\0'); const field = (key: string) => fields.find(f => f.startsWith(key + ' '))?.slice(key.length + 1)
    const path = field('worktree'); const head = field('HEAD')
    if (!path) throw Error('Incomplete Git worktree registry')
    const rel = relative(home, path)
    const labels: string[] = []
    if (i === 0) labels.push('primary')
    if (active.has(path)) labels.push('configured homebase')
    if (fields.some(f => f === 'locked' || f.startsWith('locked '))) labels.push('locked')
    if (fields.some(f => f === 'prunable' || f.startsWith('prunable '))) labels.push('prunable registry entry')
    const outside = isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)
    if (outside) labels.push('outside homebase; not inspected')
    else if (!labels.length && head && /^[0-9a-f]{40,64}$/.test(head)) {
      try {
        if (await realpath(path) !== path || (await git(path, 'rev-parse', '--show-toplevel')).trimEnd() !== path || (await git(path, 'rev-parse', 'HEAD')).trim() !== head) throw Error('changed')
        const status = await git(path, 'status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal')
        const inner = /^160000 /m.test(await git(path, 'ls-files', '--stage'))
        labels.push(status ? 'dirty or contains ignored files' : inner ? 'contains another repository that was not checked' : 'clean')
        candidates.set(path, rows.length)
        if (base) {
          try { await git(home, 'merge-base', '--is-ancestor', head, base); labels.push('merged into local origin/main') }
          catch (e) { labels.push((e as {code?:number}).code === 1 ? 'not merged into local origin/main' : 'ancestry unknown') }
        } else labels.push('ancestry unknown')
      } catch { labels.push('inspection incomplete') }
    }
    if (!candidates.has(path)) protectedRoots.add(path)
    rows.push(`${outside ? '[outside]' : JSON.stringify(rel || '.')} @ ${outside ? 'redacted' : head ?? 'unknown'}: ${labels.join(', ') || 'not inspected'}`)
  }
  for (const record of registry) {
    const path = record.split('\0', 1)[0]?.replace(/^worktree /, '')
    if (path && !candidates.has(path)) protectedRoots.add(path)
  }
  if (candidates.size) {
    const { sizes, links } = await inspectFootprints(home, [...candidates.keys()], protectedRoots)
    for (const [path, index] of candidates) {
      const refs = links.get(path)!
      rows[index] += `; sampled allocation ${sizes.get(path)} bytes; observed incoming links: ${refs.size ? [...refs].slice(0, 3).map(p => JSON.stringify(p)).join(', ') : 'none in sample'}`
    }
  }
  return { title:'Registered Git worktrees', evidence:`${registry.length} registered; ${rows.length} shown; ${Math.floor(volume.bavail * volume.bsize / 2**30)} whole GiB available. ${rows.join('; ')}`, next:'Partial local sample only; shared storage, external references and active use are not ruled out. Recheck refs, links and owner activity before any cleanup. No deletion is authorized by this preview.' }
}
