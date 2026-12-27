import { createHash, randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parentPort } from 'node:worker_threads'
import { buildPackSnapshot, type SnapshotMain } from './snapshot-build.ts'
import { snapshotEvents } from './snapshot-events.ts'
import type { PackSnapshot } from './pack-snapshot.ts'
import { recordReads, sameAnswers, type Reads, type Recording } from './snapshot-reads.ts'
import { contextExpiredFunction, expiredTaskFunction } from './source-context.ts'
import { Pack } from './store.ts'

export type SnapshotJob = {
  id: string
  file: string
  full: boolean
  main: SnapshotMain
  keep: string[]
  previous?: { token: string; moved?: string[] }
}
export type SnapshotJobResult =
  | { same: true }
  | ({ same: false; reads: Reads; hash: string; ms: number; bytes: number; token: string } & (
      { value: PackSnapshot } | { patch: Partial<PackSnapshot>; removed: string[]; base: string }
    ))

type Previous = { token: string; recording: Recording; mainHash: string; ms: number; hashes: Map<string, string> }
const recent = new Map<string, Previous>()
const hash = (text: string) => createHash('sha1').update(text).digest('hex')

function run({ id, file, full, main, keep, previous }: SnapshotJob): SnapshotJobResult {
  const started = performance.now()
  // Never run the Pack constructor: it migrates, recovers jobs and starts maintenance.
  const db = new DatabaseSync(file, { readOnly: true })
  const p: Pack = Object.assign(Object.create(Pack.prototype), { db, id, dir: dirname(file) })
  try {
    db.exec('pragma busy_timeout=500; pragma query_only=ON; begin')
    db.function('expired_task', expiredTaskFunction(db))
    db.function('context_expired', contextExpiredFunction(db))
    const key = `${file}:${full ? 'full' : 'window'}`
    const cached = recent.get(key)
    const last = cached?.token === previous?.token ? cached : undefined
    const mainHash = hash(JSON.stringify(main))
    if (
      last &&
      previous?.moved &&
      last.mainHash === mainHash &&
      sameAnswers(db, last.recording, previous.moved, Math.max(5, last.ms * 0.3)) === true
    ) {
      return { same: true }
    }
    const { value, reads, recording } = recordReads(
      db,
      () => buildPackSnapshot(p, full, main, snapshotEvents<Pack>()),
      new Set(keep),
    )
    const hashes = new Map<string, string>()
    const patch: Record<string, unknown> = {}
    const digest = createHash('sha1')
    digest.update('{')
    let bytes = 2
    for (const [section, contents] of Object.entries(value)) {
      const json = JSON.stringify(contents)
      if (json === undefined) continue
      const prefix = `${hashes.size ? ',' : ''}${JSON.stringify(section)}:`
      digest.update(prefix).update(json)
      bytes += Buffer.byteLength(prefix) + Buffer.byteLength(json)
      const sum = hash(json)
      hashes.set(section, sum)
      if (sum !== last?.hashes.get(section)) patch[section] = contents
    }
    digest.update('}')
    const removed = last ? [...last.hashes.keys()].filter((section) => !hashes.has(section)) : []
    const ms = Math.round(performance.now() - started)
    const token = randomUUID()
    recent.delete(key)
    recent.set(key, { token, recording, ms, mainHash, hashes })
    if (recent.size > 16) recent.delete(recent.keys().next().value!)
    const metadata = { same: false as const, reads, hash: digest.digest('hex'), bytes, ms, token }
    return last ? { ...metadata, patch, removed, base: last.token } : { ...metadata, value }
  } finally {
    db.close()
  }
}

const port = parentPort
if (port)
  port.on('message', ({ request, job }: { request: number; job: SnapshotJob }) => {
    try {
      port.postMessage({ request, result: run(job) })
    } catch (error) {
      // Do not echo SQL, paths or private content back in worker diagnostics.
      port.postMessage({ request, failed: true, reason: (error as { code?: string }).code ?? 'projection' })
    }
  })
