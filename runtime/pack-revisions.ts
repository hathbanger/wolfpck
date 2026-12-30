import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { recordReads, sameAnswers, type Reads, type Recording } from './snapshot-reads.ts'

type Watched = { id: string; db: DatabaseSync }
type Mark = { rev: number; version: number; volatile: number; read: ReturnType<typeof observe>; foreign: number; touched: number; outside: number; dirty?: boolean; sent?: number }

const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/
// Temp triggers on the server's own connection count writes that can change a snapshot: added and removed rows, and
// updates that give a column it reads a new value. The counter is a temp table, so a rolled-back write takes its count
// back with it. Each source (`table insert`, `table delete`, `table.column`) has its own row, to explain wasted rebuilds.
// Returns whether anything new is watched.
function watchReads(db: DatabaseSync, watched: Reads, reads: Reads) {
  db.exec('create temp table if not exists wolfpack_snapshot_writes(source text primary key, n integer not null) without rowid')
  const track = db.prepare('insert or ignore into temp.wolfpack_snapshot_writes values(?,0)')
  const count = (source: string) => `begin update wolfpack_snapshot_writes set n=n+1 where source in (${source}); end`
  let grew = false
  for (const [table, columns] of reads) {
    const known = watched.get(table)
    if (known && [...columns].every(column => known.has(column))) continue
    grew = true
    const all = new Set([...(known ?? []), ...columns])
    watched.set(table, all)
    const row = db.prepare("select sql from main.sqlite_master where type='table' and name=?").get(table) as { sql: string } | undefined
    if (!row || /^\s*create\s+virtual/i.test(row.sql) || !identifier.test(table) || /^sqlite_/i.test(table)) continue
    if (!known) {
      for (const op of ['insert', 'delete']) {
        track.run(`${table} ${op}`)
        db.exec(`create temp trigger if not exists wolfpack_snapshot_${op}_${table} after ${op} on main.${table} ${count(`'${table} ${op}'`)}`)
      }
    }
    db.exec(`drop trigger if exists temp.wolfpack_snapshot_update_${table}`)
    const info = db.prepare(`select name,hidden from pragma_table_xinfo('${table}')`).all() as { name: string; hidden: number }[]
    const names = new Map(info.map(column => [column.name.toLowerCase(), column.name]))
    const read = [...all].map(column => names.get(column.toLowerCase()))
    // A computed column, the bare rowid or an unusual name cannot be compared this way, so any update counts.
    const exact = !info.some(column => column.hidden) && read.every(name => name && identifier.test(name))
    if (exact && !read.length) continue
    if (!exact) {
      track.run(`${table} update`)
      db.exec(`create temp trigger wolfpack_snapshot_update_${table} after update on main.${table} ${count(`'${table} update'`)}`)
      continue
    }
    for (const name of read) track.run(`${table}.${name}`)
    const moved = read.map(name => ({ name, differs: `old."${name}" is not new."${name}"` }))
    db.exec(`create temp trigger wolfpack_snapshot_update_${table} after update on main.${table}
      when ${moved.map(({ differs }) => differs).join(' or ')}
      ${count(moved.map(({ name, differs }) => `case when ${differs} then '${table}.${name}' end`).join(','))}`)
  }
  return grew
}
const touchedCount = (db: DatabaseSync) => (db.prepare('select coalesce(sum(n),0) n from temp.wolfpack_snapshot_writes').get() as { n: number }).n
const totalChanges = (db: DatabaseSync) => (db.prepare('select total_changes() n').get() as { n: number }).n
// On the server's own connection data_version moves only when another connection commits.
const foreignVersion = (db: DatabaseSync) => (db.prepare('select data_version n from pragma_data_version').get() as { n: number }).n


