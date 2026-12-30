import { z } from 'zod'
import type { Pack } from '../store.ts'
import type { DraftPublisher, Principal, Row } from '../toolkit/contracts.ts'
import type { PackEnvelope } from '../pack-envelope.ts'

export { z }
export { KitError, deny, scrub, readOnlyEffects, mayEditWorkspace, type DraftPublisher, type Principal, type Row } from '../toolkit/contracts.ts'
export { hostExecutable, hostPathExecutable } from '../toolkit/host-executable.ts'
export { githubItemLink } from '../toolkit/evidence-url.ts'
export { ownProcessesOnly } from '../sandbox.ts'
export { storedWorkspace } from '../pack-config.ts'
export { approvedOnCondition } from '../authority/merge.ts'
export { trackConversationWork } from '../conversation-work.ts'
export { runtimeChild } from '../runtime-children.ts'
export { envelopeTextLimit, packEnvelope, type PackEnvelope } from '../pack-envelope.ts'
export type { Pack }

export async function launchChromium(custom = '') {
  return (await import('../toolkit/browser.ts')).launchChromium(custom)
}
export async function githubCli() {
  const { environment, ghBin } = await import('../toolkit/github-repository.ts')
  return { environment, ghBin }
}

export type Settings = Readonly<Record<string, string | number | boolean>>
export type ConnectorLevel = 'brief' | 'read' | 'work'

export type ConnectorScope = {
  kind: 'telegram'
  source: string
  member: string
  repository: string
  user: string
  level?: ConnectorLevel
  verifiedOwner(): boolean
}

export type ExtensionBase = {
  id: string
  dir: string
  settings: Settings
  secret(name: string): string | undefined
  log(event: string, fields?: Record<string, unknown>): void
  fetch: typeof fetch
}

export type PrincipalContext = ExtensionBase & {
  p: Pack
  task: { id: string; owner: string; thread: string; root: string; parent: string | null }
  connector?: ConnectorScope
  ownerRequest: boolean
}

export type PrincipalGrant = {
  facts?: Record<string, unknown>
  operator?: boolean
  publisher?: DraftPublisher
  guard?: () => void
  connectorTools?: Readonly<Record<string, 'read' | 'write'>>
}

export type AllowContext = { settings: Settings; facts: Readonly<Record<string, unknown>> }

export type MemorySearchRow = Row

export type EmbedOptions = {
  task?: 'query' | 'document'
  dim?: number
}

export type EmbedFunction = (
  texts: readonly string[],
  opts?: EmbedOptions,
) => Promise<readonly (readonly number[])[] | null>

export type EmbedProvider = {
  embed: EmbedFunction
}

export type ArtifactTier = 'hot' | 'warm' | 'cold'

export type ArtifactArchiveRequest = {
  uri?: string
  path: string
  sha256: string
  bytes: number
  kind: string
}

export type ArtifactArchiveResult = {
  uri: string
  tier: ArtifactTier
}

export type ArchiveArtifactFunction = (req: ArtifactArchiveRequest) => Promise<ArtifactArchiveResult | null>

export { artifactUriPattern, formatArtifactUri, parseArtifactUri } from './manifest.ts'

export type ExtensionHookContext = ExtensionBase & {
  p: Pack
  embed: EmbedFunction
}

export type ToolContext = ExtensionBase & {
  p: Pack
  c: Principal
  tool: string
  signal: AbortSignal
  facts: Readonly<Record<string, unknown>>
  connector?: ConnectorScope
  access(input?: Row): void
  embed: EmbedFunction
  archiveArtifact: ArchiveArtifactFunction
}

export type ToolResult = {
  summary: string
  data: unknown
  provenance?: string[]
  outcome?: 'ok' | 'failed'
}

export type ExtensionTool = {
  group: string
  label: string
  verb: string
  description: string
  input: z.ZodRawShape
  output: z.ZodType
  timeoutMs?: number
  readOnlyActions?: readonly string[]
  newestRunOnly?: boolean
  /** Static guidance after session eligibility is refused; never grants access. */
  unavailableHint?: string
  direct?: boolean
  context?: boolean
  search?: readonly string[]
  shared?: boolean
  connectorTool?: boolean
  guestTool?: boolean
  allowed?: (c: Principal, ctx: AllowContext) => boolean
  assign?: { criteria: string; question: string; refuse?: RegExp }
  preflight?: (args: Row, ctx: ToolContext) => void
  run: (args: Row, ctx: ToolContext) => Promise<ToolResult>
}

export type ExtensionMigration = { id: string; sql: string; down?: string }

