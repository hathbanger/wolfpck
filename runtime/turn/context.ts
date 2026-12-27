import { grantAccess } from './access.ts'
import { startupMemory } from '../toolkit/startup-memory.ts'
import { readContacts } from './contacts.ts'
import { readConversation } from './conversation.ts'
import { addGuidance } from './guidance.ts'
import { writeInstructions } from './instructions.ts'
import { describeManifest } from './manifest.ts'
import { readChecks } from './checks.ts'
import type { Turn, TurnJob, TurnSelection } from './plan.ts'
import { fitPrompt } from './prompt.ts'
import { writeRequest } from './request-prompt.ts'
import { readRequest } from './request.ts'
import { composeSections } from './sections.ts'
import { restoreSession } from './session.ts'
import { trackSources } from './sources.ts'
import { prepareWorkspace } from './workspace.ts'

export async function buildContext(turn: Turn, start: TurnSelection & TurnJob) {
  const placed = { ...start, ...prepareWorkspace(turn, start) }
  const conversation = readConversation(turn, placed)
  if (!conversation) return
  const heard = { ...placed, ...conversation }
  const requested = { ...heard, ...readRequest(turn, heard) }
  const permitted = { ...requested, ...grantAccess(turn, requested) }
  const { p, t, controller } = turn
  // Start the optional lookup alongside normal context preparation, once per task.
  const recall =
    permitted.toolkitAllowed &&
    !permitted.path.assignmentOnly &&
    !permitted.selectedReview &&
    !permitted.publicIssueOnly &&
    !permitted.principal.scheduled &&
    !p.rows('select 1 from segments where task=? limit 1', t.id).length
      ? startupMemory(p, permitted.principal, t.input, controller.signal)
      : undefined
  const resumed = { ...permitted, ...restoreSession(turn, permitted) }
  const described = { ...resumed, ...(await describeManifest(turn, resumed)) }
  const instructed = { ...described, ...writeInstructions(turn, described) }
  const checked = { ...instructed, ...(await readChecks(turn, instructed)) }
  const asked = { ...checked, ...writeRequest(turn, checked) }
  const sectioned = { ...asked, ...composeSections(turn, asked) }
  const introduced = { ...sectioned, ...readContacts(turn, sectioned) }
  const guided = { ...introduced, ...(await addGuidance(turn, introduced)) }
  const fitted = { ...guided, ...fitPrompt(turn, guided, await recall) }
  return { ...fitted, ...trackSources(turn, fitted) }
}
