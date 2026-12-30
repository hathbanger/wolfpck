import { refuseSecondCard } from '../authority/ask.ts'
import { mergeAnswer, notNowAnswer, type PullTarget } from '../authority/merge.ts'
import { checkApprovalOpen } from '../open-questions.ts'
import type { Pack } from '../store.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { alreadyUnanswered, wentUnanswered } from '../unanswered-questions.ts'
import { restartCard, type Stop } from '../watch-stops.ts'

/**
 * Asks the owner once whether a merge they approved still holds after the watch was stopped. Their answer is a newer
 * approval, so the stop no longer stands against it.
 */
export function askToRestart(p: Pack, c: Principal, task: Row, stop: Stop, target: PullTarget) {
  const url = `https://github.com/${target.repo}/pull/${target.number}`
  const asked = restartCard(p, stop)
  if (asked) {
    const open = ['pending', 'queued'].includes(asked.state)
    const declined = JSON.parse(asked.answer ?? '{}').answer === notNowAnswer
    throw new KitError(
      'limited',
      open
        ? `The owner already has a card asking whether to turn the watch on ${url} back on. Do not ask again. Continue with other work.`
        : `The owner was already asked about turning the watch on ${url} back on and ${declined ? 'did not agree' : 'has not said yes'}. It stays off, so merging does too, until they approve this merge in a new message. Do not ask again.`,
    )
  }
  return p.tx(() => {
    c.guard()
    refuseSecondCard(p, target)
    checkApprovalOpen(p, task.id)
    if (wentUnanswered(p, task.id)) throw new KitError('limited', alreadyUnanswered)
    const when = stop.at
      ? ` on ${new Date(stop.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
      : ''
    const card = p.askOwner(
      task,
      `Turn the watch on PR #${target.number} back on and merge it into ${target.base}?`,
      [mergeAnswer, notNowAnswer],
      'If you choose Merge, it goes in once its required checks and reviews pass.',
      [
        `[${scrub(target.title).slice(0, 160).replace(/[[\]]/g, '')}](${url})`,
        `Commit ${target.head.slice(0, 12)} in ${target.repo}, into ${target.base}`,
        stop.at
          ? `You approved this merge, but its watch was stopped after that${when}.`
          : 'You approved this merge, but its watch is off, and Wolfpack has no record of when it was stopped.',
      ].join('\n\n'),
      undefined,
      true,
    )
    const { repo, number, base, head } = target
    p.run(
      "update cards set scope=json_set(scope,'$.merge',json(?),'$.restart',json(?)) where id=?",
      JSON.stringify({ repo, number, base, head }),
      JSON.stringify(stop),
      card,
    )
    p.finish(task, 'waiting_for_input')
    return card
  })
}
