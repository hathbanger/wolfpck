import { readOnlyText } from '../lead-brief.ts'
import { connectedAllowed } from '../extensions/connected.ts'
import { repoIndexTools } from './tools/repo-index.ts'
import { oracleAllows, type OracleRole } from '../oracle/policy.ts'
import { requestedReadOnlyScope, type ReadOnlyScope } from '../read-only.ts'
import { type TelegramGuestLevel } from '../telegram-guest-access.ts'
import { extensionTool } from '../extensions/registry.ts'
import { isCoreTool, KitError, type Row, type ToolId } from './contracts.ts'

/** A connector-scoped publisher that opens new draft PRs from a separate GitHub account. */
export type DraftPublisher = {
  remote: string
  footer: string
  admit(input: Row): void
  profile(): Promise<string>
  authorize(kind: 'push' | 'api', args: readonly string[]): Promise<void>
  confirm(pr: Row, expected: { repository: string; branch: string; commit: string }): Promise<void>
}
export type Principal = {
  planWork?: 'start' | 'code'
  swarmRole?: 'coordinator' | 'worker'
  awakeDeadline?: number
  toolQuery?: string
  resident?: boolean
  side?: 'main' | 'side'
  /** Host-only link to a single check requested by this side session. */
  sideCheckRequest?: string
  /** Its own job in a side session that only answers and rests. */
  idea?: boolean
  /** Set for every job in an Oracle's store. It decides alone what that job may use. */
  oracle?: OracleRole
  buildLead?: string
  buildConversation?: boolean
  issueBuild?: { task: string; url: string; repository: string; base?: string | null }
  batchReview?: { url: string; head: string }
  batchRepair?: { url: string; head: string }
  actor: 'owner' | 'agent'
  ownerReleaseEvidence?: true
  member: string
  session: string
  run: string
  root: string
  guard: () => void
  contextSection?: (section: string) => string | undefined
  audience: string[]
  planReportTask?: string
  runbookTask?: string
  appDraft?: string
  care?: {
    watch: string
    url: string
    task: string
    repositories?: string[]
    unreadable?: string[]
    reviewOnly?: boolean
  }
  monitorAssist?: boolean
  scheduled?: boolean
  workWatch?: boolean
  prReview?: { child: string; url: string; head: string }
  workshopMember?: boolean
  workshopAvailable?: boolean
  council?: boolean
  councilTurn?: 'assess' | 'report'
  councilDiscussing?: boolean
  councilHearing?: boolean
  dexter?: boolean
  modelAdvisor?: boolean
  steward?: boolean
  workshopCrew?: boolean
  modelEvaluator?: boolean
  workshopAlpha?: boolean
  packCapacityAlpha?: boolean
  packSecond?: boolean
  chiefOfStaffHandoff?: { name: string; alpha: string; alphaMember: string }
  notifyAlpha?: boolean
  ownerExecution?: boolean
  // That request is a routine the owner ran by hand.
  runByHand?: boolean
  // The owner, or a step on the way here, limited changes for this work.
  ownerRestraint?: boolean
  // The lead who set that limit, when it was not the owner.
  leadLimit?: string
  // The owner's own request leads to this job, so it may ask for a merge. What they said is read when it does.
  ownerMerge?: boolean
  pluginRead?: (resource: string) => string | undefined
  permissionsRole?: import('../workshop/permissions-cases.ts').PermissionsRole
  reviewId?: string
  readOnlyTask?: boolean
  readOnlyScope?: ReadOnlyScope
  workshopModelReview?: boolean
  readOnlyRole?: boolean
  teammateChoiceReview?: boolean
  workHandoff?: boolean
  windowPilot?: boolean
  xBrowserHandoff?: { origin: string; sender: string; recipient: string }
  explicitNativeX?: boolean
  nativeXLead?: boolean
  nativeXHandoff?: {
    requestKey: string
    leadThread: string
    task: string
    member: string
    account: string
    target: string
    contact: string
    query: string
    context: string
    instruction: string
    literal?: string
    chief?: import('../command-center.ts').ChiefNativeXBinding
  }
  draftRequested?: boolean
  workspaceAssignment?: boolean
  publicIssueOnly?: boolean
  authenticatedIssue?: { child: string; url: string; role: 'engineering' | 'qa' }
  goalRecipient?: boolean
  handoffMembers?: ReadonlyArray<{ id: string; name: string }>
  consultationMembers?: ReadonlyArray<{ id: string; name: string }>
  // Diagnostic context prepared before grants filter the offered recipient directory.
  consultationScope?:
    | { kind: 'restricted'; block?: import('../goal-consultation.ts').SharingBlock }
    | { kind: 'context' | 'answered' }
    | {
        kind: 'eligible'
        members: ReadonlyArray<{ id: string; name: string }>
      }
  externalConversation?: boolean
  slackAlphaHandoff?: boolean
  slackProjectReader?: boolean
  slackNotesOnly?: boolean
  slackOwnerDM?: { team: string; home: string; key: string; origin: string }
  slackOperator?: {
    repository: string
    councils: string[]
    github?: { app: import('../slack-github-app.ts').SlackGithubPublisher }
  }
  ownerPeople?: boolean
  /** Another session on the owner's own computer passed the request on. Opens only the connected tools they always allow. */
  ownerPassedOn?: boolean
  chiefStaff?: boolean
  connectedSend?: boolean
  telegramOwnerRepository?: string
  telegramGuestLevel?: TelegramGuestLevel
  connectorOperator?: boolean
  connectorPublisher?: DraftPublisher
  connectorGrants?: Readonly<Record<string, 'read' | 'write'>>
  ext?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  privateAccess: boolean
}
// The specialist operates the disposable window. Every audience member still
// needs access to the checkout and the sources used for the evidence.
export function toolAudience(c: Principal, tool: string) {
  return c.workHandoff && tool === 'desktop.verify' ? [c.member] : c.audience
}
export function explicitlyReadOnly(objective: string) {
  return requestedReadOnlyScope(objective) !== undefined
}

