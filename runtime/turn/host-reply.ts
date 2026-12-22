import { chiefDeckReviewIntent, chiefDeckOpening, chiefConnectorPageCopy, type chiefDeck } from '../command-center.ts'
import { consultationBrief } from '../goal-consultation.ts'
import { invoke, sendLiteralConnectedMessage } from '../toolkit/host.ts'
import type { Turn, TurnSelection, TurnConversation, TurnRequest, TurnAccess, TurnPrompt, TurnSources } from './plan.ts'

export async function replyFromHost(
  turn: Turn,
  plan: TurnSelection & TurnConversation & TurnRequest & TurnAccess & TurnPrompt & TurnSources,
) {
  const { controller, p, t } = turn
  const {
    groupCheckIn,
    responses,
    availableTeammates,
    recordSegment,
    segment,
    agent,
    principal,
    ch,
    live,
    chiefConnector,
    chiefReview,
    ownerGoal,
    toolkitAllowed,
  } = plan
  const { tier } = live
  if (groupCheckIn && !responses.length && availableTeammates.length) {
    recordSegment(segment, null, false)
    const [first, ...others] = availableTeammates.map(({ id }) => ({
      member: id,
      topic: consultationBrief(t.input, agent.name),
      focus: 'fact',
      answerAs: 'recipient',
    }))
    const result = await invoke(
      p,
      principal,
      'team.consult',
      { ...first, mode: 'ask', additional: others },
      controller.signal,
    )
    if (result.outcome !== 'ok')
      p.tx(() => {
        p.guard(t)
        p.event(ch.id, t.id, 'system', 'error', { text: 'Couldn’t collect the other check-ins. ' + result.summary })
        p.finish(t, 'blocked')
      })
    return
  }
  const lightRun =
    tier === 'light' || p.rows("select 1 from issue_build_lanes where task=? and lane='fast'", t.id).length > 0
  const connectorCopy =
    chiefConnector && !chiefReview && !ownerGoal ? chiefConnectorPageCopy(p, t.id, t.input) : undefined
  if (connectorCopy !== undefined) recordSegment(null, null, false)
  const literalDelivery =
    connectorCopy === undefined && toolkitAllowed && !ownerGoal
      ? await sendLiteralConnectedMessage(p, principal, t, () => recordSegment(null, null, false), controller.signal)
      : undefined
  let deckOpening: string | undefined
  if (
    literalDelivery === undefined &&
    toolkitAllowed &&
    principal.chiefStaff &&
    !chiefConnector &&
    !chiefReview &&
    !ownerGoal &&
    chiefDeckReviewIntent(t.input) &&
    !p.rows(`select 1 from events where task=? and (kind='upload' or json_type(body,'$.quote')='object') limit 1`, t.id)
      .length
  ) {
    recordSegment(null, null, false)
    const result = await invoke(p, principal, 'chief.staff', { action: 'deck', limit: 1 }, controller.signal)
    deckOpening =
      result.outcome === 'ok'
        ? chiefDeckOpening(result.data as Awaited<ReturnType<typeof chiefDeck>>)
        : 'I could not read the current Clear the deck queue. ' + result.summary
  }
  const hostReply = connectorCopy ?? literalDelivery ?? deckOpening

  return { lightRun, hostReply }
}
