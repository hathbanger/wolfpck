import { answerable } from './answerable.ts'
import type { PackSnapshot } from './pack-snapshot.ts'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { routineChatState } from './routines.ts'

const routineUpdates = `SELECT e.id, r.routine AS source, null AS number, null AS url, null AS title
        FROM routine_runs r JOIN tasks t ON t.id=r.task JOIN events e ON e.task=t.id AND e.thread=t.thread
        WHERE r.outcome IN ('attention','failed') AND e.kind='text' AND e.author=t.owner AND json_type(e.body,'$.routine')='text'
          AND e.thread IN (SELECT id FROM active_threads) AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.event=e.id)
        UNION ALL
        SELECT e.id,'github.watch',w.number,w.url,json_extract(w.snapshot,'$.title')
        FROM github_watch_checks x JOIN github_watches w ON w.id=x.watch JOIN events e ON e.task=x.task AND e.thread=w.thread
        WHERE e.kind='text' AND e.author=w.member AND e.thread IN (SELECT id FROM active_threads)
          AND NOT coalesce(json_extract(e.body,'$.reviewReady'),0)
          AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.event=e.id)
        UNION ALL
        SELECT e.id,'pack.win',null,null,null FROM events e join active_threads h on h.id=e.thread
        where e.kind='text' and (json_extract(e.body,'$.residentWin')=1 or json_extract(e.body,'$.issueBatchWin')=1)
          and not exists(select 1 from hidden_messages m where m.event=e.id)
`

// The notification timer needs only enrolled ready PRs, never the historical Inbox feed.
const readySource = `FROM watch_review_ready r JOIN review_ready_policy policy ON policy.consent=r.consent
        JOIN github_watches w ON w.id=r.watch JOIN watch_care c ON c.watch=w.id
        JOIN events e ON e.id=r.decision_event JOIN active_threads h ON h.id=e.thread
        WHERE r.decision LIKE 'Review requested:%' AND w.status='watching' AND w.error IS NULL
          AND json_extract(w.snapshot,'$.head')=r.head AND json_extract(w.snapshot,'$.draft')=0
          AND NOT EXISTS(SELECT 1 FROM hidden_messages m WHERE m.event=e.id)`
const readyUpdates = `select e.id,'github.review-ready',w.number,w.url,json_extract(w.snapshot,'$.title') ${readySource}`
function updates(p: Pack, includeReady = true) {
  const query = includeReady ? routineUpdates + ' union all ' + readyUpdates : routineUpdates
  if (!p.rows("select 1 from sqlite_master where type='view' and name='workshop_inbox_updates'").length) return query
  return query + ` union all select e.id,'workshop.release',null,null,json_extract(e.body,'$.skillRelease')
    from workshop_inbox_updates n join events e on e.id=n.event where not exists(select 1 from hidden_messages h where h.event=e.id)`
}
export function inboxUpdates(p: Pack) {
  return p.rows(
    `select u.*,r.event is not null reviewed from (${updates(p)}) u left join inbox_reviewed r on r.event=u.id`,
  ) as PackSnapshot['inboxUpdates']
}
export type PackNotificationItem = {
  id: string
  thread: string
  kind: 'update' | 'card' | 'approval' | 'report' | 'review'
}

export function pendingNotificationItems(p: Pack): PackNotificationItem[] {
  const notices = routineChatState(p).notices
  const unread = p.rows(`
    select distinct u.id,u.source,e.task,e.thread from (${updates(p,false)}) u
    join events e on e.id=u.id
    where (u.source!='workshop.release' or json_extract(e.body,'$.workshopWin') is not null)
    and not exists(select 1 from inbox_reviewed r where r.event=u.id)
    order by e.rowid desc
  `).filter(row => ['github.watch','workshop.release','pack.win'].includes(row.source) ||
    (notices[row.task] && !notices[row.task].recoveredAt))
  const items = new Map<string, PackNotificationItem>()
  for (const { id, thread } of unread) items.set(id, { id, thread, kind:'update' })
  return [...items.values(), ...pendingDecisions(p)]
}

export function pendingDecisions(p: Pack, window?: { after: number; end: number }): PackNotificationItem[] {
  const decisions = p.rows(`
    select e.id,e.thread,e.kind from events e
    join active_threads h on h.id=e.thread join tasks t on t.id=e.task
    left join cards c on e.kind='card' and json_extract(e.body,'$.id')=c.id
    left join operations o on e.kind='approval' and json_extract(e.body,'$.id')=o.id
    left join reports r on e.kind='report' and json_extract(e.body,'$.id')=r.id
    where e.kind in ('card','approval','report')
      and not exists(select 1 from hidden_messages m where m.event=e.id)
      ${window ? 'and e.rowid>? and e.rowid<=? and h.peer is null' : ''}
      and (
        (c.state='pending' and ${answerable} and
         (not coalesce(json_extract(c.scope,'$.assignmentQuestion'),0) or
          case when json_extract(c.scope,'$.originThread') is not null
          then e.thread=json_extract(c.scope,'$.originThread')
          else t.parent is null or t.thread!=e.thread end))
        or (o.state='pending' and (t.state='waiting_for_approval' or o.kind='coding.edit'))
        or (r.status='proposed' and t.state='review_pending' and
            not exists(select 1 from consultations where child=r.task))
      )
    order by e.rowid desc
  `, ...(window ? [window.after, window.end] : [])).map(({ id, thread, kind }) => ({ id, thread, kind }))
  const ready = p.rows(`select e.id,e.thread ${readySource}
    and not exists(select 1 from inbox_reviewed r where r.event=e.id)
    ${window ? 'and e.rowid>? and e.rowid<=?' : ''}
    order by e.rowid desc`, ...(window ? [window.after,window.end] : []))
  return [...decisions,...ready.map(({id,thread})=>({id,thread,kind:'review' as const}))]
}
// The sidebar count and bulk action must use the same Workshop inbox membership.
const unreadWorkshopUpdates = `select n.event from workshop_inbox_updates n
  where not exists(select 1 from inbox_reviewed r where r.event=n.event)
  and not exists(select 1 from hidden_messages h where h.event=n.event)`

export function countWorkshopUpdates(w: Pack): number {
  return w.one(`select count(*) n from (${unreadWorkshopUpdates})`).n
}

export function markWorkshopUpdatesRead(w: Pack, key: string) {
  return w.tx(() => {
    const receipt = `workshop-updates-read:${key}`
    if (!w.rows('select 1 from commands where id=?', receipt).length) {
      w.run(`insert or ignore into inbox_reviewed(event) ${unreadWorkshopUpdates}`)
      w.run('insert into commands values(?,?)', receipt, 'read')
    }
    return { unread: countWorkshopUpdates(w) }
  })
}

export function pendingNotifications(p: Pack) {
  return pendingNotificationItems(p).length
}
export function reviewUpdates(p: Pack, events: unknown, reviewed: unknown) {
  const ids = JSON.stringify(z.array(z.uuid()).min(1).max(25).parse(events))
  if (z.boolean().parse(reviewed))
    p.run(
      `insert or ignore into inbox_reviewed select id from (${updates(p)}) where id in(select value from json_each(?))`,
      ids,
    )
  else
    p.run(
      'delete from inbox_reviewed where event in(select value from json_each(?))',
      ids,
    )
  return true
}