export type OwnerRequest = { thread: string; key: string; text: string; surface: 'chat' | 'chief' | 'connector' }

export type OwnerIntent = {
  matches(text: string): boolean
  adminOnly?: boolean
  start(ctx: ExtensionBase & { p: Pack }, request: OwnerRequest): { task: string; origin: string } | undefined
  unavailable: string
}

export type ReleaseTarget = { repository: string; health: string; smoke: string; evidenceTool?: string; label: string }

export type Worker = { tick(): Promise<void> | void; close(): void; readonly inFlight: number }

export type AgentIdentity = { agent: string; name: string; keyId: string; source: string }
export type AgentCheck = { ok: true; identity: AgentIdentity } | { ok: false; code: string }
export type AgentVerifier = {
  protocol?: 'tap'
  verifyRegistered?(request:Request,nowSeconds?:number): Promise<AgentCheck>
  verify(request: Request, nowSeconds?: number): Promise<AgentCheck>
  failure?(code: string, headers: Headers, method: string): string
  instructions?(url: string): string
  transportHeaders?: readonly string[]
}

export type PeerAddress = { peer: string; port: number; cert: string }
export type PeerConnection = PeerAddress & {
  alive(): boolean
  close(): Promise<unknown> | void
  send(target: PeerAddress, body: PackEnvelope): Promise<boolean>
}
export type PeerTransport = {
  open(keyPath: string, inbound: (from: string, body: PackEnvelope) => void): Promise<PeerConnection>
}

export type ServerCommand = (action: string, args: Record<string, unknown>) => Promise<unknown>
export type ServerContext = ExtensionBase & { command: ServerCommand; publicUrl: () => string }

export type BoardMessage = Readonly<{ packId: string; id: string; author: string; text: string; created: number }>

/** A test or type check an agent asked for in the homebase. `excluded` means it may not read every file there. */
export type RemoteCheck = { root: string; command: string; args: string[]; excluded: boolean }
export type RemoteCheckResult = { exitCode: number; stdout: string; stderr: string; where: string }

export type ExtensionDefinition = {
  tools?: Record<string, ExtensionTool>
  migrations?: readonly ExtensionMigration[]
  principal?: (ctx: PrincipalContext) => PrincipalGrant | undefined
  roleAliases?: Readonly<Record<string, string>>
  hooks?: {
    prompt?: (c: Principal, ctx: ExtensionBase & { p: Pack; facts: Readonly<Record<string, unknown>> }) => string | undefined
    rerankMemories?: (
      query: string,
      candidates: readonly MemorySearchRow[],
      ctx: ExtensionHookContext & { c: Principal },
    ) => readonly MemorySearchRow[] | undefined | Promise<readonly MemorySearchRow[] | undefined>
    onBoardMessage?: (msg: BoardMessage, ctx: ExtensionBase & { p: Pack }) => void | Promise<void>
    /** Provide embeddings for a Pack so retrieval and archive plugins share one vector space without network access. */
    embedProvider?: (ctx: ExtensionBase & { p: Pack }) => EmbedProvider | undefined
    /** Move or register a Pack artifact in a hot, warm or cold storage tier. Return null to decline. */
    archiveArtifact?: (req: ArtifactArchiveRequest, ctx: ExtensionHookContext) => Promise<ArtifactArchiveResult | null>
    ownerIntents?: readonly OwnerIntent[]
    /** Run a check on another computer. Return undefined to run it here, which is also what happens on any error. */
    check?: (request: RemoteCheck, ctx: ExtensionBase & { p: Pack; signal: AbortSignal }) => Promise<RemoteCheckResult | undefined>
    releaseTarget?: (ctx: ExtensionBase) => ReleaseTarget | undefined
    worker?: (ctx: ExtensionBase & { packs: () => ReadonlySet<Pack> }) => Worker
    roomVerifier?: (ctx: ExtensionBase & { publicUrl: () => string }) => AgentVerifier
    roomAuth?: { intro: string; identity: string; steps: (url: string) => string[]; help: (url: string) => string[]; registered?: string[] }
    roomPeer?: { invite: string; help: string }
    server?: (ctx: ServerContext) => { stop(): void } | undefined
    peerTransport?: (ctx: ExtensionBase) => PeerTransport
  }
  commands?: Record<string, (args: Record<string, unknown>, ctx: ExtensionBase & { packs: () => ReadonlySet<Pack> }) => unknown>
}

export function defineExtension(definition: ExtensionDefinition): ExtensionDefinition {
  return definition
}
