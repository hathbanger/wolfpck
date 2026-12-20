import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { exclusiveLock } from './lock.ts'

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const incremental = 2

export type Compaction = { pack: string, beforeBytes: number, afterBytes: number, freePercent: number, ms: number, compacted: boolean }

export function compactPacks(root: string, minFreePercent = 10, report: (c: Compaction) => void = () => {}) {
  const release = exclusiveLock(join(root, 'server', 'wolfpackd.lock'))
  try {
    const packs = join(root, 'packs')
    const results: Compaction[] = []
    for (const id of readdirSync(packs).filter(name => uuid.test(name))) {
      const file = join(packs, id, 'state.sqlite')
      try { if (!statSync(file).isFile()) continue } catch { continue }
      const db = new DatabaseSync(file, { timeout: 5000 })
      try {
        const page = (q: string) => Number(Object.values(db.prepare(q).get()!)[0])
        const pages = page('pragma page_count'), free = page('pragma freelist_count'), size = page('pragma page_size')
        const freePercent = pages ? Math.round(free * 100 / pages) : 0
        const due = page('pragma auto_vacuum') !== incremental || freePercent >= minFreePercent
        const started = performance.now()
        if (due) db.exec('pragma auto_vacuum=incremental; vacuum; pragma wal_checkpoint(truncate)')
        const result = { pack: id, beforeBytes: pages * size, afterBytes: page('pragma page_count') * size, freePercent,
          ms: Math.round(performance.now() - started), compacted: due }
        results.push(result)
        report(result)
      } finally { db.close() }
    }
    return results
  } finally { release() }
}