const readOnlyBlockedTools = new Set<ToolId>([
  'agentmail.send',
  'connections.send',
  'pages.publish',
  'council.convene',
  'workspace.edit',
  'workspace.push',
  'github.run_workflow',
  'builders.retry',
  'apps.delegate',
  'pack.handoff',
  'team.leave_message',
  'chat.live_message',
  'people.suggest',
  'people.remember',
  'people.invite',
  'slack.dm',
  'slack.edit',
  'slack.delete',
  'slack.reply',
  'slack.react',
  'slack.upload',
  'slack.post',
  'work.artifact_publish',
  'team.den',
  'team.access',
  'team.hire',
  'team.therapy_open',
  'team.therapy_turn',
  'team.therapy_case',
  'team.therapy_submit',
])

// Mixed tools keep their inspection operations. Every dispatch uses this same policy.
export const readOnlyActions: Partial<Record<ToolId, readonly string[]>> = {
  'github.create_issue': ['check'],
  'workshop.agents': ['directory', 'read', 'status', 'flags', 'versions'],
  'github.issue_update': ['inspect', 'diff'],
  'github.pull_request': ['inspect', 'check'],
  'github.watch': ['list', 'report', 'stop', 'pause'],
  'desktop.app': ['observe', 'observe_login'],
  'telegram.guest_access': ['status'],
  'workshop.permissions': ['request', 'directory', 'cases', 'status', 'inspect', 'report'],
  'slack.channel': ['latest_alert'],
  'slack.alert_watch': ['status'],
  'pages.access': ['check'],
  'apps.author': ['describe', 'preview'],
}

export function checkReadOnlyAction(c: Principal, id: ToolId, input: Row) {
  if (c.readOnlyScope !== 'task') return
  const actions = readOnlyActions[id] ?? extensionTool(id)?.spec.readOnlyActions
  const action = input.action ?? (id === 'github.create_issue' ? 'check' : 'inspect')
  if (
    readOnlyBlockedTools.has(id) ||
    (actions && !actions.includes(action)) ||
    (id === 'github.pull_request' &&
      action === 'check' &&
      (input.edits || input.formatPaths || input.reuseDraft || input.draftRevision || input.reviewFix))
  )
    throw new KitError(
      'denied',
      readOnlyText(c.leadLimit, 'Use an inspection action or return the finding to the owner.'),
      'context',
      undefined,
      { code: c.leadLimit ? 'lead_limit' : 'owner_hold' },
    )
}

// Read-only roles retain their existing restrictions even when the owner only locks the checkout.
export function readOnlyEffects(c: Principal) {
  return c.readOnlyScope === 'task' || !!c.readOnlyRole || (!!c.readOnlyTask && c.readOnlyScope !== 'workspace')
}

