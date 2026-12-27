import type { PageQuestion } from '../page-interactions.ts'
import type { PackHistoryPage, PackSnapshot, PackSyncDelta } from '../pack-snapshot.ts'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { z } from 'zod'
import type { answerNotifications } from '../answer-notifications.ts'
import type { chiefNotifications } from '../chief-notifications.ts'
import type { CommandCenterCosts } from '../command-center-cost.ts'
import type { CommandCenterWork } from '../command-center-work.ts'
import type { desktopMessages } from '../desktop-messages.ts'
import type { Engine } from '../engine.ts'
import type { FastConversation } from '../fast-conversation.ts'
import type { Host } from '../host.ts'
import type { reportNotifications } from '../report-notifications.ts'
import type { cachedIssueRemote } from '../repository-issues.ts'
import type { bindingSchema, Pack } from '../store.ts'
import type { TeamAudits } from '../team-audit.ts'
import type { Row } from '../toolkit/contracts.ts'
import type { DependencyWatches } from '../workshop/dependency-watches.ts'
import type { HomebaseAudits } from '../workshop/homebase-audit.ts'

export const unhandled: unique symbol = Symbol('unhandled command')

type Command = (action: string, a: Record<string, any>, attachmentSession?: string) => Promise<any>
type AssistantPaths = { name: string; path: string | undefined; version: string; tier: string }[]

export type RuntimeContext = {
  base: string
  host: Host
  packs: Set<Pack>
  workshop: Pack | undefined
  commandCenter: Pack | undefined
  discovery: AssistantPaths | undefined
  foreground: number
  engine: Engine
  conversation: FastConversation
  broker: Engine['broker']
  commandCenterCosts: CommandCenterCosts
  commandCenterWork: CommandCenterWork
  teamAudits: TeamAudits
  homebaseAudits: HomebaseAudits
  dependencyWatches: DependencyWatches
  desktopFeed: ReturnType<typeof desktopMessages>
  chiefFeed: ReturnType<typeof chiefNotifications>
  reportFeed: ReturnType<typeof reportNotifications>
  answerFeed: ReturnType<typeof answerNotifications>
  remotes: ReturnType<typeof cachedIssueRemote>
  refreshing: { read(p: Pack, known?: number): Promise<any> }
  packCreations: Map<string, { fingerprint: string; result: Promise<string> }>
  slackWorkspace: z.ZodString
  groupTitle: z.ZodType<string>
  draining: () => boolean
  pageAnswer: (p: Pack) => (request: PageQuestion, live?: (text: string) => void) => Promise<string>
  str: (v: unknown, max?: number) => string
  findPack: (id: string) => Pack
  releaseProjectPacks: () => Pack[]
  packDirectory: (projects: Pack[]) => { id: string }[]
  notificationCount: (p: Pack) => number
  assistantPaths: () => AssistantPaths
  catalog: () => Promise<ModelRuntime>
  checkWorkEffort: (binding: z.infer<typeof bindingSchema>) => Promise<void>
  saveInitialToolAccess: (p: Pack, member: string, excluded: unknown, desktopVerification: unknown) => void
  registrationPath: (value: unknown) => string
  listSnapshot: (window: PackSnapshot) => PackSnapshot
  fullSnapshot: (p: Pack, rev: number) => Promise<PackSnapshot>
  syncChanges: (p: Pack, a: Record<string, any>) => PackSyncDelta
  threadHistory: (p: Pack, a: Record<string, any>) => PackHistoryPage
  messageSearch: (p: Pack, a: Record<string, any>) => object
  taskHistory: (p: Pack) => object
  command: Command
  handleCommand: Command
}
