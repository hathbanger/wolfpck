import type { DatabaseSync } from 'node:sqlite'
import { repeatGroups, type ReplySample } from '../../runtime/reply-samples.ts'
import { feedbackFocuses, type FeedbackFocus, replyVerdicts, type ReplyVerdict } from '../../runtime/reply-verdicts.ts'

export function replyCounts() {
  return {
    sources: 0,
    ratings: 0,
    completed: 0,
    goalsMet: 0,
    unlinked: 0,
    priced: 0,
    reasons: Object.fromEntries(feedbackFocuses.map((v) => [v, 0])) as Record<FeedbackFocus, number>,
    verdicts: Object.fromEntries(replyVerdicts.map((v) => [v, 0])) as Record<ReplyVerdict, number>,
    repeats: 0,
    reviewed: 0,
    applied: 0,
    passing: 0,
    checked: 0,
  }
}

export function countReplies(
  db: DatabaseSync,
  rows: ReplySample[],
  from: number,
  to: number,
  total: ReturnType<typeof replyCounts>,
) {
  total.sources++
  const current = rows.filter((s) => s.at >= from && s.at < to)
  for (const s of current) {
    total.ratings++
    total.verdicts[s.verdict]++
    if (s.focus && feedbackFocuses.includes(s.focus)) total.reasons[s.focus]++
    if (!s.job) total.unlinked++
    if ((s.taskState ?? s.turnState) === 'completed') total.completed++
    if (s.goalState === 'done') total.goalsMet++
    if (s.cost !== null) total.priced++
  }
  total.repeats += repeatGroups(current).length
  if (!db.prepare("select 1 from sqlite_master where type='table' and name='therapy_sessions'").get()) return
  // Follow the cohort of feedback sessions opened during this window. A
  // successful rehearsal alone is never counted as a real-world pass.
  const cohort = db
    .prepare(
      `select count(*) reviewed,count(*) filter(where s.state='applied') applied,
    coalesce(sum(json_array_length(w.runs)),0) checked,
    coalesce(sum((select count(*) from json_each(w.runs) j where json_extract(j.value,'$.pass')=1)),0) passing
    from therapy_sessions s left join therapy_watch w on w.session=s.id
    where s.trigger='reply_feedback' and s.created>=? and s.created<?`,
    )
    .get(from, to)!
  for (const key of ['reviewed', 'applied', 'checked', 'passing'] as const) total[key] += Number(cohort[key])
}

// A repeat in the chart can already have a fix. Mirror Therapy's current
// eligibility separately from historical counts, without reading any prompts.
export function feedbackQueue() {
  return { sessions: 0, reviewable: 0, costs: 0, waiting: 0, missed: 0, monitoring: 0 }
}

export function countQueue(db: DatabaseSync, rows: ReplySample[], queue: ReturnType<typeof feedbackQueue>) {
  const busy = new Set<string>()
  const cutoff = new Map<string, number>()
  if (db.prepare("select 1 from sqlite_master where type='table' and name='therapy_sessions'").get()) {
    const sessions =
      db.prepare(`select s.member,s.trigger,s.state,s.closed,json_extract(s.incident,'$.feedback.verdict') verdict,
      w.state watch,json_array_length(w.runs) checked,
      exists(select 1 from json_each(w.runs) j where json_extract(j.value,'$.pass')=0) missed
      from therapy_sessions s join active_agents a on a.id=s.member left join therapy_watch w on w.session=s.id
      where s.state in ('open','proposed','awaiting_owner') or (s.state='applied' and s.trigger='reply_feedback')`)
    for (const s of sessions.iterate()) {
      if (s.state !== 'applied') {
        busy.add(String(s.member))
        if (s.trigger === 'reply_feedback') queue.sessions++
        continue
      }
      if (s.watch === 'rolled_back') continue
      const key = s.member + '/' + s.verdict
      cutoff.set(key, Math.max(cutoff.get(key) ?? 0, Number(s.closed)))
      if (s.watch !== 'watching' && s.watch !== 'slipped') continue
      if (s.missed) queue.missed++
      else if (s.checked) queue.monitoring++
      else queue.waiting++
    }
  }
  const eligible = rows.filter((r) => !busy.has(r.member) && r.replied > (cutoff.get(r.member + '/' + r.verdict) ?? 0))
  for (const [sample] of repeatGroups(eligible)) {
    if (sample.verdict === 'expensive') queue.costs++
    else queue.reviewable++
  }
}