export function hasWorkspaceSession(c: Principal) {
  return (c.privateAccess || !!c.workspaceAssignment) && !c.monitorAssist && !c.care && !c.appDraft
}
const telegramOwnerTools = new Set<ToolId>([
  'toolkit.list',
  'toolkit.check',
  'pack.schema',
  'pack.query',
  'project.context',
  'knowledge.guide',
  'knowledge.search',
  'source.read',
  'docs.lookup',
  'code.inspect',
  'github.repository',
  'github.issues',
  'github.create_issue',
  'github.issue_update',
  'github.pull_request',
  'team.consult',
  'team.ask_owner',
  'work.proof',
  'work.brief',
])

const teammateReviewTools = new Set<ToolId>([
  'toolkit.list',
  'toolkit.check',
  'assignment.brief',
  'project.context',
  'pack.schema',
  'pack.query',
  'knowledge.guide',
  'knowledge.search',
  'source.read',
  'code.inspect',
  'docs.lookup',
  'memory.search',
  'github.repository',
  'github.issues',
  'github.issue_update',
  'work.proof',
  'work.brief',
  'team.ask_owner',
])

const modelReviewTools = new Set<ToolId>(['toolkit.list', 'toolkit.check'])

export const mayEditWorkspace = (c: Principal) => sessionAllows(c, 'workspace.edit')

// Nothing reads the owner's "wait" before these send yet, and a side session goes on long after the owner last looked.
// Its main session sends for it.
const slackWrites = new Set<ToolId>([
  'slack.dm',
  'slack.post',
  'slack.reply',
  'slack.edit',
  'slack.delete',
  'slack.react',
  'slack.upload',
  'slack.alert_watch',
])

