import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { HttpError } from './http.ts'

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'

export type TableStat = { name: string; rows: number; columns: number; breakdown?: Record<string, number> }
export type PackStat = {
  id: string
  name: string
  icon?: string
  paused: boolean
  bytes: { db: number; wal: number; total: number }
  rows: number
  tables: TableStat[]
  scannedMs: number
}

export function folderBytes(dir: string, limit = 200_000) {
  let total = 0
  let seen = 0
  const stack = [dir]
  while (stack.length && seen < limit) {
    const d = stack.pop()!
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      seen++
      const p = join(d, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile())
        try {
          total += lstatSync(p).size
        } catch {}
    }
  }
  return total
}

const size = (file: string) => (existsSync(file) ? statSync(file).size : 0)

export function packStats(packsDir: string, ttl = 15_000) {
  const cache = new Map<string, { at: number; stat: PackStat }>()

  function open(id: string) {
    if (!uuid.test(id)) throw new HttpError(404, 'No such Pack')
    const file = join(packsDir, id, 'state.sqlite')
    if (!existsSync(file)) throw new HttpError(404, 'No such Pack')
    return new DatabaseSync(file, { readOnly: true })
  }

  function scan(id: string): PackStat {
    const started = performance.now()
    const db = open(id)
    try {
      db.exec('pragma query_only = 1')
      const pack = (db.prepare('select * from pack').get() ?? {}) as { name?: string; icon?: string; paused?: number }
      const names = (db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all() as { name: string }[]).map((r) => r.name)
      const tables = names.map((name) => {
        const columns = db.prepare(`pragma table_info(${quote(name)})`).all() as { name: string }[]
        const rows = Number((db.prepare(`select count(*) n from ${quote(name)}`).get() as { n: number }).n)
        const by = columns.find((c) => c.name === 'status' || c.name === 'state')
        const breakdown =
          by && rows
            ? Object.fromEntries(
                (db.prepare(`select coalesce(${quote(by.name)}, '(none)') k, count(*) n from ${quote(name)} group by 1 order by 2 desc limit 24`).all() as { k: unknown; n: number }[]).map(
                  (r) => [String(r.k), Number(r.n)],
                ),
              )
            : undefined
        return { name, rows, columns: columns.length, ...(breakdown ? { breakdown } : {}) }
      })
      const dir = join(packsDir, id)
      return {
        id,
        name: pack.name ?? id,
        icon: pack.icon,
        paused: !!pack.paused,
        bytes: { db: size(join(dir, 'state.sqlite')), wal: size(join(dir, 'state.sqlite-wal')), total: folderBytes(dir) },
        rows: tables.reduce((n, t) => n + t.rows, 0),
        tables,
        scannedMs: performance.now() - started,
      }
    } finally {
      db.close()
    }
  }

  function ids() {
    if (!existsSync(packsDir)) return []
    return readdirSync(packsDir).filter((id) => uuid.test(id) && existsSync(join(packsDir, id, 'state.sqlite')))
  }

  function stat(id: string, fresh = false) {
    const hit = cache.get(id)
    if (!fresh && hit && Date.now() - hit.at < ttl) return hit.stat
    const s = scan(id)
    cache.set(id, { at: Date.now(), stat: s })
    return s
  }

  return {
    ids,
    stat,
    all(fresh = false) {
      return ids().flatMap((id) => {
        try {
          return [stat(id, fresh)]
        } catch {
          return []
        }
      })
    },
    columns(id: string, table: string) {
      const db = open(id)
      try {
        return db.prepare(`pragma table_info(${quote(table)})`).all() as { name: string; type: string; notnull: number; pk: number }[]
      } finally {
        db.close()
      }
    },
    query(id: string, sql: string, limit = 500) {
      const text = sql.trim().replace(/;\s*$/, '')
      if (!/^(select|with|explain)\b/i.test(text) || /;/.test(text) || /\b(attach|detach|load_extension|pragma|vacuum|readfile|writefile)\b/i.test(text))
        throw new HttpError(400, 'Only a single read-only SELECT, WITH or EXPLAIN statement is allowed')
      const db = open(id)
      try {
        db.exec('pragma query_only = 1')
        const started = performance.now()
        const statement = db.prepare(text)
        const rows: Record<string, unknown>[] = []
        let truncated = false
        for (const row of statement.iterate() as Iterable<Record<string, unknown>>) {
          if (rows.length >= limit) {
            truncated = true
            break
          }
          rows.push(
            Object.fromEntries(
              Object.entries(row).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? `<${v.length} bytes>` : v]),
            ),
          )
        }
        return { columns: statement.columns().map((c) => c.name), rows, truncated, ms: performance.now() - started }
      } catch (e) {
        if (e instanceof HttpError) throw e
        throw new HttpError(400, e instanceof Error ? e.message : String(e))
      } finally {
        db.close()
      }
    },
  }
}

export type PackStats = ReturnType<typeof packStats>
