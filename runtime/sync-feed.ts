import type { Pack } from './store.ts'

export const syncRetention = 100_000

const watched: [table: string, kind: string, key: string, ops: string[]][] = [
  ['events', 'event', 'id', ['insert', 'update', 'delete']],
  ['hidden_messages', 'event', 'event', ['insert', 'delete']],
  ['tasks', 'task', 'id', ['insert', 'update']],
  ['cards', 'card', 'id', ['insert', 'update']],
  ['conversation_work', 'work', 'task', ['insert', 'update']],
  ['conversation_work_events', 'work', 'task', ['insert']],
  ['conversation_deliveries', 'work', 'task', ['insert', 'update']],
  ['task_thoughts', 'work', 'task', ['insert']],
  ['conversation_turns', 'turn', 'id', ['insert', 'update']],
  ['live_messages', 'live', 'id', ['insert', 'update']],
]

export const syncFeedSchema = `create table if not exists sync_log(seq integer primary key autoincrement, kind text not null, key text not null);` +
  watched.flatMap(([table, kind, key, ops]) => ops.map(op =>
    `create trigger if not exists sync_${table}_${op} after ${op} on ${table} begin
      insert into sync_log(kind,key) values('${kind}',${op === 'delete' ? 'old' : 'new'}.${key}); end;`)).join('\n')

export function syncSeq(p: Pack): number {
  return p.one('select coalesce(max(seq),0) seq from sync_log').seq
}

export type SyncKeys = { seq: number; reset: boolean; keys: Record<string, string[]> }

export function syncKeys(p: Pack, since: number, limit = 5000): SyncKeys {
  const seq = syncSeq(p)
  const oldest = p.one('select min(seq) oldest from sync_log').oldest as number | null
  if (since > seq || (oldest !== null && since < oldest - 1) || (oldest === null && since < seq))
    return { seq, reset: true, keys: {} }
  const rows = p.rows('select seq,kind,key from sync_log where seq>? order by seq limit ?', since, limit)
  if (rows.some(row => row.kind === 'conversationMode')) return { seq, reset: true, keys: {} }
  const keys: Record<string, Set<string>> = {}
  for (const row of rows) (keys[row.kind] ??= new Set()).add(row.key)
  return {
    seq: rows.length === limit ? rows.at(-1)!.seq : seq,
    reset: false,
    keys: Object.fromEntries(Object.entries(keys).map(([kind, set]) => [kind, [...set]])),
  }
}

export function pruneSyncLog(p: Pack) {
  p.run('delete from sync_log where seq <= ?', syncSeq(p) - syncRetention)
}
