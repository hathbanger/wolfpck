import { changesLeft, noteChangeRequests } from '../review-verdicts.ts'
import { heldBy } from '../side-holds.ts'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'

// What stands between a pull request and its merge inside Wolfpack itself. Nothing here decides whether it may merge.

/**
 * Feedback nobody has dealt with, as links. A remark in a review or a comment has no thread that could be resolved, so
 * it stays until the job or the side quest that had it reports it handled.
 */
export function feedbackLeft(p: Pack, w: Row, s: Row): string[] {
  const saved = String(p.rows('select feedback from watch_care where watch=?', w.id)[0]?.feedback ?? '')
  const handedOver = (s.openThreads ?? []).some(
    (thread: Row) => thread.disposition === 'access' && thread.url.toLowerCase() === saved.toLowerCase(),
  )
  const links = [...(saved && !handedOver ? [saved] : []), ...changesLeft(p, w, s.head).map(({ link }) => link)]
  return [...new Set(links)]
}

/** Of that, what no follow-up has worked on. */
export const unworkedFeedback = (p: Pack, w: Row, s: Row) =>
  feedbackLeft(p, w, s).filter(
    (link) =>
      !p.rows(
        'select 1 from watch_care_jobs j join tasks t on t.id=j.task where j.watch=? and j.feedback=? and t.epoch>0',
        w.id,
        link,
      ).length,
  )

/** The latest reading of a pull request, whichever check made it. */
export const latestReading = (p: Pack, w: Row): Row =>
  JSON.parse(
    p.rows(
      `select l.snapshot from watch_live l join github_watches w on w.id=l.watch
        where w.id=? and l.generation=w.generation and l.observed>w.checked`,
      w.id,
    )[0]?.snapshot ?? w.snapshot,
  )

/** The feedback on every pull request an open side quest holds, with the watch it came through. */
export const heldFeedback = (p: Pack, side: string) =>
  p
    .rows(
      `select w.* from github_watches w join watch_care c on c.watch=w.id where w.status='watching'
        and lower(w.url) in (select value from json_each(?))`,
      JSON.stringify(heldBy(p, side)),
    )
    .map((w) => ({ watch: w.id as string, url: w.url as string, links: feedbackLeft(p, w, latestReading(p, w)) }))
    .filter(({ links }) => links.length > 0)

/** Of that, what this side quest has not been told yet. */
export const untoldFeedback = (p: Pack, side: string) =>
  heldFeedback(p, side).flatMap(({ watch, links }) =>
    links.filter((link) => !told(p, side, watch, link)).map((link) => ({ watch, link })),
  )

const told = (p: Pack, side: string, watch: string, link: string) =>
  p.rows('select 1 from side_feedback where side=? and watch=? and link=?', side, watch, link).length > 0

export function noteTold(p: Pack, side: string, feedback: { watch: string; link: string }[], now = Date.now()) {
  for (const { watch, link } of feedback)
    p.run('insert or ignore into side_feedback(side,watch,link,at) values(?,?,?,?)', side, watch, link, now)
}

/** What it should deal with before it sleeps. Each link comes up once. */
export function remindFeedback(p: Pack, side: string) {
  const left = heldFeedback(p, side).flatMap(({ watch, links }) => links.map((link) => ({ watch, link })))
  noteTold(p, side, left)
  return left
    .filter(
      ({ watch, link }) =>
        p.run(
          'update side_feedback set reminded=1 where side=? and watch=? and link=? and reminded=0',
          side,
          watch,
          link,
        ).changes,
    )
    .map(({ link }) => link)
}

/** It goes to sleep without having dealt with what it was told. A follow-up does that instead, now. */
export function passFeedback(p: Pack, side: string, now = Date.now()) {
  for (const { watch, links } of heldFeedback(p, side))
    for (const link of links)
      if (p.run('update side_feedback set passed=1 where side=? and watch=? and link=?', side, watch, link).changes)
        p.run('update github_watches set next_at=min(next_at,?) where id=?', now, watch)
}

/** Feedback somebody dealt with no longer keeps a side quest from having its pull request again. */
export function returnHold(p: Pack, w: Row, s: Row) {
  if (!p.rows('select 1 from side_feedback where watch=? and passed=1 limit 1', w.id).length) return
  p.run(
    'delete from side_feedback where watch=? and passed=1 and link not in (select value from json_each(?))',
    w.id,
    JSON.stringify(feedbackLeft(p, w, s)),
  )
}

export const feedbackNote = (links: string[]) =>
  `Feedback on the pull request you have is yours to deal with: ${links.join(' ')}. Its merge waits for that. ` +
  'Record it with github.watch (action report, target the pull request, disposition handled, note what you did).'

/** The side quest says it dealt with the feedback it was told about. What came after stays open. */
export function settleHeldFeedback(
  p: Pack,
  side: string,
  w: Row,
  s: Row,
  task: string,
  note: string,
  now = Date.now(),
) {
  const links = feedbackLeft(p, w, s)
  const mine = links.filter((link) => told(p, side, w.id, link))
  for (const link of mine) p.run("update watch_care set feedback='' where watch=? and feedback=?", w.id, link)
  noteChangeRequests(
    p,
    w.id,
    changesLeft(p, w, s.head).filter(({ link }) => mine.includes(link)),
    task,
  )
  if (mine.length)
    p.run(
      'insert into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
      w.id,
      `handled:${side}:${now}`,
      `The side quest dealt with ${mine.join(' ')}. ${note}`,
      now,
    )
  p.run('update github_watches set next_at=min(next_at,?) where id=?', now, w.id)
  return links.filter((link) => !mine.includes(link))
}

/** Notes that this queued follow-up, or the one made next for this commit, is all an approved merge still waits for. */
export function noteMergeWait(p: Pack, watch: string, consent: string, task: string, head: string) {
  p.run(
    'insert or replace into merge_waits(watch,consent,task,head,at) values(?,?,?,?,?)',
    watch,
    consent,
    task,
    head,
    Date.now(),
  )
}
export const nameMergeWait = (p: Pack, watch: string, task: string, head: string) =>
  p.run("update merge_waits set task=? where watch=? and head=? and task=''", task, watch, head)
export const endMergeWait = (p: Pack, watch: string) => p.run('delete from merge_waits where watch=?', watch)

/** SQL: whether a queued repair alone holds up a merge that is still on, at the commit the pull request has now. */
export const holdsApprovedMerge = (task: string) => `exists(select 1 from merge_waits mw
  join watch_merge mm on mm.watch=mw.watch and mm.consent=mw.consent
  join watch_care mc on mc.watch=mw.watch and mc.task=mw.task
  join github_watches gw on gw.id=mw.watch and gw.status='watching'
  where mw.task=${task} and mw.head=json_extract(coalesce((select l.snapshot from watch_live l
    where l.watch=gw.id and l.generation=gw.generation and l.observed>gw.checked),gw.snapshot),'$.head'))`
