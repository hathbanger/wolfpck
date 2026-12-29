import type { Pack } from '../store.ts'
import { finishIncompleteSwarmWorker, swarmReadyForAssessment } from '../swarm-board.ts'
import { finishInterruptedSwarmWait, finishSwarmWorker, swarmRole } from '../swarm-state.ts'
import type { JobPath } from './job-path.ts'

const shared = { taskScoped: true, savesSession: false, freshSession: true } satisfies Partial<JobPath>

const coordinatorGuidance =
  '\nThis owner opted into a Pack swarm. Start with one team.consult ask-and-wait batch (primary plus additional) of two to four eligible workers on independent parts of the original objective; do not set mode=assign or background. Workers use their configured work models. Set useOwnerRequest=true for each worker and use success to describe their distinct deliverable. Ask each to post a concrete finding with its exact evidence on the swarm board, then reply. On resumption use work.swarm_read to synthesize attributed results. Never claim completion without the independent goal assessment.'

const workerGuidance =
  '\nYou are a worker on the current Pack swarm. Do the delegated work yourself and post a concise finding with exact evidence using work.swarm_post and a stable key. Use work.swarm_read to get peer findings and member IDs, then pass the returned next cursor to read only new notes. Mention another worker only when they can act on a concrete finding. Do not poll or create new assignments for board coordination. Reply normally when done. Only if a specific peer is expected to unblock you, call work.swarm_wait and end the turn if it returns waiting=true. On a resumed turn, read the board before acting.'

const unverified =
  '\n\n_Swarm completion is unverified: the host needs authorized board reads and tracked replies from every enrolled worker (at least two)._'

// The teammates in an owner-enabled swarm: one coordinates, the others each report a finding.
export function swarmRolePath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  const role = swarmRole(p, t.root, t.id)
  if (role === 'coordinator')
    return {
      ...shared,
      swarmRole: role,
      roleGuidance: coordinatorGuidance,
      assessment: { ready: (principal) => swarmReadyForAssessment(p, principal), missing: unverified },
    }
  if (role === 'worker')
    return {
      ...shared,
      swarmRole: role,
      roleGuidance: workerGuidance,
      interrupted: () => finishInterruptedSwarmWait(p, { id: t.id, root: t.root, epoch: t.epoch }),
      workerState: (principal, segment, text) =>
        finishSwarmWorker(p, { id: t.id, root: t.root }, segment) ??
        finishIncompleteSwarmWorker(p, principal, { id: t.id, thread: t.thread }, text),
    }
}
