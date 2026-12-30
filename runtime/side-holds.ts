import type { Pack } from './store.ts'

// One writer for a pull request, in both directions. While an open side session works on it, no repair starts on it. A
// stuck session lets go, so repairs take over again until it has something new.

/**
 * What an open side session works on, from saved facts: its subject, the pull request it last changed, and those whose
 * commits, checks or reviews its latest wait follows. One it only waits to see merged or closed is somebody else's.
 */
const worksOn = `select id side,subject url from side_sessions where closed is null and subject is not null
  union select s.id,lower(r.value) from side_sessions s join side_calls c on c.invocation=(select x.invocation from side_calls x
      where x.side=s.id and (x.tool in ('github.pr','github.pull_request') or x.tool glob 'github.pr_*') and x.effect is not null and x.outcome='ok' order by x.at desc,x.rowid desc limit 1)
    join kit_provenance v on v.invocation=c.invocation, json_each(v.refs) r where s.closed is null and r.value like 'https://github.com/%/pull/%'
  union select s.id,lower(g.url) from side_sessions s join side_waits w on w.id=(select max(id) from side_waits where side=s.id),
      json_each(w.conditions) c join github_watches g on g.id=json_extract(c.value,'$.watch')
    where s.closed is null and exists(select 1 from json_each(c.value,'$.changes') where value in ('head','checks','review','comment'))`

const holding = `select s.id,s.thread,o.url from side_sessions s join (${worksOn}) o on o.side=s.id
  where exists(select 1 from owner_inputs where key='side-sessions' and value='on')
    and not exists(select 1 from side_waits w where w.side=s.id and w.ended is null and w.stuck=1)`

/** The side session that holds a pull request now. */
export const sideHolding = (p: Pack, url: string) =>
  p.rows(holding + ' and o.url=? limit 1', url.toLowerCase())[0] as { id: string; thread: string } | undefined

const repairing = `select 1 from tasks t join github_watches w on w.id in
    (select watch from watch_care_jobs where task=t.id union select watch from issue_batch_repairs where task=t.id)
  where t.state='running' and lower(w.url)`

/** Whether a repair works now on the pull request a call names or, when it names none, on one this session works on. */
export const repairOn = (p: Pack, side: { id: string }, named?: string) =>
  (named
    ? p.rows(repairing + '=? limit 1', named.toLowerCase())
    : p.rows(`${repairing} in (select url from (${worksOn}) where side=?) limit 1`, side.id)
  ).length > 0

/** Another open session that has this subject, or a pull request this one waited for, as its own. */
export const sideOfPull = (p: Pack, side: { id: string }, subject: string | null) =>
  p.rows(
    `select o.goal from side_sessions o where o.closed is null and o.id!=?1 and (o.subject=?2 or o.subject in
      (select lower(g.url) from side_waits w, json_each(w.conditions) c join github_watches g on g.id=json_extract(c.value,'$.watch')
        where w.side=?1)) limit 1`,
    side.id,
    subject,
  )[0] as { goal: string } | undefined

/** Repairs that keep their place in the queue until the side session is done. */
export const heldRepairs = `select j.task from (${holding}) held join github_watches w on w.url=held.url collate nocase
  join (select watch,task from watch_care_jobs union all select watch,task from issue_batch_repairs) j on j.watch=w.id`

/** Where work about a side session's pull request goes when it is not its own: the chat that started it. */
export const mainChatOf = (p: Pack, thread: string): string =>
  p.rows('select parent from side_sessions where thread=?', thread)[0]?.parent ?? thread
