import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'

// Paths a paired browser or phone may choose. The desktop app on this machine is not limited.
const scope = new AsyncLocalStorage<readonly string[]>()

export class PathPolicyError extends Error {}

export const withRemotePaths = <T>(roots: readonly string[], fn: () => T) => scope.run(roots, fn)

export function approvedRoots(serverRoot: string): string[] {
  let listed: unknown = [homedir()]
  const file = join(serverRoot, 'server', 'browse-roots.json')
  if (existsSync(file)) listed = JSON.parse(readFileSync(file, 'utf8'))?.roots
  if (!Array.isArray(listed)) throw Error(`${file} must hold { "roots": ["/absolute/path", ...] }`)
  return [...new Set(listed.flatMap(root => {
    if (typeof root !== 'string' || !root.startsWith('/')) return []
    try { return [realpathSync(root)] } catch { return [] }
  }))]
}

const within = (root: string, path: string) => {
  if (path !== root && !path.startsWith(root + sep)) return false
  return !relative(root, path).split(sep).some(part => part.startsWith('.'))
}

export function remotePathAllowed(actual: string, roots = scope.getStore()) {
  return !roots || roots.some(root => within(root, actual))
}

export function checkRemotePath(actual: string) {
  if (!remotePathAllowed(actual))
    throw new PathPolicyError('This location is outside the folders this server lets browsers and phones use.')
  return actual
}

export type Listing = { path: string; parent: string | null; roots: string[]; entries: { name: string; path: string; folder: boolean }[] }

export function listFolder(roots: readonly string[], raw: unknown, kind: unknown): Listing {
  if (!roots.length) throw new PathPolicyError('No folders are approved for browsing.')
  const files = kind === 'markdown' ? new Set(['.md', '.markdown']) : kind === 'any' ? null : new Set<string>()
  let path: string
  try {
    path = typeof raw === 'string' && raw ? realpathSync(resolve(raw)) : roots[0]
  } catch {
    throw new PathPolicyError('That folder no longer exists.')
  }
  if (!remotePathAllowed(path, roots) || !statSync(path).isDirectory())
    throw new PathPolicyError('This location is outside the folders this server lets browsers and phones use.')
  const entries = readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.')) return []
    const full = join(path, entry.name)
    let folder = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      try {
        const target = realpathSync(full)
        if (!remotePathAllowed(target, roots)) return []
        folder = statSync(target).isDirectory()
      } catch { return [] }
    }
    if (!folder && (!files || !files.has(extname(entry.name).toLowerCase())) && files !== null) return []
    return [{ name: entry.name, path: full, folder }]
  }).sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)).slice(0, 1000)
  const up = dirname(path)
  return {
    path,
    parent: up !== path && remotePathAllowed(up, roots) ? up : null,
    roots: roots.map(root => root),
    entries,
  }
}

export const rootLabel = (root: string) => (root === homedir() ? 'Home' : basename(root))
