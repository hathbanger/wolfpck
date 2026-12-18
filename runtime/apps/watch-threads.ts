import { createHash } from 'node:crypto'
import type { Pack } from '../store.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'

export type WatchThread = {
  id: string
  url: string
  path: string
  activity: string
  reviewer: boolean
  disposition?: 'access' | 'independent'
  reason?: string
}

export function openWatchThreads(p: Pack, watch: string, target: string, head: string, rows: Row[]): WatchThread[] {
  const decisions = p.rows(`select thread,activity,kind,reason from watch_thread_decisions where watch=? and head=?
    and (kind='independent' or access_revision=(select revision from kit_settings))`,watch,head)
  const threads: WatchThread[] = []
  for (const row of rows) {
    if (row.isResolved !== false) continue
    const first = row.comments?.nodes?.[0], last = row.latest?.nodes?.[0]
    if (!row.id || !row.path || githubItemLink(first?.url)?.url !== target.toLowerCase() ||
        !/#discussion_r\d+$/.test(first.url)) continue
    const activity = createHash('sha256').update(JSON.stringify([row.path,first.bodyText,first.updatedAt,
      row.latest?.totalCount,last?.id,last?.updatedAt])).digest('hex')
    const decision = decisions.find(d => d.thread===row.id && d.activity===activity)
    threads.push({id:row.id,path:row.path,url:first.url,activity,
      reviewer:first.author?.__typename==='Bot' && ['sentry','github-actions'].includes(first.author.login),
      ...(decision && {disposition:decision.kind}), ...(decision?.reason && {reason:decision.reason})})
  }
  return threads
}

// The caller records a decision and its activity inside a single transaction.
export function recordThreadDecision(p: Pack, c: Principal, head: string, item: WatchThread, kind: 'access' | 'independent', reason?: string) {
  if (!c.care) return
  const current = p.rows(`select w.snapshot from github_watches w join watch_care c on c.watch=w.id
    where w.id=? and c.task=? and w.member=? and w.status='watching'`,c.care.watch,c.care.task,c.member)[0]
  if (!current) return
  const state = JSON.parse(current.snapshot)
  if (state.head !== head || !state.openThreads?.some((t:WatchThread) => t.id===item.id && t.activity===item.activity)) return
  const watch=c.care.watch
  p.run(`insert into watch_thread_decisions(watch,head,thread,activity,kind,reason,access_revision)
      values(?,?,?,?,?,?,(select revision from kit_settings)) on conflict(watch,head,thread) do update set
      activity=excluded.activity,kind=excluded.kind,reason=excluded.reason,access_revision=excluded.access_revision
      where excluded.kind='access' or watch_thread_decisions.kind!='access' or
        watch_thread_decisions.activity!=excluded.activity or watch_thread_decisions.access_revision!=excluded.access_revision`,
    watch,head,item.id,item.activity,kind,reason ?? null)
  if (kind==='access') p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',watch,
      'thread-access:'+head+':'+item.id+':'+item.activity,['Repository maintainer needed for '+item.path,reason].filter(Boolean).join(' · '),Date.now())
  p.run('update github_watches set next_at=min(next_at,?) where id=?',Date.now(),watch)
}

export function remainingReviewThreads(s: Row) {
  if (!Array.isArray(s.openThreads) || s.openThreads.length !== s.threads) return s.threads
  return s.openThreads.filter((t:WatchThread) => t.reviewer || !t.disposition).length
}
