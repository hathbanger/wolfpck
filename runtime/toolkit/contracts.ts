import { repoIndexTools } from './tools/repo-index.ts'
import { mailTools } from './tools/mail.ts'
import { workshopTools } from './tools/workshop.ts'
import { skillsTools } from './tools/skills.ts'
import { appsTools } from './tools/apps.ts'
import { codingTools } from './tools/coding.ts'
import { teamTools } from './tools/team.ts'
import { messagingTools } from './tools/messaging.ts'
import { peopleTools } from './tools/people.ts'
import { workspaceTools } from './tools/workspace.ts'
import { computerTools } from './tools/computer.ts'
import { prTools } from './tools/pr.ts'
import { githubTools, prAction, prVariants, type PrVariant } from './tools/github.ts'
export { prAction } from './tools/github.ts'
import { chatTools } from './tools/chat.ts'
import { workTools } from './tools/work.ts'
import { integrationsTools } from './tools/integrations.ts'
import { knowledgeTools } from './tools/knowledge.ts'
import { toolkitTools } from './tools/toolkit.ts'
import { councilTools } from './tools/council.ts'
import { oracleTools } from './tools/oracle.ts'
import { profileTools } from './tools/profile.ts'
import { memoryTools } from './tools/memory.ts'
import { desktopTools } from './tools/desktop.ts'
import { browserTools } from './tools/browser.ts'
import { workWatchReportFields } from './tools/fields.ts'
import { wakeOnInput } from './side-tool-input.ts'
import type { HandoffReason } from '../workshop/handoff-reasons.ts'
import type { Refusal } from '../authority/refusals.ts'
import { extensionTool,extensionToolIds,setCoreTools } from '../extensions/registry.ts'
import { z } from 'zod'
export const unchangedCheckTestsRequired = 'Supply at least one existing test path in tests to check this revision without edits.'
export const scheduledWorkWatchInput = z.strictObject({
  action:z.literal('report'),
  ...workWatchReportFields,
  wakeOn:wakeOnInput.optional().describe('What wakes the watch after this check. Replaces what it waits for now. A job or time counts once.'),
  evidence:workWatchReportFields.evidence.describe('Top-level result IDs of successful current reads. Done requires one or more. An unshared-source preflight can only support blocked.'),
})
export const scheduledWorkWatchDescription = 'Report the current scheduled watch. Observation: at most 700 characters. Each stable fact: at most 200 characters. Evidence: at most 12 current receipt IDs.'
export const catalog = {
  ...repoIndexTools,
  ...mailTools,
  ...workshopTools,
  ...skillsTools,
  ...appsTools,
  ...codingTools,
  ...teamTools,
  ...messagingTools,
  ...peopleTools,
  ...workspaceTools,
  ...computerTools,
  ...githubTools,
  ...prVariants,
  ...prTools,
  ...chatTools,
  ...workTools,
  ...integrationsTools,
  ...knowledgeTools,
  ...toolkitTools,
  ...councilTools,
  ...oracleTools,
  ...profileTools,
  ...memoryTools,
  ...desktopTools,
  ...browserTools,
}
export type CoreToolId = keyof typeof catalog
export type ExtensionToolId = string & { readonly __extensionTool: true }
export type ToolId = CoreToolId | ExtensionToolId
/** Its actions run as the tools they stand for, so it shares their grant and has no receipt of its own. */
export const prTool = 'github.pr'
export type ExecutionToolId = Exclude<ToolId, PrVariant | typeof prTool>
export function executionTool(id: ToolId): ExecutionToolId {
  return prAction(id) || id === prTool ? 'github.pull_request' : id as ExecutionToolId
}
setCoreTools(() => new Set(Object.keys(catalog)))
export function isCoreTool(id: string): id is CoreToolId {
  return Object.hasOwn(catalog, id)
}
export function toolId(id: unknown): ToolId {
  if (typeof id !== 'string' || !(isCoreTool(id) || extensionTool(id)))
    throw Error('Unknown toolkit operation.')
  return id as ToolId
}
export type ToolSpec = {
  category: string
  provider: string
  permission: string
  description: string
  version: number
  timeoutMs: number
  cancellation: string
  input: z.ZodObject
}
export function toolSpec(id: ToolId): ToolSpec {
  if (isCoreTool(id)) return catalog[id] as ToolSpec
  const e = extensionTool(id)
  if (!e) throw Error('Unknown toolkit operation.')
  return {
    category: e.spec.group, provider: e.spec.label, permission: e.spec.verb, description: e.spec.description,
    version: 1, timeoutMs: e.spec.timeoutMs ?? 25000,
    cancellation: 'Abort on cancellation or revoked access; committed writes remain in history.', input: e.input,
  }
}
export function packTools(p: import('../store.ts').Pack, includePrVariants = false): [ToolId, ToolSpec][] {
  return [
    ...Object.entries(catalog).filter(([id]) => includePrVariants || executionTool(id as ToolId) === id).map(([id, d]) => [id as ToolId, d as ToolSpec] as [ToolId, ToolSpec]),
    ...extensionToolIds(p).map(id => [id as ToolId, toolSpec(id as ToolId)] as [ToolId, ToolSpec]),
  ]
}
export function toolOutput(id: ToolId): z.ZodType {
  if (isCoreTool(id)) return catalog[id].output
  const e = extensionTool(id)
  if (!e) throw Error('Unknown toolkit operation.')
  return e.spec.output
}
export { toolAudience, explicitlyReadOnly, readOnlyActions, checkReadOnlyAction, readOnlyEffects, hasWorkspaceSession, mayEditWorkspace, sessionAllows } from './session-policy.ts'
export type { DraftPublisher, Principal } from './session-policy.ts'
export type Row = Record<string, any>
export const envelope = z.strictObject({
  id: z.string(),
  outcome: z.enum([
    'ok',
    'denied',
    'failed',
    'cancelled',
    'review_expired',
    'partial',
    'unknown',
    'waiting_for_authorization',
    'conflict',
    'setup_required',
    'stale',
    'limited',
  ]),
  summary: z.string().max(600),
  data: z.unknown(),
  provenance: z.array(z.string()),
  artifacts: z.array(z.string()),
  next: z.number().nullable(),
})
/** Why a call failed, for code that acts on it. The message can then change freely. */
export type FailureReason =
  | 'path-absent'
  | 'job-running'
  | 'test-failed'
  | 'test-denied'
  | 'test-port-blocked'
  | 'test-blocked'
  | 'test-file-absent'
  | 'test-not-selected'
  | 'type-errors'
  | 'pr-format-protected-text'
  | 'pr-edit-protected-text'
export class KitError extends Error {
  outcome: z.infer<typeof envelope>['outcome']
  readonly reason?: 'grant'|'context'
  readonly handoffReason?: HandoffReason
  readonly refusal?: Refusal
  code?: FailureReason
  /** GitHub refused this call at its request limit, until this time. */
  githubLimit?: number

  constructor(outcome: KitError['outcome'], message: string, reason?: 'grant'|'context', handoffReason?: HandoffReason, refusal?: Refusal) {
    super(message)
    this.outcome = outcome
    this.reason = reason
    this.handoffReason = handoffReason
    this.refusal = refusal
  }
}
export function failure(code: FailureReason, message: string, outcome: KitError['outcome'] = 'failed') {
  return Object.assign(new KitError(outcome, message), { code })
}
export function deny(): never {
  throw new KitError('denied', 'Access is unavailable for this membership.')
}
export function stale(): never {
  throw new KitError(
    'stale',
    'This workspace changed. Reindex the source and retry.',
  )
}
export { scrub, scrubSource } from '../credential-redaction.ts'
export { chromeObservation, nativeWindowObservation, nativeWindowImage, workWatchObservationLimit, assessmentInput } from './tools/fields.ts'