// A second, read-only connection sees data_version move exactly when any connection commits, the server's own included.
// total_changes() would also count rolled-back statements and temp tables, which change nothing a snapshot shows.
const observe = (db: DatabaseSync) => {
  const file = db.location()
  if (!file) return Object.assign(() => 0, { close: () => {} })
  const watcher = new DatabaseSync(file, { readOnly: true })
  const read = watcher.prepare('select data_version n from pragma_data_version')
  return Object.assign(() => (read.get() as { n: number }).n, { close: () => watcher.close() })
}

// Per-Pack revision numbers that move when a Pack's database commits a write, from this connection or another one.
export function packRevisions<P extends Watched>(o: {
  packs: () => Iterable<P>
  workshop: () => P | undefined
  publish: (pack: string, rev: number) => void
  // Called instead of publish when given: the caller decides whether the move changed anything it shows.
  onMove?: (p: P) => void
  onOpen?: (p: P) => void
  volatile?: (pack: string) => number
  // What other Packs' snapshots read from the workshop. Workshop commits move every Pack only when this value changes.
  shared?: (workshop: P) => unknown
  // Any committed write to a Pack, at most once per dataEvery ms: views that read beyond the snapshot refresh on it.
  data?: (pack: string) => void
  dataEvery?: number
  every?: number
}) {
  const state = new Map<P, Mark>()
  const watched = new WeakMap<P, Reads>()
  const touched = (p: P) => (watched.has(p) ? touchedCount(p.db) : -1)
  const counts = new Map<string, number>()
  const causes = { commit: 0, memory: 0, workshop: 0, ignored: 0 }
  const shared = { version: undefined as number | undefined, value: undefined as unknown, rev: 1 }

  const mark = (p: P) => {
    let m = state.get(p)
    if (!m) {
      const read = observe(p.db)
      state.set(p, (m = { rev: 1, version: read(), volatile: o.volatile?.(p.id) ?? 0, read, foreign: foreignVersion(p.db), touched: -1, outside: 0 }))
    }
    return m
  }
  // A Pack's own counter moves on a committed write that changes something its snapshot reads, a commit from another
  // connection, or a change to its in-memory snapshot state. Until a build has shown what it reads, every commit counts.
  function own(p: P) {
    const m = mark(p)
    const version = m.read()
    const volatile = o.volatile?.(p.id) ?? 0
    let moved = volatile !== m.volatile
    if (moved) {
      causes.memory++
      m.outside++
    }
    if (version !== m.version) {
      m.dirty = true
      const foreign = foreignVersion(p.db)
      const count = touched(p)
      const outside = foreign !== m.foreign
      if (outside) m.outside++
      const relevant = count < 0 || count !== m.touched
      if (!moved && (outside || relevant)) {
        causes.commit++
        moved = true
      } else if (!moved) causes.ignored++
      m.foreign = foreign
      m.touched = count
    }
    if (moved) m.rev++
    m.version = version
    m.volatile = volatile
    return m.rev
  }
  // Record what a snapshot build read, so later writes to anything else leave the revision alone.
  function learn(p: P, reads: Reads) {
    const known = watched.get(p) ?? new Map()
    watched.set(p, known)
    if (watchReads(p.db, known, reads)) {
      const m = mark(p)
      m.touched = touched(p)
      m.foreign = foreignVersion(p.db)
      m.version = m.read()
      m.rev++
      return true
    }
    return false
  }
  // The part of the workshop every Pack's snapshot shows. Without a shared reader, any workshop commit counts.
  function workshopRev(w: P) {
    if (!o.shared) return own(w)
    const m = mark(w)
    own(w)
    if (shared.version === m.version) return shared.rev
    shared.version = m.version
    const value = JSON.stringify(o.shared(w))
    if (shared.value !== undefined && value !== shared.value) {
      shared.rev++
      causes.workshop++
    }
    shared.value = value
    return shared.rev
  }
  // A Pack's revision is its own counter plus the workshop's shared part.
  function check(p: P) {
    const w = o.workshop()
    return own(p) + (w && w !== p ? workshopRev(w) - 1 : 0)
  }
  const forget = (p: P) => {
    state.get(p)?.read.close?.()
    state.delete(p)
  }

  const published = new WeakMap<P, number>()
  function poll() {
    const open = new Set(o.packs())
    const w = o.workshop()
    if (w) open.add(w)
    for (const p of state.keys()) if (!open.has(p)) forget(p)
    for (const p of o.packs()) {
      let rev: number
      try {
        rev = check(p)
      } catch {
        continue
      }
      const m = state.get(p)
      if (o.data && m?.dirty && Date.now() - (m.sent ?? 0) >= (o.dataEvery ?? 1000)) {
        m.dirty = false
        m.sent = Date.now()
        o.data(p.id)
      }
      if (published.get(p) === undefined) {
        published.set(p, rev)
        o.onOpen?.(p)
        continue
      }
      if (published.get(p) === rev) continue
      published.set(p, rev)
      counts.set(p.id, (counts.get(p.id) ?? 0) + 1)
      if (o.onMove) o.onMove(p)
      else o.publish(p.id, rev)
    }
  }

  const timer = setInterval(poll, o.every ?? 250)
  timer.unref?.()
  return {
    current: check,
    version: (p: P) => mark(p).read(),
    learn,
    poll,
    published: () => Object.fromEntries(counts),
    // Moves with every change the write counters can't name: another connection, in-memory state or the workshop.
    outside: (p: P) => {
      const w = o.workshop()
      return mark(p).outside + (w && w !== p ? (o.shared ? shared.rev : mark(w).rev) : 0)
    },
    writes: (p: P) => new Map(!watched.has(p) ? [] : (p.db.prepare('select source,n from temp.wolfpack_snapshot_writes where n>0').all() as { source: string; n: number }[]).map(({ source, n }) => [source, n])),
    causes: () => ({ ...causes }),
    stop: () => {
      clearInterval(timer)
      for (const p of [...state.keys()]) forget(p)
    },
  }
}

