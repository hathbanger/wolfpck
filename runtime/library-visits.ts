import { lastRunStates } from './library-runs.ts'
import { createHash } from 'node:crypto'
import type { Pack } from './store.ts'
import { projectLibrary } from './project-library.ts'
import { storedWorkspace } from './pack-config.ts'
import { scrub } from './toolkit/contracts.ts'

export type LibraryChange = {
  path: string
  line: number
  kind: 'Added' | 'Edited' | 'Removed passage' | 'Removed document'
  excerpt: string
}
type Blocks = Map<string, { hash: string; line: number; text: string }[]>
const visits = new WeakMap<Pack, Promise<unknown>>()
export function visitLibrary(p: Pack, visit: string) {
  const home = storedWorkspace(p).homebase
  const pending = Promise.resolve(visits.get(p))
    .catch(() => {})
    .then(() => {
      if (storedWorkspace(p).homebase !== home)
        throw Error('The Pack homebase changed. Reopen the Library.')
      return recordVisit(p, visit)
    })
  visits.set(p, pending)
  return pending.finally(() => {
    if (visits.get(p) === pending) visits.delete(p)
  })
}
async function recordVisit(p: Pack, visit: string) {
  const home = storedWorkspace(p).homebase
  const blocks: Blocks = new Map()
  const snapshot = await projectLibrary(p, (path, raw) => {
    const parts: { hash: string; line: number; text: string }[] = []
    const lines = raw.split(/\r?\n/)
    for (const [index, line] of lines.entries()) {
      const text = line.trim()
      if (!text) continue
      parts.push({
        hash: createHash('sha256')
          .update(text)
          .digest('base64url')
          .slice(0, 22),
        line: index + 1,
        text: scrub(text).slice(0, 200),
      })
    }
    blocks.set(path, parts)
  })
  const lastRuns = lastRunStates(p, home)
  const changes: LibraryChange[] = []
  if (!home || storedWorkspace(p).homebase !== home)
    return { ...snapshot, changes, lastRuns }
  p.db.exec(
    'create table if not exists library_visits(home text primary key,visit text not null,baseline text not null,current text not null)',
  )
  p.tx(() => {
    const row = p.rows('select * from library_visits where home=?', home)[0]
    const previous: Record<string, string[]> = JSON.parse(
      row ? (row.visit === visit ? row.baseline : row.current) : '{}',
    )
    const hashes = Object.create(null) as Record<string, string[]>
    for (const [path, parts] of blocks) {
      hashes[path] = parts.map((b) => b.hash)
      if (!row) continue
      const before = Object.hasOwn(previous, path) ? previous[path] : undefined
      let i = 0
      while (
        before &&
        i < before.length &&
        i < parts.length &&
        before[i] === parts[i].hash
      )
        i++
      if (before && i === before.length && i === parts.length) continue
      const removed =
        !!before &&
        (i === parts.length || before.slice(i + 1).includes(parts[i]?.hash))
      const next = parts[i] ?? parts.at(-1)
      changes.push({
        path,
        line: next?.line ?? 1,
        kind: !before ? 'Added' : removed ? 'Removed passage' : 'Edited',
        excerpt: next?.text ?? '',
      })
    }
    for (const c of snapshot.cards)
      if (c.state === 'unavailable' && Object.hasOwn(previous, c.path))
        hashes[c.path] = previous[c.path]
    for (const path of Object.keys(previous))
      if (!Object.hasOwn(hashes, path))
        changes.push({ path, line: 0, kind: 'Removed document', excerpt: '' })
    const current = JSON.stringify(hashes)
    p.run(
      'insert or replace into library_visits values(?,?,?,?)',
      home,
      visit,
      row ? (row.visit === visit ? row.baseline : row.current) : current,
      current,
    )
  })
  return { ...snapshot, changes, lastRuns }
}
