import { isCoreTool, type CoreToolId, type ToolId } from '../contracts.ts'
import type { InvokeState } from '../invocation.ts'
import { browserHandlers } from './browser.ts'
import { chatHandlers } from './chat.ts'
import { codingHandlers } from './coding.ts'
import { computerHandlers } from './computer.ts'
import { councilHandlers } from './council.ts'
import { githubHandlers } from './github.ts'
import { knowledgeHandlers } from './knowledge.ts'
import { messagingHandlers } from './messaging.ts'
import { packHandlers } from './pack.ts'
import { peopleHandlers } from './people.ts'
import { extensionCallTool, providersHandlers } from './providers.ts'
import { skillsHandlers } from './skills.ts'
import { teamHandlers } from './team.ts'
import { workHandlers } from './work.ts'
import { workshopHandlers } from './workshop.ts'

// 'settled' means the handler recorded its own outcome, so shared source and provenance recording is skipped.
export type ToolHandler = (inv: InvokeState) => Promise<'settled' | void>

let table: Record<CoreToolId, ToolHandler> | undefined

export function toolHandler(id: ToolId): ToolHandler {
  const handlers: Record<CoreToolId, ToolHandler> = (table ??= {
    ...browserHandlers,
    ...chatHandlers,
    ...codingHandlers,
    ...computerHandlers,
    ...councilHandlers,
    ...githubHandlers,
    ...knowledgeHandlers,
    ...messagingHandlers,
    ...packHandlers,
    ...peopleHandlers,
    ...providersHandlers,
    ...skillsHandlers,
    ...teamHandlers,
    ...workHandlers,
    ...workshopHandlers,
  })
  return isCoreTool(id) ? handlers[id] : extensionCallTool
}