// Serves a cached snapshot while the Pack's internal revision has not moved. When it moves the snapshot is rebuilt
// and hashed; the revision callers see only advances when the content differs, so writes that change nothing
// shown cost one build and no client fetch.
let snapshotStatsOf: (() => object) | undefined
export function snapshotStats() {
  return snapshotStatsOf?.() ?? null
}

// Window and full-history caches share one local lane. Leave time for I/O
// between synchronous rebuilds even when several workers fail in a row.
let fallbackTail: Promise<unknown> = Promise.resolve()
let fallbackResumeAt = 0
export function paceSnapshotFallback<T>(build: () => T): Promise<T> {
  const next = fallbackTail.then(async () => {
    await delay(Math.max(1, fallbackResumeAt - performance.now()))
    const start = performance.now()
    try {
      return build()
    } finally {
      const end = performance.now()
      fallbackResumeAt = end + Math.min(250, end - start)
    }
  })
  fallbackTail = next.catch(() => {})
  return next
}

type RemoteContent<S> = { value: S } | { patch: Partial<S>; removed: string[]; base: string }
type RemoteSnapshot<S> = { same: true } | ({ same: false; reads: Reads; hash: string; ms: number; bytes: number; token: string } & RemoteContent<S>)
type SnapshotRemote<P, S, M> = {
  prepare(p: P): M
  build(p: P, main: M, keep: string[], previous?: { token: string; moved?: string[] }): Promise<RemoteSnapshot<S>>
  onFallback(error: unknown): void
}

