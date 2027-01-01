import type { Pack } from '../store.ts'
import { replySamples } from '../reply-samples.ts'
import { feedbackFocuses, type FeedbackFocus, type ReplyVerdict } from '../reply-verdicts.ts'

// Resolve native work.proof evidence identically for job data and Sage rechecks.
// Keep the original read, task and destination visible and in the same private chat.
export const verificationReads = `
    from live_messages m cross join json_each(m.body,'$.rows') r
    cross join kit_activity k on k.id=substr(r.value->>'value',instr(r.value->>'value',' · ')+3)
    cross join segments s on s.id=k.run and s.thread=m.thread
    cross join tasks t on t.id=s.task and t.owner=m.author and t.thread=m.thread and t.root=k.root
    where m.writer='native' and m.app='Verification' and m.source like 'work-proof/%'
      and r.value->>'label'='Evidence'
      and m.body->>'status' in ('succeeded','blocked')
      and k.member=m.author and k.session=m.thread and k.outcome='ok' and k.finished is not null
      and k.finished<=m.updated and r.value->>'value'=k.tool||' · '||k.id
      and not context_expired(s.id) and not context_expired(t.id)
      and exists(select 1 from active_threads h where h.id=m.thread and h.peer is null)
      and not exists(select 1 from hidden_messages d where d.event=m.id or d.event=m.anchor)`

const day = 86_400_000
export const dailyLimit = 3

// These are data-quality signals, never job-success or placement scores.
// Only trusted readers set these flags. No client-supplied scores or explanations.
type Submission = {
  at: number
  review?: ReplyVerdict
  focus?: FeedbackFocus
  proof?: 'succeeded' | 'blocked'
  attempted?: boolean
  comparison?: boolean
  reportedIssue?: boolean
}
export function gradeSubmission(s: Submission) {
  const review = s.review ? (s.focus ? 3 : 1) : 0
  const wolf = s.comparison || (s.proof && s.attempted) ? 3 : s.proof ? 1 : 0
  const grade =
    review + wolf === 6 ? 'A+' : review + wolf >= 4 ? 'A' : review + wolf >= 2 ? 'B' : review + wolf ? 'C' : null
  return { review, wolf, grade } as const
}

function submissions(p: Pack, from: number, now: number) {
  const jobs = new Map<string, Map<string, Submission & { checkAt?: number }>>()
  function job(member: string, root: string, at: number) {
    let memberJobs = jobs.get(member)
    if (!memberJobs) jobs.set(member, (memberJobs = new Map()))
    let entry = memberJobs.get(root)
    if (!entry) memberJobs.set(root, (entry = { at }))
    entry.at = Math.max(entry.at, at)
    return entry
  }
  // Score in the window of the work. Editing an old label cannot move the job into this week.
  for (const row of replySamples(p.db, from, now + 1)) {
    if (!row.job || row.replied < from || row.replied > now) continue
    const s = job(row.member, row.job, row.replied)
    if (row.verdict !== 'nailed') s.reportedIssue = true
    if (!s.review || (!s.focus && row.focus)) {
      s.review = row.verdict
      s.focus = row.focus && feedbackFocuses.includes(row.focus) ? row.focus : undefined
    }
  }

  // work.proof stores read IDs in native Evidence rows. Resolve them at read time.
  // The same wolf made this check. It cannot grant itself an independent review.
  for (const r of p.rows(
    `select t.root,t.owner,k.at,m.body->>'status' status,
    exists(select 1 from json_each(m.body,'$.rows') a where a.value->>'label'='Attempt') attempted
    ${verificationReads}
      and m.updated>=? and m.updated<=? and k.at>=?`,
    from,
    now,
    from,
  )) {
    const s = job(r.owner, r.root, r.at)
    s.checkAt = Math.min(s.checkAt ?? r.at, r.at)
    if (s.proof !== 'blocked') s.proof = r.status
    s.attempted ||= Boolean(r.attempted)
  }

  // Scheduled comparisons already validate each worker's binding and usage at write time.
  // Require two completed, visible deliveries with measured usage, even for a rejected answer.
  if (p.rows("select 1 from sqlite_master where type='table' and name='model_evaluation_records'").length) {
    for (const r of p.rows(
      `select t.owner,t.root,x.scheduled_at at
        from model_evaluation_records e join tasks t on t.id=e.task and t.owner=e.evaluator
        join chat_routine_tick_schedule x on x.task=t.id
        where x.scheduled_at>=? and x.scheduled_at<=? and e.updated<=? and t.state='completed'
        and e.provenance='gauge_recorded' and e.body->>'cases'=1
        and e.body->>'$.baseline.attempted'=1 and e.body->>'$.candidate.attempted'=1
        and not context_expired(t.id) and not context_expired(e.segment)
        and not exists(select 1 from hidden_messages h where h.event=e.source_event)
        and 2=(select count(distinct w.binding) from tasks u indexed by tasks_by_parent join model_evaluation_workers w on w.task=u.id
          join consultations c on c.child=u.id join events a on a.id=c.answer and a.task=u.id and a.author=u.owner
          where u.parent=t.id and u.state='completed' and not context_expired(u.id)
          and not context_expired(a.body->>'segment') and not exists(select 1 from hidden_messages h where h.event=a.id)
          and exists(select 1 from model_usage m where m.task=u.id and m.member=u.owner and m.measured=1 and m.outcome='ok'))`,
      from,
      now,
      now,
    )) {
      const s = job(r.owner, r.root, r.at)
      s.comparison = true
      s.checkAt = r.at
    }
  }
  return jobs
}

