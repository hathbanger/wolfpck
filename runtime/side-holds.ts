import type { Pack } from './store.ts'

// One writer for a pull request, in both directions. While an open side session has it as its subject, no repair starts
// on it. A stuck session lets go, so repairs take over again until it has something new.

const holding = `select s.id,s.thread,s.subject from side_sessions s
  where s.closed is null and s.subject is not null
    and exists(select 1 from owner_inputs where key='side-sessions' and value='on')
    and not exists(select 1 from side_waits w where w.side=s.id and w.ended is null and w.stuck=1)`

/** The side session that holds a pull request now. */
export const sideHolding = (p: Pack, url: string) =>
  p.rows(holding + ' and s.subject=?', url.toLowerCase())[0] as { id: string; thread: string } | undefined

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
export const heldRepairs = `select j.task from (${holding}) held join github_watches w on w.url=held.subject collate nocase
  join (select watch,task from watch_care_jobs union all select watch,task from issue_batch_repairs) j on j.watch=w.id`

/** Where work about a side session's pull request goes when it is not its own: the chat that started it. */
export const mainChatOf = (p: Pack, thread: string): string =>
  p.rows('select parent from side_sessions where thread=?', thread)[0]?.parent ?? thread