export function snapshotCache<P extends Watched, S extends object, M = never>(
  revisions: { current: (p: P) => number; version?: (p: P) => number; learn?: (p: P, reads: Reads) => boolean; writes?: (p: P) => Map<string, number>; outside?: (p: P) => number },
  build: (p: P) => S,
  { trustMs = 10_000, now = Date.now, remote }: { trustMs?: number; now?: () => number; remote?: SnapshotRemote<P, S, M> } = {},
) {
  type Entry = { internal: number | undefined; hash: string; served: number; value: S & { rev: number }; worker?: { token: string; outside: number; at: number } }
  const cache = new WeakMap<P, Entry>()
  const counts = { unchanged: 0, cache_hit: 0, built: 0, same: 0, warmed: 0, checked: 0, missed: 0, projection_hit: 0, projection_read: 0, worker: 0, worker_retry: 0, worker_behind: 0, worker_fallback: 0 }
  const changed = new Map<string, number>()
  const builds = new Map<string, { ms: number; bytes: number; at: number; count: number; totalMs: number }>()
  // What changed before each rebuild that produced the same snapshot: how often a source was involved, and how often it was the only one.
  const wasted = new Map<string, { rebuilds: number; alone: number; ms: number }>()
  const seen = new WeakMap<P, Map<string, number>>()
  // The last full build's queries and answers, for checking whether a write could have changed the snapshot.
  const recorded = new WeakMap<P, { recording: Recording; outside: number; at: number; ms: number }>()
  const keep = new Set<string>()
  // The first cache holds the snapshots clients follow; later ones serve full history.
  snapshotStatsOf ??= () => ({ ...counts, builds: Object.fromEntries(builds) })
  // The last revision settle announced, kept apart from the cache: a read may rebuild first, and settle still owes the event.
  const sent = new WeakMap<P, number>()

  function changes(p: P) {
    const writes = revisions.writes?.(p) ?? new Map<string, number>()
    const before = seen.get(p)
    const moved = [...writes].filter(([source, n]) => n !== (before?.get(source) ?? 0)).map(([source]) => source)
    return { writes, moved, outside: revisions.outside?.(p) ?? 0 }
  }

  function refresh(p: P): { entry: Entry; built: boolean } {
    let internal = revisions.current(p)
    const hit = cache.get(p)
    if (hit && hit.internal === internal) return { entry: hit, built: false }
    const { writes, moved, outside } = changes(p)
    seen.set(p, writes)
    const last = recorded.get(p)
    const same = !!hit && !!last && last.outside === outside && sameAnswers(p.db, last.recording, moved, Math.max(5, last.ms * 0.3)) === true
    // Answers that depend on the clock can drift without a write, so a snapshot is built in full at least this often while it changes.
    if (same && now() - last.at < trustMs) {
      counts.checked++
      hit.internal = internal
      return { entry: hit, built: false }
    }
    const written = totalChanges(p.db)
    const started = performance.now()
    const read = revisions.learn ? recordReads(p.db, () => build(p), keep) : { value: build(p), reads: new Map() as Reads, recording: undefined }
    // A build that wrote is not trusted under any revision, so the next request builds again.
    const clean = totalChanges(p.db) === written
    if (revisions.learn?.(p, read.reads) && clean) internal = revisions.current(p)
    const text = JSON.stringify(read.value)
    const hash = createHash('sha1').update(text).digest('hex')
    const ms = Math.round(performance.now() - started)
    if (clean && read.recording) recorded.set(p, { recording: read.recording, outside, at: now(), ms })
    else recorded.delete(p)
    return commit(p, hit, read.value, hash, ms, Buffer.byteLength(text), clean && revisions.current(p) === internal ? internal : undefined, moved, same)
  }

  // `asOf` is set when the Pack moved while the worker read: the snapshot holds every write up to that revision and
  // may miss later ones, so it answers only requests made by then and is never kept as current.
  async function refreshRemote(p: P, live: () => boolean): Promise<{ entry: Entry; built: boolean; asOf?: number }> {
    if (!remote) return refresh(p)
    const fallback = (error: unknown) => paceSnapshotFallback(() => {
      if (!live()) throw Error('Pack is no longer open')
      counts.worker_fallback++
      remote.onFallback(error)
      return refresh(p)
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!live()) throw Error('Pack is no longer open')
      let internal = revisions.current(p)
      const hit = cache.get(p)
      if (hit && hit.internal === internal) return { entry: hit, built: false }
      const version = revisions.version?.(p)
      const { writes, moved, outside } = changes(p)
      // Small projections which read live state or record a receipt stay on the owner thread.
      const main = recordReads(p.db, () => remote.prepare(p))
      if (revisions.version?.(p) !== version || revisions.current(p) !== internal) continue
      const last = hit?.worker
      const previous = last && {
        token: last.token,
        moved: last.outside === outside && now() - last.at < trustMs ? moved : undefined,
      }
      let result: RemoteSnapshot<S>
      try {
        result = await remote.build(p, main.value, [...keep], previous)
      } catch (error) {
        return fallback(error)
      }
      if (!live()) throw Error('Pack is no longer open')
      // Building again here would hold this thread for the whole build, and a busy Pack moves during most worker reads.
      const behind = revisions.current(p) !== internal
      if (behind) counts.worker_behind++
      if (result.same) {
        if (!hit) throw Error('Snapshot worker returned no initial snapshot')
        seen.set(p, writes)
        counts.checked++
        if (behind) return { entry: hit, built: false, asOf: internal }
        hit.internal = internal
        return { entry: hit, built: false }
      }
      for (const [table, columns] of main.reads) {
        result.reads.set(table, new Set([...(result.reads.get(table) ?? []), ...columns]))
      }
      if (revisions.learn?.(p, result.reads) && !behind) {
        if (revisions.version?.(p) !== version) {
          counts.worker_retry++
          continue
        }
        internal = revisions.current(p)
      }
      counts.worker++
      seen.set(p, writes)
      recorded.delete(p)
      let value: S
      if ('value' in result) value = result.value
      else {
        if (!hit || result.base !== last?.token) throw Error('Snapshot worker returned a patch without its base')
        value = { ...hit.value, ...result.patch }
        for (const key of result.removed) delete (value as Record<string, unknown>)[key]
      }
      const answer = commit(p, hit, value, result.hash, result.ms, result.bytes, behind ? undefined : internal, moved, false)
      answer.entry.worker = { token: result.token, outside, at: now() }
      return behind ? { ...answer, asOf: internal } : answer
    }
    return fallback(Error('Pack changed during worker read'))
  }

  function commit(p: P, hit: Entry | undefined, value: S, hash: string, ms: number, bytes: number, internal: number | undefined, moved: string[], same: boolean) {
    const total = builds.get(p.id)
    builds.set(p.id, { ms, bytes, at: Date.now(), count: (total?.count ?? 0) + 1, totalMs: (total?.totalMs ?? 0) + ms })
    const served = !hit ? 1 : hit.hash === hash ? hit.served : hit.served + 1
    const entry: Entry = { internal, hash, served, value: { ...value, rev: served } }
    cache.set(p, entry)
    counts.built++
    if (same && hit && hit.served !== served) counts.missed++
    if (hit && hit.served === served) {
      counts.same++
      for (const source of moved.length ? moved : ['other']) {
        if (source !== 'other') keep.add(source.split(/[ .]/)[0])
        const w = wasted.get(source) ?? { rebuilds: 0, alone: 0, ms: 0 }
        wasted.set(source, { rebuilds: w.rebuilds + 1, alone: w.alone + (moved.length > 1 ? 0 : 1), ms: w.ms + ms })
      }
    }
    if (!hit && !sent.has(p)) sent.set(p, served)
    return { entry, built: true }
  }

  function respond({ entry, built }: { entry: Entry; built: boolean }, known?: number): (S & { rev: number }) | { unchanged: true; rev: number } {
    if (known === entry.served) {
      counts.unchanged++
      return { unchanged: true, rev: entry.served }
    }
    if (!built) counts.cache_hit++
    return entry.value
  }

  function announce(p: P, entry: Entry): number | undefined {
    const last = sent.get(p)
    sent.set(p, entry.served)
    if (last === undefined || last === entry.served) return undefined
    changed.set(p.id, (changed.get(p.id) ?? 0) + 1)
    return entry.served
  }

  return {
    get(p: P, known?: number) {
      return respond(refresh(p), known)
    },
    schedule(o: {
      isOpen: (p: P) => boolean
      publish: (p: P, rev: number) => void
      onWarm: (p: P) => void
      onError: (error: unknown) => void
      pacing?: Parameters<typeof pacer<P>>[1]
    }) {
      type Build = { entry: Entry; built: boolean; asOf?: number }
      type Work = { warm?: boolean; settle?: boolean; done?: boolean; read?: PromiseWithResolvers<Build> }
      const pending = new Map<P, Work>()
      let stopped = false
      const active = new Map<P, Work>()
      const live = (p: P) => !stopped && o.isOpen(p)
      const queue = pacer((p: P) => {
        if (active.has(p)) return
        const work = pending.get(p)
        pending.delete(p)
        if (!o.isOpen(p)) {
          work?.read?.reject(Error('Pack is no longer open'))
          queue.forget(p)
          return
        }
        if (!work) return
        active.set(p, work)
        const resolve = (result: Build) => {
          if (!live(p)) throw Error('Pack is no longer open')
          if (work.settle) {
            const rev = announce(p, result.entry)
            if (rev !== undefined) o.publish(p, rev)
            if (result.asOf !== undefined) workFor(p).settle = true
          } else if (work.warm && result.built) counts.warmed++
          work.done = true
          work.read?.resolve(result)
        }
        const reject = (error: unknown) => {
          work.read?.reject(error)
          if (!stopped && (work.warm || work.settle)) o.onError(error)
        }
        const finish = () => {
          active.delete(p)
          if (work.warm && live(p)) o.onWarm(p)
          if (pending.has(p) && !stopped) queue.request(p)
        }
        if (remote) {
          void refreshRemote(p, () => live(p)).then(resolve).catch(reject).finally(finish)
        } else {
          try { resolve(refresh(p)) } catch (error) { reject(error) } finally { finish() }
        }
      }, { restAfter: 1, ...o.pacing })
      function workFor(p: P): Work {
        const work = pending.get(p) ?? {}
        pending.set(p, work)
        return work
      }
      return {
        request(p: P, kind: 'warm' | 'settle') {
          if (stopped) return
          workFor(p)[kind] = true
          queue.request(p)
        },
        async read(p: P, known?: number) {
          if (stopped) throw Error('Runtime is shutting down')
          if (!o.isOpen(p)) throw Error('Pack is no longer open')
          // A reader is never shown less than was committed when it asked.
          const need = revisions.current(p)
          for (;;) {
            if (stopped) throw Error('Runtime is shutting down')
            if (!o.isOpen(p)) throw Error('Pack is no longer open')
            const hit = cache.get(p)
            if (hit && hit.internal === revisions.current(p)) return respond({ entry: hit, built: false }, known)
            // Misses join the same paced rebuild as invalidations. Only a fresh
            // hit bypasses the queue.
            const running = active.get(p)
            const work = running && !running.done ? running : workFor(p)
            const read = work.read ??= Promise.withResolvers<Build>()
            if (!active.has(p)) queue.request(p)
            const result = await read.promise
            if (result.asOf === undefined || result.asOf >= need) return respond(result, known)
          }
        },
        stop() {
          stopped = true
          queue.stop()
          for (const work of pending.values()) work.read?.reject(Error('Runtime is shutting down'))
          pending.clear()
          for (const work of active.values()) work.read?.reject(Error('Runtime is shutting down'))
          active.clear()
        },
      }
    },
    // A small read-only view of the same snapshot need not rebuild the whole Pack.
    // When the full snapshot is not current, cache its equivalent narrow read at the
    // observed internal revision, not at the last revision published to clients.
    project<V>(select: (value: S) => V, fallback: (p: P) => V) {
      const projected = new WeakMap<P, { internal: number; value: V }>()
      return (p: P) => {
        const internal = revisions.current(p)
        const hit = projected.get(p)
        if (hit?.internal === internal) {
          counts.projection_hit++
          return hit.value
        }
        const snapshot = cache.get(p)
        const fresh = snapshot?.internal === internal
        if (fresh) counts.projection_hit++
        else counts.projection_read++
        const value = fresh ? select(snapshot.value) : fallback(p)
        if (revisions.current(p) === internal) projected.set(p, { internal, value })
        return value
      }
    },
    warm(p: P) {
      if (refresh(p).built) counts.warmed++
    },
    // Rebuild after the internal revision moved; returns the new revision when the content changed.
    settle(p: P): number | undefined {
      return announce(p, refresh(p).entry)
    },
    counts: () => ({ ...counts }),
    wasted: (limit = 15) => Object.fromEntries([...wasted].sort(([, a], [, b]) => b.ms - a.ms).slice(0, limit)),
    changed: () => Object.fromEntries(changed),
  }
}

