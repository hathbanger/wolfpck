import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { signalWatch } from './watch-signals.ts'

export type ReviewVerdict = {
  review: number
  url: string
  link: string
  head: string
  verdict: 'changes' | 'ready' | 'waiting'
  member: string
}
export type ChangeRequest = { review: number; link: string; member: string; reviewer: string }

/** An agent's own judgment about one commit. Merging and owner approval never read it. */
export function recordReviewVerdict(p: Pack, v: ReviewVerdict, now = Date.now()) {
  const saved = p.run(
    'insert or ignore into review_verdicts values(?,?,?,?,?,?,?)',
    v.url.toLowerCase(),
    v.review,
    v.link,
    v.head,
    v.verdict,
    v.member,
    now,
  )
  if (!saved.changes || v.verdict !== 'changes') return
  for (const w of p.rows(
    "select id from github_watches where url=? collate nocase and status='watching' and member!=?",
    v.url,
    v.member,
  ))
    signalWatch(p, w.id, {
      reason: 'verdict',
      subject: 'review:' + v.review,
      head: v.head,
      state: v.verdict,
      source: 'review',
      at: now,
    })
}

const requests = `select v.review,v.link,v.member,a.name reviewer from review_verdicts v join agents a on a.id=v.member
  left join watch_change_requests seen on seen.watch=? and seen.review=v.review
  left join tasks job on job.id=seen.task
  where v.url=? collate nocase and v.head=? and v.verdict='changes' and v.member!=?
    and not exists(select 1 from review_verdicts later where later.url=v.url and later.head=v.head
      and later.member=v.member and later.review>v.review and later.verdict='ready')`

const find = (p: Pack, w: Row, head: unknown, rest: string, ...args: string[]) =>
  p.rows(requests + rest + ' order by v.review', w.id, w.url, String(head ?? ''), w.member, ...args) as ChangeRequest[]

/** Change requests that have not had a repair job. An interrupted job did not finish, so its request stays open. */
export const changesToRepair = (p: Pack, w: Row, head: unknown) =>
  find(
    p,
    w,
    head,
    ` and (seen.task is null or job.state='interrupted')
    and not exists(select 1 from issue_batch_repairs r where r.watch=? and r.head=v.head)`,
    w.id,
  )

/** Change requests on this commit that no job has worked on, also when one is queued for them. */
export const changesLeft = (p: Pack, w: Row, head: unknown) =>
  find(p, w, head, " and (seen.task is null or job.state='interrupted' or job.epoch=0)")

/** Hands back the requests of a job that never started. */
export const returnChangeRequests = (p: Pack, task: string) =>
  p.run('update watch_change_requests set task=null where task=?', task)

/** Change requests a watch without repairs has not reported yet. */
export const changesToReport = (p: Pack, w: Row, head: unknown) => find(p, w, head, ' and seen.review is null')

export function noteChangeRequests(p: Pack, watch: string, asked: ChangeRequest[], task: string | null = null) {
  for (const { review } of asked)
    p.run(
      `insert into watch_change_requests values(?,?,?) on conflict(watch,review) do update set task=coalesce(excluded.task,task)`,
      watch,
      review,
      task,
    )
}

/** The newest verdict anybody else gave on a pull request. */
export const latestVerdict = (p: Pack, url: string, member: string) =>
  p.rows(
    `select v.review,v.verdict,v.head,v.link,a.name reviewer from review_verdicts v join agents a on a.id=v.member
      where v.url=? collate nocase and v.member!=? order by v.review desc limit 1`,
    url,
    member,
  )[0]
