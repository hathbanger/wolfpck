import { lstat, opendir, readlink, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

function within(root: string, path: string) { return path === root || path.startsWith(root + sep) }

// One local walk for the entire preview. Do not follow links or traverse dependencies,
// Git metadata, mount boundaries or other configured homebases. Totals exclude links,
// hard-linked files and directory overhead. They are estimates, not reclaim receipts.
export async function inspectFootprints(home: string, candidates: string[], protectedHomes: ReadonlySet<string>) {
  const sizes = new Map(candidates.map(path => [path, 0]))
  const links = new Map(candidates.map(path => [path, new Set<string>()]))
  const roots = [...candidates].sort((a,b) => b.length - a.length)
  const dev = (await lstat(home)).dev
  const queue = [home]; const deadline = Date.now() + 1500
  let entries = 0
  // Deliberately partial even if traversal finishes: external callers and excluded
  // directories may still hold references, and a process need not hold a link.
  while (queue.length && entries < 4000 && Date.now() < deadline) {
    const dir = queue.pop()!
    try {
      if (await realpath(dir) !== dir) continue
      for await (const entry of await opendir(dir)) {
        if (++entries > 4000 || Date.now() >= deadline) break
        const path = join(dir, entry.name)
        if (entry.name === '.git' || protectedHomes.has(path)) continue
        const root = roots.find(r => within(r, path))
        if (entry.isSymbolicLink()) {
          const to = resolve(dirname(path), await readlink(path))
          for (const r of roots) if (within(r, to) && !within(r, path)) links.get(r)!.add(relative(home, path))
        } else if (entry.isDirectory() && entry.name !== 'node_modules') {
          if ((await lstat(path)).dev === dev) queue.push(path)
        } else if (root && entry.isFile()) {
          const s = await lstat(path)
          if (s.isFile() && s.dev === dev && s.nlink === 1) sizes.set(root, sizes.get(root)! + s.blocks * 512)
        }
      }
    } catch { /* unreadable and concurrently changing entries stay unverified */ }
  }
  return { sizes, links }
}
