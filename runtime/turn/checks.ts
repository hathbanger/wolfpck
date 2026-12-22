import { sharedChecks } from '../toolkit/check-receipts.ts'
import type { Turn, TurnAccess, TurnConversation, TurnRequest, TurnSelection } from './plan.ts'

export async function readChecks(turn: Turn, plan: TurnSelection & TurnConversation & TurnRequest & TurnAccess) {
  const { p, t, controller } = turn
  const { briefForPeer, followup, principal, modelEvaluationBinding, toolkitAllowed } = plan
  if ((!briefForPeer && !followup) || modelEvaluationBinding || principal.externalConversation || !toolkitAllowed)
    return { teammateChecks: [], checkResources: [] }
  const { checks, resources } = await sharedChecks(p, t, t.owner, controller.signal)
  return { teammateChecks: checks, checkResources: resources }
}
