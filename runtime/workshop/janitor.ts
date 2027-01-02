import type { Pack } from '../store.ts'
import { log } from './skills.ts'
import { workshopIdentity } from './workspace.ts'

export const JANITOR_AGE = 7 * 24 * 3600000
export const RESOLVED_REPLAY_AGE = 24 * 3600000
const JANITOR_EVERY = 3600000
const lastSweep = new WeakMap<Pack, number>()

export type JanitorSweep = { reviews: number; replays: number }

export function sweepStaleWorkshopQueues(w: Pack, packs: Set<Pack>, now = Date.now()): JanitorSweep {
  const swept: JanitorSweep = { reviews: 0, replays: 0 }
  if (now - (lastSweep.get(w) ?? -Infinity) < JANITOR_EVERY) return swept
  lastSweep.set(w, now)
  const cutoff = now - JANITOR_AGE
  const resolvedCutoff = now - RESOLVED_REPLAY_AGE
  w.tx(() => {
    let cancelledReviews = 0, resolvedReplays = 0
    for (const e of w.rows(
      `select e.incident,e.state,i.pack,i.watch,i.review,i.resolved,b.reason from dexter_engineering e
      join dexter_watch_incidents i on i.id=e.incident join tasks t on t.id=e.task
      left join dexter_replay_blockers b on b.incident=e.incident
      where (e.state='verifying' and b.incident is not null and (
          (i.resolved is null and e.checked<?) or (i.resolved<=? and e.checked<=?)))
        or (e.state='assigned' and t.state in ('completed','failed','cancelled') and (
          (i.resolved is null and e.checked<? and coalesce((select max(at) from events where task=t.id),e.checked)<?)
          or (i.resolved<=? and e.checked<=? and coalesce((select max(at) from events where task=t.id),e.checked)<=?)))`, cutoff, resolvedCutoff, resolvedCutoff, cutoff, cutoff, resolvedCutoff, resolvedCutoff, resolvedCutoff)) {
      const source = [...packs].find(p => p.id === e.pack)
      if (!source) continue
      const watch = source.rows('select status,checked from github_watches where id=?', e.watch)[0]
      if (watch?.status === 'watching' || watch?.status === 'paused') continue
      if (e.resolved != null) {
        if (watch && watch.checked > resolvedCutoff) continue
        resolvedReplays++
      }
      w.run("update dexter_engineering set state='expired' where incident=? and state=?", e.incident, e.state)
      w.run('delete from dexter_replay_blockers where incident=?', e.incident)
      log(w, 'engineering-expired', e.review ?? e.incident, JSON.stringify({
        reason: [e.state === 'assigned' && 'The engineer finished.', watch ? 'The source watch ended before its replay could run.' : 'The source watch no longer exists.'].filter(Boolean).join(' '),
        ...(e.reason && { blocker: e.reason }),
      }))
      swept.replays++
    }
    for (const r of w.rows(
      `select r.id,t.root,t.state from improvement_reviews r join tasks t on t.id=r.task left join dexter_jobs j on j.task=r.task
      where r.status='submitted' and (
        t.state='cancelled'
        or (t.state in ('interrupted','blocked') and coalesce(j.retries,2)>=2
          and coalesce((select max(at) from events where task=t.id),r.created)<?)
      )`, cutoff)) {
      if (r.state === 'cancelled') cancelledReviews++
      else w.cancel(r.root)
      w.run("update improvement_reviews set status='expired' where id=? and status='submitted'", r.id)
      log(w, 'review-expired', r.id, JSON.stringify({
        reason: r.state === 'cancelled'
          ? 'The review task was cancelled before a disposition was recorded.'
          : `The review task stayed ${r.state} after its retries were used.`,
      }))
      swept.reviews++
    }
    if (!swept.reviews && !swept.replays) return
    const stalled = swept.reviews - cancelledReviews
    const otherReplays = swept.replays - resolvedReplays
    const parts = [
      cancelledReviews && `${cancelledReviews} cancelled ${cancelledReviews === 1 ? 'review' : 'reviews'}`,
      stalled && `${stalled} stalled ${stalled === 1 ? 'review' : 'reviews'}`,
      resolvedReplays && `${resolvedReplays} ${resolvedReplays === 1 ? 'replay' : 'replays'} for incidents resolved at least a day ago`,
      otherReplays && `${otherReplays} source ${otherReplays === 1 ? 'verification' : 'verifications'} whose watch had ended`,
    ].filter(Boolean)
    const detail = cancelledReviews || resolvedReplays
      ? { ...swept, cancelledReviews, resolvedReplays, summary: parts.join(' and ') }
      : { ...swept, olderThanDays: JANITOR_AGE / 86400000 }
    log(w, 'janitor-sweep', 'workshop', JSON.stringify(detail))
    const identity = workshopIdentity(w)
    if (!identity) return
    const title = 'Workshop janitor closed stale queue entries'
    const summary = `Expired ${parts.join(' and ')}. Nothing was marked verified or retried.`
    const event = w.event(identity.thread, null, identity.dexter, 'text', { text: title + '. ' + summary, skillRelease: title, releaseDetail: summary })
    w.run('insert into dexter_watch_recoveries values(?)', event)
  })
  return swept
}