export function sessionAllows(c: Principal, t: ToolId): boolean {
  if (c.oracle) return oracleAllows(c.oracle, t)
  if (t === 'oracle.map' || t === 'oracle.change' || t === 'oracle.ask') return false
  if (c.idea && (t === 'work.side' || t === 'team.ask_owner')) return false
  if (t === 'work.side')
    return (
      c.actor === 'agent' &&
      !!c.side &&
      c.privateAccess &&
      !c.care &&
      !c.monitorAssist &&
      !c.council &&
      !c.externalConversation
    )
  if (c.side === 'side' && slackWrites.has(t)) return false
  if (
    c.planWork &&
    ![
      'toolkit.list',
      'toolkit.check',
      'knowledge.guide',
      'knowledge.search',
      'source.read',
      'code.inspect',
      'wolfplan.report',
    ].includes(t) &&
    !(c.planWork === 'code' && t === 'workspace.edit')
  )
    return false
  if (
    c.authenticatedIssue &&
    !['toolkit.list', 'toolkit.check', 'github.issue_update', 'github.repository', 'github.pull_request'].includes(t)
  )
    return false
  if (
    c.publicIssueOnly &&
    [
      'pack.query',
      'pack.schema',
      'work.artifact_read',
      'work.artifact_publish',
      'team.ask_owner',
      'team.consult',
    ].includes(t)
  )
    return false
  if (c.workshopModelReview && !modelReviewTools.has(t)) return false
  if (c.readOnlyScope === 'task' && readOnlyBlockedTools.has(t)) return false
  if (c.teammateChoiceReview && !teammateReviewTools.has(t)) return false
  if (t === 'team.den' || t === 'team.access')
    return c.ownerPeople === true && !c.telegramOwnerRepository && !c.chiefStaff && sessionAllows(c, 'team.hire')
  if (t === 'team.hire')
    return (
      c.actor === 'agent' &&
      c.packCapacityAlpha === true &&
      c.privateAccess &&
      !c.scheduled &&
      !c.readOnlyTask &&
      !readOnlyEffects(c) &&
      !c.goalRecipient &&
      !c.workHandoff &&
      !c.externalConversation &&
      !c.telegramGuestLevel &&
      !c.council &&
      !c.care &&
      !c.monitorAssist &&
      !c.reviewId &&
      !c.appDraft &&
      !c.issueBuild &&
      !c.batchRepair &&
      !c.batchReview &&
      !c.buildConversation &&
      !c.publicIssueOnly
    )
  if (t === 'workshop.permissions')
    return (
      c.actor === 'agent' &&
      !!c.permissionsRole &&
      (c.permissionsRole === 'observer'
        ? !!c.ownerExecution && !!c.workshopAvailable
        : c.privateAccess && !c.goalRecipient && !c.workHandoff && !c.scheduled) &&
      !c.telegramGuestLevel &&
      !c.council &&
      !c.care &&
      !c.monitorAssist &&
      !c.reviewId &&
      !c.appDraft &&
      !c.issueBuild &&
      !c.batchRepair &&
      !c.batchReview &&
      !c.buildConversation
    )
  if (c.permissionsRole === 'resident' && (!c.ownerExecution || c.runByHand))
    return ['toolkit.list', 'toolkit.check', 'team.ask_owner', 'work.proof', 'work.brief'].includes(t)
  if (t === 'workshop.plugin_catalog' || t === 'workshop.plugin_inventory')
    return (
      c.actor === 'agent' &&
      !c.externalConversation &&
      !c.telegramGuestLevel &&
      !c.telegramOwnerRepository &&
      !c.slackOwnerDM &&
      !c.council &&
      !c.care &&
      !c.monitorAssist &&
      !c.reviewId &&
      !c.appDraft &&
      !c.issueBuild &&
      !c.batchRepair &&
      !c.batchReview &&
      !c.buildConversation &&
      ((c.privateAccess &&
        !c.goalRecipient &&
        !c.workHandoff &&
        c.audience.length === 1 &&
        c.audience[0] === c.member) ||
        (!!c.ownerExecution && !!c.workHandoff && c.audience.length >= 2)) &&
      !!c.pluginRead?.(t)
    )
  if (t === 'workshop.model_evaluation')
    return (
      c.actor === 'agent' &&
      c.modelEvaluator === true &&
      c.privateAccess &&
      !c.readOnlyTask &&
      !readOnlyEffects(c) &&
      !c.externalConversation &&
      !c.telegramGuestLevel &&
      !c.goalRecipient &&
      !c.workHandoff &&
      !c.council &&
      !c.care &&
      !c.monitorAssist &&
      !c.reviewId &&
      !c.appDraft
    )
  if (t === 'workshop.model_metrics' || t === 'workshop.wolf_health')
    return (
      c.actor === 'agent' &&
      (t === 'workshop.model_metrics' ? c.modelAdvisor || c.workshopCrew : c.steward || c.workshopCrew) === true &&
      (c.privateAccess || c.workshopCrew === true) &&
      !c.externalConversation &&
      !c.telegramGuestLevel &&
      !c.council &&
      !c.care &&
      !c.monitorAssist &&
      !c.reviewId &&
      !c.appDraft
    )
  if (t === 'workshop.agents')
    return c.actor === 'agent' && c.workshopCrew === true && !c.externalConversation && !c.telegramGuestLevel
  if (
    (c.modelAdvisor || c.steward) &&
    (!c.ownerExecution || c.runByHand) &&
    ![
      'toolkit.list',
      'toolkit.check',
      'routine.chat',
      'team.consult',
      'team.ask_owner',
      'work.proof',
      'work.brief',
      'memory.search',
      'memory.write',
      'memory.update',
      'pages.list',
      'pages.publish',
      'assignment.brief',
      'chat.suggest_actions',
      'pack.query',
      'pack.schema',
    ].includes(t)
  )
    return false
  if (t === 'pack.handoff') return c.actor === 'agent' && c.slackAlphaHandoff === true
  if (t === 'owner.notify')
    return (
      c.actor === 'agent' &&
      c.notifyAlpha === true &&
      !c.council &&
      !c.reviewId &&
      !c.appDraft &&
      !c.goalRecipient &&
      !c.workHandoff
    )
  if (t === 'pages.unpublish' && (!c.workshopMember || !c.privateAccess || !c.ownerPeople || c.externalConversation))
    return false
  if (t === 'pages.access' || t === 'pages.unpublish')
    return (
      c.actor === 'agent' &&
      ((c.privateAccess &&
        (c.ownerPeople === true || !!c.slackOwnerDM) &&
        (!c.externalConversation || !!c.slackOwnerDM)) ||
        (c.externalConversation === true &&
          c.slackProjectReader === true &&
          (c.slackNotesOnly === true || !!c.slackOperator))) &&
      !c.chiefStaff &&
      !c.telegramOwnerRepository &&
      !c.telegramGuestLevel &&
      !c.scheduled &&
      !c.council &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.goalRecipient &&
      !c.workHandoff &&
      !c.appDraft &&
      !c.issueBuild &&
      !c.batchReview &&
      !c.batchRepair &&
      !c.buildConversation
    )
  if (t === 'connections.send')
    return (
      c.actor === 'agent' &&
      c.connectedSend === true &&
      (c.privateAccess || (c.externalConversation === true && c.slackProjectReader === true)) &&
      !c.telegramGuestLevel &&
      !readOnlyEffects(c) &&
      !c.goalRecipient &&
      !c.workHandoff &&
      !c.council &&
      !c.care &&
      !c.appDraft &&
      !c.issueBuild &&
      !c.batchRepair &&
      !c.batchReview &&
      !c.reviewId &&
      !c.monitorAssist
    )
  if (
    c.actor === 'agent' &&
    c.slackProjectReader &&
    (c.slackNotesOnly || c.slackOperator) &&
    [
      'toolkit.list',
      'toolkit.check',
      'knowledge.librarian',
      'knowledge.guide',
      'knowledge.search',
      'source.read',
      'docs.lookup',
      'code.inspect',
      'project.context',
    ].includes(t)
  )
    return true
  if (c.slackNotesOnly) return t === 'toolkit.list'
  if (c.slackOperator)
    return (
      c.actor === 'agent' &&
      (['toolkit.list', 'github.issue_update', 'github.repository'].includes(t) ||
        (t === 'council.convene' && c.slackOperator.councils.length > 0))
    )
  if (t === 'slack.channel')
    return (
      c.actor === 'agent' &&
      !!c.slackOwnerDM &&
      c.privateAccess &&
      !c.scheduled &&
      !c.council &&
      !c.reviewId &&
      !c.appDraft &&
      !c.workHandoff &&
      !c.goalRecipient
    )
  if (c.explicitNativeX && ['computer.chrome', 'computer.window', 'computer.terminal', 'agentmail.send'].includes(t))
    return false
  if (t === 'telegram.guest_access')
    return (
      c.actor === 'agent' &&
      (c.chiefStaff === true ||
        (c.privateAccess && !readOnlyEffects(c) && !c.telegramGuestLevel && !!c.telegramOwnerRepository))
    )
  const extension = isCoreTool(t) ? undefined : extensionTool(t)
  if (extension) {
    if (c.actor === 'agent' && !c.ext?.[extension.extension.manifest.id]) return false
    if (extension.spec.allowed)
      return extension.spec.allowed(c, {
        settings: extension.extension.settings,
        facts: c.ext?.[extension.extension.manifest.id] ?? {},
      })
  }
  const connectorGrant =
    c.actor === 'agent' && c.privateAccess && !!c.telegramOwnerRepository && isCoreTool(t)
      ? c.connectorGrants?.[t]
      : undefined
  if (connectorGrant) return connectorGrant === 'read' || !readOnlyEffects(c)
  if (c.telegramOwnerRepository && !(telegramOwnerTools.has(t) || extension?.spec.connectorTool)) return false
  if (c.telegramGuestLevel) {
    const read = ['toolkit.list', 'github.repository', 'github.issues', 'github.issue_update', 'github.pull_request']
    if (c.telegramGuestLevel === 'work') read.push('github.create_issue', 'team.consult', 'team.ask_owner')
    if (c.connectorOperator) read.push('toolkit.check', 'project.context')
    if (!read.includes(t) && !extension?.spec.guestTool) return false
  }
  if (
    t === 'slack.dm' ||
    t === 'slack.status' ||
    t === 'slack.channels' ||
    t === 'slack.read' ||
    t === 'slack.edit' ||
    t === 'slack.delete' ||
    t === 'slack.reply' ||
    t === 'slack.react' ||
    t === 'slack.upload' ||
    t === 'slack.post' ||
    t === 'slack.alert_watch'
  )
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      (c.ownerPeople === true || !!c.slackOwnerDM) &&
      !c.chiefStaff &&
      (!c.externalConversation || !!c.slackOwnerDM) &&
      !c.telegramOwnerRepository &&
      !c.telegramGuestLevel &&
      !c.scheduled &&
      !c.council &&
      !c.reviewId &&
      !c.care &&
      !c.goalRecipient &&
      !c.workHandoff &&
      !c.appDraft
    )
  if (t === 'mcp.connect')
    return (
      c.actor === 'agent' &&
      c.ownerPeople === true &&
      !c.scheduled &&
      !c.goalRecipient &&
      !c.workHandoff &&
      connectedAllowed(c, false)
    )
  if (t === 'people.lookup' || t === 'people.suggest' || t === 'people.remember' || t === 'people.invite')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      (c.ownerPeople === true || !!c.slackOwnerDM) &&
      !c.chiefStaff &&
      (!c.externalConversation || (!!c.slackOwnerDM && (t === 'people.lookup' || t === 'people.invite'))) &&
      !c.telegramOwnerRepository &&
      !c.telegramGuestLevel &&
      !c.scheduled &&
      !c.council &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.goalRecipient &&
      !c.workHandoff &&
      !c.appDraft &&
      !c.issueBuild &&
      !c.batchReview &&
      !c.batchRepair &&
      !c.buildConversation
    )
  if (t === 'chief.staff') return c.actor === 'agent' && c.chiefStaff === true
  if (c.buildConversation) return false
  if (t === 'pages.publish' || t === 'pages.list' || t === 'pack.query' || t === 'pack.schema')
    return c.actor === 'agent' && !c.appDraft
  if (c.issueBuild && t !== 'team.consult')
    return [
      'toolkit.list',
      'toolkit.check',
      'assignment.brief',
      'project.context',
      'github.issues',
      'github.repository',
      'github.pull_request',
      'github.issue_update',
      'desktop.verify',
      'code.inspect',
      'source.read',
      'docs.lookup',
      'team.ask_owner',
    ].includes(t)
  if (c.batchReview)
    return [
      'toolkit.list',
      'toolkit.check',
      'project.context',
      'github.issues',
      'github.issue_update',
      'github.repository',
      'github.pull_request',
      'github.review_build',
      'desktop.verify',
      'code.inspect',
      'source.read',
    ].includes(t)
  if (c.batchRepair)
    return [
      'toolkit.list',
      'toolkit.check',
      'project.context',
      'github.issues',
      'github.repository',
      'github.pull_request',
      'desktop.verify',
      'code.inspect',
      'source.read',
    ].includes(t)
  if (t === 'github.review_build') return false
  if (t === 'agentmail.read' || t === 'agentmail.send')
    return (
      c.privateAccess &&
      !c.council &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.appDraft &&
      (t === 'agentmail.read' || !readOnlyEffects(c))
    )
  if (t === 'council.assess' || t === 'council.report') return c.actor === 'agent' && c.councilTurn === t.slice(8)
  if (t === 'council.ask' || t === 'council.position' || t === 'council.post')
    return c.actor === 'agent' && !!c.councilDiscussing && !c.councilTurn
  if (t === 'council.convene')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      !c.scheduled &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.appDraft &&
      !c.council
    )
  if (t === 'council.records')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      !c.scheduled &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.appDraft
    )
  if (t === 'council.rule') return c.actor === 'agent' && !!c.councilHearing && !c.councilTurn
  if (t.startsWith('council.')) return c.actor === 'agent' && !!c.council
  if (t === 'toolkit.check') return sessionAllows(c, 'toolkit.list')
  if (t === 'knowledge.librarian')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      (!c.externalConversation || !!c.slackOwnerDM) &&
      sessionAllows(c, 'knowledge.search') &&
      sessionAllows(c, 'source.read')
    )
  if (t === 'computer.output' && c.actor !== 'agent') return false
  if (t === 'workshop.onboard')
    return (
      c.actor === 'agent' &&
      !!c.workshopAlpha &&
      c.privateAccess &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.appDraft
    )
  if (t === 'workshop.activity')
    return (
      c.actor === 'agent' && !!c.dexter && c.privateAccess && !c.reviewId && !c.care && !c.monitorAssist && !c.appDraft
    )
  if (t === 'builders.retry')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      !c.goalRecipient &&
      !c.readOnlyTask &&
      !c.prReview &&
      !c.reviewId &&
      !c.care &&
      !c.monitorAssist &&
      !c.appDraft
    )
  if (t === 'builders.list')
    return c.actor === 'agent' && c.privateAccess && !c.reviewId && !c.care && !c.monitorAssist && !c.appDraft
  if (t === 'wolfplan.report') return c.actor === 'agent' && !!c.planReportTask && !!c.planWork
  if (t === 'runbook.report') return c.actor === 'agent' && !!c.runbookTask && c.privateAccess
  if (t === 'skills.discover_public' || t === 'bird.search' || t === 'skills.scout_draft')
    return (
      c.actor === 'agent' &&
      (c.dexter || (t === 'skills.discover_public' && !!c.resident)) &&
      c.privateAccess &&
      !c.appDraft &&
      !c.care &&
      !c.reviewId &&
      !c.monitorAssist
    )
  if (t.startsWith('skills.') || t === 'sessions.inspect') {
    if (!c.workshopAvailable || c.actor !== 'agent' || c.care || c.monitorAssist || c.appDraft) return false
    if (t === 'skills.nominate')
      return c.privateAccess && !c.scheduled && !c.externalConversation && !c.goalRecipient && !c.reviewId
    if (t === 'sessions.inspect' || t === 'skills.propose') return !!c.dexter && c.privateAccess && !!c.reviewId
    return true
  }
  if (c.reviewId) return false
  if (c.care)
    return (
      c.privateAccess &&
      [
        'toolkit.list',
        'assignment.brief',
        'project.context',
        'github.issues',
        'github.repository',
        'code.inspect',
        'source.read',
        'docs.lookup',
        'github.pull_request',
        'github.issue_update',
        'github.watch',
        'desktop.verify',
      ].includes(t)
    )
  if (c.appDraft) return t === 'apps.author'
  if (t === 'workspace.edit') return hasWorkspaceSession(c) && !c.readOnlyTask
  if (t === 'github.run_workflow')
    return (
      c.actor === 'agent' &&
      (c.privateAccess || !!c.workHandoff) &&
      !c.readOnlyTask &&
      !readOnlyEffects(c) &&
      !c.ownerRestraint &&
      !c.externalConversation &&
      !c.scheduled &&
      !c.council &&
      !c.publicIssueOnly &&
      !c.issueBuild
    )
  if (t === 'workspace.push')
    return (
      hasWorkspaceSession(c) &&
      !c.readOnlyTask &&
      (c.privateAccess || !!c.workHandoff) &&
      !c.externalConversation &&
      !c.scheduled
    )
  if (t === 'desktop.app' || t === 'computer.terminal' || t === 'computer.chrome' || t === 'computer.window') {
    if (
      c.actor !== 'agent' ||
      c.scheduled ||
      c.externalConversation ||
      c.council ||
      c.reviewId ||
      c.runbookTask ||
      c.prReview ||
      c.care ||
      c.monitorAssist ||
      c.appDraft
    )
      return false
    if (t === 'desktop.app' && c.xBrowserHandoff) return true
    if (t === 'computer.window' && !c.windowPilot) return false
    // The owner's directive reaches a worker's command line through its checked chain.
    if (t === 'computer.terminal' && c.ownerExecution && !c.runByHand && c.workHandoff)
      return !c.readOnlyTask && !c.ownerRestraint && !c.publicIssueOnly
    return c.privateAccess && !c.goalRecipient && !c.workHandoff && (t === 'desktop.app' || !c.readOnlyTask)
  }
  if (t === 'desktop.verify') return hasWorkspaceSession(c) && (!c.scheduled || !!c.workHandoff || !!c.ownerExecution)
  if (t === 'apps.delegate')
    return !!c.consultationMembers?.length && c.privateAccess && !c.scheduled && !c.goalRecipient
  if (
    c.monitorAssist &&
    ![
      'toolkit.list',
      'project.context',
      'github.issues',
      'github.repository',
      'code.inspect',
      'source.read',
      'docs.lookup',
      'sentry.issues',
      'sentry.mcp',
    ].includes(t)
  )
    return false
  if (t in repoIndexTools) return !c.readOnlyTask || !t.endsWith('.refresh')
  if (t === 'apps.list' || t === 'apps.invoke') return !c.appDraft
  if (t.startsWith('apps.')) return c.privateAccess && !c.goalRecipient && !c.scheduled
  if (t === 'chat.live_message') return c.actor === 'agent' && !c.readOnlyTask && !c.goalRecipient
  if (t === 'chat.suggest_actions') return c.actor === 'agent' && c.privateAccess && !c.goalRecipient
  // A wolf changes itself only with the owner there to watch and agree.
  if (t === 'profile.edit')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      c.side !== 'side' &&
      !c.goalRecipient &&
      !c.externalConversation &&
      !c.telegramGuestLevel &&
      !c.council &&
      !c.workHandoff &&
      !c.scheduled
    )
  if (t === 'routine.chat') return c.actor === 'agent' && c.privateAccess && !c.goalRecipient && !c.scheduled
  if (t === 'work.watch')
    return (
      c.actor === 'agent' &&
      c.privateAccess &&
      !c.goalRecipient &&
      !c.externalConversation &&
      !c.council &&
      !c.workHandoff &&
      (!c.scheduled || !!c.workWatch)
    )
  if (t === 'work.proof')
    return c.actor === 'agent' && c.privateAccess && !c.goalRecipient && !c.externalConversation && !c.council
  if (t === 'work.swarm_read' || t === 'work.swarm_post' || t === 'work.swarm_wait')
    return (
      c.actor === 'agent' &&
      !!c.swarmRole &&
      (t === 'work.swarm_read' ||
        (!c.readOnlyTask && !readOnlyEffects(c) && (t !== 'work.swarm_wait' || c.swarmRole === 'worker')))
    )
  if (t === 'work.artifact_read' || t === 'work.artifact_publish')
    return (
      c.actor === 'agent' &&
      !!c.root &&
      (c.privateAccess || !!c.workHandoff || !!c.goalRecipient) &&
      !c.externalConversation &&
      !c.council &&
      !c.monitorAssist &&
      (t === 'work.artifact_read' || (!c.readOnlyTask && !readOnlyEffects(c)))
    )
  if (t === 'work.brief') return c.actor === 'agent' && c.privateAccess && !c.goalRecipient && !c.council
  if (t === 'github.watch') return true // Shared sessions can only start a watch with a named assignee.
  if (t === 'github.create_issue') return c.privateAccess && !c.goalRecipient && !c.scheduled && !c.prReview
  if (t === 'github.issue_update' && c.authenticatedIssue) return c.actor === 'agent' && c.publicIssueOnly === true
  if (t === 'github.issue_update' && c.prReview && c.goalRecipient) return true
  if (t === 'github.issue_update' && c.ownerExecution && c.workHandoff) return true
  if (t === 'github.pull_request' && c.workHandoff) return !c.readOnlyTask
  if (t === 'github.issue_update' || t === 'github.pull_request') return c.privateAccess && !c.goalRecipient
  if (t === 'assignment.brief') return c.privateAccess
  if (t === 'team.leave_message') return c.actor === 'agent' && !!c.handoffMembers?.length && !c.goalRecipient
  if (t === 'team.therapy_list')
    return c.actor === 'agent' && ((c.packCapacityAlpha === true && !c.goalRecipient) || c.packSecond === true)
  if (
    t === 'team.therapy_open' ||
    t === 'team.therapy_turn' ||
    t === 'team.therapy_case' ||
    t === 'team.therapy_submit'
  )
    return (
      c.actor === 'agent' &&
      ((c.packCapacityAlpha === true && !c.goalRecipient) || c.packSecond === true) &&
      !c.readOnlyTask &&
      !readOnlyEffects(c)
    )
  if (t === 'team.ask_owner')
    return (
      c.actor === 'agent' &&
      (!c.scheduled || !!c.workHandoff || !!c.workWatch) &&
      (c.privateAccess || !!c.workspaceAssignment)
    )
  if (t === 'team.consult') return c.actor === 'agent' && c.swarmRole !== 'worker' && !!c.consultationMembers?.length
  return (
    !c.goalRecipient ||
    [
      'toolkit.list',
      'knowledge.search',
      'knowledge.guide',
      'source.read',
      'memory.search',
      'docs.lookup',
      'code.inspect',
      'coding.serena',
      'coding.ast_grep',
      'coding.semgrep',
      'coding.context7',
      'project.context',
      'github.issues',
      'github.repository',
      'computer.tools',
      'computer.run',
      'computer.output',
      'npm.trust',
      'sentry.issues',
      'sentry.mcp',
      'gog.drive',
      'gog.mail',
      'gog.calendar',
      'bird.posts',
    ].includes(t) ||
    !!extension?.spec.shared
  )
}
