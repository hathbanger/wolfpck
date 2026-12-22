import { recordedQuestionAnswers } from '../deck-question-reconciliation.ts'
import { swarmBoard } from '../swarm-board.ts'
import { jobCoordination } from '../job-coordination.ts'
import { captureGoalReceipt, goalReceiptTool } from '../owner-goal-assessment.ts'
import { requestedReadOnlyScope, strictestReadOnlyScope } from '../read-only.ts'
import type { HandoffReason } from '../workshop/handoff-reasons.ts'
import { nativeXHandoffIntent, requestsNativeX } from '../x-dm-intent.ts'
import { connectedMessageIntent, connectedMessageRecipients, connectedRoutineIntent, connectedScheduleIntent } from '../connected-message.ts'
import { connectedAssignment, connectedMessageResult, connectionResolution, connectionTarget, connectionRequest, type ConnectionScope, type ConnectedAssignment } from '../connected-message-contract.ts'
import { currentTelegramGuestLevel, currentTelegramOwner, manageTelegramGuest } from '../telegram-guest-access.ts'
import { slackChannelTask, slackPairedOwner } from '../slack-channel.ts'
import { currentSlackOwnerDM } from '../slack-dm.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import { extensionEnabledFor, extensionPrincipal, extensionTool, ownerExtensionFacts } from '../extensions/registry.ts'
import type { ConnectorScope, ToolContext } from '../extensions/api.ts'
import { alphaHandoff, ownerConnectedPacks, chiefConnectedPacks, chiefPrincipal, checkChiefStaff, chiefStaff, chiefNativeX, chiefNativeXDestination, chiefAssignmentOrigin } from '../command-center.ts'
import { conveneCouncil } from '../council-convene.ts'
import { agentLiveMessage } from '../live-messages.ts'
import { isPackResident } from '../pack-resident.ts'
import { discoverPublicPackSkills } from '../public-pack-skills.ts'
import { routineHandoffOrigin } from '../chat-routines.ts'
import { sourceAccessProof, workWatch } from '../work-watches.ts'
import { recordWorkProof, workProofSource } from '../work-proof.ts'
import { recordConversationDelivery } from '../conversation-work.ts'
import { workBrief } from '../work-brief.ts'
import { improveMiniapp } from '../workshop/miniapps.ts'
import { reviewForTask, inspectReview, propose } from '../workshop/reviews.ts'
import { nominateSkill } from '../workshop/skill-nominations.ts'
import { recordAgentOperation, recordInvocationScope, operationalActivity } from '../workshop/operational-feed.ts'
import { usageEvidence } from '../workshop/activity.ts'
import { draftScoutSkill } from '../workshop/skill-scout.ts'
import { searchBirdSkills } from './integrations.ts'
import { sentryMedia } from './sentry-mcp.ts'
import { recordSentryOutcomes, type SentryResolution } from '../pack-outcomes.ts'
import { workshopOf, workshopIdentity } from '../workshop/workspace.ts'
import { isPluginRead, readPlugins, routeEpoch } from '../workshop/permission-routes.ts'
import { ownerExecution, requestedPluginRead } from './owner-execution.ts'
import { permissionsRole, permissionCaseTool, permissionNotificationAuthorized, pluginReadGrant, recordPluginRead } from '../workshop/permissions-cases.ts'
import { nativeModelReview } from '../workshop/model-finding.ts'
import { registeredModelEvaluator, recordModelEvaluation } from '../workshop/model-evaluations.ts'
import { modelAdvisor, workshopModelMetrics } from '../workshop/model-advisor.ts'
import { reportRunbookStep } from '../library-runs.ts'
import { readSkill, recordOutcome, skillCatalog } from '../workshop/skills.ts'
import { desktopPublication } from './desktop-proof.ts'
import { toolCallActivity } from './schema.ts'
import { jobToolAllowance, jobToolkitCalls } from '../job-budget-renewals.ts'
import { checkIssueCreateInput, createIssue } from './create-issue.ts'
import { githubItemLink } from './evidence-url.ts'
import {homeSource} from './coding/local.ts'
import {codingSettings,isCoding,config as codingConfig,options as codingOptions,type CodingId} from './coding/settings.ts'
import {health as codingHealth} from './coding/dispatch.ts'
import {retireSerena} from './coding/serena.ts'
import {decideEdit} from './coding/edits.ts'
import { manageChatRoutines, stopChatRoutine } from '../chat-routines.ts'
import { recordCareRead } from '../github-watches.ts'
import { assignedReviewInput, checkIssueUpdateScope } from './issue-update.ts'
import { checkProjectDirectoryScope, inspectRepository, projectDirectory, type RepositoryProvider } from './github-repository.ts'
import { pushBranch } from './workspace-push.ts'
import { commandSetupError, listCommands } from './computer.ts'
import { describeInputError } from './input-errors.ts'
import { proposeDen } from '../dens.ts'
import { capacityHire, capacityHiringEnabled } from '../pack-capacity-hire.ts'
import { packSecondContacts } from '../command-center-home.ts'
import { notificationAlpha } from '../notification-policy.ts'
import { defaultAsk, openSession, retireCase, saveCase, submitProposal, therapyBoard, therapyTurn, TherapyError, type Ask } from '../agent-therapy.ts'
import { commandLogKind, type CommandLog } from './command-output.ts'
import { npmTrust } from './npm-trust.ts'
import { checkPullRequestScope } from './pull-request.ts'
import { signedInGoogle, isExternal, runIntegration, configureIntegration, connectionRecord, integrationSettings } from './integrations.ts'
import { checkProjectScope, projectLookup } from './project.ts'
import { MissingIssueLookup } from '../work-handoffs.ts'
import { authenticatedIssueHandoff, publicIssueHandoffAllowed } from '../public-issue-handoff.ts'
import { chiefConsultation, consultTeammate, prepareConsultation, leaveOriginalMessage } from '../goal-consultation.ts'
import { recordAssignmentLaunch, stageAssignmentApproval } from '../assignment-approval.ts'
import { lookupPeople, lookupPeopleBindings, reviewedOwnerProfile } from '../people.ts'
import { asksForAssignmentApproval, namedTeammates, ownerCommandText } from '../consultation.ts'
import { rememberSources } from '../source-context.ts'
import { safeProviderErrors } from '../provider-errors.ts'
import {nativeWindowObservation,scheduledWorkWatchDescription,scheduledWorkWatchInput,toolAudience,toolSpec,toolOutput,isCoreTool,packTools} from './contracts.ts'
import { requestsWindowPilot } from '../browser-intent.ts'
import { recordAccess, toolGrantDenial } from './access.ts'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { storedWorkspace } from '../pack-config.ts'
import { stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { type Pack } from '../store.ts'
import { askMember, councilDiscussing, councilTurn, fileAssessment, fileReport, isCouncil, postTake, readArtifact, setTemperature, takePosition } from '../council.ts'
import { hearingOpen, ruleAnswer } from '../council-hearing.ts'
import { activeIssueBuild, holdBuilderQuestion } from '../issue-builder-view.ts'
import { reportBuildReview } from '../issue-autonomy.ts'
import {
  catalog,
  toolId,
  sessionAllows,
  hasWorkspaceSession,
  scrub,
  deny,
  KitError,
  envelope,
  checkReadOnlyAction,
  readOnlyActions,
  readOnlyEffects,
  type Principal,
  type Row,
  type ToolId,
} from './contracts.ts'
import {
  allowedSources,
  vaultCitation,
  getSource,
  checkIndexedFile,
  checkSourceRead,
  mountedRoot,
  resolveIndexedPath,
  queue,
  tick,
  cancelJob,
  mount,
  freshnessFact,
  knownFreshness,
} from './sources.ts'
import { checkCodeSource, checkDocsSource, inspectCode, lookupDocs } from './workspace.ts'
import { refreshMounts } from './mount-identity.ts'
import { alreadyUnanswered, evidenceIsNotTheirs, settleUnansweredQuestions, startedByAgent, wentUnanswered } from '../unanswered-questions.ts'
import { holdForSource, legacySourceCards, sharedSourceBlocker, tagSourceCard, recordSourceFailure, recoverLegacySourceCards, recoverSourceWaits } from './source-recovery.ts'
import { knowledgeGraph } from './graph.ts'
import { listPages, pageLinks } from '../pages.ts'
import { readCouncilRecords } from '../council-records.ts'
import { handoffTier, setTaskTier } from '../model-usage.ts'
import {
  previewOrigin,
  closeBrowsers,
  browserInstalled,
} from './browser.ts'
import { railwayId } from '../railway-broker.ts'
import { councilReadSourceTool, projectContextTool, knowledgeLibrarianTool, knowledgeGuideTool, knowledgeVaultSearchTool, knowledgeSearchTool, sourceReadTool, memoryTool } from './handlers/knowledge.ts'
import { workshopOnboardTool, buildersRetryTool, buildersListTool, appsTool } from './handlers/workshop.ts'
import { codingTool } from './handlers/coding.ts'
import { sentryMcpTool, extensionCallTool } from './handlers/providers.ts'
import { pagesPublishTool, chatSuggestActionsTool } from './handlers/chat.ts'
import { packSchemaTool, toolkitListTool } from './handlers/pack.ts'
import { githubWatchTool, githubIssueUpdateTool, githubPullRequestTool } from './handlers/github.ts'
import { computerTerminalTool, computerWindowTool, computerChromeTool, desktopAppTool, desktopVerifyTool, computerOutputTool, computerRunTool } from './handlers/computer.ts'
import { assignmentBriefTool } from './handlers/work.ts'
import { slackChannelTool, ownerNotifyTool, slackDmTool, peopleLookupTool, chiefStaffTool, agentmailReadTool } from './handlers/people.ts'
import { fallbackTool } from './handlers/fallback.ts'

type DiagnosticsBroker = (op: string, args: Row,signal?:AbortSignal) => Promise<any>
export let broker: DiagnosticsBroker | undefined
let therapyAskOverride: ((p: Pack, member: string) => Ask) | undefined
export function setTherapyAsk(override: ((p: Pack, member: string) => Ask) | undefined) { therapyAskOverride = override }
const therapyAsk = (p: Pack, member: string) => therapyAskOverride?.(p, member) ??
  defaultAsk(p, member, broker ?? (async () => { throw Error('This provider needs the desktop broker for therapy.') }))
export function bindDiagnostics(call: DiagnosticsBroker) {
  broker = call
}

export function connectorTarget(p: Pack, provider: 'sentry' | 'railway') {
  return p.rows('select org,project,ref from kit_connector where id=?', provider)[0]
}

export async function storedConnector(p: Pack, provider: 'sentry' | 'railway', input: Row, signal?: AbortSignal) {
  const setup = () => new KitError('setup_required', provider === 'sentry'
    ? 'Connect a read-only Sentry project in Toolkit settings.'
    : 'Connect a Railway project token for this project and environment in Toolkit settings.')
  const target = connectorTarget(p, provider)
  if (!broker || !target) throw setup()
  const grant = () => p.rows('select member from grants where ref=? and scope=? and enabled=1 and member in(select id from active_agents)', target.ref, 'toolkit.' + provider)[0]?.member
  const member = grant()
  if (!member) throw setup()
  const access = { pack: p.id, ref: target.ref, member }
  try {
    const data = provider === 'sentry'
      ? await broker('sentryIssues', { ...input, ...access, org: target.org, project: target.project }, signal)
      : await broker('railwayDeployments', { ...access, projectId: target.org, environmentId: target.project }, signal)
    signal?.throwIfAborted()
    const current = connectorTarget(p, provider)
    if (current?.ref !== target.ref || current?.org !== target.org || current?.project !== target.project || grant() !== member) throw setup()
    return data
  } catch {
    signal?.throwIfAborted()
    throw setup()
  }
}
export const running = new Map<
  string,
  {
    p: Pack
    c: Principal
    tool: ToolId
    source?: string
    task?: string
    abort: AbortController
  }
>()
const queued = new Map<string,{
  p:Pack,c:Principal,tool:ToolId,abort:AbortController,source?:string,task?:string,limit:number,wake:()=>void
}>()
function active(p: Pack, member: string) {
  if (!p.rows('select 1 from active_agents where id=?', member).length) deny()
}
// The same resource controls the patch operation and writes from headless commands.
function workspaceWriteDenied(p:Pack,c:Principal) {
  return !!p.rows(
    "select 1 from kit_disabled where tool='workspace.edit' union all select 1 from kit_denials where resource='workspace.edit' and member in(select value from json_each(?))",
    JSON.stringify(c.audience),
  ).length
}
export function terminalWorkspaceDenied(p:Pack,c:Principal) {
  return !!storedWorkspace(p).homebase && workspaceWriteDenied(p,c)
}
export function canEditWorkspace(p: Pack, c: Principal) {
  return !c.telegramOwnerRepository && hasWorkspaceSession(c) && !c.readOnlyTask && !workspaceWriteDenied(p,c)
}
export function workspaceToolAccess(p: Pack, c: Principal, enabled: ReadonlySet<string>) {
  const home = storedWorkspace(p).homebase
  const mounted = hasWorkspaceSession(c) && enabled.has('source.read') && !!home &&
    allowedSources(p,c).some(s => s.kind==='disk' && s.location===home && ['ready','degraded','queued','indexing'].includes(s.state))
  return { mounted, writable: mounted && enabled.has('computer.run') && canEditWorkspace(p,c) }
}
export function delegatedConnection(p: Pack, task:string, thread:string): ConnectedAssignment|undefined {
  const row = p.rows(`select json_extract(e.body,'$.connectedAssignment') value
    from tasks t join events e on e.task=t.id and e.thread=t.thread and e.author='system' and e.kind='text'
    where t.id=? and t.thread=? and t.parent is null and json_extract(e.body,'$.chiefAssignment')=t.root
      and json_type(e.body,'$.connectedAssignment')='object' limit 1`,task,thread)[0]
  return row && connectedAssignment.parse(JSON.parse(row.value))
}

function connectedSlackOwner(p:Pack,thread:string,origin:string,body:Row) {
  const slack = p.rows('select team,home from slack_conversations where thread=?',thread)[0]
  return !slack || body.slackOwnerDM===1 && currentSlackOwnerDM(p,{team:slack.team,home:slack.home,origin,key:body.requestKey ?? origin})
}

function connectedChannelRequest(p:Pack,task:string,thread:string) {
  const event = p.rows(`select e.id,e.body,t.input,t.root,a.name from tasks t
    join events e on e.task=t.id and e.thread=t.thread and e.author='system' and e.kind='text'
    join active_agents a on a.id=t.owner
    where t.id=? and t.thread=? and t.parent is null and json_type(e.body,'$.slackRequester')='object'
    and not exists(select 1 from hidden_messages where event=e.id)`,task,thread)[0]
  if (!event || JSON.parse(event.body).text!==event.input) return
  const request = slackChannelTask(p,event.root)
  if (!request?.policy || !slackPairedOwner(p,request.scope)) return
  const intent = connectedMessageIntent(event.input,event.name)
  if (!intent?.channel || 'contextualLink' in intent) return
  return {origin:event.id,...intent,target:undefined,context:undefined}
}

// Resolve only an unrevoked Page already delivered in the original private chat.
function contextualConnectedLink(p:Pack, task:string, thread:string, origin:string, quote:unknown) {
  const answers = p.rows(`select json_extract(e.body,'$.text') text, c.id card from events origin
    join events e on e.task=origin.task and e.thread=origin.thread and e.author='owner' and e.kind='text' and e.rowid>origin.rowid
    left join cards c on c.id=json_extract(e.body,'$.request') and c.task=e.task and c.kind='input' and c.state='submitted'
      and json_extract(c.answer,'$.answer')=json_extract(e.body,'$.text')
      and not exists(select 1 from hidden_messages where event=e.id)
    where origin.id=? and origin.task=? and origin.thread=?`,origin,task,thread)
  // A submitted answer may confirm the original self route but cannot amend it.
  const profile = answers.length ? reviewedOwnerProfile(join(p.dir,'..','..'),p.id) : undefined
  const aliases = (profile?.aliases ?? []).map(alias=>alias.replace(/^@/u,'').toLowerCase())
  if (answers.some(({card,text})=>!card || typeof text!=='string' ||
    !/^\s*(?:me|my (?:dm|direct message))\s*[.!]?\s*$/iu.test(text) &&
    !(/^@[a-z_0-9-]+$/iu.test(text.trim()) && aliases.includes(text.trim().slice(1).toLowerCase())))) return
  const selected = typeof quote==='object' && quote!==null && 'id' in quote && typeof quote.id==='string' ? quote.id : null
  if (quote && !selected) return
  const reply = p.rows(`select e.id,e.task,e.body,t.owner,t.state,t.root from events origin
    join tasks current on current.id=origin.task and current.thread=origin.thread
    join active_threads chat on chat.id=current.thread and chat.owner=current.owner and chat.peer is null
    join events e on e.thread=chat.id and e.author=chat.owner and e.kind='text' and e.rowid<origin.rowid
    join tasks t on t.id=e.task and t.thread=e.thread and t.owner=e.author
    where origin.id=? and current.id=? and chat.id=? and (? is null or e.id=?)
      and not exists(select 1 from groups where id=chat.id)
    order by e.rowid desc limit 1`,origin,task,thread,selected,selected)[0]
  if (!reply || reply.state!=='completed' || p.rows(`select 1 from hidden_messages where event=?
    union all select 1 from events where id=? and expired_task(task)
    union all select 1 from expired_context where context=json_extract(?,'$.segment')`,reply.id,reply.id,reply.body).length) return
  if (p.rows('select 1 from slack_conversations where thread=?',thread).length) {
    const source = p.rows("select id,body from events where task=? and thread=? and author='owner' and kind='text' order by rowid limit 1",reply.task,thread)[0]
    if (!source || !connectedSlackOwner(p,thread,source.id,JSON.parse(source.body))) return
  }
  const telegram = telegramTaskScope(p,reply.root)
  if (telegram && !currentTelegramOwner(p,telegram)) return
  const text = JSON.parse(reply.body).text
  if (typeof text!=='string') return
  const urls = text.match(/https:\/\/[^\s<>()[\]"'`]+/gu)?.map(url=>url.replace(/[.,!?;:]+$/u,'')) ?? []
  const pages = p.rows('select token from pages where task=? and member=? and revoked is null',reply.task,reply.owner)
  const matched = pages.map(page=>pageLinks(page.token).url).filter(url=>urls.includes(url))
  if (matched.length===1 && matched[0].length<=3500) return matched[0]
}

function connectedOwnerRequest(p: Pack, task:string, thread:string, chief:boolean, telegramOwner:boolean) {
  const owner = p.rows(`select e.id,e.body,t.input,m.name from tasks t
    join active_agents m on m.id=t.owner
    join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
    where t.id=? and t.thread=? and t.parent is null and not exists(select 1 from hidden_messages where event=e.id)
    order by e.rowid limit 1`,task,thread)[0]
  if (!owner) return connectedChannelRequest(p,task,thread)
  const body = JSON.parse(owner.body)
  if (!connectedSlackOwner(p,thread,owner.id,body)) return
  if (body.connectedScheduleOwner===true || body.text!==owner.input || !(body.connectedOwner===true || chief && typeof body.requestKey==='string' || telegramOwner)) return
  const intent = connectedMessageIntent(owner.input,owner.name)
  if (!intent || chief && 'contextualLink' in intent) return
  const literal = 'contextualLink' in intent ? contextualConnectedLink(p,task,thread,owner.id,body.quote) : intent.literal
  return {origin:owner.id,...intent,literal,target:undefined,context:undefined}
}

function scheduledConnection(p: Pack, task:string) {
  const source = routineHandoffOrigin(p,task,'connections.send')
  if (!source || p.rows('select 1 from chat_routine_controls where routine=? and paused_next is not null',source.routine).length) return
  const body = JSON.parse(source.ownerBody)
  if (!connectedSlackOwner(p,source.thread,source.origin,body)) return
  const scheduled = body.connectedScheduleOwner === true ? connectedScheduleIntent(source.original,source.ownerName) : undefined
  const intent = body.connectedRoutineEditor === true && source.original.endsWith('\n\n'+source.instruction)
    ? connectedRoutineIntent(source.instruction,source.ownerName)
    : scheduled?.instruction===source.instruction ? scheduled?.intent : undefined
  if (!intent?.channel || (!intent.canCompose && !intent.literal)) return
  return {origin:task,routine:source.routine,...intent,target:undefined,context:undefined}
}

function connectionOrigin(origin:string, recipient:string) {
  const hash = createHash('sha256').update(JSON.stringify(['connected-recipient',origin,recipient.toLowerCase()])).digest('hex')
  return hash.replace(/^(.{8})(.{4})(.{3})(.{3})(.{12}).*$/,'$1-$2-4$3-8$4-$5')
}

export function connectedDeliveryRequests(p:Pack, task:string, thread:string, chief:boolean, telegramOwner:boolean, scheduled:boolean) {
  const delegated = delegatedConnection(p,task,thread)
  if (delegated) return [{...delegated,channel:delegated.target.channel,via:undefined,binding:delegated.origin}]
  const request = scheduled ? scheduledConnection(p,task) : connectedOwnerRequest(p,task,thread,chief,telegramOwner)
  if (!request) return []
  const recipients = connectedMessageRecipients(request)
  return recipients.map(recipient=>({...request,recipient,binding:'routine' in request ? connectionOrigin(String(request.routine),recipient) : connectionOrigin(request.origin,recipient),
    deliveryGroup:recipients.length>1 ? request.origin : undefined,
    origin:recipients.length===1 ? request.origin : connectionOrigin(request.origin,recipient)}))
}

// An exact owner-authored message needs no generated text. Still run the
// normal tool so current grants, pinned recipients and durable receipts apply.
const channelLabel = (channel: string) =>
  ({slack:'Slack',telegram:'Telegram',x:'X',email:'email',agentmail:'email',imessage:'iMessage',discord:'Discord'} as Record<string,string>)[channel.toLowerCase()] ?? channel

export async function sendLiteralConnectedMessage(p:Pack, c:Principal, task:Row, opened:()=>void, signal:AbortSignal) {
  if (!c.connectedSend || c.explicitNativeX || c.scheduled && /\r?\n\s*\r?\n/u.test(task.input)) return
  const telegram = telegramTaskScope(p,c.root)
  const requests = connectedDeliveryRequests(p,task.id,c.session,!!c.chiefStaff,!!telegram && currentTelegramOwner(p,telegram),!!c.scheduled)
  if (!requests.length || requests.some(request=>!request.channel || (!request.literal && !('contextualLink' in request)) || request.canCompose)) return
  opened()
  const answers: string[] = []
  for (const request of requests) {
    signal.throwIfAborted()
    const result = await invoke(p,c,'connections.send',{action:'send',recipient:request.recipient},signal)
    const parsed = connectedMessageResult.safeParse(result.data)
    const receipt = parsed.success ? parsed.data : undefined
    const who = /^(me|myself|(the )?owner)$/i.test(request.recipient.trim()) ? 'you' : request.recipient
    const via = channelLabel(String(request.channel))
    answers.push(receipt?.state==='sent'
      ? receipt.receipt && receipt.reference ? `Sent to ${who} on ${via}.`
        : `I sent it to ${who} on ${via}, but delivery is unconfirmed: the provider returned no message reference.`
      : `Not sent to ${who} on ${via}. ${result.summary}`)
  }
  return answers.join('\n')
}

// The broker calls this once the provider has verified the pinned recipient,
// immediately before the send reservation. Recheck the live owner and grants.
export function connectedDeliveryAuthorized(p:Pack, input:unknown) {
  try {
    const request = connectionRequest.parse(input)
    const {authorization:a,target} = request
    if (!a || a.pack!==p.id || !target) return false
    const task = p.rows('select * from tasks where id=? and thread=? and epoch=?',a.task,a.thread,a.epoch)[0]
    if (!task) return false
    const c = agentPrincipal(p,task,a.run)
    if (c.permissionsRole==='resident' && !c.connectedSend) {
      access(p,c,'workshop.permissions')
      return permissionNotificationAuthorized(p,c,request,verifyPermissionInvocation)
    }
    access(p,c,'connections.send')
    const telegram = telegramTaskScope(p,c.root)
    const current = connectedDeliveryRequests(p,a.task,a.thread,!!c.chiefStaff,!!telegram && currentTelegramOwner(p,telegram),!!c.scheduled)
      .find(value=>value.origin===request.origin && value.recipient===request.recipient && value.deliveryGroup===request.deliveryGroup)
    if (!current || ('contextualLink' in current &&
      (!current.literal || request.text!==current.literal || target.channel!==current.channel || target.scope.pack!==p.id))) return false
    const pin = p.rows('select target from connected_delivery_targets where id=?',current.binding)[0]
    if (!pin || JSON.stringify(connectionTarget.parse(JSON.parse(pin.target)))!==JSON.stringify(target)) return false
    const destination = ownerConnectedPacks(p).find(pack=>pack.id===target.scope.pack)
    if (!destination) return false
    const member = target.scope.member ?? (target.scope.thread && destination.rows('select owner from app_threads where id=? and peer is null',target.scope.thread)[0]?.owner)
    return !!member && !!destination.rows('select 1 from active_agents where id=?',member).length &&
      !destination.rows("select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send' union all select 1 from kit_denials where resource='connections.send' and member=?",member).length
  } catch { return false }
}

import { verifyPlanWork } from '../page-work.ts'

export function agentPrincipal(
  p: Pack,
  task: Row,
  segment: string,
  consultationMembers: Principal['consultationMembers'] = [],
  handoffMembers: Principal['handoffMembers'] = [],
): Principal {
  const c = p.one(
    'select t.id,t.owner,t.thread,t.root,t.parent,h.peer,exists(select 1 from groups g where g.id=h.id) grouped from tasks t join active_threads h on h.id=t.thread where t.id=?',
    task.id,
  )
  const care = p.rows('select j.watch,j.task,w.url from watch_care_jobs j join tasks t on t.id=j.task join github_watches w on w.id=j.watch where t.root=?',c.root)[0] as Principal['care']
  const issueBuild = activeIssueBuild(p,c.id)
  const buildLead = issueBuild?.builder ?? p.rows('select builder from issue_build_members where member=?',c.owner)[0]?.builder
  const batchReview=p.rows(`select r.head,w.url from issue_batch_reviews r join github_watches w on w.id=r.watch where r.task=?`,c.id)[0] as Principal['batchReview']
  const batchRepair=p.rows(`select r.head,w.url from issue_batch_repairs r join github_watches w on w.id=r.watch where r.task=?`,c.id)[0] as Principal['batchRepair']
  const schedule = p.rows(`
    select origin.objective,origin.read_only_scope,t.id leadTask,w.routine watch from chat_routine_ticks tick join tasks t on t.id=tick.task
    join chat_routines r on r.id=tick.routine join tasks request on request.id=r.request_task
    left join work_watches w on w.routine=r.id
    join roots origin on origin.id=request.root where t.root=? limit 1`, c.root)[0]
  const scheduledOrigin = c.parent && schedule && routineHandoffOrigin(p, schedule.leadTask)
  const ownerRoutineOccurrence = !!schedule && schedule.leadTask === c.id && !schedule.watch && !!p.rows(`
    select 1 from chat_routine_ticks tick join chat_routines r on r.id=tick.routine
    join app_threads h on h.id=r.thread
    join events e on e.task=r.request_task and e.thread=r.thread and e.author='owner' and e.kind='text'
    where tick.task=? and r.member=? and r.stopped=0 and h.owner=r.member and h.peer is null
      and not exists(select 1 from groups g where g.id=h.id) limit 1`, c.id, c.owner).length
  const chiefRelay=c.parent && p.rows(`select root.id,root.owner lead from work_handoffs w
    join tasks root on root.root=? and root.parent is null
    join events origin on origin.task=root.id and origin.author='system' and origin.kind='text'
    and json_extract(origin.body,'$.chiefAssignment')=root.root where w.child=?`,c.root,c.id)[0]
  const chiefAuthority=chiefRelay && chiefConsultation(p,chiefRelay.id)
  const handoff=chiefAuthority ? {instruction:chiefAuthority.brief,lead:chiefRelay.lead} : c.parent && p.rows(`select root.input instruction,root.owner lead from work_handoffs w join tasks root on root.root=? and root.parent is null
    join events origin on origin.task=root.id and ((origin.kind='text' and origin.author='owner') or
      (origin.kind='routine_handoff' and origin.author='system' and json_extract(origin.body,'$.origin')=?))
    where w.child=? and json_extract(origin.body,'$.text')=root.input limit 1`,c.root,scheduledOrigin?.origin ?? null,c.id)[0]
  const delegated = c.parent && !schedule && p.rows(`select origin.id origin, sender.name sender,
      recipient.name recipient, lead.input, lead.thread leadThread,
      json_extract(origin.body,'$.requestKey') requestKey, json_extract(origin.body,'$.peopleOwner') peopleOwner
    from tasks child join tasks lead on lead.id=child.parent
    join consultations handoff on handoff.child=child.id
    join events origin on origin.id=handoff.request and origin.task=lead.id
      and origin.thread=lead.thread and origin.author='owner' and origin.kind='text'
    join active_threads chat on chat.id=lead.thread
    join active_agents sender on sender.id=lead.owner
    join active_agents recipient on recipient.id=child.owner
    where child.id=? and lead.parent is null and lead.root=child.root and chat.peer is null
      and not exists(select 1 from groups where id=chat.id)
      and not exists(select 1 from slack_conversations where thread=chat.id)
      and json_extract(origin.body,'$.text')=lead.input
      and json_extract(origin.body,'$.workingRequest') is null`, c.id)[0]
  const chiefNative = chiefNativeXDestination(p,c)
  const explicitNativeX = !!chiefNative || requestsNativeX(delegated?.input ?? task.input ?? '')
  const leadNativeIntent = !c.parent && explicitNativeX && p.rows('select name from active_agents where id=?',c.owner)[0]
  const nativeXLead = !!leadNativeIntent && /^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:ask|tell|have)\s/iu.test(ownerCommandText(task.input,leadNativeIntent.name))
  const nativeIntent = delegated && explicitNativeX && nativeXHandoffIntent(ownerCommandText(delegated.input,delegated.sender))
  const nativeContacts = nativeIntent && !nativeIntent.pack && delegated.peopleOwner===1 && delegated.requestKey &&
    nativeIntent.sender.toLowerCase()===delegated.recipient.toLowerCase()
    ? lookupPeople(join(p.dir,'..','..'),p.id,nativeIntent.contact) : []
  const nativeContact = nativeContacts.length===1 ? nativeContacts[0] : undefined
  const scopedPeople = chiefNative ? lookupPeopleBindings(join(p.dir,'..','..'),p.id,chiefNative.query) : []
  const chiefContact = scopedPeople.length===1 && scopedPeople[0].id===chiefNative?.contactId &&
    scopedPeople[0].version===chiefNative?.contactVersion && '@'+scopedPeople[0].x?.toLowerCase()===chiefNative?.target
    ? scopedPeople[0] : undefined
  const nativeXHandoff = chiefNative && chiefContact ? {...chiefNative, chief:chiefNative, context:chiefContact.context} :
    nativeIntent && nativeIntent.account && nativeContact?.x ? {
    requestKey:delegated.requestKey, leadThread:delegated.leadThread, task:c.id, member:c.owner,
    account:nativeIntent.account, target:'@'+nativeContact.x.toLowerCase(), contact:nativeContact.name,
    context:nativeContact.context, query:nativeIntent.contact, instruction:delegated.input, literal:nativeIntent.literal,
  } : undefined
  const namedBrowserRequest = delegated && /\b(?:browser|chrome|playwright|twitter|dm|x chat)\b/i.test(delegated.input) &&
    namedTeammates(delegated.input, [{ id: c.owner, name: delegated.recipient }]).length
  // The direct "Ask Bob to use Chrome" path stays a consultation. Recognize
  // a named action here without giving ordinary advice requests browser access.
  const directedBrowserRequest = namedBrowserRequest && Array.from(String(delegated.input).matchAll(
    /\b(?:ask|tell|have)\s+@?([^!.?\n]{1,100}?)\s+(?:to\s+)?(?:use|open|check|verify|send|post|reply|dm)\b/gi,
  )).some(([, name]) => name.toLowerCase() === delegated.recipient.toLowerCase())
  const xBrowserHandoff = chiefNative ? nativeXHandoff && {origin:chiefNative.origin,sender:'Chief',recipient:chiefNative.sender} :
    (nativeXHandoff || !explicitNativeX && namedBrowserRequest && (handoff || directedBrowserRequest))
    ? { origin: delegated.origin, sender: delegated.sender, recipient: delegated.recipient }
    : undefined
  const telegram = telegramTaskScope(p,c.root)
  const execution = !telegram && !c.grouped && (!c.parent ? !c.peer : !!handoff) && !schedule?.watch &&
    !care && !issueBuild && !batchReview && !batchRepair ? ownerExecution(p,c,!!schedule) : undefined
  const standingRead = !c.parent && !c.peer && !c.grouped && !telegram && (!schedule || ownerRoutineOccurrence) &&
    (ownerRoutineOccurrence || !!p.rows("select 1 from events where task=? and thread=? and author='owner' and kind='text' and json_extract(body,'$.ownerReportAuthorized')=1",c.id,c.thread).length)
  const pluginRead = workshopOf(p)===p && (standingRead || execution) ? (resource:string) => {
    // A redirect also stops use of a saved route in this attempt. The saved
    // route itself remains available for a fresh request.
    if (execution?.updates.length) return
    if (standingRead) {
      const saved = pluginReadGrant(p,c.owner,resource)
      if (saved) return saved
    }
    if (!execution || !isPluginRead(resource) || !requestedPluginRead(execution,resource)) return
    const chain = ['task',execution.event]
    for (const member of new Set([c.owner, ...(handoff ? [handoff.lead] : [])])) {
      const current = pluginReadGrant(p,member,resource)
      if (current) { chain.push(current); continue }
      if (routeEpoch(p,member,resource)!==0) return
      // An invalidated or cancelled standing grant must never fall back to task access.
      if (p.rows("select 1 from sqlite_schema where name='workshop_plugin_reads'").length &&
          p.rows('select 1 from workshop_plugin_reads where member=? and resource=?',member,resource).length) return
    }
    return chain.join('/')
  } : undefined
  const extension = extensionPrincipal(p,{id:c.id,owner:c.owner,thread:c.thread,root:c.root,parent:c.parent ?? null},connectorScope(p,c.root),
    !c.parent && !c.peer && !c.grouped && (!schedule || ownerRoutineOccurrence))
  const chief = chiefPrincipal(p,c)
  const leadership = packSecondContacts(p)
  const ownerLed = () => !!chiefConsultation(p,c.id) || !!p.rows(`select 1 from tasks lead join events e on e.task=lead.id join app_threads h on h.id=lead.thread where lead.root=? and lead.owner=? and lead.parent is null and h.peer is null and e.author='owner' and e.kind='text' limit 1`,c.root,c.owner).length
  const meter = workshopOf(p) === p ? modelAdvisor(p) : undefined
  const evaluator = registeredModelEvaluator(p)
  // Connectors share Chief's personal thread. A connector turn cannot request a Mac window.
  const chiefFromConnector = chief && !!p.rows(`select 1 from events
    where task=? and thread=? and author='owner' and kind='text'
      and json_extract(body,'$.chiefConnector') is not null limit 1`,c.id,c.thread).length
  const teammateChoiceReview = !!p.rows(`select 1 from work_handoffs w join events e on e.id=w.request
    where w.child=? and json_type(e.body,'$.teammateChoiceReview')='text'
    union all select 1 from events where task=? and author='system' and json_extract(body,'$.chiefChoiceReview')=1 limit 1`,c.id,c.id).length
  const root = p.one('select objective,read_only_scope from roots where id=?',c.root)
  const chiefReadOnly = p.rows(`select json_extract(e.body,'$.chiefReadOnlyScope') scope from events e
    join tasks t on t.id=e.task where t.root=? and e.author='system' and e.kind='text'
      and json_extract(e.body,'$.chiefAssignment')=? and json_extract(e.body,'$.chiefReadOnly')=1 limit 1`,c.root,c.root)[0]
  const planWork=p.rows('select kind from page_work where root=?',c.root)[0]?.kind
  const workshopModelReview = !!c.parent && !!nativeModelReview(p, c.id)
  const scope = strictestReadOnlyScope(
    workshopModelReview ? 'task' : undefined,
    ...(execution?.updates.map(update=>requestedReadOnlyScope(update.text)) ?? []),
    root.read_only_scope ?? requestedReadOnlyScope(root.objective),
    chiefReadOnly && (chiefReadOnly.scope === 'workspace' ? 'workspace' : 'task'),
    schedule && (schedule.read_only_scope ?? requestedReadOnlyScope(schedule.objective)),
  )
  const readOnlyRole = teammateChoiceReview || telegram?.level==='read' || schedule?.leadTask === c.id && !!schedule?.watch ||
    !!p.rows("select 1 from events where task=? and author='owner' and kind='text' and json_extract(body,'$.groupCheckIn')=1",c.id).length ||
    !!p.rows('select 1 from consultation_steps where child=? and read_only=1',c.id).length
  return {
    planWork, xBrowserHandoff, explicitNativeX, nativeXLead, nativeXHandoff,
    windowPilot: !chiefFromConnector && requestsWindowPilot(String(task.input ?? '')),
    chiefStaff:chief,
    connectedSend: !c.parent && !c.peer && !c.grouped && !!(chief && explicitNativeX || connectedDeliveryRequests(p,c.id,c.thread,chief,!!telegram && currentTelegramOwner(p,telegram),!!schedule).length),
    telegramOwnerRepository:telegram?.repository,
    telegramGuestLevel:telegram?.level,
    connectorOperator:extension.operator,
    connectorPublisher:!c.parent && !c.peer && !c.grouped ? extension.publisher : undefined,
    connectorGrants:Object.freeze(extension.connectorGrants),
    ext:extension.ext,
    care,
    buildLead,
    issueBuild,
    batchReview,
    batchRepair,
    buildConversation:!!p.rows('select 1 from issue_build_chat where task=?',c.id).length,
    runbookTask: p.rows("select 1 from sqlite_schema where type='table' and name='library_runs'").length
      ? p.rows('select r.task from library_runs r join tasks t on t.id=r.task where t.root=? and t.owner=? and t.thread=?',c.root,c.owner,c.thread)[0]?.task : undefined,
    workshopAvailable: !!workshopOf(p),
    permissionsRole: execution?.delegated && workshopOf(p) ? 'observer' : permissionsRole(p,task),
    ownerExecution: !!execution,
    pluginRead,
    reviewApps: workshopOf(p) === p && !!p.rows("select 1 from improvement_reviews r join dexter_review_access a on a.task=r.task where r.task=? and json_array_length(r.snapshot,'$.apps')>0",c.id).length,
    reviewId: workshopOf(p) === p ? reviewForTask(p,c.id) : undefined,
    dexter: workshopOf(p) === p && workshopIdentity(p)?.dexter === c.owner,
    modelAdvisor: meter?.member === c.owner && meter?.thread === c.thread,
    modelEvaluator: evaluator?.member === c.owner && evaluator?.thread === c.thread,
    notifyAlpha: notificationAlpha(p) === c.owner,
    workshopAlpha: workshopOf(p) === p && !!p.rows("select 1 from sqlite_schema where type='table' and name='workshop_alpha'").length &&
      !!p.rows('select 1 from workshop_alpha where member=? and thread=?',c.owner,c.thread).length,
    actor: 'agent',
    packCapacityAlpha: !c.parent && !c.peer && !c.grouped && !schedule && leadership.alpha?.member===c.owner && ownerLed(),
    packSecond: !c.grouped && !schedule && !!leadership.second && leadership.second.member===c.owner &&
      (!c.parent && !c.peer && ownerLed() || !!p.rows('select 1 from goal_consultations g join tasks child on child.id=g.child join tasks lead on lead.id=child.parent where g.child=? and lead.owner=?',c.id,leadership.alpha?.member ?? null).length),
    chiefOfStaffHandoff: !c.parent && !c.peer && !c.grouped && !schedule && !handoff && leadership.second && leadership.alpha && leadership.alpha.member===c.owner
      ? {name:leadership.second.name,alpha:leadership.alpha.name,alphaMember:leadership.alpha.member} : undefined,
    prReview: p.rows('select child,url,head from consultation_pr_reviews where child=?',c.id)[0] as Principal['prReview'],
    appDraft:p.rows('select draft from app_build_assignments where task=?',c.id)[0]?.draft,
    monitorAssist:!!p.rows('select 1 from watch_events e join tasks t on t.id=e.task where t.root=? limit 1',c.root).length,
    consultationMembers,
    workHandoff:!!handoff,
    authenticatedIssue: c.parent ? authenticatedIssueHandoff(p, c.id) : undefined,
    publicIssueOnly: !!c.parent && !!p.rows('select 1 from public_issue_handoffs where child=?', c.id).length,
    draftRequested:!!handoff && /\bdraft (?:pr|pull request)\b/i.test(handoff.instruction),
    handoffMembers,
    member: c.owner,
    session: c.thread,
    run: segment,
    root: c.root,
    audience: [
      ...new Set<string>([
        c.owner,
        ...(buildLead ? [buildLead] : []),
        ...(handoff ? [handoff.lead] : []),
        ...(c.peer ? [c.peer] : []),
        ...(c.grouped
          ? JSON.parse(
              p.one('select members from groups where id=?', c.thread).members,
            )
          : []),
      ]),
    ],
    teammateChoiceReview,
    workshopModelReview,
    readOnlyScope: scope,
    readOnlyRole,
    readOnlyTask: !!scope || readOnlyRole,
    workspaceAssignment: !!(scheduledOrigin && handoff) || !!(c.parent || c.grouped || c.peer) && (!!p.rows(
      "select 1 from events e join tasks t on t.id=e.task where t.root=? and e.author='owner' and e.kind='text' union all select 1 from events where thread=? and author='workshop' and kind='text' and json_extract(body,'$.workshopRoot')=? limit 1", c.root, c.thread, c.root,
    ).length || !!chiefAuthority),
    goalRecipient: !!p.rows(
      'select 1 from goal_consultations where child=?',
      c.id,
    ).length,
    scheduled: !!schedule,
    workWatch: schedule?.leadTask === c.id && !!schedule?.watch,
    slackOwnerDM: !c.parent && !c.peer && !c.grouped ? p.rows(`select s.team,s.home,e.id origin,
      coalesce(json_extract(e.body,'$.requestKey'),e.id) key from slack_conversations s
      join app_threads home on home.id=s.home and home.owner=?
      join events e on e.thread=s.thread and e.author='owner' and e.kind='text' and e.task=?
      where s.thread=? and json_extract(e.body,'$.slackOwnerDM')=1
      order by e.rowid desc limit 1`,c.owner,c.id,c.thread)[0] as Principal['slackOwnerDM'] : undefined,
    externalConversation: !!p.rows('select 1 from slack_conversations where thread=?', c.thread).length,
    ownerPeople: !c.parent && !c.peer && !c.grouped && !!p.rows(`select 1 from events e
      join app_threads chat on chat.id=e.thread and chat.peer is null
      where e.task=? and chat.owner=? and e.author='owner' and e.kind='text' and json_extract(e.body,'$.peopleOwner')=1 limit 1`,
      c.id,c.owner).length,
    privateAccess: !c.peer && !c.parent && !c.grouped,
    council: isCouncil(p, c.thread),
    councilTurn: councilTurn(p, c.id)?.kind,
    councilDiscussing: councilDiscussing(p, c.thread),
    councilHearing: hearingOpen(p, c.thread),
    resident: isPackResident(p,c.thread,c.owner),
    guard: () => {
      p.guard(task)
      if (execution && JSON.stringify(ownerExecution(p,c,!!schedule))!==JSON.stringify(execution))
        throw new KitError('denied','The owner request behind this assignment changed or is no longer available.','context')
      if (planWork) verifyPlanWork(p,c.root)
      if (chiefRelay && !chiefConsultation(p,chiefRelay.id))
        throw new KitError('denied','The owner request behind this Chief assignment is no longer available.','context')
      if (telegram?.level && currentTelegramGuestLevel(p,telegram.source,telegram.member)!==telegram.level)
        throw new KitError('denied','The Telegram access level changed. Send a new request with your current access.')
      for (const check of extension.guards) check()
      if (issueBuild && !p.rows(`select 1 from issue_batch_items i join tasks lead on lead.id=i.batch
        join roots root on root.id=lead.root where i.worker=? and i.url=? and i.closed_at is null
          and lead.state='waiting_for_teammate' and root.cancelled=0`,c.id,issueBuild.url).length) deny()
      if (schedule && c.parent && (!scheduledOrigin || !routineHandoffOrigin(p,schedule.leadTask))) deny()
      if (care && !p.rows(`select 1 from watch_care c join github_watches w on w.id=c.watch
        join tasks worker on worker.id=c.task
        where c.watch=? and c.task=? and worker.owner=? and w.status='watching'
        and (w.member=worker.owner or exists(
          select 1 from watch_merge policy
          join serial_issue_batch_watches watched on watched.watch=policy.watch and watched.consent=policy.consent
          join serial_issue_batches batch on batch.batch=watched.batch and batch.builder=worker.owner
          join tasks lead on lead.id=batch.batch and lead.owner=w.member and lead.state='waiting_for_teammate'
          join roots root on root.id=lead.root and root.cancelled=0
          where policy.watch=w.id and policy.base=json_extract(w.snapshot,'$.baseBranch')
            and not exists(select 1 from kit_disabled where tool='github.pull_request')
            and not exists(select 1 from kit_denials where member in (w.member,worker.owner) and resource='github.pull_request')
            and not exists(select 1 from json_each(w.resources) resource join kit_sources source on source.id=resource.value
              where source.owner is not null and source.owner!=worker.owner)))
        and coalesce(c.disposition,'')!='needs_decision'
        and not exists(select 1 from kit_disabled where tool in ('github.issues','github.watch'))
        and not exists(select 1 from kit_denials where member in (w.member,worker.owner) and (resource in ('github.issues','github.watch') or resource in (select value from json_each(w.resources))))
        and not exists(select 1 from json_each(w.resources) where value not in (select id from kit_sources))`,care.watch,care.task,c.owner).length) deny()
      active(p, c.owner)
      p.one(
        'select 1 from segments where id=? and task=? and thread=?',
        segment,
        c.id,
        c.thread,
      )
    },
  }
}
export function ownerPrincipal(p: Pack, member: string): Principal {
  active(p, member)
  const session = p.one(
    'select id from app_threads where owner=? and peer is null and id not in(select id from groups) limit 1',
    member,
  ).id
  return {
    actor: 'owner',
    member,
    session: 'test/' + session,
    run: randomUUID(),
    root: 'test/' + member + '/' + new Date().toISOString().slice(0, 10),
    audience: [member],
    privateAccess: true,
    ext: ownerExtensionFacts(p),
    guard: () => active(p, member),
  }
}
export function connectorScope(p: Pack, root: string): ConnectorScope | undefined {
  const scope = telegramTaskScope(p,root)
  if (!scope) return
  return {kind:'telegram',source:scope.source,member:scope.member,repository:scope.repository,
    user:scope.source.split(':')[2],level:scope.level,verifiedOwner:()=>currentTelegramOwner(p,scope)}
}
export function extensionToolContext(p: Pack, c: Principal, t: ToolId, signal: AbortSignal): ToolContext {
  const e = extensionTool(t)
  if (!e) deny()
  return {...e.extension.base,p,c,tool:t,signal,facts:c.ext?.[e.extension.manifest.id] ?? {},
    connector:connectorScope(p,c.root),access:(input?: Row)=>access(p,c,t,input)}
}
function consultationGrantError(p: Pack, c: Principal) {
  if (p.rows("select 1 from kit_disabled where tool='team.consult'").length)
    return new KitError('denied','Teammate consultation is disabled for this Pack. The owner can enable team.consult in Toolkit settings.','grant','tool-grant-required')
  if (p.rows("select 1 from kit_denials where member=? and resource='team.consult'",c.member).length)
    return new KitError('denied','Your membership lacks the team.consult grant in this Pack. Continue directly if possible, or ask the owner to enable it for your membership.','grant','tool-grant-required')
  if (p.rows("select 1 from kit_denials where resource='team.consult' and member in(select value from json_each(?))",JSON.stringify(toolAudience(c,'team.consult'))).length)
    return new KitError('denied','A participant in this assignment lacks the team.consult grant. Continue directly if possible, or ask the owner to check the participants’ Toolkit access.','grant','tool-grant-required')
}

function consultationContextError(p: Pack, c: Principal) {
  const scope = c.consultationScope
  if (scope?.kind === 'restricted')
    return new KitError('denied','The current request cannot be shared with a teammate. Continue directly within its scope, or ask for a new shareable instruction if a handoff is essential.','context','request-context')
  if (scope?.kind === 'answered')
    return new KitError('denied','The group check-in has already received a contribution. Use the existing response.','context','request-context')
  if (scope?.kind !== 'eligible' || c.consultationMembers?.length) return
  if (!scope.members.length)
    return new KitError('denied','There are no teammates in this assignment’s recipient scope. Continue directly, or use an owner chat with an available teammate.','context','request-context')
  // Check other session restrictions before attributing an empty roster to grants.
  if (!sessionAllows({...c, consultationMembers:scope.members},'team.consult')) return
  const blocked = consultationGrantError(p,c)
  if (blocked) return blocked
  const current = scope.members.filter(member => p.rows('select 1 from roster_agents where id=? and name=?',member.id,member.name).length)
  if (current.length && current.every(member => p.rows("select 1 from kit_denials where member=? and resource='team.consult'",member.id).length))
    return new KitError('denied','All teammates in this assignment’s recipient scope lack the team.consult grant. Continue directly if possible, or ask the owner to check their access.','grant','tool-grant-required')
  return new KitError('denied','No teammate was offered for this run. Use the current owner assignment or start a fresh turn if membership access changed.','context','request-context')
}

export function access(p: Pack, c: Principal, t: ToolId, input?: Row) {
  c.guard()
  checkAccessPolicy(p,c,t,input)
}

// This also serves read-only inspection of a recorded blocked invocation.
// Executing a tool always uses access(), including its live run guard.
function checkAccessPolicy(p:Pack,c:Principal,t:ToolId,input?:Row) {
  if (c.authenticatedIssue && !publicIssueHandoffAllowed(p,c.authenticatedIssue.child))
    throw new KitError('denied','The issue handoff scope is no longer authorized.','grant')
  if (!isCoreTool(t) && !extensionEnabledFor(p,t.split('.',1)[0]))
    throw new KitError('denied',t+' is not enabled for this Pack.','grant')
  if (input) checkHostAction(c,t,input)
  if((isCoding(t) || t === 'slack.channel' || t === 'connections.send' || t === 'desktop.app' || t === 'computer.terminal' || t === 'computer.chrome' || t === 'computer.window' || !!extensionTool(t)?.spec.newestRunOnly) && c.actor==='agent' && !p.rows('select 1 from segments s where s.id=? and s.thread=? and not exists(select 1 from segments later where later.task=s.task and later.thread=s.thread and later.rowid>s.rowid)',c.run,c.session).length)
    throw new KitError('stale','A newer run owns this task. Use its current tool session.')
  if (!sessionAllows(c, t)) {
    if (t === 'team.consult') {
      const blocked = consultationContextError(p,c)
      if (blocked) throw blocked
    }
    const next = t === 'computer.chrome' || t === 'computer.terminal' || t === 'desktop.app' || t === 'computer.window'
      ? 'Open the agent’s personal chat on the Wolfpack Mac. Host actions need a direct owner request there.'
      : t === 'workspace.edit'
        ? 'Use a writable homebase assignment. For a temporary check, use computer.run with location=inputs if available.'
        : t === 'team.consult'
          ? 'Use a chat that supports handoffs and a teammate listed for this assignment.'
          : 'Check toolkit.list for tools available to this assignment.'
    throw new KitError('denied', t+' is unavailable in this assignment. '+next,'context', t==='team.consult' ? 'request-context' : undefined)
  }
  if (t === 'team.consult' && c.actor === 'agent') {
    const blocked = consultationGrantError(p,c)
    if (blocked) throw blocked
    return
  }
  const grantDenial = toolGrantDenial(p,t,toolAudience(c,t))
  if (grantDenial)
    throw new KitError('denied', grantDenial==='pack_disabled'
      ? t+' is disabled for this Pack. The owner can enable it in Toolkit settings.'
      : c.actor === 'owner'
        ? `Owner test blocked: the selected agent lacks the ${t} grant. In Toolkit → Settings → Agent permissions, enable Agent for ${t}, then retry.`
        : 'Access is unavailable because a participant in this assignment lacks the '+t+' grant. Ask the owner to check the participants’ Toolkit access.','grant', t==='team.consult' ? 'tool-grant-required' : undefined)
  // The unrestricted host terminal cannot enforce a read-only project mount.
  // Revoking its write grant must prevent a fallback to an unsandboxed command.
  if (t==='computer.terminal' && terminalWorkspaceDenied(p,c))
    throw new KitError('denied','Workspace editing is disabled for this assignment. Unrestricted Terminal commands could write to the homebase. Use computer.run for a read-only workspace check, or have the owner restore the workspace.edit grant.','grant','tool-grant-required')
}

/** Recheck the affected invocation's actual policy without executing it or impersonating its owner. */
function verifyPermissionInvocation(p:Pack,resource:string,member:string|undefined,invocation:string|undefined,repairAt:number):Row {
  const prior=p.rows(`select a.id,a.member,a.tool,a.run,a.at,s.task from kit_activity a join segments s on s.id=a.run
    where a.id=? and a.tool=? and (? is null or a.member=?) and a.outcome='denied'`,invocation??null,resource,member??null,member??null)[0]
  if (!prior || !prior.member || !isCoreTool(resource) && !extensionTool(resource)) return {state:'grant_only',reason:'The exact blocked operation could not be matched to an agent invocation.'}
  const task=p.rows('select * from tasks where id=? and owner=?',prior.task,prior.member)[0]
  if (!task || !p.rows('select 1 from active_agents where id=?',prior.member).length) return {state:'blocked',reason:'The original agent or assignment is unavailable.'}
  try {
    const principal=agentPrincipal(p,task,prior.run)
    const id=toolId(resource)
    checkAccessPolicy(p,principal,id)
    if (isExternal(id) && !p.rows('select 1 from kit_integrations where tool=?',id).length)
      return {state:'blocked',kind:'permission',reason:'Connect this integration in Pack settings.',invocation:prior.id}
    // When the source Pack retains canonical invocation scope, only the same input can establish operation success.
    if (p.rows("select 1 from sqlite_schema where name='dexter_scopes'").length) {
      const same=p.rows(`select a.id,a.outcome,f.kind,f.detail from kit_activity a join dexter_scopes s on s.invocation=a.id
        join dexter_scopes original on original.invocation=? and original.scope=s.scope
        left join toolkit_failures f on f.invocation=a.id where a.member=? and a.tool=? and a.at>? and a.finished is not null
        order by a.at desc,a.rowid desc limit 1`,prior.id,prior.member,resource,Math.max(prior.at,repairAt-1))[0]
      if (same?.outcome==='ok') return {state:'operation_verified',invocation:prior.id,receipt:same.id}
      if (same && same.kind!=='grant') return {state:'blocked',invocation:prior.id,receipt:same.id,kind:same.kind,reason:scrub(same.detail??'The operation still failed after the grant repair.')}
    }
    if (['computer.chrome','computer.window','desktop.app','computer.terminal'].includes(id))
      return {state:'needs_operation',invocation:prior.id,reason:'The local grant is eligible; verify the original host operation and OS permissions before claiming access.'}
    return {state:'grant_verified',invocation:prior.id,originalOperation:'awaiting_retry',reason:'The local grant and assignment policy were rechecked. The original input and provider operation still need a normal retry.'}
  } catch(error) {
    return {state:'blocked',invocation:prior.id,reason:error instanceof Error?scrub(error.message):'The original permission policy remains unavailable.'}
  }
}

export function ownerRequest(p: Pack, c: Principal, denied = 'Send the request from the Wolfpack desktop chat.') {
  const ownerEvents = p.rows(`select coalesce(json_extract(e.body,'$.requestKey'),upload.id,e.id) key,
      json_extract(e.body,'$.request') request from segments s
    join events e on e.task=s.task and e.thread=s.thread
    left join events upload on upload.task=e.task and upload.thread=e.thread and upload.author='owner'
      and upload.kind='upload' and json_extract(upload.body,'$.captionEvent')=e.id
    where s.id=? and s.thread=? and e.author='owner' and e.kind='text' order by e.rowid desc`, c.run, c.session)
  const origin = ownerEvents.find(event => !event.request)?.key
  const resume = ownerEvents[0]?.request
  if (!origin && !resume) throw new KitError('denied',denied)
  p.run("update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id=? and thread=?", c.run, c.session)
  return { origin, resume, root:c.root, pack:p.id, thread:c.session, run:c.run }
}

export type DesktopImageReceipt = { tool: 'computer.window' | 'computer.chrome'; invocation: string; ref: string }

export async function desktopImageStillShared(p: Pack, c: Principal, image: DesktopImageReceipt, signal: AbortSignal) {
  access(p,c,image.tool)
  if (!broker) return false
  const chrome = image.tool === 'computer.chrome'
  const table = chrome ? 'kit_chrome_receipts' : 'kit_window_receipts'
  const frame = p.rows(`select frame.target from ${table} frame
    join kit_activity call on call.id=frame.invocation
    where frame.invocation=? and frame.kind='observation' and frame.ref=?
      and call.tool=? and call.outcome='ok' and call.member=?
      and call.session=? and call.root=? and call.run=?`,image.invocation,image.ref,image.tool,c.member,c.session,c.root,c.run)[0]
  if (!frame?.target) return false
  const request = ownerRequest(p,c)
  const binding = chrome ? {app:'chrome',ref:image.ref,target:frame.target} : {app:'window-pilot',imageRef:image.ref}
  const reply = await broker('desktopApp',{...request,...binding,action:'validate_image'},signal)
  signal.throwIfAborted()
  access(p,c,image.tool)
  return reply?.outcome === 'ok'
}

export function toolPresentation(c: Principal, id: string, d: {input:z.ZodType;description:string}) {
  if (id==='workshop.permissions' && c.permissionsRole==='observer')
    return {input:z.strictObject({action:z.enum(['inspect','request','status']),resource:z.string().min(1).optional()}),
      description:'Inspect one tool grant locally. For a disabled tool, request an inspection by Latch using only the resource ID. Status returns this task’s case.'}
  if (id==='workshop.permissions' && c.permissionsRole==='requester')
    return {input:z.strictObject({action:z.enum(['request','status']),resource:z.string().optional(),case:z.uuid().optional()}),
      description:'Ask Latch to check your own blocked tool by resource ID. Only a signed owner instruction can restore a grant. Use status to read this task’s case.'}
  if (id === 'work.watch' && c.workWatch)
    return {input:scheduledWorkWatchInput,description:scheduledWorkWatchDescription}
  const input = id === 'github.issue_update' && c.prReview ? assignedReviewInput(c.prReview) : d.input
  const scopeActions = (c.readOnlyScope === 'task' || id==='github.issue_update' && c.workHandoff && c.ownerExecution && !c.prReview) && (readOnlyActions[id as ToolId] ?? extensionTool(id)?.spec.readOnlyActions)
  if (scopeActions && input instanceof z.ZodObject) {
    const action = id === 'github.issue_update' && c.prReview ? z.literal('diff') : z.enum([...scopeActions])
    const scoped = input.extend({action: input.shape.action.isOptional() ? action.optional() : action})
    return {...d,input:scoped}
  }
  return {...d,input}
}

export function discover(p: Pack, c: Principal) {
  c.guard()
  return packTools(p).map(([id, d]) => ({
    id,
    category: d.category,
    provider: d.provider,
    version: d.version,
    description: toolPresentation(c,id,d).description,
    permission: d.permission,
    timeoutMs: d.timeoutMs,
    cancellation: d.cancellation,
    input: z.toJSONSchema(toolPresentation(c,id,d).input),
    output: z.toJSONSchema(
      envelope.extend({ data: toolOutput(id).nullable() }),
    ),
    enabled: (!isExternal(id) || !!p.rows('select 1 from kit_integrations where tool=?',id).length) && !p.rows('select 1 from kit_disabled where tool=?', id).length,
    allowed: sessionAllows(c, toolId(id)) && (id!=='computer.terminal' || !terminalWorkspaceDenied(p,c)) && !p.rows(
      'select 1 from kit_denials where resource=? and member in(select value from json_each(?))',
      id,
      JSON.stringify(toolAudience(c,id)),
    ).length,
  }))
}
function diagnostics(p: Pack, c: Principal, a: Row) {
  if (a.deployment)
    throw new KitError(
      'setup_required',
      'Local runtime evidence has no deployment identifier. Select the local service.',
    )
  let taskMatch: string | undefined
  if (a.trace)
    taskMatch = p.rows(
      'select s.task task from kit_activity k join segments s on k.run=s.id where k.id=? and k.member=? union select e.task from events e join tasks t on e.task=t.id where e.id=? and t.owner=? limit 1',
      a.trace,
      c.member,
      a.trace,
      c.member,
    )[0]?.task
  if (
    taskMatch &&
    a.run &&
    a.run !== taskMatch &&
    !p.rows('select 1 from segments where task=? and id=?', taskMatch, a.run)
      .length
  )
    return {
      host: 'local',
      runtime: {
        node: process.versions.node,
        pid: process.pid,
        uptimeSeconds: Math.floor(process.uptime()),
      },
      records: [],
    }
  const run = taskMatch ?? a.run,
    trace = taskMatch ? undefined : a.trace
  const args = [
    c.member,
    a.since ?? 0,
    a.until ?? Date.now(),
    run ?? null,
    run ?? null,
    trace ?? null,
    trace ?? null,
  ]
  const calls =
    a.service === 'runtime'
      ? []
      : p.rows(
          "select id,tool service,run,session,at,outcome state,case when outcome in ('failed','denied','interrupted','conflict','limited') then 'error' else 'info' end severity from kit_activity where member=? and at between ? and ? and (? is null or run=? or exists(select 1 from segments s where s.task=? and s.id=kit_activity.run)) and (? is null or id=?) order by at desc limit 200",
          ...args.slice(0, 5),
          run ?? null,
          ...args.slice(5),
        )
  const events =
    a.service === 'toolkit'
      ? []
      : p.rows(
          "select e.id,'runtime' service,e.task run,e.thread session,e.at,e.kind state,case when e.kind='error' then 'error' else 'info' end severity,t.state taskState,case when e.kind='error' then json_extract(e.body,'$.text') end reason from events e join tasks t on e.task=t.id where t.owner=? and e.at between ? and ? and (? is null or e.task=? or exists(select 1 from segments s where s.task=e.task and s.id=?)) and (? is null or e.id=?) order by e.at desc limit 200",
          ...args.slice(0, 5),
          run ?? null,
          ...args.slice(5),
        )
  return {
    host: 'local',
    runtime: {
      node: process.versions.node,
      pid: process.pid,
      uptimeSeconds: Math.floor(process.uptime()),
    },
    records: [
      ...calls,
      ...events.map<Row>(({ reason, ...r }) => ({
        ...r,
        ...(reason
          ? {
              summary:
                safeProviderErrors.find((f) => String(reason).startsWith(f)) ??
                'Run reported an error. Inspect its conversation for the recorded failure.',
            }
          : {}),
      })),
    ]
      .filter((v) => !a.severity || v.severity === a.severity)
      .sort((x, y) => y.at - x.at)
      .slice(a.offset ?? 0, (a.offset ?? 0) + 25),
  }
}
// Only retry the typed, read-only prerequisite. Both invocations use the original
// principal and signal, and the actual handoff checks all grants again on commit.
async function withIssueLookup<T>(
  p: Pack,
  c: Principal,
  signal: AbortSignal,
  work: () => T,
): Promise<T> {
  try {
    return work()
  } catch (error) {
    if (!(error instanceof MissingIssueLookup)) throw error
    access(p, c, 'github.issues')
    const read = await invoke(p, c, 'github.issues', error.lookup, signal)
    if (read.outcome !== 'ok')
      throw new KitError(read.outcome, 'Issue lookup: ' + read.summary)
    signal.throwIfAborted()
    access(p,c,'team.consult')
    return work()
  }
}

function consultInputHint(c: Principal, error: z.ZodError) {
  const topicTooLong = error.issues.some(issue => issue.code === 'too_big' && issue.path.at(-1) === 'topic')
  if (topicTooLong && c.privateAccess && !c.scheduled && !c.issueBuild)
    return ' Quote one exact passage and attach reports with replyId or contextReplyId. If the whole owner request applies, set useOwnerRequest=true and omit topic.'
  return ' For a build dependency, retry with the backlog lead as member, the assigned issue URL as topic, and focus=constraint for a scope question.'
}

// These are local assignment decisions. Preflight and execution evaluate the same
// arguments, including the host-owned destination normalization, without provider calls.
function checkHostAction(c: Principal, t: ToolId, a: Row) {
  checkReadOnlyAction(c,t,a)
  if (t==='github.issue_update' && c.workHandoff && c.ownerExecution && !c.prReview && !['inspect','diff'].includes(a.action ?? 'inspect'))
    throw new KitError('denied','Return the evidence to the lead for publication, or use the assigned review workflow.','context')
  if (c.authenticatedIssue && t === 'github.issue_update' &&
      ((a.action ?? 'inspect') !== 'inspect' || a.target !== c.authenticatedIssue.url || a.directory))
    throw new KitError('denied','This assignment may inspect only its exact GitHub issue.','context')
  if (c.slackOperator && t==='github.issue_update') {
    const target = githubItemLink(a.target), action = a.action ?? 'inspect'
    if (target?.repo!==c.slackOperator.repository)
      throw new KitError('denied','Choose a GitHub item URL in the repository linked to this Slack channel.','context')
    if (!['inspect','diff'].includes(action)) {
      const github = c.slackOperator.github
      if (!github) throw new KitError('setup_required','Configure a GitHub publisher for this Slack channel.')
      if (!github.targets.includes(target.url) || ('mode' in github.app && github.targets.length!==1) ||
          !(target.kind==='PR' ? action==='review' : (action==='comment' || action==='close' && !('mode' in github.app))))
        throw new KitError('denied','Choose a published action and exact item allowed by the Slack channel’s GitHub publisher.','context')
      a.target = target.url
    }
  }
  if (c.slackOperator && t==='github.repository' && (a.directory && a.directory!=='.' ||
      !['workflows','files','runs','jobs','job_diagnostics','release'].includes(a.action ?? 'workflows')))
    throw new KitError('denied','Use a supported read action in the Slack channel’s linked repository.','context')
  if (c.telegramOwnerRepository) {
    const wrongRepository = (target: unknown) => {
      const link = githubItemLink(target)
      return link && link.repo !== c.telegramOwnerRepository
    }
    if ([a.target,a.replacement,a.issueTarget,a.reviewTarget,
      ...(a.additional ?? []).flatMap((step: Row)=>[step.issueTarget,step.reviewTarget])].some(wrongRepository))
      throw new KitError('denied','Choose a target in the Telegram owner’s configured repository.','context')
    if (t==='github.pull_request' && (a.action ?? 'inspect')!=='inspect') {
      const publisher = !c.connectorOperator && c.privateAccess ? c.connectorPublisher : undefined
      if (!(c.connectorOperator || publisher) || c.readOnlyTask || (a.directory && a.directory!=='.') ||
          !(publisher ? ['check','open'] : ['check','open','update']).includes(a.action))
        throw new KitError('denied','This Telegram assignment can inspect pull requests. An operator can check or publish through its configured checkout.','context')
      if (a.action==='open') {
        if (a.base && a.base!=='main') throw new KitError('denied','Open draft pull requests from Telegram against main.','context')
        a.base = 'main'
        a.draft = true
      }
      publisher?.admit(a)
    }
    if (t==='github.create_issue' && readOnlyEffects(c)) throw new KitError('denied','This Telegram assignment has read-only issue access.','context')
    if (t==='github.issue_update' && !['inspect','diff',...(readOnlyEffects(c) ? [] : c.telegramGuestLevel && !c.connectorOperator ? ['comment'] : ['comment','close','review','line_comment','resolve_thread','edit_pr_description'])].includes(a.action ?? 'inspect'))
      throw new KitError('denied','Choose an issue action permitted by this Telegram assignment’s access level.','context')
  }
  if (c.issueBuild && t==='github.issue_update') {
    const target = githubItemLink(a.target)
    const action = a.action ?? 'inspect'
    if (target?.repo!==c.issueBuild.repository.toLowerCase() ||
      (action!=='inspect' && (action!=='comment' || target?.url!==c.issueBuild.url)))
      throw new KitError('denied','Inspect the assigned repository or comment on the exact build issue.','context')
  }
  if (c.batchReview && t==='github.pull_request' &&
      (githubItemLink(a.target)?.url!==c.batchReview.url || !['inspect','check'].includes(a.action ?? 'inspect') ||
      ((a.action==='check') && (a.edits || a.formatPaths || a.reuseDraft || a.revision!==c.batchReview.head))))
    throw new KitError('denied','Inspect the assigned pull request or check its reviewed head without edits.','context')
  if (c.batchRepair && t==='github.pull_request' &&
      (githubItemLink(a.target)?.url!==c.batchRepair.url || !['inspect','check','update'].includes(a.action ?? 'inspect') ||
      (['check','update'].includes(a.action) && a.revision!==c.batchRepair.head)))
    throw new KitError('denied','Inspect, check or update the assigned pull request at its repair head.','context')
  if (t === 'github.watch' && (!c.privateAccess || c.goalRecipient) && !(a.action === 'start' && a.watcher))
    throw new KitError('denied','Start a watch with a named assignee from this shared assignment.','context')
  if (c.chiefOfStaffHandoff) {
    const {name,alpha,alphaMember} = c.chiefOfStaffHandoff
    const watcher = typeof a.watcher === 'string' ? a.watcher.trim().toLowerCase() : ''
    if (t === 'github.watch' && a.action === 'start' && (!watcher || watcher === alpha.toLowerCase() || watcher === alphaMember))
      throw new KitError('denied',`Hand this watch to ${name}, your Chief of Staff: start it with watcher=${name}, or use team.consult mode=assign including what to watch and the finish condition.`,'context')
  }
  if (c.care) {
    const pr = githubItemLink(c.care.url)!
    if (t === 'github.issues') {
      if (a.number && a.number !== pr.number) throw new KitError('denied','Read the issue number assigned to this watch.','context')
      a.number = pr.number
      a.expectedRepository = pr.repo
    }
    if (['github.pull_request','github.issue_update','github.watch'].includes(t)) {
      const target = githubItemLink(a.target)
      const listAssignment = t === 'github.watch' && a.action === 'list'
      if (!listAssignment && target?.url !== pr.url) throw new KitError('denied','Use the exact pull request assigned to this watch.','context')
      if (t === 'github.watch' && !['list','report','rerun_failed'].includes(a.action)) throw new KitError('denied','List, report or retry a verified failed run on the assigned watch.','context')
      if (t === 'github.pull_request' && !['inspect','check','update'].includes(a.action ?? 'inspect')) throw new KitError('denied','Inspect, check or update the assigned pull request.','context')
      if (t === 'github.issue_update' && !['inspect','comment','resolve_thread'].includes(a.action ?? 'inspect')) throw new KitError('denied','Inspect, comment or resolve a thread on the assigned pull request.','context')
    }
  }
  if(isCoding(t) && scrub(JSON.stringify(a))!==JSON.stringify(a))throw new KitError('denied','Remove protected credential material from the tool input.')
  if (t === 'chief.staff' && a.action==='dispatch') {
    if (c.explicitNativeX) throw new KitError('denied','Chief cannot transfer a Native X Mac request through a generic assignment.','context')
    if (c.connectedSend) throw new KitError('denied','Use connections.send to hand the original contact request to the connected Pack agent.','context')
  }
  if (t === 'github.pull_request' && a.desktopProof && (a.action !== 'open' || a.directory))
    throw new KitError('failed','Attach desktop evidence when opening a new PR in the homebase repository.')
}

export function checkCommandSource(p: Pack,c: Principal,t: ToolId,a: Row) {
  const patch = t === 'workspace.edit'
  if (patch) access(p,c,'computer.run')
  const pinned = !!(a.files || a.source)
  if (!!a.files !== !!a.source || (pinned && a.location === 'workspace'))
    throw new KitError('failed','Use source and revision-pinned files together in the temporary directory.')
  const direct = hasWorkspaceSession(c)
  const useWorkspace = patch || a.location === 'workspace' ||
    (!a.location && !pinned && direct && !!storedWorkspace(p).homebase)
  if (!useWorkspace && !pinned) return {useWorkspace,source:undefined}
  if (useWorkspace && !direct)
    throw new KitError('denied','The live homebase is unavailable to this assignment. Use location=inputs with approved indexed files or stdin.','context')
  access(p,c,'source.read')
  const source = useWorkspace ? homeSource(p,c) : getSource(p,c,a.source,true)
  if (source.kind !== 'disk') deny()
  if (patch && !canEditWorkspace(p,c)) deny()
  if (pinned) for (const file of a.files) checkIndexedFile(p,c,source,file.path,file.hash)
  return {useWorkspace,source}
}

// Only the recorded owner's own request can authorize a visible preview.
// A request to verify or discuss a build alone remains an offscreen capture.
function ownerRequestedVisiblePreview(text: string, addressee: string) {
  const request = ownerCommandText(text,addressee).replace(/```[\s\S]*?```|`[^`]*`|"[^"]*"|“[^”]*”|‘[^’]*’/gu,' ')
  // Match a complete affirmative command. Do not isolate a positive sentence
  // from a message that also contains an unrecognized instruction, such as a
  // later deferral or destination. Offscreen verification can precede reveal.
  const local=String.raw`(?:locally|on (?:(?:my|our|the owner['’]s|this|the) )?(?:Mac|desktop|computer)|in (?:a|the|this) local (?:window|preview))`
  const artifact=String.raw`(?:it|this|that|(?:(?!(?:on|in|inside|via|over|through|to|within|at|for)\b)[\w-]+\s+){0,8}(?:app|build|renderer|change|frontend))`
  const pr=String.raw`(?:the )?(?:PR|pull request) #?\d+`
  const subject=String.raw`(?:\s+(?:of|for|from)\s+(?:${artifact}(?:\s+in ${pr})?|${pr}|#\d+))?`
  const ending=String.raw`(?:\s+(?:please|now|for me|for us))?[.!?]?\s*$`
  const recipient=String.raw`(?:(?:me|us)\s+)?`
  const article=String.raw`(?:(?:the|a|an|my|our|this|that)\s+)?`
  const explicitWindow=new RegExp(String.raw`^(open|launch|show|see|preview)\s+${recipient}${article}((?:interactive|clickable) (?:preview|window)|(?:preview|desktop|native) window|preview)${subject}(?:\s+(${local}))?${ending}`,'iu')
  const runningApp=new RegExp(String.raw`^(?:show|see)\s+${recipient}${artifact}\s+(?:running|working|live|in action)\s+${local}${ending}`,'iu')
  const openLocalApp=new RegExp(String.raw`^(?:open|launch|preview)\s+${recipient}(?:${artifact}|${article}preview)\s+${local}${ending}`,'iu')
  const openLocalPreview=new RegExp(String.raw`^(?:open|launch)\s+${article}(?:local|native|desktop) preview${subject}(?:\s+${local})?${ending}`,'iu')
  const preparatoryCheck=new RegExp(String.raw`^(?:please\s+)?(?:verify|check|test)\s+${artifact}\s+offscreen(?:\s+first)?[.!?]?$`,'iu')
  const clauses=request.split(/(?<=[.!?;])\s+|\n/u).map(clause=>clause.trim()).filter(clause=>clause && !/^(?:thanks|thank you|please)[.!?]?$/iu.test(clause))
  const last=clauses.pop()
  if (!last || !clauses.every(clause=>preparatoryCheck.test(clause))) return false
  const command=last
    .replace(/^(?:(?:please|go ahead|(?:can|could|would|will) (?:you|we|u)|I (?:want|would like) (?:to|you to)|I['’]d like (?:to|you to)|let['’]s)\s+)*/iu,'')
    .replace(/^(?:have|ask|tell|get)\s+[\w-]+(?:\s+to)?\s+/iu,'')
  if (/\b(?:if|unless|until|after|before|when|once|pending|provided|never|avoid|without)\b|\b(?:do not|don['’]t)\b/iu.test(command)) return false
  const window=explicitWindow.exec(command)
  if (window) return !!window[3] || window[2].toLowerCase()!=='preview' && (/window$/iu.test(window[2]) || /^(?:open|launch)$/iu.test(window[1]))
  return runningApp.test(command) || openLocalApp.test(command) || openLocalPreview.test(command)
}

export function checkVisibleDesktopPreview(p: Pack,c: Principal,input: Row) {
  if (!input.showPreview) return
  if (input.scene==='project-library')
    throw new KitError('failed','The project library journey captures evidence only. Choose a renderer fixture for an interactive preview.')
  if (c.actor==='owner') return
  if (c.scheduled || c.care || c.monitorAssist || c.externalConversation || c.telegramOwnerRepository || c.telegramGuestLevel || readOnlyEffects(c))
    throw new KitError('denied','Opening a local preview needs an active owner assignment. Capture an offscreen screenshot for this task.','context')
  const task=p.rows(`select t.id,t.root,t.parent,t.input from tasks t join segments s on s.task=t.id and s.thread=t.thread
    where s.id=? and t.thread=? and t.owner=? and t.state='running'`,c.run,c.session,c.member)[0]
  if (task && !task.parent && c.privateAccess && c.ownerPeople) {
    const owner=p.rows(`select 1 from events e where e.task=? and e.thread=? and e.author='owner' and e.kind='text'
      and json_extract(e.body,'$.peopleOwner')=1 and json_extract(e.body,'$.text')=?
      and not exists(select 1 from hidden_messages x where x.event=e.id)`,task.id,c.session,task.input)[0]
    if (owner && ownerRequestedVisiblePreview(task.input,p.one('select name from agents where id=?',c.member).name)) return
  }
  const lead=task?.parent && c.workHandoff ? p.rows('select id from tasks where root=? and parent is null',task.root)[0]?.id : task?.parent ? undefined : task?.id
  const origin=lead && chiefAssignmentOrigin(p,lead)
  if (origin && ownerRequestedVisiblePreview(origin.original,'Chief')) return
  throw new KitError('denied','Opening a visible preview requires the owner’s recorded request to see or open the local build. Use offscreen proof for verification.','context')
}

export async function desktopProofDirectory(p: Pack,c: Principal,input: Row,resources: Set<string>) {
  checkVisibleDesktopPreview(p,c,input)
  access(p,c,'source.read')
  const source=homeSource(p,c)
  await mountedRoot(p,source)
  const directory=input.directory ?? '.'
  const root=await projectDirectory(p,c,{directory},resources)
  return {source,root,directory}
}

async function checkAction(
  p: Pack,
  c: Principal,
  args: Row,
  signal: AbortSignal,
): Promise<Row> {
  try {
    if (typeof args.tool !== 'string' || !(isCoreTool(args.tool) || extensionTool(args.tool)))
      return {
        status: 'unavailable',
        reason: 'This tool is not registered in Wolfpack.',
      }
    const id = toolId(args.tool)
    access(p, c, id)
    if (
      isExternal(id) &&
      !p.rows('select 1 from kit_integrations where tool=?', id).length
    )
      throw new KitError(
        'setup_required',
        'Connect this integration in Pack settings.',
      )
    if (id === 'source.read' && typeof args.input?.path === 'string' && !args.input.source) {
      const path = args.input.path
      if (!isAbsolute(path) || normalize(path) !== path || path.length > 1024 || /[\u0000-\u001f]/.test(path) || scrub(path) !== path)
        return {status:'needs_input',reason:'Supply an exact absolute file path, or use the source ID and indexed relative path.'}
      const file = await resolveIndexedPath(p,c,path)
      if (file.status === 'ready')
        return {status:'ready',reason:'This file is indexed in a source this assignment can read.',next:{tool:id,input:file.input}}
      if (file.status === 'not_file')
        return {status:'needs_input',reason:'This path is an approved folder. Supply the exact file path inside it.'}
      if (file.status === 'not_indexed')
        return {status:'stale',reason:'An approved source already covers this path. Check its index in Toolkit → Sources.'}
      const reason = 'This assignment has no approved source for the file. Add the exact file in Toolkit → Sources or attach the relevant evidence to the private chat.'
      const verifiedSourceBlock = sourceAccessProof + createHash('sha256').update(path).digest('hex')
      return {status:'needs_action',reason,category:'context',verifiedSourceBlock}
    }
    const schema = id === 'work.watch' && c.workWatch ? scheduledWorkWatchInput : toolSpec(id).input
    const parsed = schema.safeParse(args.input ?? {})
    if (!parsed.success)
      return {
        status: 'needs_input',
        reason: describeInputError(schema,parsed.error) + (id === 'team.consult' ? consultInputHint(c, parsed.error) : ''),
      }
    checkHostAction(c,id,parsed.data)
    if (id === 'apps.invoke' && c.readOnlyScope === 'task') {
      const {checkAgentAppInvocation} = await import('../apps/runtime.ts')
      try { checkAgentAppInvocation(p,c,parsed.data) }
      catch (error) {
        if (error instanceof KitError) throw error
        throw new KitError('setup_required',scrub(String((error as Error).message)))
      }
    }
    const input = parsed.data as Row
    if (id === 'source.read') checkSourceRead(p,c,input)
    if (id === 'knowledge.search' && input.source) getSource(p,c,input.source)
    if (id === 'code.inspect') checkCodeSource(p,c,input)
    if (id === 'docs.lookup') checkDocsSource(p,c,input)
    if (id === 'project.context' || id === 'github.issues')
      checkProjectScope(p,c,input,new Set())
    if (id === 'github.issue_update' && checkIssueUpdateScope(p,c,input).useHomebase)
      checkProjectDirectoryScope(p,c,input,new Set())
    if (id === 'github.create_issue') {
      checkIssueCreateInput(c,input)
      checkProjectDirectoryScope(p,c,input,new Set())
    }
    if (id === 'github.repository' || id === 'npm.trust' || id === 'workspace.push') {
      if (id === 'workspace.push') access(p,c,'source.read')
      checkProjectDirectoryScope(p,c,input,new Set())
    }
    if (id === 'github.pull_request') {
      checkPullRequestScope(p,c,parsed.data)
      checkProjectDirectoryScope(p,c,input,new Set())
      if ((parsed.data as Row).desktopProof) {
        access(p,c,'desktop.verify')
        access(p,c,'source.read')
        desktopPublication(p,c,(parsed.data as Row).desktopProof,homeSource(p,c).id)
      }
    }
    const extension = extensionTool(id)?.spec
    if (extension?.preflight) extension.preflight(parsed.data as Row,extensionToolContext(p,c,id,AbortSignal.timeout(10_000)))
    if (id === 'workspace.edit' || id === 'computer.run') {
      const {source} = checkCommandSource(p,c,id,input)
      if (id === 'workspace.edit') await mountedRoot(p,source!)
    }
    if (id==='desktop.verify') await desktopProofDirectory(p,c,input,new Set())
    if (isCoding(id) && (id !== 'browser.verify' || input.spec)) {
      access(p,c,'source.read')
      homeSource(p,c)
    }
    if (id.startsWith('index.') || id.startsWith('graph.')) {
      access(p,c,'source.read')
      const {checkRepoIndexScope} = await import('./repo-index.ts')
      checkRepoIndexScope(p,c,new Set())
    }
    if (id === 'computer.chrome' || id === 'computer.window') {
      if (!broker) throw new KitError('setup_required','Open this personal chat in Wolfpack on your Mac to check computer access.')
      const request = ownerRequest(p,c)
      const check = await broker('desktopApp',{...request,app:id === 'computer.chrome' ? 'chrome' : 'window-pilot',action:'preflight'},signal)
        .catch(()=>undefined)
      signal.throwIfAborted()
      access(p,c,id)
      if (check?.outcome !== 'ok' || typeof check.accessibility !== 'boolean')
        throw new KitError('setup_required','Open this chat in an up-to-date Wolfpack Mac app to check computer access.')
      const screenMissing = id === 'computer.chrome'
        ? check.screenRecording === false
        : (parsed.data as Row).action === 'capture' && check.screenRecording !== true
      if (!check.accessibility && (parsed.data as Row).action === 'observe')
        return {status:'setup_required',reason:'Call observe from this Mac chat to open Accessibility setup and wait for approval.'}
      const missing = [!check.accessibility && 'Accessibility', screenMissing && 'Screen Recording'].filter(Boolean)
      if (missing.length)
        throw new KitError('setup_required','Allow Wolfpack under System Settings → Privacy & Security → '+missing.join(' and ')+'.')
      if (id === 'computer.window')
        return {status:'ready',reason:'Accessibility is ready. Bring the app window forward and approve it on the Mac.'}
      return check.screenRecording === true
        ? {status:'ready',reason:'Mac permissions are ready. Select the Chrome page and approve the observation.'}
        : {status:'unavailable',reason:'Accessibility is ready. This Mac app could not report Screen Recording. Try an approved Chrome observation.'}
    }
    if (id === 'chief.staff') checkChiefStaff(p,c,parsed.data)
    if (id === 'team.consult') {
      const check = () => prepareConsultation(p, c, parsed.data)
      if (args.repair) await withIssueLookup(p, c, signal, check)
      else check()
      return {
        status: 'ready',
        reason: 'The current assignment can send this handoff.',
      }
    }
    return {
      status: 'available',
      reason:
        'Local argument, assignment and known resource checks passed. Resource freshness and provider permissions are checked during execution.',
    }
  } catch (error) {
    if (error instanceof MissingIssueLookup) {
      try {
        access(p, c, 'github.issues')
      } catch (cause) {
        if (cause instanceof KitError)
          return { status: cause.outcome, reason: cause.message }
        throw cause
      }
      return {
        status: 'needs_action',
        reason: error.message,
        next: { tool: 'github.issues', input: error.lookup },
      }
    }
    if (!(error instanceof KitError)) throw error
    if (error.reason === 'grant' && args.tool === 'team.consult') {
      const alternatives: {id:string;name:string}[] = []
      const parsed = catalog['team.consult'].input.safeParse(args.input ?? {})
      // Report only a replacement whose complete handoff passes the same preflight.
      // A Pack or sender grant cannot be repaired by choosing another agent.
      if (parsed.success && !(parsed.data as Row).additional?.length && !consultationGrantError(p,c)) {
        for (const member of c.consultationMembers ?? []) {
          if (alternatives.length) break
          try {
            access(p,c,'team.consult')
            prepareConsultation(p,c,{...parsed.data,member:member.id})
            alternatives.push({id:member.id,name:member.name})
          } catch (cause) {
            if (!(cause instanceof KitError || cause instanceof MissingIssueLookup)) throw cause
          }
        }
      }
      return {status:error.outcome,reason:error.message,category:'grant',alternatives}
    }
    if (error.reason==='grant' && Object.hasOwn(catalog,args.tool)) {
      const alternatives=p.rows(`select a.id,a.name from roster_agents a where a.id!=?
        and not exists(select 1 from kit_disabled where tool=?)
        and not exists(select 1 from kit_denials d where d.member=a.id and d.resource=?)
        order by a.name limit 8`,c.member,args.tool,args.tool)
      return {status:error.outcome,reason:error.message,category:'grant',alternatives}
    }
    return { status: error.outcome, reason: error.message, category:error.reason }
  }
}

export function scrubWindowView(view: z.infer<typeof nativeWindowObservation>) {
  return {...view,application:scrub(view.application),window:scrub(view.window),
    buttons:view.buttons.map(scrub),text:view.text.map(scrub),
    ...(view.focus?.status==='focused' && {focus:{...view.focus,label:scrub(view.focus.label),role:scrub(view.focus.role)}}),
    ...(view.controls && {controls:view.controls.map(control=>({...control,label:scrub(control.label)}))})}
}

export function usableChromeImage(image: unknown): image is string {
  return typeof image === 'string' && image.length <= 1_500_000 && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(image)
}

// An observation can ground a proof. It cannot settle an uncertain action by itself.
export function requireDesktopProof(p:Pack,c:Principal,table:'kit_chrome_receipts'|'kit_window_receipts') {
  const pending=p.rows(`select act.id,act.outcome from kit_activity act
    join ${table} receipt on receipt.invocation=act.id and receipt.kind='action'
    join segments prior on prior.id=act.run
    join segments current on current.id=? and current.task=prior.task
    where act.root=? and act.member=? and act.session=? and act.outcome in ('unknown','running')
    order by act.rowid desc`,c.run,c.root,c.member,c.session).find(attempt=>attempt.outcome==='running' ||
      !p.rows(`select 1 from live_messages where source=? and json_extract(body,'$.status')='succeeded'`,
        workProofSource(c,attempt.id)).length)
  if (pending) throw new KitError('conflict',`Input not sent. Inspect the original ${table==='kit_chrome_receipts'?'tab and page':'window'} and use work.proof to verify the result of ${pending.id}. If the result remains unclear, stop. If it already happened, continue without repeating it.`)
}

export type InvokeState = {
  readonly p: Pack
  readonly c: Principal
  readonly key: `${string}-${string}-${string}-${string}-${string}`
  readonly projectResources: Set<string>
  readonly a: Row
  signal: AbortSignal
  readonly result: z.infer<typeof envelope>
  readonly settings: Row
  integrationRevision: string | undefined
  sentryOutcomes: SentryResolution[]
  sentryWrite: boolean
  readonly saveCommandLog: (log: CommandLog | undefined) => { outputEvidence?: undefined; } | { outputEvidence: `${string}-${string}-${string}-${string}-${string}`; }
  windowInput: boolean
  desktopReadback: {id:string;ref:string;target:string;table:'kit_chrome_receipts'|'kit_window_receipts'} | undefined
  windowObservation: {ref:string;target:string} | undefined
  visualImage: string | undefined
  chromeAction: boolean
  chromeObservation: {ref:string; target:string|null} | undefined
  nativeDelivery: {task:string;operation:string;recovered?:true} | undefined
  readonly librarianPreparation: { task: Row } | undefined
  readonly token: string | undefined
  browserReceipt: string | undefined
  inspectedDestination: string | undefined
}

export async function invoke(
  p: Pack,
  c: Principal,
  id: ToolId,
  input: unknown,
  parent?: AbortSignal,
  token?: string,
  originalVaultFormat = false,
  librarianPreparation?: { task: Row },
  repositoryProvider?: RepositoryProvider,
): Promise<z.infer<typeof envelope> & {visualImage?: string}> {
  const key = randomUUID(),
    t = toolId(id),
    d = toolSpec(t),
    settings = p.one('select * from kit_settings')
  const abort = new AbortController()
  const waiting = AbortSignal.any([
    abort.signal,
    ...(parent ? [parent] : []),
  ])
  let signal = waiting
  let visualImage: string | undefined
  const result: z.infer<typeof envelope> = {
    id: key,
    outcome: 'ok',
    summary: '',
    data: null,
    artifacts: [],
    provenance: [],
    next: null,
  }
  const allowance = jobToolAllowance(p,c.root)
  // Only service-derived identity is persisted. No parameters, URLs, payloads or upstream errors.
  active(p, c.member)
  p.run(
    "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,job_allowance) values(?,?,?,?,?,?,?,?,?,?,?,?,?)",
    key,
    c.actor,
    c.member,
    p.one('select profile from kit_profiles where member=?', c.member).profile,
    c.session,
    c.run,
    c.root,
    t,
    d.provider,
    settings.revision,
    Date.now(),
    'queued',
    allowance,
  )
  recordInvocationScope(p, c, t, input, key)
  let browserReceipt: string | undefined
  let chromeAction = false
  let windowInput = false
  let windowObservation: {ref:string;target:string} | undefined
  let desktopReadback: {id:string;ref:string;target:string;table:'kit_chrome_receipts'|'kit_window_receipts'} | undefined
  let nativeDelivery: {task:string;operation:string;recovered?:true} | undefined
  let chromeObservation: {ref:string; target:string|null} | undefined
  let sentryWrite = false
  let inspectedDestination: string | undefined
  let deniedReason: string | undefined
  let runtimeFault = false
  let pluginGrant: string | undefined
  let handoffReason: HandoffReason | undefined
  let inConsultation = false
  let codingTask: string | undefined
  let integrationRevision: string | undefined
  let sentryOutcomes: SentryResolution[] = []
  const saveCommandLog = (log: CommandLog | undefined) => {
    if (!log || c.actor !== 'agent') return {}
    const id = randomUUID()
    p.run('insert into kit_evidence values(?,?,?,?,?,?,?)',id,key,c.member,c.session,commandLogKind,
      Buffer.from(JSON.stringify(log)),Date.now()+settings.retention*86400000)
    return {outputEvidence:id}
  }
  try {
    access(p, c, t)
    signal.throwIfAborted()
    if (
      (!t.startsWith('council.') || t === 'council.records' || t === 'council.convene') &&
      jobToolkitCalls(p,c.root,allowance,c.council ? c.member : null) > settings.budget
    ) {
      if (c.actor==='agent') p.run(`update segments set manifest=json_set(manifest,'$.jobToolkitLimit',1)
        where id=? and exists(select 1 from tasks t where t.id=segments.task and t.root=?
          and t.thread=? and t.owner=? and t.state='running')`,c.run,c.root,c.session,c.member)
      throw new KitError('limited','Toolkit call budget reached. Continue the blocked task with an owner-authorized allowance.')
    }
    if (isCoding(t) && c.actor==='agent') {
      codingTask=p.one('select task from segments where id=? and thread=?',c.run,c.session).task
      for(const old of running.values())
        if(old.p===p && old.task===codingTask && old.c.run!==c.run)old.abort.abort()
    }
    const source=typeof (input as Row)?.source==='string' ? (input as Row).source : undefined
    if ([...queued.values()].filter(x=>x.p===p).length>=32)
      throw new KitError('limited','The Pack toolkit queue is full. Retry after an active call finishes.')
    queued.set(key,{p,c,tool:t,abort,source,task:codingTask,
      limit:t==='computer.chrome'?1:isCoding(t)?codingConfig(p,t).concurrency:4,wake:()=>{}})
    signal=AbortSignal.any([waiting,AbortSignal.timeout(360_000)])
    for (;;) {
      signal.throwIfAborted()
      access(p,c,t)
      const all=[...running.values()]
      const active=all.filter(x=>x.p===p)
      const first=[...queued].find(([,x])=>x.p===p && !x.abort.signal.aborted &&
        !(x.task && active.some(r=>r.task===x.task && r.c.run!==x.c.run)) &&
        (x.tool!=='knowledge.librarian' || !active.some(r=>r.tool===x.tool && r.c.member===x.c.member)) &&
        (!x.c.buildLead || active.filter(r=>r.c.buildLead).length<3) &&
        active.filter(r=>r.tool===x.tool).length<x.limit &&
        (x.tool!=='desktop.verify' || !all.some(r=>r.tool==='desktop.verify')))
      if (active.length<4 && first?.[0]===key) break
      const ready=Promise.withResolvers<void>()
      const wake=()=>ready.resolve()
      queued.get(key)!.wake=wake
      signal.addEventListener('abort',wake,{once:true})
      try { await ready.promise } finally { signal.removeEventListener('abort',wake) }
    }
    queued.delete(key)
    p.run("update kit_activity set outcome='running' where id=?",key)
    signal=AbortSignal.any([waiting,AbortSignal.timeout(isCoding(t)?codingConfig(p,t).timeout*1000:d.timeoutMs)])
    running.set(key, {
      p,
      c,
      task: codingTask,
      abort,
      tool: t,
      source,
    })
    const parsed = d.input.safeParse(input)
    if (!parsed.success) {
      const hint = t === 'builders.list' ? ' Start with {}. Use offset 0 or the returned next value and a limit of 1 to 25.'
        : t === 'team.consult'
          ? consultInputHint(c, parsed.error)
          : ''
      throw new KitError('failed','Correct '+t+' input ('+describeInputError(d.input,parsed.error)+').'+hint, undefined, t==='team.consult' ? 'invalid-input' : undefined)
    }
    const a: Row = parsed.data
    checkHostAction(c,t,a)
    if (c.care && ['github.pull_request','github.issue_update','github.watch'].includes(t))
      p.run('insert or replace into watch_work_steps values(?,?)',key,a.action ?? 'inspect')

    if (t === 'council.convene') {
      c.guard()
      const data = await conveneCouncil(p, c, a as { council: string; proposal: string; title?: string })
      result.data = data
      result.summary = 'The ' + data.council + (data.phase === 'assessing' ? ' council is assessing.' : ' council status: ' + data.phase + '.') +
        (data.watch ? ' Watch: ' + data.watch : '')
      result.provenance = ['council/' + data.session]
      return result
    }
    if (t === 'council.records') {
      c.guard()
      const data = readCouncilRecords(p, c, a)
      result.data = data
      result.summary = data.hearing ? 'Hearing docket in ' + data.pack : 'Council records in ' + data.pack
      return result
    }
    if (t === 'council.read_artifact') {
      c.guard()
      const data = readArtifact(p, c.session, a.artifact, a.from, a.lines)
      result.data = data
      result.summary = data.name + ' lines ' + data.from + '–' + data.to + ' of ' + data.total
      result.provenance = ['council/' + data.artifact + '#L' + data.from + '-' + data.to]
      return result
    }
    if (t === 'council.ask' || t === 'council.position' || t === 'council.temperature' || t === 'council.post' || t === 'council.rule') {
      try {
        const data = p.tx(() => {
          c.guard()
          const task = p.one("select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'", c.run)
          return t === 'council.rule' ? ruleAnswer(p, task, a) : t === 'council.post' ? postTake(p, task, a) : t === 'council.ask' ? askMember(p, task, a) : t === 'council.temperature' ? setTemperature(p, task, a) : takePosition(p, task, a)
        })
        result.data = data
        result.summary = 'ruling' in data ? 'Ruling recorded on item ' + data.item + '.' : 'posted' in data ? 'Closing post published.' : 'value' in data ? 'Gauge set to ' + data.value + '.' : 'to' in data ? 'Question put to ' + data.to + '. Their answer will appear in the chat.' : 'Position recorded on ' + data.target + '’s finding ' + data.finding + '.'
      } catch (e) {
        if (e instanceof KitError) throw e
        throw new KitError('failed', e instanceof Error ? e.message : 'The Council could not record this.')
      }
      return result
    }
    if (t === 'council.assess' || t === 'council.report') {
      try {
        result.data = p.tx(() => {
          c.guard()
          const task = p.one("select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'", c.run)
          const filed = t === 'council.assess' ? fileAssessment(p, task.id, a) : fileReport(p, task.id, a)
          p.finish(task, 'completed')
          return filed
        })
      } catch (e) {
        if (e instanceof KitError) throw e
        throw new KitError('failed', e instanceof Error ? e.message : 'The Council could not file this.')
      }
      result.summary = t === 'council.assess' ? 'Assessment filed. The Council sees it once every member has filed.' : 'Report filed for the humans to review.'
      return result
    }
    if (t === 'team.ask_owner') {
      const task=p.one("select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'",c.run)
      if (a.sourceBlocker) {
        result.data = p.tx(() => { c.guard(); return holdForSource(p,task,c,a.sourceBlocker) })
        result.summary = 'Waiting for the approved homebase through Toolkit → Sources. No chat approval is needed.'
        return result
      }
      if (c.issueBuild && c.consultationMembers?.length) {
        try {
          access(p,c,'team.consult')
          const handoff=consultTeammate(p,c,{},key,{builderQuestion:a.question})
          result.data={build:task.id,...handoff}
          result.summary='Queued the blocker for the backlog lead. This build will resume after the consultation.'
          result.provenance=['task/'+handoff.child]
          return result
        } catch (error) {
          if (!(error instanceof KitError) || !['denied','conflict','limited'].includes(error.outcome)) throw error
        }
      }
      result.data=p.tx(()=>{
        c.guard()
        const held=holdBuilderQuestion(p,task,a.question)
        if (held) return held
        if (a.answerLabels && (a.answerLabels.length !== a.answers?.length ||
            new Set(a.answers).size !== a.answers.length || new Set(a.answerLabels).size !== a.answerLabels.length))
          throw new KitError('failed', 'Supply one distinct label for each distinct answer.')
        const matches = recordedQuestionAnswers(p,{ id:task.id,thread:task.thread },a)
        const answered = matches.length === 1 ? matches[0] : undefined
        if (answered) return { card: answered.id, alreadyAnswered: true }
        const blocker = sharedSourceBlocker(p,task,c,a.question)
        if (!blocker && wentUnanswered(p,task.id)) throw new KitError('limited', alreadyUnanswered)
        if (!blocker && !a.answers && startedByAgent(p,task.root)) throw new KitError('limited', evidenceIsNotTheirs)
        if (a.answer) {
          const target = p.ownerQuestionTarget(task)
          p.event(target.thread,task.id,target.author,'text',{text:scrub(a.answer),...(target.routedBuildQuestion && {routedBuildQuestion:true})})
        }
        if (blocker?.asked) return holdForSource(p,task,c,blocker.token)
        const card=p.askOwner(task,a.question,a.answers,a.nextStep,a.context,a.answerLabels)
        if (blocker) tagSourceCard(p,card,blocker.token)
        p.finish(task,'waiting_for_input')
        return {card}
      })
      result.summary=(result.data as Row).alreadyAnswered
        ? 'The owner already answered this question on this assignment. Read the recorded decision and continue the authorized work. A separate action still needs its own approval when required.'
        : 'build' in (result.data as Row)
        ? 'Recorded the blocker for the backlog lead to review.'
        : 'Your question is waiting in the owner’s conversation.'
      return result
    }
    if (t.startsWith('team.therapy_')) {
      const lead = packSecondContacts(p)
      if (c.actor !== 'agent' || !(c.packCapacityAlpha && lead.alpha?.member === c.member || c.packSecond && lead.second?.member === c.member)) deny()
      const who = { actor: 'agent' as const, member: c.member }
      try {
        if (t === 'team.therapy_list') {
          if (a.dismiss?.length && (c.readOnlyTask || readOnlyEffects(c))) deny()
          const board = therapyBoard(p, a as {dismiss?:string[]})
          result.data = board
          result.summary = `${board.flags.length} flag${board.flags.length === 1 ? '' : 's'}, ${board.sessions.length} open session${board.sessions.length === 1 ? '' : 's'}, ${board.watches.length} fix${board.watches.length === 1 ? '' : 'es'} under watch.`
        } else if (t === 'team.therapy_open') {
          const opened = openSession(p, who, a as {member:string;tasks?:string[];flag?:string;note:string})
          result.data = opened
          result.summary = `Opened therapy with ${opened.name} on ${opened.incident.runs.length} run${opened.incident.runs.length === 1 ? '' : 's'}. Continue with team.therapy_turn session=${opened.session}.`
          result.provenance = ['member/' + opened.member]
        } else if (t === 'team.therapy_turn') {
          const s = a as {session:string;message:string}
          const member = String(p.one('select member from therapy_sessions where id=?', s.session).member)
          const turn = await therapyTurn(p, who, s, therapyAsk(p, member))
          result.data = turn
          result.summary = turn.proposal
            ? turn.proposal.rehearsal.length
              ? `Proposal ${turn.proposal.passed ? 'passed' : 'failed'} rehearsal (${turn.proposal.rehearsal.filter((r: {pass:boolean}) => r.pass).length}/${turn.proposal.rehearsal.length}). Cause: ${turn.cause ?? 'unclear'}.`
              : `Proposal not rehearsed: there is no regression check yet. Ask the teammate for one or save it with team.therapy_case, then continue. Cause: ${turn.cause ?? 'unclear'}.`
            : `Reply received. Cause: ${turn.cause ?? 'unclear'}. No edit proposed yet.`
        } else if (t === 'team.therapy_case') {
          const input = a as {session:string;prompt?:string;expect?:unknown;retire?:string}
          const saved = input.retire ? retireCase(p, who, {session:input.session, case:input.retire}) : saveCase(p, who, {...input, expect:input.expect})
          result.data = saved
          result.summary = input.retire ? `Retired that regression case; ${saved.cases} remain for this teammate.` : `Saved regression case ${saved.cases} for this teammate.`
        } else {
          const s = a as {session:string;summary:string}
          const member = String(p.one('select member from therapy_sessions where id=?', s.session).member)
          const submitted = await submitProposal(p, who, s, therapyAsk(p, member))
          result.data = submitted
          result.summary = submitted.state === 'applied' ? 'Applied under the owner’s auto-apply policy.' : 'Submitted for the owner to apply.'
        }
      } catch (error) {
        if (error instanceof TherapyError) throw new KitError('denied', error.message, 'context')
        throw error
      }
      return result
    }
    if (t === 'team.leave_message') {
      result.data = leaveOriginalMessage(p, c, a, key)
      result.summary = 'Scheduled private composition and delivery.'
      result.provenance = ['task/' + (result.data as Row).task]
      return result
    }
    if(t==='apps.delegate'){
      access(p,c,'apps.author')
      access(p,c,'team.consult')
      p.one("select id from app_builds where id=? and builder=? and thread=? and status in ('draft','failed')",a.draft,c.member,c.session)
      const child=consultTeammate(p,c,{member:a.member,topic:a.topic,focus:'recommendation'},key,{appDraft:a.draft})
      result.data=child;result.summary='Draft delegated to the selected Pack builder.';result.provenance=['task/'+child.child]
      return result
    }
    if (t === 'team.den') {
      const draft = proposeDen(p,c,a)
      result.data = draft
      result.summary = 'Den proposed. The exact roster and a Create Den action will appear with your reply. No wolves or schedules created.'
      return result
    }
    if (t === 'team.hire') {
      const hire = capacityHire(p,c,{skill:a.skill,name:a.name,role:a.role})
      const member = {id:hire.member,name:hire.name}
      if (!c.consultationMembers?.some(m=>m.id===hire.member)) c.consultationMembers = [...(c.consultationMembers ?? []),member]
      if (c.consultationScope?.kind==='eligible' && !c.consultationScope.members.some(m=>m.id===hire.member)) c.consultationScope = {kind:'eligible',members:[...c.consultationScope.members,member]}
      result.data = hire
      result.summary = `${hire.reused ? 'Reused' : 'Recruited'} ${hire.name} for ${hire.skill}. Assign new work using team.consult member=${hire.member}.`
      result.provenance = ['member/'+hire.member]
      return result
    }
    if (t === 'team.consult') {
      inConsultation = true
      const origin = p.rows('select t.input from tasks t join segments s on s.task=t.id where s.id=?', c.run)[0]
      const approval = a.approval === true || !!origin && asksForAssignmentApproval(origin.input)
      const group = await withIssueLookup(p,c,signal,()=>{
        if (!approval) return consultTeammate(p,c,a,key)
        const plan = prepareConsultation(p,c,a)
        const staged = stageAssignmentApproval(p,c,plan,a,key)
        if (staged.state === 'pending') return
        return consultTeammate(p,c,a,key,staged.state === 'allowed' ? {
          approval: { finish: child => recordAssignmentLaunch(p,plan.task,staged.details,key,child) },
        } : undefined)
      })
      if (!group) {
        result.outcome = 'waiting_for_authorization'
        result.summary = 'Waiting for the owner to approve the background assignment.'
        return result
      }
      result.data = group
      const children = [group, ...(group.additional ?? [])]
      const tiers = [a, ...(a.additional ?? [])].map((spec: Parameters<typeof handoffTier>[0]) =>
        c.swarmRole === 'coordinator' ? 'standard' as const : handoffTier(spec, a.mode))
      children.forEach((child, i) => { if (child?.child && !child.capacity?.reused) setTaskTier(p, child.child, tiers[i]) })
      const route = group.capacity
      if (route) {
        const reason = {
          available: 'the preferred qualified teammate was available',
          available_backup: 'an eligible backup was available ahead of busier or ineligible choices',
          qualified_pool_busy: 'all eligible candidates were busy; this is the least-loaded eligible queue',
          pack_paused: 'the Pack is paused; the work will wait for resume',
        }[route.reason]
        result.summary = route.reused ? `Reused the existing assignment to ${route.member.name}; no new work was queued.`
          : `Queued with ${route.member.name}: ${reason}.`
        if (route.shortage) {
          result.summary += ` ${route.shortage.roots} distinct ${route.shortage.skill} requests queued while the qualified pool was busy in the last ${route.shortage.windowDays} days.`
          result.summary += capacityHiringEnabled(p,c.member)
            ? ' Owner-enabled automatic recruitment allows one additional specialist with team.hire; no specialist has been created yet.'
            : ' Automatic recruitment is off. Recommend one additional specialist to the owner; no specialist has been created.'
        }
      } else result.summary = group.mode==='assign' ? 'Background work queued. Continue this assignment. Reports will arrive in this conversation.' : children.length === 1 ? 'Queued a question for the teammate.' : 'Queued questions for ' + children.length + ' specialists.'
      result.provenance = children.map(child => 'task/' + child.child)
      return result
    }
    const projectResources = new Set<string>()
    const inv: InvokeState = {
      p,
      c,
      key,
      projectResources,
      a,
      get signal() { return signal },
      set signal(value) { signal = value },
      result,
      settings,
      get integrationRevision() { return integrationRevision },
      set integrationRevision(value) { integrationRevision = value },
      get sentryOutcomes() { return sentryOutcomes },
      set sentryOutcomes(value) { sentryOutcomes = value },
      get sentryWrite() { return sentryWrite },
      set sentryWrite(value) { sentryWrite = value },
      saveCommandLog,
      get windowInput() { return windowInput },
      set windowInput(value) { windowInput = value },
      get desktopReadback() { return desktopReadback },
      set desktopReadback(value) { desktopReadback = value },
      get windowObservation() { return windowObservation },
      set windowObservation(value) { windowObservation = value },
      get visualImage() { return visualImage },
      set visualImage(value) { visualImage = value },
      get chromeAction() { return chromeAction },
      set chromeAction(value) { chromeAction = value },
      get chromeObservation() { return chromeObservation },
      set chromeObservation(value) { chromeObservation = value },
      get nativeDelivery() { return nativeDelivery },
      set nativeDelivery(value) { nativeDelivery = value },
      librarianPreparation,
      token,
      get browserReceipt() { return browserReceipt },
      set browserReceipt(value) { browserReceipt = value },
      get inspectedDestination() { return inspectedDestination },
      set inspectedDestination(value) { inspectedDestination = value },
    }
    if (t === 'council.read_source') { await councilReadSourceTool(inv, t) } else if(t==='apps.improve') {
      result.data=await improveMiniapp(p,c,a,signal)
      result.summary=a.action==='inspect'?'Read the reviewed miniapp.':'Published the verified miniapp update.'
    } else if (t === 'workshop.onboard') { await workshopOnboardTool(inv, t) } else if (t === 'workshop.permissions') {
      if (c.permissionsRole==='observer' && a.action==='inspect') {
        const resource=packTools(p).find(([id])=>id===a.resource)?.[0]
        if (!resource || Object.keys(a).some(key=>key!=='action' && key!=='resource'))
          throw new KitError('denied','Inspect a single tool in this assignment.','context')
        // Check the actual invocation policy locally. No brief, participants or case leave this Pack.
        try {
          checkAccessPolicy(p,c,resource)
          result.data={resource,enabled:true}
        } catch (error) {
          if (!(error instanceof KitError) || error.outcome!=='denied') throw error
          result.data={resource,enabled:false,reason:toolGrantDenial(p,resource,toolAudience(c,resource)) ?? error.reason ?? 'context'}
        }
        result.summary='Checked the tool grant for this assignment. No permission changed.'
      } else {
        result.data=await permissionCaseTool(p,c,a,(target,input)=>toolkitCommand(target,'toolkitAccess',input),broker,signal,verifyPermissionInvocation)
        result.summary='Read or updated the tracked Workshop permission case. Check the returned repair and delivery evidence.'
      }
    } else if (isPluginRead(t)) {
      pluginGrant=c.pluginRead?.(t)
      if (!pluginGrant) throw new KitError('denied','Ask Latch to check the selected read permission.','grant')
      const data=await readPlugins(p,t)
      signal.throwIfAborted()
      access(p,c,t)
      if (c.pluginRead?.(t)!==pluginGrant) throw new KitError('stale','The owner replaced this permission. Retry the read.')
      result.data=data
      result.summary='Read '+data.plugins.length+' live entries from '+t+'.'
    } else if (t === 'workshop.model_evaluation') {
      const task=p.one('select task from segments where id=? and thread=?',c.run,c.session).task
      result.data=recordModelEvaluation(p,task,a,undefined,c.run)
      result.summary='Recorded matching model acceptance and cost observations for Command Center.'
    } else if (t === 'workshop.model_metrics') {
      result.data = workshopModelMetrics(p,a)
      result.summary = 'Read aggregate model performance cohorts from authorized Packs.'
    } else if (t === 'workshop.activity') {
      if (a.after!==undefined && !a.pack) throw new KitError('failed','Choose a Pack to resume its sequence.')
      result.data=operationalActivity(p,a.pack,a.after)
      result.summary='Read subscribed Pack activity.'
    } else if (t === 'builders.retry') { await buildersRetryTool(inv, t) } else if (t === 'builders.list') { await buildersListTool(inv, t) } else if (t === 'sessions.inspect') {
      result.data = inspectReview(p,c,a.review,a.page,a.skill,a.path,a.previousProposal)
      result.summary = 'Read the submitted execution.'
    } else if (t === 'skills.nominate') {
      result.data = nominateSkill(p,c,a)
      result.summary = 'Nominated the verified procedure for Workshop review.'
    } else if (t === 'skills.propose') {
      result.data = propose(p,c,a)
      result.summary = 'Recorded the review decision.'
    } else if (t === 'runbook.report') {
      result.data = reportRunbookStep(p,c.runbookTask!,a.step,a.status,a.detail)
      result.summary = 'Recorded the result for step '+a.step+'.'
    } else if (t === 'skills.list') {
      if (a.usage && (!c.dexter || !c.privateAccess)) deny()
      result.data = {skills:skillCatalog(p,c.member,c.audience,!c.privateAccess),...(a.usage ? {usage:usageEvidence(p)} : {})}
      result.summary = 'Read the effective skill catalog.'
    } else if (t === 'skills.discover_public') {
      const found=await discoverPublicPackSkills(p,c.member,a.topic,signal)
      c.guard()
      result.data = found
      if (c.dexter) result.provenance = found.candidates.map(candidate=>candidate.source)
      result.summary = 'Compared published skill catalogues with Pack skills.'
    } else if (t === 'bird.search') {
      if (scrub(a.query)!==a.query) throw new KitError('failed','Use public search terms without credential material.')
      const found=await searchBirdSkills(a.query,signal)
      access(p,c,t)
      result.data=found
      result.provenance=found.items.map(item=>item.url)
      result.summary='Searched recent public X posts through Birdclaw.'
    } else if (t === 'skills.scout_draft') {
      result.data=draftScoutSkill(p,c,a)
      result.summary='Recorded the scouting draft result.'
    } else if (t === 'skills.read') {
      result.data = readSkill(p,c,a.id,a.path)
      result.summary = 'Loaded '+a.id+'.'
    } else if (t === 'skills.recordOutcome') {
      result.data = recordOutcome(p,c,a.invocation,a.outcome,scrub(a.detail))
      result.summary = 'Recorded the reported skill outcome.'
    } else if(t.startsWith('apps.')){ await appsTool(inv, t) } else if(isCoding(t) && t!=='browser.verify'){ await codingTool(inv, t) } else if (t === 'sentry.mcp') { await sentryMcpTool(inv, t) } else if (isExternal(t)) {
      const config=p.rows('select target,revision from kit_integrations where tool=?',t)[0]
      if(!config) throw new KitError('setup_required','Connect this integration in Edit Pack.')
      integrationRevision=config.revision
      const data=await runIntegration(t,config.target,a,signal,resolutions => { sentryOutcomes = resolutions })
      result.data=data
      result.summary=data.provider+' · '+data.items.length+' results'
      result.provenance=data.items.map((item:{url:string})=>item.url).filter(Boolean)
    } else if (t === 'chat.live_message') {
      const task = p.rows(`select t.id from segments s join tasks t on t.id=s.task
        where s.id=? and s.thread=? and t.thread=? and t.owner=? and t.root=?`,c.run,c.session,c.session,c.member,c.root)[0]?.id
      result.data = agentLiveMessage(p, c.session, c.member, a, c.audience,task)
      result.summary = 'Live message operation completed.'
    } else if (t === 'pages.publish') { await pagesPublishTool(inv, t) } else if (t === 'pack.schema' || t === 'pack.query') { await packSchemaTool(inv, t) } else if (t === 'pages.list') {
      const pages = listPages(p, a.mine ? c.member : undefined, a.limit ?? 20)
      result.data = { pages }
      result.summary = pages.length + ' published pages'
    } else if (t === 'chat.suggest_actions') { await chatSuggestActionsTool(inv, t) } else if (t === 'routine.chat') {
      const data=manageChatRoutines(p,c,a)
      result.data=data
      const r=data.routines[0]
      result.summary=a.action==='list' ? data.routines.length+' chat routines' : a.action==='stop' ? 'Routine stopped' :
        r.status==='scheduled' ? 'Scheduled every '+r.everyMinutes+' minutes'+(r.occurrences?' for '+r.occurrences+' occurrences':'')+'. Next due '+new Date(r.nextAt).toISOString()+'. Wolfpack must be running.' : 'This routine has already '+r.status+'.'
    } else if (t === 'work.watch') {
      const data = workWatch(p,c,a)
      result.data = data
      result.summary = a.action === 'report' ? a.status === 'done' ? 'Finish condition recorded. The watch has ended.' : 'Watch check recorded.'
        : a.action === 'start' ? 'Work watch scheduled.' : a.action === 'stop' ? 'Watch stopped.' : data.watches.length+' work watches'
    } else if (t === 'work.swarm_read' || t === 'work.swarm_post' || t === 'work.swarm_wait') {
      result.data = swarmBoard(p,c,t as 'work.swarm_read' | 'work.swarm_post' | 'work.swarm_wait',a)
      result.summary = t==='work.swarm_read' ? 'Read authorized swarm findings.' : t==='work.swarm_post' ? 'Stored a swarm finding.' : 'Checked swarm wait eligibility.'
    } else if (t === 'work.artifact_read' || t === 'work.artifact_publish') {
      result.data = jobCoordination(p,c,a,t==='work.artifact_publish')
      result.summary = t==='work.artifact_publish' ? 'Artifact saved for this root job.' : 'Read coordination artifacts for this root job.'
    } else if (t === 'work.proof') {
      result.data = recordWorkProof(p,c,a)
      result.summary = a.action === 'list' ? 'Recent proof records.' :
        a.status === 'confirmed' ? 'Recorded the receiving-side verification.' : 'Recorded an unconfirmed result.'
    } else if (t === 'work.brief') {
      const data = workBrief(p,c,a)
      result.data = data
      result.summary = data.changed ? 'Updated the change brief.' : 'No material changes since the last brief.'
    } else if (t === 'github.watch') { await githubWatchTool(inv, t) } else if (t === 'computer.terminal') { await computerTerminalTool(inv, t) } else if (t === 'computer.window') { await computerWindowTool(inv, t) } else if (t === 'computer.chrome') { await computerChromeTool(inv, t) } else if (t === 'desktop.app') { await desktopAppTool(inv, t) } else if (t === 'desktop.verify') { await desktopVerifyTool(inv, t) } else if (t === 'computer.tools') {
      const data = await listCommands(a.query ?? '',a.offset ?? 0,signal)
      result.data = data
      result.next = data.next
      result.summary = data.total+' installed commands matched'
    } else if (t === 'computer.output') { await computerOutputTool(inv, t) } else if (t === 'computer.run' || t === 'workspace.edit') { await computerRunTool(inv, t) } else if (t === 'github.create_issue') {
      const data = await createIssue(p,c,a,signal,projectResources,()=>access(p,c,t,a))
      result.data = data
      result.provenance = [data.url]
      result.summary = data.number ? 'GitHub issue #' + data.number + ' · ' + data.status : 'GitHub tracker available'
    } else if (t === 'github.issue_update') { await githubIssueUpdateTool(inv, t) } else if (t === 'github.repository') {
      const data = await inspectRepository(p,c,a,signal,projectResources,repositoryProvider)
      result.data = data
      result.next = data.next
      result.provenance = [data.url]
      result.summary = 'Read '+data.action+' from '+data.repository
    } else if (t === 'npm.trust') {
      const data = await npmTrust(p,c,a,signal,projectResources)
      result.data=data
      result.summary='Read npm trusted publishers for '+data.package
      result.provenance=['https://www.npmjs.com/package/'+data.package]
    } else if(t==='github.review_build') {
      result.data=reportBuildReview(p,c,a)
      result.summary=a.verdict==='ready'?'Review recorded for this commit.':a.verdict==='changes'?'Changes required on this commit.':'Verification dependency recorded.'
    } else if(t==='workspace.push') {
      access(p,c,'source.read')
      const data = await pushBranch(p,c,a,signal,() => { access(p,c,t); access(p,c,'source.read'); signal.throwIfAborted() },projectResources)
      result.data = data
      result.provenance = [data.pullRequest ?? data.url]
      result.summary = (data.unchanged ? data.remoteBranch+' already points at '+data.sha.slice(0,12)+'.' : (data.created ? 'Created ' : data.forced ? 'Force-updated ' : 'Updated ')+data.repo+':'+data.remoteBranch+' at '+data.sha.slice(0,12)+'.')+(data.pullRequest ? ' PR: '+data.pullRequest : '')
    } else if(t==='github.pull_request') { await githubPullRequestTool(inv, t) } else if (t === 'telegram.guest_access') {
      const guest = manageTelegramGuest(p,c,a as Parameters<typeof manageTelegramGuest>[2])
      result.data = guest
      result.summary = a.action==='enable' ? 'Enabled Telegram guest access for '+guest.agent+'.' :
        guest.handleKnown===false ? 'This Telegram handle has no unique match in '+guest.agent+'’s admitted messages.' :
        guest.allowed ? 'Verified Telegram access to '+guest.agent+' at the '+guest.level+' level.' : 'This account has no guest access to '+guest.agent+'.'
    } else if (!isCoreTool(t)) { await extensionCallTool(inv, t) } else if (t === 'project.context' || t === 'github.issues') { await projectContextTool(inv, t) } else if (t === 'assignment.brief') { await assignmentBriefTool(inv, t) } else if (t === 'toolkit.check') {
      const {verifiedSourceBlock,...checked} = await checkAction(p,c,a,signal)
      result.data=checked
      if (verifiedSourceBlock) result.provenance=[verifiedSourceBlock]
      result.summary=(result.data as Row).reason.slice(0,600)
    } else if (t === 'toolkit.list') { await toolkitListTool(inv, t) } else if (t === 'slack.channel') { await slackChannelTool(inv, t) } else if (t === 'connections.send') {
      if (c.explicitNativeX) {
        if (!c.chiefStaff || a.action!=='send' || a.text!==undefined)
          throw new KitError('denied','Use the assigned Native X route. No alternate provider was contacted.')
        if (!broker) throw new KitError('setup_required','Send the request from Chief’s chat in the Wolfpack Mac app.')
        const guard = () => {signal.throwIfAborted(); access(p,c,t)}
        const desktop = broker
        const assigned = await chiefNativeX(p,c,async binding=>{
          const reply = await desktop('desktopApp',{action:'attestChiefNativeX',binding},signal)
          if (reply?.outcome!=='ok') throw new KitError('denied','The original Chief Mac composer is not live or its access was reset. No Native X assignment was created.')
        },guard)
        result.data = assigned
        result.summary = 'Tracked Native X assignment for '+assigned.agent+' in the owning Pack; no message sent by Chief.'
        return result
      }
      const task = p.one('select task from segments where id=? and thread=?',c.run,c.session).task
      const ownerTelegram = telegramTaskScope(p,c.root)
      const requests = connectedDeliveryRequests(p,task,c.session,!!c.chiefStaff,!!ownerTelegram && currentTelegramOwner(p,ownerTelegram),!!c.scheduled)
      const request = a.recipient ? requests.find(value=>value.recipient.toLowerCase()===a.recipient.toLowerCase()) : requests.length===1 ? requests[0] : undefined
      if (!request) throw new KitError('denied',requests.length ? 'Select an exact authorized recipient: '+requests.map(value=>value.recipient).join(', ') : 'Ask directly to send a message to the named contact through a connected channel or Pack agent.')
      const contextual = 'contextualLink' in request
      if (!request.literal && !request.canCompose)
        throw new KitError('denied',contextual ? 'No unique, available Page link was verified in this chat for the original self-DM request and its clarification.'
          : 'Ask the owner what they want to say before sending.')
      const packs = (contextual ? [p] : c.chiefStaff ? chiefConnectedPacks(p,c) : request.via && request.channel ? ownerConnectedPacks(p) : [p])
        .filter(pack=>!pack.rows("select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send'").length)
      const scopes: ConnectionScope[] = packs.flatMap(pack => {
        if (!request.via) return [{pack:pack.id}]
        const match = request.via.toLowerCase()
        if (pack.one('select name from pack').name.toLowerCase()===match) return [{pack:pack.id}]
        return pack.rows(`select a.id member,h.id thread from app_threads h join active_agents a on a.id=h.owner
          where h.peer is null and lower(a.name)=? and not exists(select 1 from groups where id=h.id) order by h.id`,match)
          .map(({member,thread})=>({pack:pack.id,member,thread}))
      })
      if (!scopes.length) throw new KitError('denied','The named agent or Pack is outside this request’s connection scope.')
      scopes.sort((a,b)=>a.pack.localeCompare(b.pack) || (a.thread ?? '').localeCompare(b.thread ?? ''))
      const selector = {origin:request.origin,scopes,channel:request.channel,recipient:request.recipient}
      access(p,c,t)
      if (!broker) throw new KitError('failed','The connected messaging broker is unavailable.')
      p.db.exec('create table if not exists connected_delivery_targets(id text primary key,target text not null)')
      const saved = p.rows('select target from connected_delivery_targets where id=?',request.binding)[0]
      const pinned = request.target ?? (saved && connectionTarget.parse(JSON.parse(saved.target)))
      const resolved = pinned && a.action!=='context' ? {target:pinned,context:request.context,reason:undefined}
        : connectionResolution.parse(await broker('connectedMessageResolve',selector,signal))
      if (!resolved.target) throw new KitError('failed',resolved.reason ?? 'The connected conversation is unavailable.')
      access(p,c,t)
      // Re-read the owner occurrence and target grant after the asynchronous lookup.
      if (!connectedDeliveryRequests(p,task,c.session,!!c.chiefStaff,!!ownerTelegram && currentTelegramOwner(p,ownerTelegram),!!c.scheduled).some(value=>value.origin===request.origin))
        throw new KitError('denied','The owner’s contact or schedule authorization is no longer active.')
      // Pin the verified account before crossing the provider boundary. Concurrent
      // attempts must use the same verified account, including on later ticks.
      p.run('insert or ignore into connected_delivery_targets values(?,?)',request.binding,JSON.stringify(resolved.target))
      const target = connectionTarget.parse(JSON.parse(p.one('select target from connected_delivery_targets where id=?',request.binding).target))
      if (JSON.stringify(target)!==JSON.stringify(resolved.target))
        throw new KitError('stale','A different verified conversation was already bound to this owner request.')
      const binding = target.scope
      const pack = packs.find(pack=>pack.id===binding.pack)
      const agent = binding.member ?? (binding.thread && pack?.rows('select owner from app_threads where id=? and peer is null',binding.thread)[0]?.owner)
      if (!pack || !agent || !pack.rows('select 1 from active_agents where id=?',agent).length ||
          pack.rows("select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send' union all select 1 from kit_denials where resource='connections.send' and member=?",agent).length)
        throw new KitError('denied','The connected Pack agent is unavailable to send this message.')
      if (c.chiefStaff) {
        const dispatched = chiefStaff(p,c,{
          action:'dispatch',pack:pack.id,member:agent,
          request:'Handle the owner’s contact request as yourself in the connected conversation.'+(requests.length>1 ? ' Recipient: '+request.recipient : ''),
          criteria:'Use the contact’s context and the owner’s request. Send once and report the provider receipt or the concrete blocker.',
        },{origin:request.origin,recipient:request.recipient,target:resolved.target,literal:request.literal,
          canCompose:request.canCompose,context:resolved.context && scrub(resolved.context),deliveryGroup:request.deliveryGroup})
        if (!('assignment' in dispatched)) throw new KitError('failed','Chief could not queue the connected messaging assignment.')
        const {assignment,task:assignedTask,thread,agent:agentName} = dispatched
        result.data = {state:'assigned',receipt:assignment,pack:pack.id,task:assignedTask,thread,agent:agentName}
        result.summary = 'Assigned to '+agentName+' to compose and send through their connected conversation.'
        return result
      }
      if (a.action==='context') {
        const context = c.privateAccess && pack===p && agent===c.member ? resolved.context : undefined
        if (context) p.run("update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id=?",c.run)
        result.data = {state:'ready',context:context && scrub(context)}
        result.summary = 'The destination conversation is ready.'
        return result
      }
      const text = request.literal ?? a.text
      if (!text || text.length>3500 || scrub(text)!==text)
        throw new KitError('denied','Supply a message of at most 3,500 characters without credential material.')
      const delivered = connectedMessageResult.parse(await broker('connectedMessageSend',{
        ...selector,text,target,deliveryGroup:request.deliveryGroup,authorization:{pack:p.id,task,thread:c.session,run:c.run,epoch:p.one('select epoch from tasks where id=?',task).epoch},
      },signal))
      result.data = delivered
      if (delivered.state!=='sent') result.outcome = 'failed'
      result.summary = delivered.state==='sent' ? delivered.reason ?? 'The connected provider confirmed delivery.'
        : delivered.state==='unconfirmed' ? 'Delivery is unconfirmed. Check the recipient conversation before trying again.'
        : delivered.state==='rejected' ? 'The connected provider rejected the message.'
        : delivered.reason ?? 'The connected conversation is unavailable.'
    } else if (t === 'owner.notify') { await ownerNotifyTool(inv, t) } else if (t === 'slack.alert_watch') {
      if (!broker) throw new KitError('setup_required','The Pack’s Slack connector is unavailable.')
      const receipt = await broker('slackAlertWatch',{pack:p.id,action:a.action},signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      result.data = receipt
      result.summary = receipt.channel+' alert watch is '+(receipt.paused ? 'paused: no reactions or replies on new alerts' : 'running')
    } else if (t === 'slack.dm') { await slackDmTool(inv, t) } else if (t === 'people.lookup' || t === 'people.suggest' || t === 'people.remember' || t === 'people.invite') { await peopleLookupTool(inv, t) } else if (t === 'pack.handoff') {
      result.data = alphaHandoff(p,c,a)
      result.summary = a.action==='dispatch' ? 'Assignment recorded in the destination Pack.' : a.action==='result' ? 'Read the verified handoff result.' : a.action==='results' ? 'Read this Slack thread’s handoff receipts.' : 'Read configured Pack leads.'
    } else if (t === 'chief.staff') { await chiefStaffTool(inv, t) } else if (t === 'agentmail.read' || t === 'agentmail.send') { await agentmailReadTool(inv, t) } else if (t === 'diagnostics.issues') {
      result.data = await storedConnector(p, 'sentry', { deployment: a.deployment, since: a.since }, signal)
    } else if (t.startsWith('index.') || t.startsWith('graph.')) {
      const guard=()=>{access(p,c,t); access(p,c,'source.read'); signal.throwIfAborted()}
      const { repoIndex } = await import('./repo-index.ts')
      result.data=await repoIndex(p,c,t,a,signal,guard,projectResources)
      result.summary=t+' completed'
    } else if (t === 'knowledge.librarian') { await knowledgeLibrarianTool(inv, t) } else if (t === 'knowledge.guide') { await knowledgeGuideTool(inv, t) } else if (t === 'knowledge.search' && originalVaultFormat) { await knowledgeVaultSearchTool(inv, t) } else if (t === 'knowledge.search') { await knowledgeSearchTool(inv, t) } else if (t === 'source.read') { await sourceReadTool(inv, t) } else if (t === 'code.inspect')
      result.data = await inspectCode(p, c, a, signal,projectResources)
    else if (t === 'docs.lookup') result.data = await lookupDocs(p, c, a,projectResources)
    else if (t.startsWith('memory.')) { await memoryTool(inv, t) } else if (t === 'diagnostics.query') result.data = diagnostics(p, c, a)
    else { await fallbackTool(inv, t) }
    access(p, c, t)
    signal.throwIfAborted()
    const resources = new Set([String(t),...projectResources])
    if (t === 'pack.query' && result.outcome === 'failed') resources.add('pack.schema')
    if (originalVaultFormat) resources.add('vault')
    if (a.source) resources.add(a.source)
    if (t === 'knowledge.search' && !originalVaultFormat)
      for (const h of (result.data as Row).hits) resources.add(h.source)
    if (
      p.rows(
        "select 1 from kit_sources where kind='memory' and id in(select value from json_each(?))",
        JSON.stringify([...resources]),
      ).length
    )
      resources.add('memory.search')
    if (t === 'memory.search')
      for (const m of result.data as Row[]) resources.add('memory/' + m.id)
    if (
      c.actor === 'agent' &&
      !originalVaultFormat &&
      resources.has('vault') &&
      (t === 'knowledge.search' || t === 'source.read')
    ) {
      const hits =
        t === 'source.read'
          ? [result.data as Row]
          : ((result.data as Row).hits as Row[])
      p.knowledge.sync()
      const refs = hits
        .filter((h) => h.source === 'vault')
        .map((h) => vaultCitation(p, h.path, h.hash))
      const row = p.rows(
        'select manifest from segments where id=? and thread=?',
        c.run,
        c.session,
      )[0]
      if (row && refs.length) {
        const manifest = JSON.parse(row.manifest)
        manifest.knowledge ??= []
        for (const ref of refs)
          if (
            !manifest.knowledge.some(
              (s: Row) => s.id === ref.id && s.version === ref.version,
            )
          )
            manifest.knowledge.push(ref)
        p.tx(() => {
          rememberSources(p, c.run, refs)
          p.run(
            'update segments set manifest=? where id=?',
            JSON.stringify(manifest),
            c.run,
          )
        })
      }
    }
    recordAccess(p, c, resources)
    if (t === 'github.issues') recordAccess(p, {...c, run:key}, resources)
    if(isCoding(t) || t==='desktop.verify'){
      for(const resource of resources)for(const member of toolAudience(c,resource))
        p.run('insert or ignore into kit_exposure values(?,?,?,coalesce((select epoch from kit_epoch where member=? and resource=?),0))',key,member,resource,member,resource)
      const inspected=inspectedDestination
      if(inspected)p.tx(()=>{
        const scope=[c.member,c.session,c.root]
        const receipts=p.rows("select t.token from kit_browser_targets t join kit_receipts r using(member,session,root,token) where t.member=? and t.session=? and t.root=? and t.destination=? and r.result='unknown'",...scope,inspected)
        for(const {token} of receipts){
          p.run('delete from kit_browser_targets where member=? and session=? and root=? and token=? and destination=?',...scope,token,inspected)
          if(!p.rows('select 1 from kit_browser_targets where member=? and session=? and root=? and token=?',...scope,token).length)
            p.run("update kit_receipts set result='inspected' where member=? and session=? and root=? and token=?",...scope,token)
        }
      })
    }
    if (
      c.actor === 'agent' &&
      c.privateAccess &&
      (t === 'browser.verify' || t === 'desktop.verify' ||
        t === 'diagnostics.query' ||
        (t === 'memory.search' &&
          (result.data as Row[]).some((r) => r.visibility === 'private')) ||
        p.rows(
          'select 1 from kit_sources where owner is not null and id in(select value from json_each(?)) union all select 1 from kit_denials where resource in(select value from json_each(?)) limit 1',
          JSON.stringify([...resources]),
          JSON.stringify([...resources]),
        ).length)
    )
      p.run(
        "update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id=?",
        c.run,
      )
    if (!originalVaultFormat) result.data = toolOutput(t).parse(result.data)
    const data = result.data as Row
    if (!result.provenance.length)
      result.provenance =
        t === 'code.inspect'
          ? [data.source + '#' + data.revision]
          : t === 'docs.lookup'
            ? [a.source + '/' + data.path + '#' + data.hash, data.url]
            : t.startsWith('memory.')
              ? (Array.isArray(data) ? data : [data])
                  .slice(0, 10)
                  .map((m) => 'memory/' + m.id + '@' + m.version)
              : t === 'diagnostics.query'
                ? data.records.map((r: Row) => 'event/' + r.id)
                : [d.provider]
    if (c.care && ((t==='github.pull_request' && a.action==='update') ||
        (t==='github.issue_update' && ['resolve_thread','comment'].includes(a.action)) ||
        (t==='github.watch' && a.action==='report'))) {
      // A successful write retains its receipt even if the follow-up read is unavailable.
      p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'",Date.now(),c.care.watch)
      try {
        const target=githubItemLink(c.care.url)!
        access(p,c,'github.issues')
        const fresh=await projectLookup(p,c,'github.issues',{number:target.number,expectedRepository:target.repo},signal,undefined,projectResources)
        access(p,c,'github.issues')
        recordCareRead(p,c,fresh)
      } catch { /* The scheduled watch retains its own retry and authorization. */ }
    }
    result.summary ||=
      d.category +
      ' · ' +
      (t.startsWith('memory.') && t !== 'memory.search'
        ? 'Memory saved'
        : 'Completed')
  } catch (e) {
    const ended = !(e instanceof KitError) && e instanceof Error && !signal.aborted
      ? e.message === 'Work instructions changed or cancellation was requested' ? 'changed' : e.message === 'Run stopped' ? 'stopped' : undefined : undefined
    if (e instanceof KitError) deniedReason=e.reason
    runtimeFault = !signal.aborted && !(e instanceof KitError) && !ended
    if (t==='team.consult' && !signal.aborted) {
      handoffReason = e instanceof KitError ? e.handoffReason : inConsultation ? 'runtime-fault' : undefined
    }
    result.outcome = signal.aborted
      ? browserReceipt || sentryWrite || chromeAction || windowInput || t === 'computer.terminal' || t === 'desktop.app' && ['press','fill','send'].includes((input as Row)?.action) ? 'unknown' : 'cancelled'
      : e instanceof KitError
        ? e.outcome
        : ended === 'changed' && t !== 'team.consult' ? 'stale' : 'failed'
    result.summary = signal.aborted
      ? result.outcome==='unknown' ? ((t==='desktop.app' || t==='computer.chrome' || t==='computer.window') ? 'Desktop action interrupted. Inspect the destination before trying again.' : t==='computer.terminal' ? 'Command interrupted. Inspect the destination before trying again.' : sentryWrite ? 'Sentry write interrupted. Inspect the destination before trying again.' : 'Preview interrupted. Inspect the destination before retrying the action.') : 'Call cancelled or timed out.'
      : e instanceof KitError
        ? e.message
        : ended === 'changed' ? 'The owner sent new instructions, so this turn is over and nothing ran. Stop calling tools and end the turn; the next turn starts with the new message.'
        : ended === 'stopped' ? 'This run was stopped, paused or cancelled, so nothing ran. Stop calling tools and end the turn.'
        : (t.startsWith('skills.') || t==='sessions.inspect' || t==='apps.improve' || t==='workshop.onboard') && e instanceof Error ? scrub(e.message) : 'Provider unavailable. Inspect the source, runtime, or provider settings and retry.'
    if (t === 'github.issue_update' && result.outcome === 'stale' && c.actor === 'agent' && ['comment','review','line_comment'].includes((input as Row)?.action)) {
      const target = githubItemLink((input as Row).target)
      if (target?.kind === 'PR')
        p.run("update segments set manifest=json_set(manifest,'$.pendingReview',?) where id=? and thread=?",target.url,c.run,c.session)
    }
    if (result.outcome==='stale' && recordSourceFailure(p,c,key,t,e))
      result.summary += ' To wait for this approved homebase, use team.ask_owner with sourceBlocker set to this invocation ID.'
    result.data = null
    result.artifacts = []
    result.provenance = []
    p.run('delete from kit_evidence where invocation=?', key)
  } finally {
    const prConnection = t === 'github.pull_request' && (result.outcome === 'ok' ||
      (input != null && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0))
    if ((t==='github.create_issue'||t==='github.issue_update'||t==='github.issues'||prConnection||t==='github.repository'||t==='npm.trust'||(t==='github.watch' && (input as Row)?.action==='start')) && ['ok','failed','setup_required'].includes(result.outcome) && settings.revision===p.one('select revision from kit_settings').revision)
      p.run("insert into kit_integrations(tool,target,revision,checked,health,detail) values(?,'',?,?,?,?) on conflict(tool) do update set checked=excluded.checked,health=excluded.health,detail=excluded.detail",t,randomUUID(),Date.now(),result.outcome,result.summary)
    if (integrationRevision && ['ok','failed','setup_required'].includes(result.outcome))
      p.run('update kit_integrations set checked=?, health=?, detail=? where tool=? and revision=?', Date.now(),result.outcome,result.summary,t,integrationRevision)
    if (sentryWrite) p.run("update kit_receipts set result=? where kind='sentry.mcp' and member=? and session=? and root=? and token=?",
      result.outcome,c.member,c.session,c.root,key)
    if(browserReceipt)p.run("update kit_receipts set result=? where kind='browser.verify' and member=? and session=? and root=? and token=?",result.outcome,c.member,c.session,c.root,browserReceipt)
    if(isCoding(t)){
      if(settings.revision===p.one('select revision from kit_settings').revision && ['failed','setup_required'].includes(result.outcome))rememberHealth(p,t,result.outcome==='setup_required'?'setup required':'failed',result.summary)
      if(c.actor==='agent'){
        const segment=p.rows('select task from segments where id=? and thread=?',c.run,c.session)[0]
        if(segment){
          if(result.outcome==='waiting_for_authorization'){
            const edit=result.data as Row
            p.tx(()=>{
              p.run("insert into operations values(?,?, 'coding.edit',?, 'pending')",key,segment.task,JSON.stringify({path:edit.path,base:edit.base,target:edit.target,fingerprint:edit.fingerprint}))
              p.event(c.session,segment.task,c.member,'approval',{id:key})
            })
          }else p.event(c.session,segment.task,c.member,'coding_tool',{id:key,tool:t,summary:result.summary,outcome:result.outcome})
        }
      }
    }
    running.delete(key)
    queued.delete(key)
    for(const entry of queued.values())if(entry.p===p || t==='desktop.verify')entry.wake()
    p.tx(() => {
      const finished = Date.now()
      if (chromeObservation && result.outcome === 'ok')
        p.run("insert into kit_chrome_receipts values(?,'observation',?,?)",key,chromeObservation.ref,chromeObservation.target)
      if (windowObservation && result.outcome === 'ok')
        p.run("insert into kit_window_receipts values(?,'observation',?,?)",key,windowObservation.ref,windowObservation.target)
      if (desktopReadback && (result.outcome === 'ok' || result.outcome === 'unknown' ||
          (t==='computer.window' && (input as Row)?.action==='wait_for' && result.outcome==='failed'))) {
        const {id,ref,target,table} = desktopReadback
        p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
          select ?,actor,member,profile,session,run,root,tool,provider,config,?,?,'ok','[]' from kit_activity where id=?`,id,finished,finished,key)
        p.run(`insert into ${table} values(?,'observation',?,?)`,id,ref,target)
      }
      const provenance = t==='desktop.app' && c.nativeXHandoff?.chief && (input as Row)?.action==='send'
        ? [...result.provenance,'chief-native-x/send'] : result.provenance
      p.run('insert or replace into kit_provenance values(?,?)', key, JSON.stringify(provenance))
      p.run('update kit_activity set finished=?,outcome=?,evidence=? where id=?',
        finished, result.outcome, JSON.stringify(result.artifacts), key)
      if (c.actor==='agent' && result.outcome==='ok' && result.data!=null &&
        goalReceiptTool(t,input as Row)) {
        const task = p.rows('select s.task from segments s join durable_goal_tasks g on g.task=s.task where s.id=? and s.thread=?',c.run,c.session)[0]?.task
        if (task) captureGoalReceipt(p,task,c.session,c.run,key,c.member,finished+settings.retention*86400000,t,input as Row,result.data)
      }
      if (result.outcome === 'ok' && c.actor === 'agent' && !c.externalConversation && sentryOutcomes.length &&
          p.rows(`select 1 from kit_integrations where tool=? and revision=?
            and not exists(select 1 from segments s join routine_runs x on x.task=s.task
              join routines r on r.id=x.routine where s.id=? and (r.member!=? or r.revision!=x.revision))`,
            t, integrationRevision ?? '', c.run, c.member).length)
        recordSentryOutcomes(p,sentryOutcomes,c.member,key)
      if (nativeDelivery && (!nativeDelivery.recovered || result.outcome==='ok')) {
        const verified = result.outcome==='ok' && (result.data as Row)?.submitted===true
        const uncertain = result.outcome==='unknown' || result.outcome==='conflict' || result.outcome==='ok' && !verified
        recordConversationDelivery(p,nativeDelivery.task,nativeDelivery.operation,
          verified ? 'verified' : uncertain ? 'unverified' : 'blocked',
          verified ? 'Verified the X DM in the conversation.' : uncertain ? 'X DM delivery is unconfirmed.' : 'The X DM was blocked.')
      }
      if (['failed','denied','conflict','limited','stale','setup_required','unknown','cancelled','review_expired'].includes(result.outcome)) {
        const kind=result.outcome==='denied'?deniedReason ?? 'permission':result.outcome==='setup_required'?'dependency':
          result.outcome==='unknown'?'unconfirmed': ['limited','cancelled','review_expired'].includes(result.outcome) ||
          /timed? out|rate limit|retry after|temporar(?:y|ily)|finishing a previous turn/i.test(result.summary)
            ? 'transient':runtimeFault?'runtime':'input'
        p.run('insert or replace into toolkit_failures values(?,?,?)',key,kind,scrub(result.summary).slice(0,360))
        if (input!=null) p.run('insert or replace into toolkit_failure_inputs values(?,?)',key,scrub(JSON.stringify(input)).slice(0,600))
      }
      if (pluginGrant && !pluginGrant.startsWith('task/') && (result.outcome==='ok' || result.outcome==='failed'))
        recordPluginRead(p,c.member,t,pluginGrant,key,result.outcome==='ok')
      recordAgentOperation(p,c,t,input,key,result.outcome,handoffReason)
    })
  }
  return {...envelope.parse(result), ...((result.outcome==='ok' || (t==='computer.chrome' && !!desktopReadback && result.outcome==='unknown')) && visualImage ? {visualImage} : {})}
}
function reconfigure(p: Pack, member?: string, resource?: string) {
  p.run('update kit_settings set revision=revision+1')
  if (resource)
    p.run(
      'insert into kit_epoch select id,?,1 from agents where (? is null or id=?) on conflict(member,resource) do update set epoch=epoch+1',
      resource,
      member ?? null,
      member ?? null,
    )
  for (const x of [...running.values(), ...queued.values()])
    if (
      x.p === p &&
      (!member || x.c.audience.includes(member)) &&
      (!resource ||
        resource === x.tool ||
        resource === x.source ||
        (isCoding(x.tool) && (resource==='source.read'||!Object.hasOwn(catalog,resource))) ||
        (resource==='github.issues' && x.tool==='github.watch') ||
        (resource==='workspace.edit' && x.tool==='computer.terminal' && !!storedWorkspace(p).homebase) ||
        ((x.tool==='computer.run' || x.tool==='workspace.edit') && (resource==='workspace.edit' || resource==='computer.run')) ||
        ((x.tool==='computer.run' || x.tool==='workspace.edit' || x.tool==='desktop.verify' || x.tool==='github.pull_request') && !!x.source && (resource==='source.read' || resource==='desktop.verify' || !Object.hasOwn(catalog,resource))) ||
        (!Object.hasOwn(catalog, resource) && ['knowledge.search','project.context','github.issues','github.pull_request','github.watch','github.repository','github.issue_update','github.create_issue','npm.trust'].includes(x.tool)) ||
        (resource === 'memory.search' &&
          (x.tool === 'knowledge.search' || x.tool === 'source.read') &&
          (!x.source ||
            p.rows(
              "select 1 from kit_sources where id=? and kind='memory'",
              x.source,
            ).length)))
    )
      x.abort.abort(resource==='workspace.edit' && x.tool==='computer.terminal'
        ? new KitError('denied','Workspace write permission was revoked.','grant','tool-grant-required')
        : undefined)
  if (!resource || resource==='source.read' || resource==='coding.serena' || !Object.hasOwn(catalog,resource))void retireSerena(p.id,member)
  if (!resource || resource === 'browser.verify') closeBrowsers(p.id, member)
}
const nextModelCheck = new WeakMap<Pack, number>()
const checkingModels = new WeakSet<Pack>()
const localSearchState = new WeakMap<
  Pack,
  'checking' | 'available' | 'no model' | 'offline'
>()
export async function updateAutomaticSearch(p: Pack, now = Date.now()) {
  if (
    checkingModels.has(p) ||
    (nextModelCheck.get(p) ?? 0) > now ||
    p.one('select search_mode from kit_preferences').search_mode !== 'auto'
  )
    return
  checkingModels.add(p)
  nextModelCheck.set(p, now + 300000)
  localSearchState.set(p, 'checking')
  try {
    const changed = await p.semantic.selectInstalled()
    localSearchState.set(p, changed === null ? 'no model' : 'available')
    if (changed) {
      p.run('update kit_settings set revision=revision+1')
      for (const source of p.rows('select id from kit_sources'))
        queue(p, source.id)
    }
  } catch {
    localSearchState.set(p, 'offline')
  } finally {
    checkingModels.delete(p)
  }
}

export function summary(p: Pack, member?: string, prospective = false) {
  const settings = p.one('select * from kit_settings'),
    members = p.rows(
      'select id,name,binding from roster_agents order by portrait_index',
    )
  const c = member ? ownerPrincipal(p, member) : undefined
  const sources = c ? allowedSources(p, c) : p.rows('select * from kit_sources')
  const denied = member
    ? p
        .rows('select resource from kit_denials where member=?', member)
        .map((x) => x.resource)
    : []
  const model = p.semantic.status().model
  const digest = p.semantic.status().digest ?? ''
  const fileKinds = p.rows(
    'select path from kit_files where source in (select value from json_each(?))',
    JSON.stringify(
      sources
        .filter(
          (x) => x.kind === 'disk' && ['ready', 'degraded'].includes(x.state),
        )
        .map((x) => x.id),
    ),
  )
  const coverage = p.one(
    'select count(*) total,count(case when model=? then 1 end) embedded from kit_chunks where source in(select value from json_each(?))',
    digest,
    JSON.stringify(sources.map((x) => x.id)),
  )
  const disabled = p.rows('select tool from kit_disabled').map((r) => r.tool)
  const tools = packTools(p).map(([id, t]) => {
    let state = 'ready'
    const terminalBlocked=id==='computer.terminal' && !!storedWorkspace(p).homebase && (disabled.includes('workspace.edit') || denied.includes('workspace.edit'))
    if (disabled.includes(id)) state = 'disabled'
    else if (terminalBlocked) state = 'access limited'
    else if (isCoding(id) && id!=='browser.verify') state=p.rows('select state from kit_coding where tool=?',id)[0]?.state??'check connection'
    else if (id==='desktop.verify') {
      const root = storedWorkspace(p).homebase
      const src = sources.find(s => s.kind==='disk' && s.location===root)
      const pkg = src && p.rows("select body from kit_files where source=? and path='package.json'",src.id)[0]
      if (!broker || process.platform !== 'darwin' || !src || !existsSync(join(root,'dist/index.html'))) state='setup required'
      else if (pkg) {
        try { if (JSON.parse(pkg.body).name !== 'wolfpack-desktop') state='setup required' } catch { state='setup required' }
      }
    }
    else if (id==='workspace.edit' && (process.platform!=='darwin' || !sources.some(s=>s.kind==='disk' && s.location===storedWorkspace(p).homebase) || disabled.includes('computer.run') || denied.includes('computer.run') || disabled.includes('source.read') || denied.includes('source.read'))) state='setup required'
    else if (id==='computer.run' && process.platform!=='darwin') state=commandSetupError() ? 'setup required' : 'temporary inputs'
    else if (isExternal(id)) {
      const integration=p.rows('select health from kit_integrations where tool=?',id)[0]
      state=!integration ? 'setup required' : integration.health==='ok' ? 'ready' : integration.health==='failed' ? 'failed' : integration.health==='setup_required' ? 'setup required' : 'configured · test connection'
    } else if (id === 'assignment.brief') {
      if (!p.rows('select 1 from first_assignments where (? is null or member=?) limit 1',member??null,member??null).length) state='no assignment'
    } else if (t.category === 'Project' && id!=='builders.list' && id!=='builders.retry') {
      const check=connectionRecord(p.rows('select tool,health,detail from kit_integrations where tool=?',id)[0])
      state = !storedWorkspace(p).homebase ? (id === 'github.issue_update' ? 'use a GitHub URL' : 'setup required') : id==='project.context' || check?.health==='ok' ? 'ready' : check?.health==='failed' ? 'failed' : check?.health==='setup_required' ? 'setup required' : 'check connection'
    } else if (t.category === 'Team' && id !== 'team.den' && id !== 'routine.chat' && id !== 'chat.suggest_actions') {
      if (members.length < (prospective ? 1 : 2)) state = 'needs teammate'
      else if (
        (member || prospective) &&
        !p.rows(
          'select 1 from active_agents a where a.id is not ? and not exists(select 1 from kit_denials d where d.member=a.id and d.resource=?) limit 1',
          member ?? null,
          id,
        ).length
      )
        state = 'access limited'
    } else if (id === 'diagnostics.issues') {
      const connector = p.rows(
        "select 1 from kit_connector c join grants g on c.ref=g.ref and g.enabled=1 join active_agents a on g.member=a.id where c.id='sentry' and g.scope='toolkit.sentry'",
      )
      state = !connector.length
        ? 'setup required'
        : p.rows(
              "select 1 from kit_activity where tool=? and outcome='ok' and config=(select revision from kit_settings)",
              id,
            ).length
          ? 'ready'
          : 'configured · test connection'
    } else if (
      t.category === 'Browser' &&
      (!settings.origin || !browserInstalled())
    )
      state = 'setup required'
    else if (
      t.category === 'Code' &&
      !fileKinds.some((f) => /\.[cm]?[tj]sx?$/.test(f.path))
    )
      state = 'setup required'
    else if (
      t.category === 'Docs' &&
      !fileKinds.some((f) => f.path === 'package.json')
    )
      state = 'setup required'
    else if (id === 'knowledge.search') {
      if (!sources.some((s) => ['ready', 'degraded'].includes(s.state)))
        state = sources.some((s) => s.state === 'failed')
          ? 'failed'
          : 'indexing'
      else if (
        p.semantic.status().state === 'unavailable' ||
        (p.one('select search_mode from kit_preferences').search_mode ===
          'auto' &&
          ['no model', 'offline'].includes(localSearchState.get(p) ?? '')) ||
        !model ||
        coverage.embedded === 0 ||
        coverage.total !== coverage.embedded ||
        sources.some((s) => s.state === 'degraded')
      )
        state = 'degraded'
    }
    if (
      state === 'setup required' &&
      (t.category === 'Code' || t.category === 'Docs')
    ) {
      const disk = sources.filter((s) => s.kind === 'disk')
      if (disk.some((s) => ['indexing', 'queued', 'running'].includes(s.state)))
        state = 'indexing'
      else if (
        disk.length &&
        disk.every((s) => s.state === 'failed' || s.state === 'stale')
      )
        state = disk[0].state
    }
    return {
      id,
      ...Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'input')),
      state,
      ...(c && { requiresAgentTask: !sessionAllows(c,toolId(id)) }),
      enabled: !disabled.includes(id) && (!isExternal(id) || !!p.rows('select 1 from kit_integrations where tool=?',id).length),
      allowed: !denied.includes(id) && !terminalBlocked,
    }
  })
  const { homebase } = storedWorkspace(p)
  const mounted =
    homebase &&
    p.rows(
      "select * from kit_sources where kind='disk' and location=?",
      homebase,
    )[0]
  const defaults: Record<string, Row> = {}
  for (const src of sources.filter(
    (x) => c && ['ready', 'degraded'].includes(x.state),
  )) {
    const files = p
      .rows(
        "select path from kit_files where source=? order by case when path glob '*.ts' or path glob '*.tsx' or path glob '*.js' then 0 else 1 end,length(path),path limit 32",
        src.id,
      )
      .map((f) => f.path)
    const manifest = p.rows(
      "select body from kit_files where source=? and path='package.json'",
      src.id,
    )[0]
    let packages: string[] = [],
      preview = ''
    try {
      const json = JSON.parse(manifest?.body ?? '{}')
      packages = Object.keys({ ...json.dependencies, ...json.devDependencies })
        .filter((n) => /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(n))
        .slice(0, 100)
      const port = String(json.scripts?.dev ?? '').match(
        /(?:^|\s)(?:--port(?:=|\s+)|-p\s+)(\d{1,5})(?=\s|$)/,
      )?.[1]
      if (port && Number(port) > 0 && Number(port) < 65536)
        preview = 'http://127.0.0.1:' + port
    } catch {}
    defaults[src.id] = { path: files[0], files, packages, preview }
  }
  return {
    settings,
    localSearchState: localSearchState.get(p) ?? 'checking',
    searchMode: p.one('select search_mode from kit_preferences').search_mode,
    homebase: homebase
      ? { label: basename(homebase), path: homebase, mounted: !!mounted,
          needsApproval: !!mounted && mounted.issue?.startsWith('The mount was replaced.') === true,
          recovery: legacySourceCards(p),
          issue: p.rows('select issue from kit_homebase_index where path=?',homebase)[0]?.issue,
          upstream: mounted ? freshnessFact(knownFreshness(mounted)) || null : null }
      : null,
    defaults,
    members,
    tools,
    artifacts: p.rows(
      'select id,label,version from artifacts order by rowid desc limit 100',
    ),
    sources: sources.map(({ location, ...s }) => ({
      ...s,
      graphIssue:p.rows('select issue from kit_graph_failures where source=?',s.id)[0]?.issue,
      fileCount:p.one('select count(*) n from kit_files where source=?',s.id).n,
      allowed: !denied.includes(s.id),
    })),
    denied,
    jobs: p.rows('select * from kit_jobs order by created desc limit 40'),
    embedding: p.semantic.status(),
    connector: connectorTarget(p, 'sentry') ?? null,
    railwayConnector: connectorTarget(p, 'railway') ?? null,
    credentials: p.rows('select ref,scope,member,enabled from grants'),
    usage: p.rows(
      `select root,count(*) calls from kit_activity k where at>? and ${toolCallActivity} group by root order by max(at) desc limit 20`,
      Date.now() - 86400000,
    ),
    matrix: {
      pi: 'Typed host tools',
      'codex-account': 'Constrained structured-output bridge',
      'codex-local': 'App-server dynamic tools · local Ollama',
      claude: 'Claude Code model · Wolfpack-managed tools',
      gemini: 'Discovery only',
    },
  }
}
export function rememberHealth(p:Pack,id:CodingId,state:string,detail:string,version?:string,location?:string,used=false){
  p.run('insert into kit_coding(tool,options,state,detail,detected,location,checked,used) values(?,?,?,?,?,?,?,?) on conflict(tool) do update set state=excluded.state,detail=excluded.detail,detected=coalesce(excluded.detected,kit_coding.detected),location=coalesce(excluded.location,kit_coding.location),checked=excluded.checked,used=coalesce(excluded.used,kit_coding.used)',id,JSON.stringify(codingConfig(p,id)),state,detail,version??null,location??null,Date.now(),used?Date.now():null)
}
export async function toolkitCommand(p: Pack, action: string, a: Row):Promise<any> {
  if(action==='toolkitCodingSettings')return codingSettings(p)
  if(action==='toolkitCodingSave'||action==='toolkitCodingCheck'){
    const id=String(a.tool)
    if(!isCoding(id))throw Error('Unknown coding tool.')
    if(action==='toolkitCodingSave'){
      const opts=codingOptions.parse(a.options),enabled=z.boolean().parse(a.enabled)
      if(opts.credential){if(id!=='coding.context7')deny();p.one("select 1 from grants where ref=? and enabled=1 and scope='toolkit.context7'",opts.credential)}
      if(id==='coding.context7' && opts.executable)throw Error('Context7 uses the desktop HTTPS connection.')
      p.tx(()=>{
        p.run("insert into kit_coding(tool,options,state) values(?,?,'check connection') on conflict(tool) do update set options=excluded.options,state=excluded.state,detail=null,detected=null,location=null",id,JSON.stringify(opts))
        if(enabled)p.run('delete from kit_disabled where tool=?',id)
        else p.run('insert or ignore into kit_disabled values(?)',id)
        reconfigure(p,undefined,id)
      })
    }else{
      const revision=p.one('select revision from kit_settings').revision
      rememberHealth(p,id,'starting','Checking connection…')
      try{
        const checked=await codingHealth(p,id,AbortSignal.timeout(codingConfig(p,id).timeout*1000),broker)
        if(revision===p.one('select revision from kit_settings').revision)rememberHealth(p,id,'ready','Connection verified.',checked.version,checked.file)
      }catch(e){if(revision===p.one('select revision from kit_settings').revision)rememberHealth(p,id,'setup required',e instanceof KitError?e.message:'Health check failed or timed out. Check setup and retry.')}
    }
    return codingSettings(p)
  }
  if(action==='toolkitCodingDecide'){
    const c=ownerPrincipal(p,z.uuid().parse(a.member))
    return decideEdit(p,c,z.uuid().parse(a.id),z.string().length(64).parse(a.fingerprint),z.boolean().parse(a.allow),id=>{access(p,c,id);access(p,c,'source.read')})
  }
  if(action==='toolkitCodingResult'){
    const row=p.one('select * from kit_activity where id=? and member=?',z.uuid().parse(a.id),z.uuid().parse(a.member))
    if(!isCoding(row.tool))deny()
    const c=ownerPrincipal(p,row.member)
    access(p,c,row.tool)
    const artifacts=JSON.parse(row.evidence) as string[]
    const data=artifacts.length?await toolkitCommand(p,'toolkitEvidence',{id:artifacts[0],member:row.member}):null
    const review=p.rows('select state,fingerprint from kit_coding_edits where id=?',row.id)[0]
    return {tool:row.tool,outcome:row.outcome,review,artifacts,data:data?JSON.parse(data.content):null}
  }
  if (action === 'toolkitIntegrations') return integrationSettings(p)
  if (action === 'toolkitConnectGoogle') {
    const {email,ids}=await signedInGoogle()
    p.tx(()=>{for(const tool of ids){
      if(p.rows('select 1 from kit_integrations where tool=? and target=?',tool,email).length)continue
      configureIntegration(p,tool,email,false);reconfigure(p,undefined,tool)
    }})
    return integrationSettings(p)
  }
  if (action === 'toolkitConfigureIntegration') {
    const tool=toolId(a.tool)
    p.tx(()=>{
      configureIntegration(p,tool,a.target,a.remove===true)
      reconfigure(p,undefined,tool)
    })
    return integrationSettings(p)
  }
  if (action === 'toolkitGraph') {
    const setup = !p.rows('select 1 from active_agents limit 1').length
    const principal = setup && !a.member ? undefined : ownerPrincipal(p, z.uuid().parse(a.member))
    if (principal) access(p, principal, 'knowledge.search')
    else if (p.rows("select 1 from kit_disabled where tool='knowledge.search'").length) deny()
    const sources = principal ? allowedSources(p, principal) : p.rows('select * from kit_sources where owner is null')
    const memoryAllowed = !p.rows("select 1 from kit_disabled where tool='memory.search' union all select 1 from kit_denials where member=? and (resource='memory.search' or resource in(select id from kit_sources where kind='memory'))", principal?.member ?? '').length
    return knowledgeGraph(p, sources, memoryAllowed, z.string().trim().max(120).parse(a.query ?? ''), setup, principal?.member)
  }
  if (action === 'toolkitState') return summary(p, a.member, !a.member && a.prospective === true)
  if (action === 'toolkitTest')
    return invoke(
      p,
      ownerPrincipal(p, z.uuid().parse(a.member)),
      toolId(a.tool),
      a.input,
      undefined,
      a.requestKey ? z.uuid().parse(a.requestKey) : undefined,
    )
  if (action === 'toolkitActivity')
    return p.rows(
      "select a.*,coalesce((select refs from kit_provenance pr where pr.invocation=a.id),'[]') provenance from kit_activity a where (? is null or member=?) and (? is null or tool=?) and (? is null or outcome=?) and (? is null or run=?) and at>=? order by at desc limit 50 offset ?",
      a.member ?? null,
      a.member ?? null,
      a.tool ?? null,
      a.tool ?? null,
      a.outcome ?? null,
      a.outcome ?? null,
      a.run ?? null,
      a.run ?? null,
      a.since ?? 0,
      Math.max(0, Number(a.offset) || 0),
    )
  if (action === 'toolkitResolve') {
    const c = ownerPrincipal(p, z.uuid().parse(a.member)),
      docs = a.kind === 'docs'
    const r = await invoke(
      p,
      c,
      docs ? 'docs.lookup' : 'source.read',
      docs
        ? { source: a.source, package: a.package }
        : { source: a.source, path: a.path, hash: a.hash },
    )
    if (r.outcome !== 'ok' || (r.data as Row).hash !== a.hash)
      throw Error(
        'This evidence changed or is unavailable in the selected scope.',
      )
    const s = getSource(p, c, a.source)
    if (s.kind === 'vault') return join(p.knowledgeDir(), (r.data as Row).path)
    if (s.kind !== 'disk') throw Error('This source is stored in Pack history.')
    const root = await mountedRoot(p, s)
    return (await stat(root)).isFile() ? root : join(root, (r.data as Row).path)
  }
  if (action === 'toolkitEvidence') {
    const e = p.one(
      "select e.kind,e.bytes,e.member,e.id evidence_id,a.tool,a.run,a.id from kit_evidence e join kit_activity a on a.id=e.invocation where e.id=? and e.expires>?",
      a.id,
      Date.now(),
    )
    const c=ownerPrincipal(p,z.uuid().parse(a.member))
    if(a.member!==e.member)deny()
    access(p,c,toolId(e.tool))
    if(p.rows('select 1 from expired_context where context in (?,?)',e.id,e.evidence_id).length)deny()
    if (e.tool === 'sentry.mcp') return {
      kind:e.kind,tool:e.tool,content:Buffer.from(e.bytes).toString(sentryMedia.some(kind => kind === e.kind) ? 'base64' : 'utf8'),
    }
    const source=e.kind==='application/json'?JSON.parse(Buffer.from(e.bytes).toString()).source:
      p.rows("select json_extract(cast(bytes as text),'$.source') as source from kit_evidence where invocation=? and kind='application/json'",e.id)[0]?.source
    if(e.tool!=='browser.verify'||source){
      access(p,c,'source.read')
      const s=getSource(p,c,source,true)
      if(s.location!==storedWorkspace(p).homebase || p.rows('select 1 from expired_context where context=?',e.run).length)deny()
    }
    return {
      kind: e.kind,
      tool: e.tool,
      content: Buffer.from(e.bytes).toString(
        e.kind === 'image/png' ? 'base64' : 'utf8',
      ),
    }
  }
  if (action === 'toolkitCancel') {
    const live = running.get(a.id) ?? queued.get(a.id)
    if (live?.p === p) live.abort.abort()
    else cancelJob(p, a.id)
    return
  }
  if (action === 'toolkitHomebase') {
    const expected = z.string().min(1).parse(a.expected)
    const selected = storedWorkspace(p).homebase
    if (selected !== expected)
      throw Error(
        'The Pack homebase changed. Review the current folder in Toolkit.',
      )
    const reapprove = z.boolean().optional().parse(a.reapprove)
    if (a.recovery !== undefined) {
      const selection = z.strictObject({ identity: z.string().min(1).max(4096), cards: z.array(z.string().regex(/^[0-9a-f-]{36}:\d+$/i)).min(1).max(100) }).parse(a.recovery)
      return recoverLegacySourceCards(p, selection, task => agentPrincipal(p,p.one('select * from tasks where id=?',task),'').audience)
    }
    const id = await mount(p, selected, () => storedWorkspace(p).homebase === expected, { reapprove })
    p.run('insert or replace into kit_homebase_index(id,path,source,automatic) values(1,?,?,1)', expected, id)
    p.run('update kit_settings set revision=revision+1')
    return id
  }
  if (action === 'toolkitAutoSearch') {
    p.run("update kit_preferences set search_mode='auto'")
    nextModelCheck.delete(p)
    await updateAutomaticSearch(p)
    return true
  }
  if (action === 'toolkitPreviewSourceRename') {
    const {previewSourceRename} = await import('./sources.ts')
    return previewSourceRename(p, z.uuid().parse(a.id), z.string().min(1).parse(a.path))
  }
  if (action === 'toolkitConfirmSourceRename') {
    const {confirmSourceRename} = await import('./sources.ts')
    const receipt = await confirmSourceRename(p, z.uuid().parse(a.token))
    reconfigure(p, undefined, receipt.source)
    return receipt
  }
  if (action === 'toolkitMount') {
    const id = await mount(p, a.path)
    p.run('update kit_settings set revision=revision+1')
    return id
  }
  if (action === 'toolkitInclude') {
    const kind = z.enum(['history', 'artifact', 'memory']).parse(a.kind)
    const location = kind === 'memory' ? 'shared' : z.uuid().parse(a.id)
    const prior = p.rows(
      'select id from kit_sources where kind=? and location=?',
      kind,
      location,
    )[0]
    if (prior) return prior.id
    const item =
      kind === 'history'
        ? p.one(
            'select h.owner,a.name from active_threads h join agents a on a.id=h.owner where h.id=? and h.peer is null and h.id not in(select id from groups)',
            a.id,
          )
        : kind === 'artifact'
          ? p.one('select label name from artifacts where id=?', a.id)
          : { name: 'Shared decisions and experience', owner: null }
    const id = randomUUID()
    p.run(
      'insert into kit_sources(id,kind,label,location,owner) values(?,?,?,?,?)',
      id,
      kind,
      item.name +
        (kind === 'history'
          ? ' · personal history'
          : kind === 'artifact'
            ? ' · artifact label'
            : ''),
      location,
      item.owner ?? null,
    )
    queue(p, id)
    p.run('update kit_settings set revision=revision+1')
    return id
  }
  if (action === 'toolkitReindex') return queue(p, a.id)
  if (action === 'toolkitRemove') {
    if (a.id === 'vault')
      throw Error('Knowledge Vault is managed from Knowledge.')
    p.tx(() => {
      p.run('update kit_homebase_index set excluded=1,issue=null where source=?', a.id)
      removeSource(p, a.id)
    })
    return
  }
  if (action === 'toolkitConnector') {
    const provider = z.enum(['sentry', 'railway']).parse(a.provider ?? 'sentry')
    if (a.ref) {
      const ref = z.uuid().parse(a.ref)
      const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/)
      const id = z.string().regex(railwayId)
      p.one('select 1 from grants where ref=? and scope=? and enabled=1 and member in(select id from active_agents)', ref, 'toolkit.' + provider)
      p.run('insert or replace into kit_connector values(?,?,?,?)', provider,
        provider === 'sentry' ? slug.parse(a.org) : id.parse(a.projectId),
        provider === 'sentry' ? slug.parse(a.project) : id.parse(a.environmentId), ref)
    } else p.run('delete from kit_connector where id=?', provider)
    if (provider === 'sentry') reconfigure(p, undefined, 'diagnostics.issues')
    return
  }
  if (action === 'toolkitAccess') {
    const resource = String(a.resource),
      yes = z.boolean().parse(a.enabled)
    if (a.member) {
      active(p, a.member)
      if (!isCoreTool(resource) && !extensionTool(resource))
        p.one('select id from kit_sources where id=?', resource)
      if (yes)
        p.run(
          'delete from kit_denials where resource=? and member=?',
          resource,
          a.member,
        )
      else
        p.run(
          'insert or ignore into kit_denials values(?,?)',
          a.member,
          resource,
        )
    } else {
      toolId(resource)
      if (yes) p.run('delete from kit_disabled where tool=?', resource)
      else p.run('insert or ignore into kit_disabled values(?)', resource)
    }
    if (!yes && resource==='routine.chat')
      for(const r of p.rows('select id from chat_routines where stopped=0 and (? is null or member=?)',a.member??null,a.member??null)) stopChatRoutine(p,r.id)
    if (!yes) reconfigure(p, a.member, resource)
    else p.run('update kit_settings set revision=revision+1')
    return
  }
  if (action === 'toolkitSettings') {
    const v = z
      .strictObject({
        origin: z.string().max(200),
        interactions: z.boolean(),
        budget: z.number().int().min(1).max(256),
        retention: z.number().int().min(1).max(30),
      })
      .parse(a.settings)
    const old = p.one('select * from kit_settings')
    p.run(
      'update kit_settings set origin=?,interactions=?,budget=?,retention=?',
      previewOrigin(v.origin),
      Number(v.interactions),
      v.budget,
      v.retention,
    )
    if (
      old.origin !== previewOrigin(v.origin) ||
      old.interactions !== Number(v.interactions)
    )
      reconfigure(p, undefined, 'browser.verify')
    else p.run('update kit_settings set revision=revision+1')
    return
  }
  throw Error('Unavailable toolkit command.')
}
// Homebase selection enrolls a Pack once. An explicitly removed source stays
// removed across maintenance ticks and restarts, including when it is offline.
export async function syncHomebase(p: Pack) {
  const path = storedWorkspace(p).homebase || ''
  const saved = p.rows('select * from kit_homebase_index where id=1')[0]
  if (saved?.path === path && (saved.excluded || saved.source || !path)) return
  if (saved?.path !== path) p.tx(() => {
    if (saved?.automatic && saved.source) removeSource(p, saved.source)
    p.run('insert or replace into kit_homebase_index(id,path) values(1,?)', path)
  })
  if (!path) return
  const current = () => p.db.isOpen && storedWorkspace(p).homebase === path &&
    !p.one('select excluded from kit_homebase_index where id=1').excluded
  try {
    const existing = p.rows("select id from kit_sources where kind='disk' and location=?",path)[0]
    const id = existing?.id ?? await mount(p, path, current)
    if (current()) p.run('update kit_homebase_index set source=?,automatic=max(automatic,?),issue=null where id=1 and path=?',id,Number(!existing),path)
  } catch {
    if (current()) p.run("update kit_homebase_index set issue='Homebase unavailable for indexing. Check its location and access in Edit Pack.' where id=1 and path=?",path)
  }
}

function removeSource(p: Pack, id: string) {
  const job = p.rows("select id from kit_jobs where source=? and state in ('queued','running')",id)[0]
  if (job) cancelJob(p,job.id)
  p.run('delete from kit_sources where id=?',id)
  reconfigure(p,undefined,id)
}

const lastPoll = new WeakMap<Pack, number>()
export function maintain(p: Pack) {
  const now = Date.now()
  if (now - (lastPoll.get(p) ?? 0) > 30000) {
    lastPoll.set(p, now)
    refreshMounts(p)
    settleUnansweredQuestions(p, now)
    void syncHomebase(p).catch(() => {})
    void updateAutomaticSearch(p, now).catch(() => {})
    p.run('delete from kit_evidence where expires<=?', now)
    p.run('delete from durable_goal_receipts where expires<=?', now)
    p.run('delete from kit_coding_cache where expires<=?',now)
    p.tx(() => {
      p.run("update operations set state='stale' where kind='coding.edit' and state='pending' and id in(select id from kit_coding_edits where expires<=?)",now)
      p.run("update kit_activity set outcome='stale' where outcome='waiting_for_authorization' and id in(select id from kit_coding_edits where expires<=? and state='pending')",now)
      p.run("delete from kit_coding_edits where expires<=? and state not in ('applying','unknown')",now)
    })
    for (const s of p.rows(
      "select id from kit_sources where state!='stale' and (indexed is null or indexed<?) and (select coalesce(max(created),0) from kit_jobs j where j.source=kit_sources.id)<?",
      now - 60000,
      now - 60000,
    ))
      queue(p, s.id)
  }
  return tick(p).then(async () => {
    await recoverSourceWaits(p, task => agentPrincipal(p,p.one('select * from tasks where id=?',task),'').audience)
  })
}
