import { feedbackNote, heldFeedback, noteTold } from './apps/merge-queue.ts'
import { resumeAfterConsultations } from './parallel-consultations.ts'
import { pausedBy } from './paused-jobs.ts'
import type { SideSession } from './side-sessions.ts'
import type { Pack } from './store.ts'
import { verificationTests } from './workshop/watch-engineering.ts'

/** Only the questions that are holding this step open. A separate assignment may finish at any time. */
export const waitingFor = (p: Pack, task: string) =>
  p.rows(
    `select c.child,child.owner,child.state,child.epoch,a.name,coalesce(k.at,
       (select min(at) from events where task=c.child and kind='contact')) at
       from consultations c join tasks child on child.id=c.child join agents a on a.id=child.owner
       left join goal_consultations g on g.child=c.child left join kit_activity k on k.id=g.invocation
       where c.continuation=? and c.answer is null and c.unavailable is null
       and not exists(select 1 from background_assignments b where b.child=c.child and b.lead=c.continuation)
       order by at,c.rowid`,
    task,
  )

// The watcher cannot start an automatic repair of a PR while this side quest holds it. A busy agent alone
// is no reason to take over. Only return feedback on the held PR, never a requested repair or an approval.
function heldForWatcher(p: Pack, side: string, members: Set<string>) {
  return heldFeedback(p, side).filter(({ watch }) => {
    const row = p.rows(
      `select w.member,worker.owner from github_watches w join watch_care c on c.watch=w.id
      left join tasks worker on worker.id=c.task where w.id=? and coalesce(c.disposition,'') not in ('critical','needs_decision')
      and coalesce(worker.state,'')!='running'`,
      watch,
    )[0]
    return row && members.has(row.owner ?? row.member) && !verificationTests(p, watch).length
  })
}

/** Let the same quest read new instructions or take its own feedback. The original question stays attached.
 * Its answer is delivered by side_answers, including if it arrives after the next step finishes. */
export function continueWithQuestions(p: Pack, side: SideSession, task: string, news: boolean) {
  if (pausedBy(p, task) || p.one('select paused from pack').paused) return false
  const pending = waitingFor(p, task)
  if (!pending.length) return false
  if (!news) {
    const queued = pending.filter((q) => q.state === 'queued' && !q.epoch && !pausedBy(p, q.child))
    if (queued.length !== pending.length || !heldForWatcher(p, side.id, new Set(queued.map((q) => q.owner))).length)
      return false
  }
  // Keep the original step (and its deduplication key). This separate key distinguishes an
  // open question from work the lead independently assigned in the background.
  for (const q of pending)
    p.run(
      'insert into background_assignments(child,lead,fingerprint) values(?,?,?)',
      q.child,
      task,
      'side-question:' + q.child,
    )
  resumeAfterConsultations(p, task)
  return true
}

/** Tell the resumed step what is still its own responsibility, using current feedback at prompt time. */
export function teamUpdate(p: Pack, side: SideSession, task: string) {
  const asked = p.rows(
    `select a.name,t.owner from background_assignments b
    join consultations c on c.child=b.child join tasks t on t.id=c.child join agents a on a.id=t.owner
    where b.lead=? and b.fingerprint='side-question:'||b.child and c.continuation=b.lead and c.answer is null and c.unavailable is null`,
    task,
  )
  if (!asked.length) return
  const feedback = heldForWatcher(p, side.id, new Set(asked.map((q) => q.owner)))
  const links = feedback.flatMap((row) => row.links.map((link) => ({ watch: row.watch, link })))
  noteTold(p, side.id, links)
  return {
    waitingOn: asked.map((q) => q.name),
    next: 'The original questions remain open. Do not send them again. Continue independent work. The answers will come back here.',
    ...(links.length && { feedback: feedbackNote(links.map((l) => l.link)) }),
  }
}
