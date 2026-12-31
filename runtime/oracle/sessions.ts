import { randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'

export type OracleSession = { thread: string; kind: 'original' | 'new' | 'fork'; working: boolean }
const strategistThreads = 'select thread from oracle union all select thread from oracle_sessions'

export function isStrategistThread(p: Pack, thread: string) {
  return p.rows(`select 1 from (${strategistThreads}) where thread=?`, thread).length > 0
}

export function strategistThread(p: Pack, thread?: string) {
  if (thread === undefined) return p.one('select thread from oracle').thread as string
  if (!isStrategistThread(p, thread)) throw Error('This Oracle session was not found.')
  return thread
}

const working = "state in ('queued','running')"
export const sessionWorking = (p: Pack, thread: string) =>
  p.rows(`select 1 from tasks where thread=? and ${working} limit 1`, thread).length > 0

export function oracleSessions(p: Pack): OracleSession[] {
  return p
    .rows(
      `select s.thread, s.kind, exists(select 1 from tasks t where t.thread=s.thread and ${working}) working
    from (select thread, 'original' kind, 0 seq from oracle union all
          select thread, case when source is null then 'new' else 'fork' end, rowid from oracle_sessions) s
    order by s.seq`,
    )
    .map((row) => ({ thread: row.thread, kind: row.kind, working: !!row.working }))
}

export const isOracleFork = (p: Pack, thread: string) =>
  p.rows('select 1 from oracle_sessions where thread=? and source is not null', thread).length > 0

// Keep event IDs, not copied text or tasks, so source visibility and provenance still apply.
// Bind the session thread twice: once for its own events and once for its inherited events.
export const oracleSessionHistory = `(thread=? or rowid in (
  select inherited.rowid from oracle_fork_events f join events inherited on inherited.id=f.event where f.thread=?
))`

/** Called in the same transaction that takes the snapshot, through the latest settled message. */
export function startOracleSession(p: Pack, request: string, source?: string) {
  const prior = p.rows('select thread,source from oracle_sessions where request=?', request)[0]
  if (prior) {
    if (prior.source !== (source ?? null)) throw Error('That session request already used a different source.')
    return prior.thread as string
  }
  if (source !== undefined) {
    strategistThread(p, source)
    if (sessionWorking(p, source)) throw Error('Wait for the Oracle to finish or stop its reply before forking.')
  }
  const { member, thread: original } = p.one('select member,thread from oracle')
  const { binding } = p.one('select binding from threads where id=?', original)
  const thread = randomUUID()
  p.run('insert into threads(id,owner,binding) values(?,?,?)', thread, member, binding)
  p.run('insert into oracle_sessions(thread,request,source) values(?,?,?)', thread, request, source ?? null)
  if (source !== undefined) {
    p.run(
      `insert into oracle_fork_events(thread,event)
       select ?,id from events where ${oracleSessionHistory}
         and kind in ('text','error') and author in ('owner','system',?)`,
      thread,
      source,
      source,
      member,
    )
  }
  return thread
}
