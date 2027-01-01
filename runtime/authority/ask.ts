import { checkApprovalOpen } from '../open-questions.ts'
import type { Pack } from '../store.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { alreadyUnanswered, wentUnanswered } from '../unanswered-questions.ts'
import { mergeAnswer, mergeCards, notNowAnswer, type MergeAuthority, type PullTarget, type Request } from './merge.ts'
import { decisionLifetime } from './reader.ts'

/** One open card for a merge is enough, whatever led to it. */
export function refuseSecondCard(p: Pack, target: PullTarget) {
  const open = p.rows(
    `select c.task from cards c join tasks t on t.id=c.task join roots r on r.id=t.root where c.kind='input' and c.state in ('pending','queued') and r.cancelled=0
      and json_extract(c.scope,'$.merge.repo')=? and json_extract(c.scope,'$.merge.number')=?
      and json_extract(c.scope,'$.merge.head')=? and json_extract(c.scope,'$.merge.base')=?`,
    target.repo,
    target.number,
    target.head,
    target.base,
  )[0]
  if (open)
    throw new KitError(
      'limited',
      'The owner already has a card asking whether to merge ' +
        `https://github.com/${target.repo}/pull/${target.number}` +
        ' at this commit. Do not ask again. Continue with other work.',
    )
}

/** The card itself. Pressing Merge on it approves this pull request at this commit and nothing else. */
export function mergeCard(p: Pack, task: Row, target: PullTarget, why: string) {
  const card = p.askOwner(
    task,
    `Merge PR #${target.number} into ${target.base}?`,
    [mergeAnswer, notNowAnswer],
    'If you choose Merge, it goes in once its required checks and reviews pass.',
    [
      `[${scrub(target.title).slice(0, 160).replace(/[[\]]/g, '')}](https://github.com/${target.repo}/pull/${target.number})`,
      `Commit ${target.head.slice(0, 12)} in ${target.repo}, into ${target.base}`,
      why,
    ].join('\n\n'),
    undefined,
    true,
  )
  p.run(
    "update cards set scope=json_set(scope,'$.merge',json(?)) where id=?",
    JSON.stringify({ repo: target.repo, number: target.number, base: target.base, head: target.head }),
    card,
  )
  return card
}

/** Posts one card for this exact commit and pauses the job until the owner answers. */
export function askToMerge(
  p: Pack,
  c: Principal,
  task: Row,
  request: Request,
  target: PullTarget,
  authority: Extract<MergeAuthority, { state: 'ask' }>,
) {
  return p.tx(() => {
    c.guard()
    const url = `https://github.com/${target.repo}/pull/${target.number}`
    refuseSecondCard(p, target)
    // It gets its own card, which can wait behind an ordinary question.
    checkApprovalOpen(p, task.id)
    if (wentUnanswered(p, task.id)) throw new KitError('limited', alreadyUnanswered)
    if (
      mergeCards(p, request.lead.root, target).some(
        (card) =>
          card.head === target.head &&
          card.base === target.base &&
          card.event &&
          !card.lesson &&
          card.answered + decisionLifetime > Date.now(),
      )
    )
      throw new KitError(
        'limited',
        'The owner already answered a card about merging ' +
          url +
          ' at this commit, and the answer does not clearly say yes. Reply to what they said instead of asking the same thing again.',
      )
    const card = mergeCard(
      p,
      task,
      target,
      authority.why + (authority.condition ? ` You said: “${authority.condition}”.` : ''),
    )
    p.finish(task, 'waiting_for_input')
    return card
  })
}
