import { executionTool, isCoreTool, prTool, type CoreToolId, type ToolId } from '../contracts.ts'
import type { PrVariant } from '../tools/github.ts'
import type { InvokeState } from '../invocation.ts'
import { browserHandlers } from './browser.ts'
import { chatHandlers } from './chat.ts'
import { codingHandlers } from './coding.ts'
import { computerHandlers } from './computer.ts'
import { councilHandlers } from './council.ts'
import { githubHandlers } from './github.ts'
import { knowledgeHandlers } from './knowledge.ts'
import { messagingHandlers } from './messaging.ts'
import { oracleHandlers } from './oracle.ts'
import { packHandlers } from './pack.ts'
import { profileHandlers } from './profile.ts'
import { peopleHandlers } from './people.ts'
import { connectedTool } from '../../extensions/connected.ts'
import { connectedCallTool, extensionCallTool, providersHandlers } from './providers.ts'
import { skillsHandlers } from './skills.ts'
import { teamHandlers } from './team.ts'
import { workHandlers } from './work.ts'
import { workshopHandlers } from './workshop.ts'

// 'settled' means the handler recorded its own outcome, so shared source and provenance recording is skipped.
export type ToolHandler = (inv: InvokeState) => Promise<'settled' | void>

type ExecutionTool = Exclude<CoreToolId, PrVariant | typeof prTool>
let table: Record<ExecutionTool, ToolHandler> | undefined

export function toolHandler(id: ToolId): ToolHandler {
  const canonical = executionTool(id)
  const handlers: Record<ExecutionTool, ToolHandler> = (table ??= {
    ...browserHandlers,
    ...chatHandlers,
    ...codingHandlers,
    ...computerHandlers,
    ...councilHandlers,
    ...githubHandlers,
    ...knowledgeHandlers,
    ...messagingHandlers,
    ...oracleHandlers,
    ...packHandlers,
    ...peopleHandlers,
    ...profileHandlers,
    ...providersHandlers,
    ...skillsHandlers,
    ...teamHandlers,
    ...workHandlers,
    ...workshopHandlers,
  })
  return isCoreTool(canonical) ? handlers[canonical] : connectedTool(canonical) ? connectedCallTool : extensionCallTool
}
