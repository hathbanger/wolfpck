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
  // Where the time goes before the model is first called, so a slow start can be traced to its stage.
  const begun = performance.now()
  const stages: Record<string, number> = {}
  let mark = begun
  const timed = <T>(stage: string, value: T) => {
    const now = performance.now()
    stages[stage] = Math.round(now - mark)
    mark = now
    return value
  }
  const placed = { ...start, ...timed('workspace', prepareWorkspace(turn, start)) }
  const conversation = timed('conversation', readConversation(turn, placed))
  if (!conversation) return
  const heard = { ...placed, ...conversation }
  const requested = { ...heard, ...timed('request', readRequest(turn, heard)) }
  const permitted = { ...requested, ...timed('access', grantAccess(turn, requested)) }
  const { p, t, controller } = turn
  // Start the optional lookup alongside normal context preparation, once per task.
  const recall =
    permitted.toolkitAllowed &&
    !permitted.path.assignmentOnly &&
    !permitted.path.briefOnly &&
    !permitted.principal.scheduled &&
    !p.rows('select 1 from segments where task=? limit 1', t.id).length
      ? startupMemory(p, permitted.principal, t.input, controller.signal)
      : undefined
  const resumed = { ...permitted, ...timed('session', restoreSession(turn, permitted)) }
  const described = { ...resumed, ...timed('manifest', await describeManifest(turn, resumed)) }
  const instructed = { ...described, ...timed('instructions', writeInstructions(turn, described)) }
  const checked = { ...instructed, ...timed('checks', await readChecks(turn, instructed)) }
  const asked = { ...checked, ...timed('requestPrompt', writeRequest(turn, checked)) }
  const sectioned = { ...asked, ...timed('sections', composeSections(turn, asked)) }
  const introduced = { ...sectioned, ...timed('contacts', await readContacts(turn, sectioned)) }
  const guided = { ...introduced, ...timed('guidance', await addGuidance(turn, introduced)) }
  const memory = timed('memory', await recall)
  const fitted = { ...guided, ...timed('prompt', fitPrompt(turn, guided, memory)) }
  return { ...fitted, ...trackSources(turn, fitted, { begun, stages }) }
}
