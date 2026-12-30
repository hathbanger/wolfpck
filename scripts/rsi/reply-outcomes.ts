import type { DatabaseSync } from 'node:sqlite'
import { repeatGroups, type ReplySample } from '../../runtime/reply-samples.ts'
import { replyVerdicts, type ReplyVerdict } from '../../runtime/reply-verdicts.ts'

export function replyCounts() {
  return {
    sources: 0,
    ratings: 0,
    completed: 0,
    goalsMet: 0,
    unlinked: 0,
    priced: 0,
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
