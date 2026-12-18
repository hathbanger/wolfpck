import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export type AuditEntry = { seq: number; at: number; device: string | null; event: string; detail: Record<string, string | number | boolean | null>; hash: string }
export type Audit = ReturnType<typeof audit>

const genesis = '0'.repeat(64)
const digest = (prev: string, e: Omit<AuditEntry, 'hash'>) =>
  createHash('sha256').update(prev + '\n' + JSON.stringify([e.seq, e.at, e.device, e.event, e.detail])).digest('hex')

export function audit(file: string, now = Date.now) {
  const db = new DatabaseSync(file)
  db.exec(`
    pragma journal_mode = wal;
    pragma busy_timeout = 5000;
    create table if not exists audit_log (
      seq integer primary key, at integer not null, device text, event text not null,
      detail text not null, prev text not null, hash text not null);
  `)
  const row = (r: any): AuditEntry => ({ seq: r.seq, at: r.at, device: r.device, event: r.event, detail: JSON.parse(r.detail), hash: r.hash })
  const head = () => (db.prepare('select seq, hash from audit_log order by seq desc limit 1').get() as { seq: number; hash: string } | undefined) ?? { seq: 0, hash: genesis }

  return {
    record(event: string, device: string | null, detail: AuditEntry['detail'] = {}) {
      const last = head()
      const entry = { seq: last.seq + 1, at: now(), device, event, detail }
      const hash = digest(last.hash, entry)
      db.prepare('insert into audit_log (seq, at, device, event, detail, prev, hash) values (?, ?, ?, ?, ?, ?, ?)')
        .run(entry.seq, entry.at, device, event, JSON.stringify(detail), last.hash, hash)
      return { ...entry, hash }
    },
    list(after = 0, limit = 200) {
      return db.prepare('select * from audit_log where seq > ? order by seq limit ?').all(after, Math.min(Math.max(1, limit), 1000)).map(row)
    },
    head,
    verify(): { ok: true; count: number } | { ok: false; seq: number } {
      let prev = genesis,
        count = 0
      for (const r of db.prepare('select * from audit_log order by seq').iterate() as Iterable<any>) {
        const e = row(r)
        if (r.prev !== prev || digest(prev, e) !== e.hash || e.seq !== count + 1) return { ok: false, seq: e.seq }
        prev = e.hash
        count++
      }
      return { ok: true, count }
    },
    close: () => db.close(),
  }
}
