import { randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { pendingCheck, requiredEntries } from './required-checks.ts'

export function managedPRWaitSchema(p: Pack) {
  p.db.exec(`create table if not exists managed_pr_waits (
    watch text primary key references github_watches on delete cascade,
    scope text not null, kind text not null, entered integer not null,
    task text references tasks, reason text not null, signal text not null,
    retry_at integer, evidence text not null, decision integer not null
  )`)
}

function scope(w: Row, s: Row, consent: string | null) {
  return JSON.stringify([w.generation, w.repository, w.number, s.head ?? null, s.baseBranch ?? null, consent])
}

export function managedPRScope(p: Pack, w: Row, s: Row) {
  const consent = p.rows('select consent from watch_merge where watch=?', w.id)[0]?.consent ?? null
  return scope(w, s, consent)
}

export function managedPRWait(p: Pack, w: Row, s: Row) {
  return p.rows('select * from managed_pr_waits where watch=? and scope=?', w.id, managedPRScope(p,w,s))[0]
}

export function recordManagedPRWait(p: Pack, id: string, now = Date.now()) {
  const w = p.one(`select w.*,c.task,c.disposition,c.note,c.next_work,t.state taskState,
    r.dependency,m.consent,m.detail mergeDetail,m.head mergeHead,d.errors
    from github_watches w left join watch_care c on c.watch=w.id left join tasks t on t.id=c.task
    left join watch_repair_rounds r on r.task=c.task left join watch_merge m on m.watch=w.id
    left join watch_details d on d.watch=w.id where w.id=?`, id)
  const s = JSON.parse(w.snapshot)
  const prior = p.rows('select * from managed_pr_waits where watch=?', id)[0]
  const key = scope(w, s, w.consent)
  const clears = () => {
    if (!prior) return
    p.run('delete from managed_pr_waits where watch=?', id)
    const detail = w.status === 'finished' ? 'Finished · GitHub confirmed '+s.state.toLowerCase() :
      w.status !== 'watching' ? 'Wait ended · watch '+w.status :
      key !== prior.scope ? 'Wait expired · rechecking the current PR scope' :
      prior.kind === 'proof' && p.rows(`select 1 from issue_batch_review_rechecks where task=?`,prior.task).length
        ? 'Resumed review · accepted exact-commit evidence' : 'Wait cleared · rechecked current evidence'
    p.run('insert into watch_events(watch,stamp,detail,at,task) values(?,?,?,?,?)', id, randomUUID(), detail, now, prior.task)
  }
  if (w.status !== 'watching' || s.kind !== 'pull_request' ||
      !p.rows('select 1 from watch_care where watch=?', id).length) return clears()

  const review = w.consent && p.rows(`select r.task,r.detail,r.checked,t.state from issue_batch_reviews r
    join issue_batch_review_scopes sc on sc.task=r.task join tasks t on t.id=r.task
    where r.watch=? and r.head=? and sc.consent=? and r.verdict='waiting'
    order by case r.phase when 'builder' then 0 else 1 end limit 1`, id, s.head ?? '', w.consent)[0]
  const required = s.requiredChecks?.head === s.head && s.requiredChecks?.base === s.baseBranch ? s.requiredChecks : undefined
  const approval = required?.workflowApprovals?.runs?.find((run: Row) => run.approval && run.status !== 'accepted')
  const pending = requiredEntries(required).find(c => pendingCheck(c.state))
  const mergeDetail = w.mergeHead === s.head ? w.mergeDetail : undefined
  let kind: string, reason: string, signal: string, retry: number | null = null, task = w.task
  let decision = false
  if (w.disposition === 'needs_decision') {
    kind = 'approval'; reason = w.note; signal = 'Answer the existing decision in the assignment chat'; decision = true
  } else if (w.error) {
    kind = 'provider'; reason = 'GitHub refresh delayed'; signal = 'Retry the GitHub read'; retry = w.next_at
  } else if (['queued', 'running'].includes(w.taskState)) return clears()
  else if (mergeDetail?.startsWith('Target changed')) {
    kind = 'approval'; reason = mergeDetail; signal = 'New merge consent for the current target'; decision = true
  } else if (mergeDetail?.includes('unconfirmed') || mergeDetail === 'Awaiting GitHub merge confirmation') {
    kind = 'reconcile'; reason = mergeDetail; signal = 'Reconcile with a fresh GitHub observation before retrying'; retry = w.next_at
  } else if (approval) {
    kind = 'approval'; reason = approval.name+' needs workflow approval'; signal = 'GitHub reports the approved workflow'; retry = w.next_at
    decision = approval.status === 'admin-needed' || !w.consent
  } else if (review && review.state === 'completed') {
    kind = 'proof'; reason = review.detail; signal = 'New verification receipt for this exact commit'; task = review.task
  } else if (w.disposition === 'waiting') {
    kind = 'dependency'; reason = w.dependency || w.note || 'Repair stopped'; signal = w.dependency ? 'Recheck the recorded dependency' : 'Recheck the PR';
    retry = Math.max(w.next_work ?? 0, w.next_at)
  } else if (pending || pendingCheck(s.ci) || s.ci === 'EXPECTED') {
    kind = 'ci'; reason = pending ? 'Waiting for '+pending.name : 'Waiting for CI'; signal = 'GitHub reports a check result on this commit'; retry = w.next_at
  } else if (s.review === 'REVIEW_REQUIRED' || Object.values<Row>(s.reviewers ?? {}).some(r => r.pending)) {
    kind = 'review'; reason = 'Waiting for review'; signal = 'GitHub reports a review on this commit'; retry = w.next_at
  } else return clears()

  const same = prior?.scope === key && prior?.kind === kind && prior?.task === task && prior?.reason === reason
  if (prior && !same) clears()
  const evidence = JSON.stringify({ checkedAt: w.checked, ci: s.ci, review: s.review,
    check: pending?.url, approval: approval?.url, errors: w.errors, isolatedChecks: review?.checked })
  p.run(`insert into managed_pr_waits values(?,?,?,?,?,?,?,?,?,?) on conflict(watch) do update set
    signal=excluded.signal,retry_at=excluded.retry_at,evidence=excluded.evidence,decision=excluded.decision`,
    id, key, kind, same ? prior.entered : now, task, reason, signal, retry, evidence, Number(decision))
  if (!same) p.run('insert into watch_events(watch,stamp,detail,at,task) values(?,?,?,?,?)',
    id, randomUUID(), (decision ? 'Held · ' : 'Waiting · ')+reason, now, task)
}