// A busy Pack keeps its own cooldown. Ready rebuilds yield between Packs so
// one revision poll cannot run every synchronous snapshot before serving I/O.
export function pacer<K>(fn: (key: K) => void, o: {
  min?: number
  max?: number
  // Rest after background work across all keys, in proportion to its measured cost.
  restAfter?: number
  now?: () => number
  later?: (run: () => void, ms: number) => (() => void) | void
  defer?: (run: () => void) => (() => void) | void
} = {}) {
  const min = o.min ?? 250, max = o.max ?? 5000, now = o.now ?? (() => performance.now())
  const later = o.later ?? ((run, ms) => {
    const timer = setTimeout(run, ms).unref()
    return () => clearTimeout(timer)
  })
  const defer = o.defer ?? ((run) => {
    const immediate = setImmediate(run).unref()
    return () => clearImmediate(immediate)
  })
  const last = new Map<K, { end: number; cost: number }>()
  const pending = new Map<K, { cancel?: () => void }>()
  const ready = new Set<K>()
  let queued = false, stopped = false
  let restUntil = -Infinity
  let cancelTurn: (() => void) | void

  const schedule = () => {
    if (queued || !ready.size) return
    queued = true
    const run = () => {
      queued = false
      cancelTurn = undefined
      const next = ready.values().next()
      if (next.done) return
      const key = next.value
      ready.delete(key)
      const request = pending.get(key)
      const start = now()
      try {
        fn(key)
      } finally {
        const end = now()
        restUntil = end + Math.min(max, (end - start) * (o.restAfter ?? 0))
        if (pending.get(key) === request) {
          pending.delete(key)
          last.set(key, { end, cost: end - start })
        }
        schedule()
      }
    }
    const wait = restUntil - now()
    cancelTurn = wait > 0 ? later(() => { cancelTurn = defer(run) }, wait) : defer(run)
  }
  const forget = (key: K) => {
    pending.get(key)?.cancel?.()
    pending.delete(key)
    ready.delete(key)
    last.delete(key)
  }
  return {
    request(key: K) {
      if (stopped || pending.has(key)) return
      const request: { cancel?: () => void } = {}
      pending.set(key, request)
      const previous = last.get(key)
      const wait = previous ? Math.min(max, Math.max(min, 2 * previous.cost)) - (now() - previous.end) : 0
      const enqueue = () => {
        if (pending.get(key) !== request) return
        ready.add(key)
        schedule()
      }
      if (wait <= 0) enqueue()
      else request.cancel = later(enqueue, wait) || undefined
    },
    forget,
    stop() {
      stopped = true
      cancelTurn?.()
      cancelTurn = undefined
      for (const key of pending.keys()) forget(key)
      last.clear()
    },
  }
}
