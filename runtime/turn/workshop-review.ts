import type { Pack } from '../store.ts'
import { scrub } from '../toolkit/contracts.ts'
import { reviewForTask } from '../workshop/reviews.ts'
import { workshopOf } from '../workshop/workspace.ts'
import type { JobPath } from './job-path.ts'

type Task = Record<string, any>

// Dexter's work in the Workshop: a review of one finished execution, or an investigation of a reported failure.
// The owner submits a review from the chat, or Workshop queues one itself. Only the owner's reports in the chat.
export function workshopReviewPath(p: Pack, t: Task): Partial<JobPath> | undefined {
  if (workshopOf(p) !== p) return
  const review = reviewForTask(p, t.id)
  const automatic = p.rows('select 1 from dexter_jobs where task=?', t.id).length > 0
  const investigation = p.rows('select 1 from dexter_investigations where task=?', t.id).length > 0
  if (!review && !automatic && !investigation) return
  return {
    ...(review && executionReview(t, review)),
    ...((automatic || investigation) && { changesModel: false }),
    settle(text, finish) {
      if (review && undecided(p, t, review)) {
        if (!automatic)
          p.event(t.thread, t.id, 'system', 'error', {
            text: 'Dexter ended this turn before recording a review decision. Retry the review to continue with the same evidence.',
          })
        p.finish(t, 'blocked')
        return true
      }
      if (investigation)
        p.run('update dexter_investigations set diagnosis=? where task=?', scrub(text).slice(0, 4000), t.id)
      if (investigation || automatic) finish('completed')
      return investigation || automatic
    },
    stopped({ budgetLimit, aborted }) {
      if (investigation) p.finish(t, aborted ? 'interrupted' : 'blocked')
      else if (automatic) stopAutomaticReview(p, t, budgetLimit, aborted)
      return investigation || automatic
    },
  }
}

// The review tools read the evidence and record the decision, so the assignment is all it needs to start.
const executionReview = (t: Task, review: string): Partial<JobPath> => ({
  manifest: { workshopReview: review },
  sessionKey: ['selected-review', review],
  ownMessages: true,
  assignmentOnly: true,
  prompt: () => t.input,
  chatTools: false,
  alone: true,
  readsToolLimits: false,
  privateReply: true,
  reviewSkill: true,
})

const undecided = (p: Pack, t: Task, review: string) =>
  ['submitted', 'changes-requested'].includes(
    p.rows('select status from improvement_reviews where id=? and task=?', review, t.id)[0]?.status,
  )

function stopAutomaticReview(p: Pack, t: Task, budgetLimit: boolean, aborted: boolean) {
  const { status } = p.one('select status from improvement_reviews where task=?', t.id)
  const decided = ['published', 'no-change', 'engineering'].includes(status)
  p.finish(t, decided ? 'completed' : aborted ? 'interrupted' : 'blocked')
  if (status === 'submitted')
    p.run(
      'insert into improvement_log(kind,subject,detail,at) values(?,?,?,?)',
      'review-interrupted',
      t.id,
      budgetLimit ? 'Review reached its execution limit.' : 'Review interrupted before Dexter recorded a decision.',
      Date.now(),
    )
}
