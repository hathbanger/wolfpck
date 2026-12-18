import { createHash } from 'node:crypto'
import type { Pack } from '../store.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { previewReview, submitReview } from './reviews.ts'
import { workshopOf } from './workspace.ts'

export function nominateSkill(p:Pack,c:Principal, input:Row) {
  c.guard()
  if (!workshopOf(p)) throw new KitError('setup_required','Set up Workshop to send skill nominations to Dexter.')
  const { task, receipt, lesson, verification } = input
  if ([lesson,verification].some(value=>scrub(value)!==value))
    throw new KitError('denied','Remove credential material from the procedure and verification.')
  const evidence = p.rows(`select k.id,k.tool,k.outcome,k.at,k.finished
    from kit_activity k join segments s on s.id=k.run join tasks t on t.id=s.task
    where k.id=? and t.id=? and t.owner=? and t.thread=? and t.parent is null and k.actor='agent' and k.member=t.owner and k.session=t.thread
      and t.state='completed' and k.outcome='ok' and k.finished is not null and
      k.tool not in ('toolkit.list','toolkit.check','computer.tools','skills.nominate','work.proof')`,
    receipt,task,c.member,c.session)[0]
  if (!evidence) throw new KitError('denied','Use a successful evidence receipt from your own completed assignment in this chat.')
  const snapshot = {
    ...previewReview(p,task).snapshot,
    apps:undefined,
    messages:[],
    calls:[evidence],
    nomination:{receipt,lesson,verification},
  }
  const digest = createHash('sha256').update(JSON.stringify(['skill nomination',p.id,task,receipt])).digest('hex')
  const review = submitReview(p,task,digest,{snapshot,digest})
  return {review:review.id,task:review.task}
}
