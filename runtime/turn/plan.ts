import type { Pack } from '../store.ts'
import type { Engine } from '../engine.ts'
import type { Binding } from '../providers.ts'
import type { taskTier } from '../model-usage.ts'
import type { buildContext } from './context.ts'
import type { selectBinding } from './select-binding.ts'
import type { runSpecialJob } from './special-job.ts'
import type { prepareWorkspace } from './workspace.ts'
import type { readConversation } from './conversation.ts'
import type { readRequest } from './request.ts'
import type { grantAccess } from './access.ts'
import type { restoreSession } from './session.ts'
import type { readChecks } from './checks.ts'
import type { describeManifest } from './manifest.ts'
import type { writeInstructions } from './instructions.ts'
import type { writeRequest } from './request-prompt.ts'
import type { composeSections } from './sections.ts'
import type { readContacts } from './contacts.ts'
import type { addGuidance } from './guidance.ts'
import type { fitPrompt } from './prompt.ts'
import type { trackSources } from './sources.ts'
import type { replyFromHost } from './host-reply.ts'
import type { callProvider } from './provider.ts'

export type TurnState = {
  binding: Binding & { provider: string }
  tier: ReturnType<typeof taskTier>
  suspended: boolean
}
export type Turn = { engine: Engine; p: Pack; t: Record<string, any>; controller: AbortController }
type Stage<F extends (...args: never[]) => unknown> = NonNullable<Awaited<ReturnType<F>>>
export type TurnSelection = Stage<typeof selectBinding>
export type TurnJob = Stage<typeof runSpecialJob>
export type TurnWorkspace = Stage<typeof prepareWorkspace>
export type TurnConversation = Stage<typeof readConversation>
export type TurnRequest = Stage<typeof readRequest>
export type TurnAccess = Stage<typeof grantAccess>
export type TurnSession = Stage<typeof restoreSession>
export type TurnManifest = Stage<typeof describeManifest>
export type TurnInstructions = Stage<typeof writeInstructions>
export type TurnChecks = Stage<typeof readChecks>
export type TurnRequestPrompt = Stage<typeof writeRequest>
export type TurnSections = Stage<typeof composeSections>
export type TurnContacts = Stage<typeof readContacts>
export type TurnGuidance = Stage<typeof addGuidance>
export type TurnPrompt = Stage<typeof fitPrompt>
export type TurnSources = Stage<typeof trackSources>
export type TurnHostReply = Stage<typeof replyFromHost>
export type TurnReply = Stage<typeof callProvider>
export type TurnContext = Stage<typeof buildContext>
export type TurnReady = TurnContext & TurnHostReply