export function evidencePoints(
  packs: Iterable<Pack>,
  days: number,
  now = Date.now(),
  oracleHosts = new Map<string, Pack>(),
) {
  const from = now - days * day
  const wolves = []
  for (const p of new Map([...packs].map((p) => [p.id, p])).values()) {
    const host = oracleHosts.get(p.id)
    const pack = String((host ?? p).one('select name from pack').name) + (host ? ' · Oracle' : '')
    // Blueprint votes describe a change. Never mix them into job grades or infer quality from note length.
    const changes = new Map<string, number>()
    if (p.rows("select 1 from sqlite_master where type='table' and name='therapy_blueprint_edits'").length) {
      for (const row of p.rows(
        `select member,count(*) n from therapy_blueprint_edits where at>=? and at<=?
        and record->>'$.review.value' in ('better','same','worse') and record->>'$.review.at'<=? group by member`,
        from,
        now,
        now,
      ))
        changes.set(row.member, row.n)
    }
    const byMember = submissions(p, from, now)
    for (const member of p.rows('select id,name from roster_agents order by name')) {
      const items = [...(byMember.get(member.id)?.values() ?? [])].map((item) => ({
        ...item,
        score: gradeSubmission(item),
      }))
      const used = new Map<number, number>()
      const totals = {
        wolf: 0,
        review: changes.get(member.id) ?? 0,
        changes: changes.get(member.id) ?? 0,
        paired: 0,
        checks: 0,
        unconfirmed: 0,
        comparisons: 0,
        rated: 0,
        detailed: 0,
        issues: 0,
      }
      // Cap only the wolf's credit. All evidence, including setbacks, stays in the counts.
      items.sort((a, b) => b.score.wolf - a.score.wolf || a.at - b.at)
      for (const item of items) {
        const bucket = Math.floor((item.checkAt ?? item.at) / day)
        const n = used.get(bucket) ?? 0
        if (item.score.wolf && n < dailyLimit) {
          totals.wolf += item.score.wolf
          used.set(bucket, n + 1)
        }
        totals.review += item.score.review
        if (item.review) totals.rated++
        if (item.reportedIssue) totals.issues++
        if (item.focus) totals.detailed++
        if (item.proof) totals.checks++
        if (item.proof === 'blocked') totals.unconfirmed++
        if (item.comparison) totals.comparisons++
        if (item.review && item.score.wolf) totals.paired++
      }
      const recent = items
        .sort((a, b) => b.at - a.at)
        .slice(0, 3)
        .map(({ score, checkAt, ...item }) => ({ ...item, grade: score.grade }))
      wolves.push({
        source: p.id,
        pack,
        id: String(member.id),
        name: String(member.name),
        ...totals,
        jobs: items.length,
        recent,
      })
    }
  }
  return {
    days,
    dailyLimit,
    wolves: wolves.sort((a, b) => a.pack.localeCompare(b.pack) || a.name.localeCompare(b.name)),
  }
}
export type EvidencePoints = ReturnType<typeof evidencePoints>
