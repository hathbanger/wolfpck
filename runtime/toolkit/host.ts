import { recordedQuestionAnswers } from '../deck-question-reconciliation.ts'
import { swarmBoard } from '../swarm-board.ts'
import { retryReviewRun } from '../apps/watch-review-retry.ts'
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
import { extensionEnabledFor, extensionPrincipal, extensionSummary, extensionTool, ownerExtensionFacts } from '../extensions/registry.ts'
import type { ConnectorScope, ToolContext } from '../extensions/api.ts'
import { alphaHandoff, ownerConnectedPacks, chiefConnectedPacks, chiefLibrarians, chiefDeck, chiefDeckQuestion, chiefPrincipal, checkChiefStaff, chiefStaff, chiefStaffOwnerAmendment, chiefNativeX, chiefNativeXDestination, chiefAssignmentOrigin } from '../command-center.ts'
import { conveneCouncil } from '../council-convene.ts'
import { agentLiveMessage } from '../live-messages.ts'
import { isPackResident } from '../pack-resident.ts'
import { discoverPublicPackSkills } from '../public-pack-skills.ts'
import { routineHandoffOrigin } from '../chat-routines.ts'
import { sourceAccessProof, workWatch } from '../work-watches.ts'
import { recordWorkProof, workProofSource } from '../work-proof.ts'
import { recordConversationDelivery } from '../conversation-work.ts'
import { workBrief } from '../work-brief.ts'
import { claimsSetupChange } from '../reply-actions.ts'
import { improveMiniapp } from '../workshop/miniapps.ts'
import { reviewForTask, inspectReview, propose } from '../workshop/reviews.ts'
import { nominateSkill } from '../workshop/skill-nominations.ts'
import { recordAgentOperation, recordInvocationScope, operationalActivity } from '../workshop/operational-feed.ts'
import { usageEvidence } from '../workshop/activity.ts'
import { draftScoutSkill } from '../workshop/skill-scout.ts'
import { searchBirdSkills } from './integrations.ts'
import { sentryMcp, sentryMedia } from './sentry-mcp.ts'
import { recordSentryOutcomes, type SentryResolution } from '../pack-outcomes.ts'
import { workshopOf, workshopIdentity, workshopPack } from '../workshop/workspace.ts'
import { permissionsRole, permissionCaseTool, permissionNotificationAuthorized } from '../workshop/permissions-cases.ts'
import { nativeModelReview } from '../workshop/model-finding.ts'
import { registeredModelEvaluator, recordModelEvaluation } from '../workshop/model-evaluations.ts'
import { modelAdvisor, workshopModelMetrics } from '../workshop/model-advisor.ts'
import { reportRunbookStep } from '../library-runs.ts'
import { readSkill, recordOutcome, skillCatalog } from '../workshop/skills.ts'
import { verifyDesktop, desktopPublication } from './desktop-proof.ts'
import { toolCallActivity } from './schema.ts'
import { jobToolAllowance, jobToolkitCalls } from '../job-budget-renewals.ts'
import { checkIssueCreateInput, createIssue } from './create-issue.ts'
import { rememberReviewTarget } from '../pr-review-handoff.ts'
import { githubItemLink } from './evidence-url.ts'
import {digest as hashCodingInput,homeSource} from './coding/local.ts'
import {codingSettings,isCoding,config as codingConfig,options as codingOptions,type CodingId} from './coding/settings.ts'
import {executeCoding,health as codingHealth} from './coding/dispatch.ts'
import {retireSerena} from './coding/serena.ts'
import {decideEdit} from './coding/edits.ts'
import { packGuide } from '../knowledge-guide.ts'
import { manageChatRoutines, stopChatRoutine } from '../chat-routines.ts'
import { manageWatches, recordCareRead } from '../github-watches.ts'
import { assignedReviewInput, checkIssueUpdateScope, updateIssue } from './issue-update.ts'
import { connectSlackGithub } from '../slack-github-app.ts'
import { checkProjectDirectoryScope, inspectRepository, projectDirectory, repository, type RepositoryProvider } from './github-repository.ts'
import { pushBranch } from './workspace-push.ts'
import { commandSetupError, gitDirectories, listCommands, runCommand, type CommandWorkspace } from './computer.ts'
import { describeInputError } from './input-errors.ts'
import { proposeDen } from '../dens.ts'
import { capacityHire, capacityHiringEnabled } from '../pack-capacity-hire.ts'
import { packAlphaContacts, packSecondContacts } from '../command-center-home.ts'
import { notificationAlphaChat, notificationAlpha } from '../notification-policy.ts'
import { defaultAsk, openSession, retireCase, saveCase, submitProposal, therapyBoard, therapyTurn, TherapyError, type Ask } from '../agent-therapy.ts'
import { commandLogKind, type CommandLog } from './command-output.ts'
import { runTerminal, type TerminalInput } from './terminal.ts'
import { npmTrust } from './npm-trust.ts'
import { checkPullRequestScope, pullRequest } from './pull-request.ts'
import { signedInGoogle, isExternal, runIntegration, configureIntegration, connectionRecord, integrationSettings } from './integrations.ts'
import { checkProjectScope, projectLookup } from './project.ts'
import { assignmentBrief } from '../first-assignment.ts'
import { contextPage } from '../managed-context.ts'
import { MissingIssueLookup } from '../work-handoffs.ts'
import { authenticatedIssueHandoff, publicIssueHandoffAllowed } from '../public-issue-handoff.ts'
import { chiefConsultation, consultTeammate, prepareConsultation, leaveOriginalMessage } from '../goal-consultation.ts'
import { recordAssignmentLaunch, stageAssignmentApproval } from '../assignment-approval.ts'
import { createPersonInvite, lookupDossiers, lookupPeople, lookupPeopleBindings, recordPersonSuggestion, rememberPerson, reviewedOwnerProfile } from '../people.ts'
import { asksForAssignmentApproval, namedTeammates, ownerCommandText, requestsPersonSuggestion } from '../consultation.ts'
import { rememberSources } from '../source-context.ts'
import { safeProviderErrors } from '../provider-errors.ts'
import {chromeObservation as chromeObservationSchema,nativeWindowImage,nativeWindowObservation,scheduledWorkWatchDescription,scheduledWorkWatchInput,toolAudience,toolSpec,toolOutput,isCoreTool,packTools} from './contracts.ts'
import { requestsWindowPilot } from '../browser-intent.ts'
import { recordAccess, toolGrantDenial } from './access.ts'
import { basename, isAbsolute, join, normalize, relative } from 'node:path'
import { storedWorkspace } from '../pack-config.ts'
import { stat, realpath, readFile as fsReadFile } from 'node:fs/promises'
import { applyPatchToUnifiedDiff, isApplyPatch, PatchFormatError } from './apply-patch.ts'
import { existsSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { JobBudgetError, type Pack } from '../store.ts'
import { askMember, councilDiscussing, councilTurn, fileAssessment, fileReport, isCouncil, postTake, readArtifact, setTemperature, takePosition } from '../council.ts'
import { hearingOpen, ruleAnswer } from '../council-hearing.ts'
import { activeIssueBuild, buildOutput, holdBuilderQuestion, listBuilders } from '../issue-builder-view.ts'
import { retryIssueBuild } from '../issue-batches.ts'
import { noteIssueCheckpoint,recordBuildReviewCheck,reportBuildReview } from '../issue-autonomy.ts'
import {
  catalog,
  outputs,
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
  checkTree,
  checkIndexedFile,
  checkSourceRead,
  checkSourcePath,
  deniedSourcePaths,
  sourceUnavailable,
  mountedRoot,
  readFile,
  resolveIndexedPath,
  search,
  queue,
  tick,
  cancelJob,
  mount,
  freshnessFact,
  knownFreshness,
} from './sources.ts'
import { checkCodeSource, checkDocsSource, inspectCode, lookupDocs } from './workspace.ts'
import { holdForSource, legacySourceCards, recordSourceFailure, recoverLegacySourceCards, recoverSourceWaits } from './source-recovery.ts'
import { knowledgeGraph } from './graph.ts'
import { agentPageAccess, listPages, packPageAccess, pageLinks, publicBase, publishPage } from '../pages.ts'
import { describeAccess, effectiveAccess } from '../page-access.ts'
import { requestedWolfpage } from '../wolfpage.ts'
import { ownerReportDelivery } from '../owner-report-page.ts'
import { packQuery, packQueryRepair, packSchema, QueryError } from '../pack-query.ts'
import { readCouncilRecords } from '../council-records.ts'
import { readCheckoutRevision } from '../team-evidence.ts'
import { handoffTier, setTaskTier } from '../model-usage.ts'
import { memory } from './memory.ts'
import {
  verify,
  previewOrigin,
  closeBrowsers,
  browserInstalled,
} from './browser.ts'
import { railwayId } from '../railway-broker.ts'
import { sendMailInput } from '../agentmail.ts'

type DiagnosticsBroker = (op: string, args: Row,signal?:AbortSignal) => Promise<any>
let broker: DiagnosticsBroker | undefined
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
const running = new Map<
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
    if (c.permissionsRole==='resident') {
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
    permissionsRole: permissionsRole(p,task),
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
function extensionToolContext(p: Pack, c: Principal, t: ToolId, signal: AbortSignal): ToolContext {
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
  if (!prior || !prior.member || !isCoreTool(resource)) return {state:'grant_only',reason:'The exact blocked operation could not be matched to an agent invocation.'}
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

function ownerRequest(p: Pack, c: Principal, denied = 'Send the request from the Wolfpack desktop chat.') {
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
  if (id === 'work.watch' && c.workWatch)
    return {input:scheduledWorkWatchInput,description:scheduledWorkWatchDescription}
  const input = id === 'github.issue_update' && c.prReview ? assignedReviewInput(c.prReview) : d.input
  const scopeActions = c.readOnlyScope === 'task' && (readOnlyActions[id as ToolId] ?? extensionTool(id)?.spec.readOnlyActions)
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

function checkCommandSource(p: Pack,c: Principal,t: ToolId,a: Row) {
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

function checkVisibleDesktopPreview(p: Pack,c: Principal,input: Row) {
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

async function desktopProofDirectory(p: Pack,c: Principal,input: Row,resources: Set<string>) {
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

function scrubWindowView(view: z.infer<typeof nativeWindowObservation>) {
  return {...view,application:scrub(view.application),window:scrub(view.window),
    buttons:view.buttons.map(scrub),text:view.text.map(scrub),
    ...(view.focus?.status==='focused' && {focus:{...view.focus,label:scrub(view.focus.label),role:scrub(view.focus.role)}}),
    ...(view.controls && {controls:view.controls.map(control=>({...control,label:scrub(control.label)}))})}
}

function usableChromeImage(image: unknown): image is string {
  return typeof image === 'string' && image.length <= 1_500_000 && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(image)
}

// An observation can ground a proof. It cannot settle an uncertain action by itself.
function requireDesktopProof(p:Pack,c:Principal,table:'kit_chrome_receipts'|'kit_window_receipts') {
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
        if (a.answer) {
          const target = p.ownerQuestionTarget(task)
          p.event(target.thread,task.id,target.author,'text',{text:scrub(a.answer),...(target.routedBuildQuestion && {routedBuildQuestion:true})})
        }
        const card=p.askOwner(task,a.question,a.answers,a.nextStep,a.context,a.answerLabels)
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
    if (t === 'council.read_source') {
      access(p,c,'source.read')
      const source = homeSource(p,c)
      running.get(key)!.source = source.id
      projectResources.add('source.read')
      projectResources.add(source.id)
      const root = await mountedRoot(p,source)
      const checkScope = () => {
        access(p,c,t)
        access(p,c,'source.read')
        if (homeSource(p,c).id !== source.id) deny()
        const allowed = new Set(allowedSources(p,c).map(mount => mount.id))
        const location = root+'/'+a.path
        if (p.rows("select id,location from kit_sources where kind='disk'").some(mount =>
          !allowed.has(mount.id) && (location === mount.location || location.startsWith(mount.location+'/')))) deny()
      }
      checkScope()
      const data = await readCheckoutRevision(root,a.path,a.revision,a.base,a.from ?? 1,a.lines ?? 80,signal)
      await mountedRoot(p,source)
      checkScope()
      result.data = data
      result.summary = (data.base ? 'Diff for ' : 'Read ')+data.path+' at '+data.revision.slice(0,12)
      const ref = 'git/'+data.revision+'/'+data.path
      result.provenance = data.base
        ? [ref,'git/'+data.base+'/'+data.path]
        : [data.to ? ref+'#L'+data.from+'-'+data.to : ref]
    } else if(t==='apps.improve') {
      result.data=await improveMiniapp(p,c,a,signal)
      result.summary=a.action==='inspect'?'Read the reviewed miniapp.':'Published the verified miniapp update.'
    } else if (t === 'workshop.onboard') {
      const { inspectExisting, onboardBuild, onboardHomebase } = await import('../workshop/onboarding.ts')
      const { recordWorkshopBuild } = await import('../workshop/alpha.ts')
      if (a.action === 'homebase') {
        if (!a.prd) throw new KitError('failed','Include the approved PRD.')
        const made = onboardHomebase(a.product,a.prd)
        result.data = made
        result.summary = (made.created ? 'Created ' : 'Already created ') + made.homebase + ' with PRD.md.'
      } else if (a.action === 'existing') {
        if (!a.homebase) throw new KitError('failed','Include the project folder’s absolute path.')
        try { result.data = inspectExisting(a.homebase) }
        catch (e) { throw new KitError('failed',(e as Error).message) }
        result.summary = 'Read the existing project at ' + a.homebase + '.'
      } else {
        if (!a.homebase || !a.crew) throw new KitError('failed','Include the homebase and the approved crew.')
        const binding = JSON.parse(p.one('select t.binding from workshop_alpha a join threads t on t.id=a.thread').binding)
        const built = await onboardBuild({product:a.product,homebase:a.homebase,crew:a.crew,binding,brief:a.prd})
        recordWorkshopBuild(p, built.pack, built.group)
        result.data = built
        result.summary = 'Created the '+a.product+' Pack with '+a.crew.length+' agents and started their Build group chat.'
      }
    } else if (t === 'workshop.permissions') {
      result.data=await permissionCaseTool(p,c,a,(target,input)=>toolkitCommand(target,'toolkitAccess',input),broker,signal,verifyPermissionInvocation)
      result.summary='Read or updated the tracked Workshop permission case. Check the returned repair and delivery evidence.'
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
    } else if (t === 'builders.retry') {
      const issue = githubItemLink(a.issue)
      if (issue?.kind !== 'Issue') throw new KitError('failed','Use a full GitHub issue URL.')
      const accepted = retryIssueBuild(p,a.batch,issue.url,{
        lead:c.member, thread:c.session, previousBuild:a.build, guidance:scrub(a.guidance), resumeDraft:a.resumeDraft,
      })
      if (!accepted) throw new KitError('stale','This is no longer the held build. Read the current Builders row.')
      result.data={issue:issue.url,batch:a.batch,previousBuild:a.build,...(a.resumeDraft && {resumedBuild:a.build})}
      result.summary=a.resumeDraft ? 'Queued the original build with its saved PR draft and recovery guidance.'
        : 'Queued a fresh GitHub preflight for the held build and saved the recovery guidance.'
    } else if (t === 'builders.list') {
      let source = p
      if (a.pack && a.pack !== p.id && a.pack.toLowerCase() !== p.one('select name from pack').name.toLowerCase()) {
        access(p,c,'workshop.activity')
        const matches = p.rows('select pack from dexter_sources').map(({pack})=>workshopPack(p,pack))
          .filter(connected=>connected && (connected.id===a.pack || connected.one('select name from pack').name.toLowerCase()===a.pack.toLowerCase()))
        if (matches.length!==1)
          throw new KitError('denied','Choose one connected Pack subscribed to Workshop. Use its Pack ID if names are duplicated.')
        source = matches[0]!
        if (source.rows("select 1 from kit_disabled where tool='builders.list'").length)
          throw new KitError('denied','Builders access is disabled in the source Pack.')
      }
      const issue = a.issue && githubItemLink(a.issue)
      if (a.issue && issue?.kind !== 'Issue') throw new KitError('failed','Use a full GitHub issue URL.')
      const view = listBuilders(source,{state:a.state,offset:a.offset,limit:a.limit,issue:issue?.url})
      result.data=view
      result.next=view.next
      result.summary='Read '+view.rows.length+' of '+view.total+' Builders rows in '+view.pack.name+'.'
    } else if (t === 'sessions.inspect') {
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
    } else if(t.startsWith('apps.')){
      const {agentApps}=await import('../apps/runtime.ts')
      try{result.data=await agentApps(p,c,t,a,signal)}catch(e){if(e instanceof KitError)throw e;throw new KitError('failed',scrub(String((e as Error).message)).slice(0,1500))}
      result.summary='Pack apps · '+(a.action||a.tool||'Catalog')
      if (t === 'apps.invoke' && a.app === 'babysitting' && a.tool === 'babysit') {
        const {value} = result.data as Row
        const item = githubItemLink(value.url)
        if (item) {
          const status = value.managed && value.status === 'watching' ? 'babysitting' : value.status
          result.summary = value.watcher+' · '+status+' · '+item.kind+' #'+item.number
          result.provenance = [value.url]
        }
      }
    } else if(isCoding(t) && t!=='browser.verify'){
      const guard=()=>{access(p,c,t);access(p,c,'source.read');signal.throwIfAborted()}
      guard()
      if((a.rewrite!==undefined||a.action==='preview') && (!c.privateAccess||c.goalRecipient))deny()
      const data=await executeCoding(p,c,t,a,key,signal,guard,broker)
      const info:Row=data.data
      const task=c.actor==='agent'?p.one('select task from segments where id=?',c.run).task:null
      result.data={...info,tool:t,pack:p.id,member:c.member,task,run:c.run,worktree:storedWorkspace(p).homebase,durationMs:Date.now()-p.one('select at from kit_activity where id=?',key).at}
      result.summary=data.summary
      result.provenance=[data.source+'#'+(info.revision??'documentation'),...(info.sources??[])]
      projectResources.add('source.read');projectResources.add(data.source)
      const root=p.one('select location from kit_sources where id=?',data.source).location
      for(const mount of allowedSources(p,c))if(mount.kind==='disk' && mount.location.startsWith(root+'/'))projectResources.add(mount.id)
      if(info.preview)result.outcome='waiting_for_authorization'
      else if(info.partial||info.coverage?.skipped||(info.coverage && info.coverage.indexState!=='ready')||info.truncated||info.versionState==='unavailable')result.outcome='partial'
      const artifact=randomUUID()
      p.run('insert into kit_evidence values(?,?,?,?,?,?,?)',artifact,key,c.member,c.session,'application/json',Buffer.from(JSON.stringify(result.data)),Date.now()+settings.retention*86400000)
      result.artifacts=[artifact]
      rememberHealth(p,t,result.outcome==='partial'?'degraded':'ready',data.summary,info.version,data.location,true)
    } else if (t === 'sentry.mcp') {
      const config = p.rows('select target,revision from kit_integrations where tool=?',t)[0]
      if (!config) throw new KitError('setup_required','Connect Sentry MCP in Edit Pack.')
      if (a.action === 'evidence') {
        const evidence = p.rows(`select e.kind,e.bytes from kit_evidence e join kit_activity k on k.id=e.invocation
          where e.id=? and e.member=? and e.session=? and e.expires>? and k.tool='sentry.mcp'
            and not (context_expired(e.id) or context_expired(k.id) or context_expired(k.run))`,
        a.id ?? '',c.member,c.session,Date.now())[0]
        if (!evidence || evidence.kind !== 'text/plain') deny()
        const text = Buffer.from(evidence.bytes).toString('utf8')
        const offset = a.offset ?? 0
        result.data = {text:text.slice(offset,offset+16000)}
        result.next = offset+16000<text.length ? offset+16000 : null
        result.summary = 'Sentry MCP evidence'
      } else {
        integrationRevision = config.revision
        const data = await sentryMcp(config.target,a,c,signal,{
          resolution(resolutions) { sentryOutcomes = resolutions },
          authorizeWrite(name,args) {
            access(p,c,t)
            const ordered = JSON.stringify([config.target,name,args],(_,value) => value && typeof value === 'object' && !Array.isArray(value)
              ? Object.fromEntries(Object.entries(value).sort(([first],[second]) => first.localeCompare(second))) : value)
            const fingerprint = hashCodingInput(ordered)
            const scope = [c.member,c.session,c.root]
            p.tx(() => {
              const previous = p.rows(`select token,result from kit_receipts where member=? and session=? and root=?
                and kind='sentry.mcp' and fingerprint=? and result in ('ok','running','unknown')`,...scope,fingerprint)[0]
              if (previous) throw new KitError(previous.result === 'ok' ? 'conflict' : 'unknown',
                'This assignment already attempted that Sentry write. Read the destination before retrying.')
              p.run("insert into kit_receipts values(?,?,?,?,?,'sentry.mcp','running')",...scope,key,fingerprint)
            })
            sentryWrite = true
          },
          save(artifact) {
            access(p,c,t)
            const id = randomUUID()
            p.run('insert into kit_evidence values(?,?,?,?,?,?,?)',id,key,c.member,c.session,artifact.kind,artifact.bytes,
              Date.now()+settings.retention*86400000)
            result.artifacts.push(id)
            return id
          },
        })
        result.data = data
        result.summary = data.summary
      }
    } else if (isExternal(t)) {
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
    } else if (t === 'pages.publish') {
      try {
        const page = p.tx(() => {
          c.guard()
          const task = p.rows("select t.id,t.root,t.thread,t.owner from tasks t join segments s on s.task=t.id where s.id=?", c.run)[0]
          const report = task && !c.externalConversation
            ? ownerReportDelivery(p,{ id:task.id,root:task.root,thread:task.thread,owner:task.owner }) : undefined
          if (task && requestedWolfpage(p,{id:task.id,root:task.root,thread:task.thread,owner:task.owner}))
            throw new KitError('denied','Return the requested Wolfpage as final Markdown. The host saves it privately.')
          const { audience, ...body } = a
          const requested = agentPageAccess(p, audience)
          const access = report && report.format !== 'public' && effectiveAccess(requested, packPageAccess(p)).mode === 'link'
            ? { mode: 'signed-in' as const, allow: [] } : requested
          return publishPage(p, c.member, task?.id ?? null, body, access)
        })
        result.data = page
        const leadershipDelivery = p.rows(`select 1 from segments s join chat_routine_ticks x on x.task=s.task
          join routine_leadership_reports r on r.routine=x.routine and r.enabled=1
          where s.id=? and x.slot>=r.first_slot`,c.run).length
        result.summary = 'Page published: ' + page.url + ' · ' + describeAccess(page.access) + (leadershipDelivery
          ? ' · Wolfpack will deliver this report to the Pack Alpha and Chief automatically. No additional handoff is needed.' : '')
        result.provenance = [page.url]
      } catch (e) {
        if (e instanceof KitError) throw e
        throw new KitError('failed', e instanceof Error ? e.message : 'The page could not be published.')
      }
    } else if (t === 'pack.schema' || t === 'pack.query') {
      try {
        const out = t === 'pack.schema' ? packSchema(p, a.table) : await packQuery(p, a.sql, a.limit ?? 100)
        result.data = out
        result.summary = 'rows' in out ? out.rows.length + (out.truncated ? '+' : '') + ' rows in ' + out.ms + ' ms' : out.tables.length + ' tables'
      } catch (e) {
        if (!(e instanceof QueryError)) throw e
        if (t !== 'pack.query' || !e.schemaIssue) throw new KitError('failed', e.message)
        signal.throwIfAborted()
        access(p,c,t)
        try {
          access(p,c,'pack.schema')
        } catch (error) {
          if (error instanceof KitError && error.outcome === 'denied') throw new KitError('failed', e.message)
          throw error
        }
        const repair = packQueryRepair(p,a.sql,e.schemaIssue)
        result.outcome = 'failed'
        result.data = {repair}
        result.summary = e.message + ('columns' in repair
          ? ' Use the verified columns in repair to revise and retry the query.'
          : ' Inspect the intended table with pack.schema, then revise and retry the query.')
      }
    } else if (t === 'pages.list') {
      const pages = listPages(p, a.mine ? c.member : undefined, a.limit ?? 20)
      result.data = { pages }
      result.summary = pages.length + ' published pages'
    } else if (t === 'chat.suggest_actions') {
      const options = [...new Set<string>(a.options)]
      if (a.blocked && options.some(claimsSetupChange))
        throw new KitError('failed','Offer a request you can perform or verify. A reply button sends text and cannot confirm that the owner changed the setup.')
      if (a.labels && a.labels.length !== a.options.length)
        throw new KitError('failed', 'Supply one label for each option.')
      const labels = a.labels
        ? Object.fromEntries(a.options.map((option: string, index: number) => [option, a.labels[index]]))
        : null
      p.run("update segments set manifest=json_set(manifest,'$.replyOptions',json(?),'$.replyBlocked',json(?),'$.replyLabels',json(?)) where id=? and thread=?",
        JSON.stringify(options),JSON.stringify(a.blocked === true),JSON.stringify(labels),c.run,c.session)
      result.data = {options}
      result.summary = 'Next actions ready for this reply'
    } else if (t === 'routine.chat') {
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
    } else if (t === 'github.watch') {
      const guard = () => {
        access(p,c,t,a)
        if (a.action!=='stop') access(p,c,'github.issues')
        signal.throwIfAborted()
      }
      if (a.action==='rerun_failed') {
        const data=await retryReviewRun(p,c,a,signal,guard)
        projectResources.add('github.issues')
        result.data=data
        result.provenance=[data.retry.url]
        result.summary=data.confirmation
      } else {
        const data = await manageWatches(p,c,a,(number,expectedRepository) =>
          projectLookup(p,c,'github.issues',{number,expectedRepository},signal,undefined,projectResources),guard,Date.now(),projectResources)
        if (a.action!=='stop') projectResources.add('github.issues')
        result.data=data
        result.provenance=data.watches.map(w=>w.url)
        const watch = data.watches[0]
        if (a.action === 'merge_when_ready' && 'confirmation' in data) result.summary = data.confirmation!
        else if (a.action === 'list') result.summary = data.watches.length + ' active watches'
        else if (!watch) result.summary = 'No watch matched'
        else if (a.action === 'report') result.summary = 'Babysitting outcome recorded.'
        else if (watch.status === 'watching') {
          const next = new Date(watch.next!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          result.summary = 'Watch active. Next check at ' + next + ' while Wolfpack is running.'
        } else if (watch.status === 'finished') result.summary = 'Watch complete · ' + watch.summary
        else result.summary = 'Watch ' + watch.status
      }
    } else if (t === 'computer.terminal') {
      ownerRequest(p,c,'Ask for the command in your personal chat with this agent.')
      const reply = await runTerminal({...(a as TerminalInput), cwd:(a as TerminalInput).cwd ?? storedWorkspace(p).homebase ?? undefined}, signal, undefined, {pack:p.id, root:c.root})
      signal.throwIfAborted()
      access(p,c,t)
      if (reply.outcome !== 'ok') throw new KitError(reply.outcome, scrub(reply.message).slice(0,600))
      const noMatches = basename(a.command) === 'rg' && reply.exitCode === 1
      result.data = {stdout:reply.stdout,stderr:reply.stderr,exitCode:reply.exitCode,truncated:reply.truncated,
        ...(noMatches && {noMatches:true}),...saveCommandLog(reply.log)}
      if (reply.exitCode !== 0 && !noMatches) result.outcome = 'failed'
      result.summary = noMatches ? 'rg found no matches' : 'Command exited with code ' + reply.exitCode
    } else if (t === 'computer.window') {
      if (!broker) throw new KitError('setup_required','Open this personal chat in Wolfpack on your Mac to share an app window.')
      const observing = a.action === 'observe'
      const waiting = a.action === 'wait_for'
      const clicking = a.action === 'click'
      const inputAction = ['press','type','key','scroll','click'].includes(a.action)
      const targeting = ['point','press','type'].includes(a.action)
      const targets = Number(a.label!==undefined)+Number(a.control!==undefined)
      if (waiting && (a.app || a.observation || !a.label))
        throw new KitError('failed','For wait_for, supply the exact label and optionally waitMs. Omit app and observation.')
      if (a.waitMs !== undefined && !waiting && !(inputAction && a.expect))
        throw new KitError('failed','Set waitMs on wait_for or on an input with expect.')
      if (!observing && a.app) throw new KitError('failed','Set app only on observe. Omit it on subsequent calls in the same window.')
      if (!(observing || waiting) && !a.observation)
        throw new KitError('failed','Use data.observation from the latest window read, or data.after.observation from readback.')
      if (targeting && targets!==1) throw new KitError('failed','Supply one exact label or one control number from the current window read.')
      if ((observing || waiting) && a.observation ||
          (a.action==='scroll' ? targets>1 : targets !== Number(targeting || waiting)) ||
          waiting && !a.label || a.label && scrub(a.label)!==a.label ||
          a.expect && (!inputAction || scrub(a.expect)!==a.expect) ||
          clicking !== (a.imageRef!==undefined) || clicking !== (a.x!==undefined) || clicking !== (a.y!==undefined) ||
          (a.action==='type') !== (a.text!==undefined) || a.text && (scrub(a.text)!==a.text || a.text.includes('\0')) ||
          (a.action==='key') !== (a.key!==undefined) || (a.action==='scroll') !== (a.delta!==undefined) || a.delta===0)
        throw new KitError('failed','Observe first. Use a number or exact label for point, press or type. Capture first for click, then supply imageRef, x and y.')
      const request = ownerRequest(p,c)
      let observedTarget: string | undefined
      if (!observing && !waiting) {
        const observed = p.rows(`select receipt.target from kit_window_receipts receipt
          join kit_activity call on call.id=receipt.invocation
          where receipt.kind='observation' and receipt.ref=? and call.outcome='ok'
            and call.member=? and call.session=? and call.root=? and call.run=?`,a.observation,c.member,c.session,c.root,c.run)[0]
        if (!observed || p.rows("select 1 from kit_window_receipts where kind='action' and ref=?",a.observation).length)
          throw new KitError('stale','Observe the shared Mac window again and use its data.observation UUID.')
        observedTarget = observed.target
        if (inputAction) {
          signal.throwIfAborted()
          requireDesktopProof(p,c,'kit_window_receipts')
          p.run("insert into kit_window_receipts values(?,'action',?,?)",key,a.observation,observed.target)
          windowInput = true
        }
      }
      const reply = await broker('desktopApp', {...a,...request,app:'window-pilot',nativeApp:a.app},signal).catch(() => {
        throw new KitError(windowInput ? 'unknown' : 'setup_required', windowInput ?
          'The app did not confirm dispatch. Observe the window before repeating the input.' : 'Mac window access is unavailable.')
      })
      signal.throwIfAborted()
      try { access(p,c,t) }
      catch (error) {
        if (windowInput) throw new KitError('unknown','Mac window access changed during the action. Observe the destination before trying again.')
        throw error
      }
      if (a.action==='scroll' && targets===0 && windowInput && reply?.outcome==='scroll_target_required' && typeof reply.message==='string') {
        // Native targeting declined before review or dispatch. Only this confirmed
        // pre-dispatch result releases the reservation for a corrected scroll.
        p.run("delete from kit_window_receipts where invocation=? and kind='action' and ref=?",key,a.observation)
        throw new KitError('denied',scrub(reply.message).slice(0,600))
      }
      const missed = waiting && reply?.outcome==='not_found'
      if (!missed && reply?.outcome !== 'ok' && reply?.outcome !== 'dispatched') {
        if (['setup_required','denied','failed','stale','cancelled','review_expired','limited','unknown'].includes(reply?.outcome) && typeof reply.message==='string')
          throw new KitError(reply.outcome,scrub(reply.message).slice(0,600))
        throw new KitError('failed','The Mac app did not return a window result.')
      }
      if (observing || waiting) {
        const view = nativeWindowObservation.safeParse(reply)
        const verified = view.success && typeof reply.target === 'string' && /^[\da-f-]{36}$/i.test(reply.target)
        const fresh = verified && !p.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",view.data.observation).length
        if (missed) {
          result.outcome = 'failed'
          result.summary = 'The expected control or text did not appear in the approved window.'
          const knownTarget = fresh && p.rows(`select 1 from kit_window_receipts receipt
            join kit_activity call on call.id=receipt.invocation
            where receipt.kind='observation' and receipt.target=? and call.outcome='ok'
              and call.member=? and call.session=? and call.root=? and call.run=?`,
            reply.target,c.member,c.session,c.root,c.run).length
          if (fresh && knownTarget) {
            const id = randomUUID()
            desktopReadback = {id,ref:view.data.observation,target:reply.target,table:'kit_window_receipts'}
            result.data = {readback:'expected_missing',after:{id,...scrubWindowView(view.data)}}
            result.summary += ' Inspect the returned window before taking another action.'
          } else result.summary += ' Observe the same window and check its current labels before continuing.'
        } else {
          if (!verified) throw new KitError('failed','The Mac app did not return a verified window observation.')
          if (!fresh) throw new KitError('stale','Observe again to get a new window observation.')
          windowObservation = {ref:view.data.observation,target:reply.target}
          result.data = scrubWindowView(view.data)
          result.summary = 'Read the shared Mac window'
        }
      } else if (windowInput && reply.outcome==='dispatched') {
        const after = nativeWindowObservation.safeParse(reply.after)
        const missing = reply.readback==='expected_missing' && a.expect
        // Dispatch is known, but a missed expectation leaves its effect unconfirmed.
        if (missing) result.outcome = 'unknown'
        if (reply.readback!=='focus_changed' && observedTarget && reply.after?.target===observedTarget && after.success &&
            (!a.expect || missing || after.data.text.includes(a.expect) ||
              after.data.controls?.filter(control=>control.label===a.expect).length===1) &&
            !p.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",after.data.observation).length) {
          const id = randomUUID()
          desktopReadback = {id,ref:after.data.observation,target:observedTarget,table:'kit_window_receipts'}
          result.data = {dispatched:true,after:{id,...scrubWindowView(after.data)},...(missing && {readback:'expected_missing'})}
          result.summary = missing
            ? 'Dispatched the reviewed input. The expected text did not appear. Inspect the returned window before continuing.'
            : 'Dispatched the reviewed input and read the shared window afterwards.'
        } else {
          const focusChanged = reply.readback==='focus_changed'
          const readback = missing ? 'expected_missing' : focusChanged ? 'focus_changed' : 'unavailable'
          result.data = {dispatched:true,readback}
          result.summary = focusChanged
            ? 'Dispatched the reviewed input. Bring the same approved Mac window to the front and check the result before sending more input.'
            : missing
              ? 'Dispatched the reviewed input. The expected text did not appear. Inspect the window before continuing.'
              : 'Dispatched the reviewed input. Observe the window again to verify the result.'
        }
      } else if (a.action==='point' && reply.frame || a.action==='show_controls' && reply.outcome==='ok') {
        result.data = {pointed:true}
        result.summary = 'Highlighted the control in the shared Mac window'
      } else if (a.action==='capture' && reply.outcome==='ok' && usableChromeImage(reply.image)) {
        const metadata = nativeWindowImage.safeParse(reply.frame)
        if (!metadata.success || !observedTarget) throw new KitError('failed','The Mac app did not return a usable image reference.')
        if (p.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",metadata.data.ref).length)
          throw new KitError('stale','Capture a fresh image before using it as evidence.')
        windowObservation = {ref:metadata.data.ref,target:observedTarget}
        visualImage = reply.image
        result.data = {image:metadata.data}
        result.summary = 'Captured the approved Mac window'
      } else throw new KitError(windowInput ? 'unknown' : 'failed','The Mac app did not confirm the requested action.')
    } else if (t === 'computer.chrome') {
      if (!broker) throw new KitError('setup_required','Open this personal chat in Wolfpack on your Mac to use Chrome.')
      const observing = a.action === 'observe'
      const point = ['click','move','scroll'].includes(a.action)
      if (observing === Boolean(a.ref) || point !== (a.x !== undefined) || point !== (a.y !== undefined) ||
          (a.action === 'scroll') !== (a.delta !== undefined) || a.delta === 0 ||
          (a.action === 'type') !== (a.text !== undefined) || (a.action === 'key') !== (a.key !== undefined) ||
          (a.text && (scrub(a.text) !== a.text || a.text.includes('\0'))))
        throw new KitError('denied','Supply only the reference and input that match the Chrome action.')
      const request = ownerRequest(p,c)
      let target: string | undefined
      if (!observing) {
        const observed = p.rows(`select receipt.target from kit_chrome_receipts receipt
          join kit_activity call on call.id=receipt.invocation
          where receipt.kind='observation' and receipt.ref=? and call.outcome='ok'
            and call.member=? and call.session=? and call.root=? and call.run=?`,a.ref,c.member,c.session,c.root,c.run)[0]
        if (!observed || p.rows("select 1 from kit_chrome_receipts where kind='action' and ref=?",a.ref).length)
          throw new KitError('stale','Observe Chrome again before sending another mouse or keyboard action.')
        target = observed.target
        signal.throwIfAborted()
        requireDesktopProof(p,c,'kit_chrome_receipts')
        p.run("insert into kit_chrome_receipts values(?,'action',?,?)",key,a.ref,target ?? null)
        chromeAction = true
      }
      let reply
      try {
        reply = await broker('desktopApp', {...a, ...request, app:'chrome', ...(target && {target})}, signal)
      } catch {
        throw new KitError(observing ? 'setup_required' : 'unknown', observing
          ? 'Open the personal chat in Wolfpack on your Mac and observe again.'
          : 'Chrome did not confirm the action. Observe it before trying again.')
      }
      signal.throwIfAborted()
      try { access(p,c,t) }
      catch (error) {
        if (chromeAction) throw new KitError('unknown','Chrome access changed during the action. Inspect the destination before trying again.')
        throw error
      }
      const keyboard = a.action === 'type' || a.action === 'key'
      const partialKeyboard = keyboard && reply?.outcome === 'unknown' && reply.keyboardDelivery === 'possibly_partial'
      if (reply?.outcome !== 'ok' && !partialKeyboard) {
        if (['setup_required','denied','failed','stale','cancelled','limited','unknown'].includes(reply?.outcome) && typeof reply.message==='string')
          throw new KitError(reply.outcome,scrub(reply.message).slice(0,600))
        throw new KitError(observing ? 'failed' : 'unknown','Chrome did not return a result.')
      }
      if (observing) {
        const snapshot = chromeObservationSchema.safeParse(reply.observation)
        if (!snapshot.success || !usableChromeImage(reply.image))
          throw new KitError('failed','Chrome did not return a usable screenshot.')
        if (p.rows("select 1 from kit_chrome_receipts where kind='observation' and ref=?",snapshot.data.ref).length)
          throw new KitError('stale','Chrome returned an already recorded observation. Observe the page again.')
        const observedTarget = typeof reply.target === 'string' && /^[a-f0-9]{64}$/.test(reply.target) ? reply.target : null
        chromeObservation = {ref:snapshot.data.ref,target:observedTarget}
        visualImage = reply.image
        result.data = {observation:{...snapshot.data,proofEligible:!!observedTarget}}
        result.summary = 'Observed the selected Chrome page'
      } else {
        if (!partialKeyboard && reply.performed !== true) throw new KitError('unknown','Chrome did not confirm the action. Observe before trying again.')
        if (partialKeyboard) result.outcome = 'unknown'
        const dispatch = partialKeyboard ? {keyboardDelivery:'possibly_partial'} :
          {performed:true,...(keyboard && {keyboardDelivery:'unverified'})}
        result.data = dispatch
        result.summary = partialKeyboard ? 'Chrome keyboard input may be partial. Check the destination before trying again.' :
          keyboard ? 'Posted keyboard events to Chrome. Delivery is unverified; check the destination before repeating.' :
          'Used native input in Chrome'
        if (target && reply.target === target && usableChromeImage(reply.image)) {
          if (!partialKeyboard) visualImage = reply.image
          const after = chromeObservationSchema.safeParse(reply.after)
          if (after.success && after.data.width <= 1500 && after.data.height <= 1500 &&
              !p.rows('select 1 from kit_chrome_receipts where ref=?',after.data.ref).length) {
            const id = randomUUID()
            desktopReadback = {id,ref:after.data.ref,target,table:'kit_chrome_receipts'}
            visualImage = reply.image
            result.data = {...dispatch,after:{...after.data,id,proofEligible:true}}
            result.summary = keyboard ? (partialKeyboard
              ? 'Observed the same Chrome page after possibly partial keyboard input. Check the screenshot and destination before retrying.'
              : 'Posted keyboard events and observed the same Chrome page. Check what it received before repeating.')
              : 'Used native input in Chrome and observed the same page afterwards'
          }
        }
      }
    } else if (t === 'desktop.app') {
      if (!broker) throw new KitError('setup_required','Open this chat in Wolfpack on your Mac to use the desktop tool.')
      const inbox = a.app === 'x-chat'
      const xBrowser = a.app === 'x-browser'
      const loginView = a.action === 'observe_login'
      const credentialScope = a.action === 'sign_in' ? 'account.x.password' : a.action === 'unlock_chat' ? 'account.x.chat-pin' : undefined
      if (c.explicitNativeX && (a.app!=='x-browser' || a.browser!=='native' || c.nativeXLead || c.chiefStaff))
        throw new KitError('denied','This Native X request cannot switch transports or send from the lead chat. Use the named sender in the owning Pack.')
      if (a.browser === 'native' && (!xBrowser || !['observe','open_dm','send'].includes(a.action) || c.xBrowserHandoff && !c.nativeXHandoff))
        throw new KitError('denied','Native X supports DMs from a personal Mac request or an authorized Native X handoff.')
      const nativeHandoff = c.nativeXHandoff
      const currentContact = nativeHandoff && lookupPeopleBindings(join(p.dir,'..','..'),p.id,nativeHandoff.query)
      if (nativeHandoff && (!currentContact || currentContact.length!==1 || currentContact[0].name!==nativeHandoff.contact ||
          nativeHandoff.chief && (currentContact[0].id!==nativeHandoff.chief.contactId || currentContact[0].version!==nativeHandoff.chief.contactVersion) ||
          '@'+currentContact[0].x?.toLowerCase()!==nativeHandoff.target || a.account?.toLowerCase()!==nativeHandoff.account ||
          a.action!=='observe' && a.target?.toLowerCase()!==nativeHandoff.target ||
          a.action==='send' && nativeHandoff.literal!==undefined && a.text!==nativeHandoff.literal))
        throw new KitError('denied','Use the approved acting account, exact X contact and any exact text specified by the owner.')
      if (a.loginEmail && (a.action!=='sign_in' || !xBrowser || a.browser!=='dedicated'))
        throw new KitError('failed','Use loginEmail only for sign_in in the dedicated X browser.')
      if (c.xBrowserHandoff && !xBrowser)
        throw new KitError('denied','This handoff can use X in Chrome. Other desktop apps require a personal owner request.')
      if ((inbox && (a.action !== 'observe' || !a.account)) || (xBrowser && !a.account) ||
          (!xBrowser && a.browser) || (!inbox && !xBrowser && (a.account || a.target || ['navigate','open_dm','scroll'].includes(a.action))))
        throw new KitError('denied','Choose a supported desktop action and supply the expected X account for browser requests.')
      const changingWindow = a.action !== 'observe' && !loginView
      if (loginView && (!xBrowser || a.browser!=='dedicated' || c.xBrowserHandoff))
        throw new KitError('denied','Use the dedicated X browser in a personal chat to share the sign-in view.')
      if ((changingWindow && readOnlyEffects(c)) || (['press','fill','send'].includes(a.action) && !a.ref))
        throw new KitError('denied','This action requires permission to interact and a current reference for an observed control.')
      if (!changingWindow && (a.ref || a.text || a.target))
        throw new KitError('failed','Observe takes no control reference, message text, or target.')
      if ((a.action === 'fill' || a.action === 'send') && (!a.text?.trim() || scrub(a.text) !== a.text))
        throw new KitError('denied','Supply message text without protected credential material.')
      let sealedCredential: {ref:string;member:string} | undefined
      if (credentialScope) {
        if (!xBrowser || a.browser !== 'dedicated' || c.actor!=='agent' || c.xBrowserHandoff || a.ref || a.text || a.target)
          throw new KitError('denied','Use a dedicated X browser from the agent’s personal chat for saved credential use.')
        const matches = p.rows('select ref from grants where member=? and scope=? limit 2',c.member,credentialScope)
        if (matches.length!==1) throw new KitError('setup_required',matches.length
          ? 'This member has more than one saved credential of this kind. Keep one matching the requested X account before continuing.'
          : 'Save this member’s X credential using a Secure Vault request before continuing.')
        sealedCredential = {ref:matches[0].ref,member:c.member}
      }
      const request = nativeHandoff
        ? {origin:nativeHandoff.requestKey, delegation:c.xBrowserHandoff, nativeHandoff:{
            leadThread:nativeHandoff.leadThread, task:nativeHandoff.task, member:nativeHandoff.member,...(nativeHandoff.chief && {chief:nativeHandoff.chief}),
            account:nativeHandoff.account, target:nativeHandoff.target, contact:nativeHandoff.contact, instruction:nativeHandoff.instruction,
          }, root:c.root, pack:p.id, thread:c.session, run:c.run}
        : c.xBrowserHandoff
        ? { origin: c.xBrowserHandoff.origin, delegation: c.xBrowserHandoff, root: c.root, pack: p.id, thread: c.session, run: c.run }
        : ownerRequest(p,c)
      let nativeDeliveryTask: string | undefined
      if (xBrowser && a.browser==='native' && (a.action==='send' || a.action==='observe')) {
        const ownerTask = p.rows(`select t.id from segments s join tasks t on t.id=s.task and t.thread=s.thread
          where s.id=? and t.root=? and t.owner=?`,c.run,c.root,c.member)[0]?.id
        const samePackLead = nativeHandoff && !nativeHandoff.chief && p.rows(`select lead.id from tasks child join tasks lead on lead.id=child.parent
          where child.id=? and lead.root=child.root and lead.thread=?`,ownerTask ?? '',nativeHandoff.leadThread)[0]?.id
        nativeDeliveryTask = samePackLead || ownerTask
        if (nativeDeliveryTask && a.action==='send') {
          const delivery = {task:nativeDeliveryTask,operation:'x-dm/'+createHash('sha256')
            .update(JSON.stringify([a.account.toLowerCase(),a.target?.toLowerCase(),a.text])).digest('hex')}
          p.tx(() => {
            if (p.rows(`select 1 from conversation_deliveries where task=? and operation like 'x-dm/%'
              and state in ('waiting','unverified') limit 1`,delivery.task).length)
              throw new KitError('conflict','A previous X DM still needs confirmation. Observe the original conversation before sending again.')
            if (p.rows("select 1 from conversation_deliveries where task=? and operation=? and state='verified'",
              delivery.task,delivery.operation).length)
              throw new KitError('conflict','Wolfpack already verified this X DM in the destination. Do not send it again.')
            recordConversationDelivery(p,delivery.task,delivery.operation,'waiting','Waiting for X conversation readback.')
          })
          nativeDelivery = delivery
        }
      }
      let reply
      try {
        reply = await broker('desktopApp', {...a, ...request, ...(sealedCredential && {sealedCredential}),
          ...(nativeDelivery && {deliveryKey:nativeDelivery.operation})}, signal)
      } catch {
        if (changingWindow)
          throw new KitError('unknown','The desktop did not confirm the action. Observe it before trying again.')
        throw new KitError('setup_required','Open this chat in an up-to-date Wolfpack desktop window and retry.')
      }
      signal.throwIfAborted()
      access(p,c,t)
      if (reply?.outcome !== 'ok') {
        const outcome = reply?.outcome
        if (['setup_required','denied','failed','stale','cancelled','limited','unknown','conflict'].includes(outcome) && typeof reply.message === 'string')
          throw new KitError(outcome, scrub(reply.message).slice(0,600))
        throw new KitError('failed','The desktop did not return a result.')
      }
      if (nativeDeliveryTask && a.action==='observe' && reply.submitted===true &&
          typeof reply.recoveredDelivery === 'string' && /^x-dm\/[a-f0-9]{64}$/.test(reply.recoveredDelivery)
          && p.rows("select 1 from conversation_deliveries where task=? and operation=? and state in ('waiting','unverified')",
            nativeDeliveryTask,reply.recoveredDelivery).length)
        nativeDelivery = {task:nativeDeliveryTask,operation:reply.recoveredDelivery,recovered:true}
      if (loginView) {
        if (!usableChromeImage(reply.image)) throw new KitError('failed','The Mac did not return a usable sign-in image.')
        visualImage = reply.image
        result.data = {app:a.app}
        result.summary = 'Read the initial X sign-in view with form fields covered'
      } else if (inbox) {
        if (reply.inbox?.account !== a.account.toLowerCase() || !Array.isArray(reply.inbox?.conversations))
          throw new KitError('failed','X Chat did not return a verified inbox.')
        for (const row of reply.inbox.conversations) {
          row.name = scrub(row.name)
          if (row.latest) row.latest = scrub(row.latest)
        }
        result.data = {app:a.app, inbox:reply.inbox}
        result.summary = 'Read the visible conversation list in X Chat'
      } else {
        if (reply.snapshot) {
          reply.snapshot.window = scrub(reply.snapshot.window)
          for (const element of reply.snapshot.elements) element.label = scrub(element.label)
        }
        const submitted = a.action==='observe' ? nativeDelivery?.recovered : reply.submitted
        result.data = {app:a.app, snapshot:reply.snapshot, pressed:reply.pressed, drafted:reply.drafted, submitted}
        const appName = xBrowser ? 'X in Chrome' : 'Grok Bot'
        result.summary = nativeDelivery?.recovered ? 'Verified the earlier X DM in the conversation'
          : submitted ? 'Verified submission in ' + appName
          : reply.drafted ? 'Used the editor in ' + appName
          : reply.pressed ? 'Pressed a control in ' + appName : 'Read the visible page in ' + appName
      }
    } else if (t === 'desktop.verify') {
      if (!broker || process.platform !== 'darwin') throw new KitError('setup_required','Open Wolfpack on a Mac to verify the desktop.')
      const {source,root,directory}=await desktopProofDirectory(p,c,a,projectResources)
      const guard = () => {
        signal.throwIfAborted()
        access(p,c,t)
        access(p,c,'source.read')
        checkVisibleDesktopPreview(p,c,a)
        if (homeSource(p,c).id !== source.id || checkProjectDirectoryScope(p,c,{directory},projectResources)!==root) deny()
      }
      running.get(key)!.source = source.id
      projectResources.add('source.read')
      projectResources.add(source.id)
      const proof = await verifyDesktop(p,c,root,source.id,key,a.baseline,a.flow,a.scene,broker,signal,guard,directory,a.showPreview===true)
      result.data = proof.report
      result.artifacts = proof.artifacts
      result.provenance = ['Wolfpack renderer build '+proof.report.build]
      result.summary = proof.report.preview ? 'Opened the interactive Wolfpack preview on the owner’s Mac.' : a.baseline ? 'Compared two native desktop captures.' : 'Captured the native desktop baseline.'
      const checks=Object.values(proof.report.checks)
      if (!checks.length || checks.some(check=>check!==true)) {
        result.outcome='failed'
        result.summary='The native desktop check failed. Open the screenshot and check results.'
      }
    } else if (t === 'computer.tools') {
      const data = await listCommands(a.query ?? '',a.offset ?? 0,signal)
      result.data = data
      result.next = data.next
      result.summary = data.total+' installed commands matched'
    } else if (t === 'computer.output') {
      const row = p.rows(`select e.bytes,k.tool from kit_evidence e join kit_activity k on k.id=e.invocation
        join segments old on old.id=k.run and old.thread=k.session
        join segments current on current.id=? and current.thread=k.session and current.task=old.task
        where e.id=? and e.kind=? and e.member=? and e.session=? and k.root=? and e.expires>?
          and k.tool in ('computer.run','computer.terminal') and k.outcome in ('ok','failed')
          and not (context_expired(k.id) or context_expired(k.run))`,
        c.run,a.id,commandLogKind,c.member,c.session,c.root,Date.now())[0]
      if (!row) throw new KitError('denied','Use a current outputEvidence ID from a command in this task.','context')
      access(p,c,toolId(row.tool))
      const log = JSON.parse(Buffer.from(row.bytes).toString('utf8')) as CommandLog
      const stream = a.stream === 'stdout' ? log.stdout : log.stderr
      const end = (a.offset ?? 0) + 6000
      result.data = {text:stream.slice(a.offset ?? 0,end),capped:log.capped}
      result.next = end < stream.length ? end : null
      result.summary = 'Read saved command '+a.stream
    } else if (t === 'computer.run' || t === 'workspace.edit') {
      const patch = t === 'workspace.edit'
      if (patch) projectResources.add('computer.run')
      const {useWorkspace,source} = checkCommandSource(p,c,t,a)
      const files: {path:string;body:string}[] = []
      let workspace: CommandWorkspace | undefined
      if (source) {
        running.get(key)!.source = source.id
        projectResources.add('source.read')
        projectResources.add(source.id)
        if (useWorkspace) {
          const root = await mountedRoot(p,source)
          if (!(await stat(root)).isDirectory()) throw new KitError('setup_required','Choose a project directory as the Pack homebase.')
          const grants = new Set(allowedSources(p,c).map(s => s.id))
          const excluded: string[] = []
          for (const s of p.rows("select id,location from kit_sources where kind='disk'")) {
            if (!s.location.startsWith(root + '/')) continue
            if (grants.has(s.id)) projectResources.add(s.id)
            else excluded.push(s.location)
          }
          const writable = canEditWorkspace(p,c)
          if (patch && !writable) deny()
          workspace = {root,excluded,readOnly:!writable,...(writable && {gitDirs:await gitDirectories(root)})}
        } else {
          for (const file of a.files) {
            const indexed = await readFile(p,c,source,file.path,file.hash,projectResources)
            files.push({path:indexed.path,body:indexed.body})
          }
        }
      }
      const diff = patch && isApplyPatch(a.patch) ? await applyPatchToUnifiedDiff(a.patch, async path => {
        try {
          const file = await realpath(join(workspace!.root, path))
          if (!file.startsWith(await realpath(workspace!.root) + '/')) throw new PatchFormatError(path + ' is outside the homebase.')
          access(p,c,'source.read')
          checkSourcePath(p,c,source!,relative(workspace!.root,file))
          const content = await fsReadFile(file, 'utf8')
          access(p,c,'source.read')
          checkSourcePath(p,c,source!,relative(workspace!.root,file))
          return content
        } catch (error) {
          if (error instanceof PatchFormatError || error instanceof KitError) throw error
          return null
        }
      }).catch(error => { throw error instanceof PatchFormatError ? new KitError('failed', error.message) : error }) : a.patch
      const data = patch
        ? await runCommand('git',['apply','--recount','--whitespace=nowarn','-'],diff,signal,[],workspace)
        : await runCommand(a.command,a.args ?? [],a.stdin ?? '',signal,files,workspace,buildOutput(p,c.run))
      if (source) {
        access(p,c,'source.read')
        getSource(p,c,source.id,true)
        if (workspace) {
          if (homeSource(p,c).id !== source.id) deny()
          if (deniedSourcePaths(p,c,source).some(path=>!workspace!.excluded.includes(join(workspace!.root,path))))
            sourceUnavailable()
        } else {
          for (const file of a.files) checkIndexedFile(p,c,source,file.path,file.hash,projectResources)
        }
      }
      const {log,...preview} = data
      const noMatches = !patch && a.command === 'rg' && data.exitCode === 1
      result.data = {...preview, location: workspace ? 'workspace' : 'inputs', writable: !workspace?.readOnly,
        ...(noMatches && {noMatches:true}),...(!patch ? saveCommandLog(log) : {})}
      if (data.exitCode !== 0 && !noMatches) result.outcome = 'failed'
      result.summary = (patch ? (data.exitCode === 0 ? 'Applied the patch' : 'Patch failed')
        : noMatches ? 'rg found no matches' : a.command+' exited with code '+data.exitCode)
        +(workspace?' in '+basename(workspace.root):'')+(data.truncated?' · output truncated':'')
      result.provenance = workspace && source ? [source.id] : a.files?.map((f:Row)=>a.source+'/'+f.path+'#'+f.hash) ??
        [process.platform === 'linux' ? 'Linux system PATH' : 'Desktop PATH']
    } else if (t === 'github.create_issue') {
      const data = await createIssue(p,c,a,signal,projectResources,()=>access(p,c,t,a))
      result.data = data
      result.provenance = [data.url]
      result.summary = data.number ? 'GitHub issue #' + data.number + ' · ' + data.status : 'GitHub tracker available'
    } else if (t === 'github.issue_update') {
      const app = c.slackOperator?.github?.app
      const connect = app && !['inspect','diff'].includes(a.action ?? 'inspect')
        ? (repo:string, signal:AbortSignal) => connectSlackGithub(p,repo,app,signal) : undefined
      const data = await updateIssue(p,c,a,signal,projectResources,()=>access(p,c,t,a),connect)
      result.data = data
      if (!c.batchReview && !c.slackOperator && (a.action ?? 'inspect') === 'inspect' && data.status === 'open')
        rememberReviewTarget(p,c,data.url,('revision' in data ? data.revision : null),false,/^#/.test(a.target ?? ''))
      result.provenance = data.comment ? [data.comment,data.url] : [data.url]
      result.summary = data.comment ? 'Comment posted · '+data.comment : 'GitHub · '+data.status+' · '+data.url
    } else if (t === 'github.repository') {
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
    } else if(t==='github.pull_request') {
      if ((c.connectorOperator || c.connectorPublisher) && (a.action ?? 'inspect')!=='inspect') {
        if ((await repository(p,c,a,signal,projectResources)).toLowerCase()!==c.telegramOwnerRepository) deny()
        access(p,c,t)
      }
      const check = () => {
        access(p,c,t,a)
        if (a.desktopProof) {
          access(p,c,'desktop.verify')
          access(p,c,'source.read')
        }
      }
      check()
      const source = a.desktopProof ? homeSource(p,c) : undefined
      if (source) {
        running.get(key)!.source=source.id
        projectResources.add(source.id)
        projectResources.add('source.read')
        projectResources.add('desktop.verify')
      }
      const proof = source ? desktopPublication(p,c,a.desktopProof,source.id) : undefined
      const data=await pullRequest(p,c,a,signal,check,undefined,projectResources,proof,
        (a.action ?? 'inspect')==='inspect' ? undefined : buildOutput(p,c.run),checkpoint=>noteIssueCheckpoint(p,c,checkpoint))
      if (c.batchReview) recordBuildReviewCheck(p,c,a,data)
      result.data=data
      if (['open','inspect','update'].includes(a.action ?? 'inspect') && data.url)
        rememberReviewTarget(p,c,data.url,data.revision,a.action==='open',true)
      result.provenance=[data.url || 'https://github.com/'+data.repository+'/tree/'+data.revision]
      result.summary=data.url?'Pull request · '+data.url:'Inspected '+data.repository+' at '+data.base
      if ('babysitting' in data && data.babysitting) {
        result.summary += data.babysitting.care ? ' · Review-only Babysitting active' : ' · Babysitting blocked: '+data.babysitting.blocker
        if (!data.babysitting.care) result.outcome = 'failed'
      }
    } else if (t === 'telegram.guest_access') {
      const guest = manageTelegramGuest(p,c,a as Parameters<typeof manageTelegramGuest>[2])
      result.data = guest
      result.summary = a.action==='enable' ? 'Enabled Telegram guest access for '+guest.agent+'.' :
        guest.handleKnown===false ? 'This Telegram handle has no unique match in '+guest.agent+'’s admitted messages.' :
        guest.allowed ? 'Verified Telegram access to '+guest.agent+' at the '+guest.level+' level.' : 'This account has no guest access to '+guest.agent+'.'
    } else if (!isCoreTool(t)) {
      const run = extensionTool(t)
      if (!run) deny()
      const out = await run.spec.run(a,extensionToolContext(p,c,t,signal))
      access(p,c,t)
      result.data = out.data
      result.summary = extensionSummary(out.summary)
      if (out.provenance) result.provenance = out.provenance
      if (out.outcome === 'failed') result.outcome = 'failed'
    } else if (t === 'project.context' || t === 'github.issues') {
      const readEnv = broker ? (root:string) => broker!('projectEnvironment',{homebase:root}) : undefined
      const data = await projectLookup(p,c,t as 'project.context' | 'github.issues',a,signal,readEnv,projectResources)
      result.data = data
      if ('issues' in data && data.issues) {
        if (c.care) {
          access(p,c,'github.issues')
          recordCareRead(p,c,data)
        }
        result.provenance = [data.searchUrl || data.tracker!, ...data.issues.map((i:{url:string})=>i.url)]
      } else result.provenance = ['Pack homebase']
    } else if (t === 'assignment.brief') {
      if (a.section) {
        const current = c.actor === 'agent' && c.contextSection && p.rows(`select 1 from segments s
          join tasks t on t.id=s.task and t.thread=s.thread
          where s.id=? and s.thread=? and t.root=? and t.owner=?
          and not exists(select 1 from segments newer where newer.task=s.task and newer.rowid>s.rowid)`,
          c.run,c.session,c.root,c.member).length
        const text = current ? c.contextSection?.(a.section) : undefined
        if (!text) throw new KitError('denied','That context section is unavailable in this run.')
        const page = contextPage(text, a.offset ?? 0, a.size)
        result.data = page
        result.next = page.next
      } else {
        const task = c.actor==='agent' ? p.rows(`select t.id from segments s join tasks t on t.id=s.task and t.thread=s.thread
          where s.id=? and t.thread=? and t.root=? and t.owner=? and t.state='running'
          and not exists(select 1 from segments newer where newer.task=t.id and newer.rowid>s.rowid)`,c.run,c.session,c.root,c.member)[0] : undefined
        if(c.actor==='agent' && !task) throw new KitError('stale','Use the current assignment run to read its brief.')
        let text = c.care ? p.one('select input from tasks where id=? and thread=? and owner=?',c.care.task,c.session,c.member).input :
          c.actor==='owner' ? p.rows("select a.brief from first_assignments a where a.member=?",c.member)[0]?.brief : assignmentBrief(p,c.member,task!.id,c.session)
        let origin: {task:string;thread:string;events:{id:string;author:string}[]} | undefined
        if (!text && task && c.privateAccess) {
          // A normal owner request also has a brief. Recover only the visible
          // directive in the currently running conversation, never earlier chat
          // history, a hidden request, or an unselected source attachment.
          const events = p.rows(`select id,author,json_extract(body,'$.text') text from events
            where task=? and thread=? and kind='text' and json_type(body,'$.text')='text'
            and not exists(select 1 from hidden_messages h where h.event=events.id)
            and (author='owner' or (author='system' and (json_type(body,'$.chiefAssignment') is not null
              or json_type(body,'$.alphaAssignment') is not null or json_extract(body,'$.workBrief')=1)))
            order by rowid`,task.id,c.session)
          text = events.map(event=>event.text).join('\n\n')
          if (text) {
            origin={task:task.id,thread:c.session,events:events.map(event=>({id:event.id,author:event.author}))}
            result.summary='Read the current visible directive. There is no Pack builder assignment brief in this session.'
          }
        }
        if(!text) throw new KitError('setup_required','There is no visible assignment brief in this session. Use a named section offered in the current prompt, or request the missing directive.')
        const page = contextPage(text,a.offset??0,a.size??4000)
        result.next=page.next
        const build=c.issueBuild && activeIssueBuild(p,c.issueBuild.task)
        result.data={...page,...(origin && {origin}),...(build && {
          build:{task:build.task,url:build.url,repository:build.repository,base:build.base,assignee:build.assignee,epoch:build.epoch},
        })}
      }
    } else if (t === 'toolkit.check') {
      const {verifiedSourceBlock,...checked} = await checkAction(p,c,a,signal)
      result.data=checked
      if (verifiedSourceBlock) result.provenance=[verifiedSourceBlock]
      result.summary=(result.data as Row).reason.slice(0,600)
    } else if (t === 'toolkit.list') {
      const tools = discover(p,c).filter(x=>x.enabled && x.allowed)
      const { writable } = workspaceToolAccess(p,c,new Set(tools.map(x=>x.id)))
      result.data = {
        tools: tools
          .filter(x=>x.id!=='workspace.edit' || writable)
          .map((x) =>
            a.operation === x.id
              ? { id: x.id, description: x.description, input: x.input }
              : { id: x.id, category: x.category },
          ),
        sources: allowedSources(p, c).map((s) => ({
          id: s.id,
          name: s.label,
          kind: s.kind,
          state: s.state,
          revision: s.revision,
        })),
      }
    } else if (t === 'slack.channel') {
      if (!broker || !c.slackOwnerDM) throw new KitError('setup_required','The paired Slack connector is unavailable.')
      if (a.action==='react_to_latest_alert' && (!a.emoji || readOnlyEffects(c)))
        throw new KitError('denied','A reaction needs the requested Slack emoji and a writable task.')
      const receipt = await broker('slackOwnerChannel',{pack:p.id,scope:c.slackOwnerDM,input:a},signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      result.data = receipt
      result.provenance = [receipt.permalink]
      result.summary = receipt.reacted ? 'Slack confirmed the reaction on '+receipt.permalink : 'Latest verified Slack alert · '+receipt.permalink
    } else if (t === 'connections.send') {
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
    } else if (t === 'owner.notify') {
      const chat = notificationAlphaChat(p)
      if (!chat || chat.member !== c.member) throw new KitError('denied','Only this Pack’s Alpha can notify the owner.')
      const text = String(a.text).trim()
      const task = p.rows('select s.task from segments s join tasks t on t.id=s.task where s.id=? and t.thread=?',c.run,chat.thread)[0]?.task ?? null
      const prior = p.rows(`select id from events where thread=? and author=? and kind='text' and json_extract(body,'$.ownerNotify')=?
        and json_extract(body,'$.text')=? and at>? limit 1`,chat.thread,chat.member,a.kind,text,Date.now()-3_600_000)[0]?.id
      const event = prior ?? p.event(chat.thread,task,chat.member,'text',{text,ownerNotify:a.kind})
      result.data = {event,kind:a.kind,duplicate:!!prior}
      result.summary = prior ? 'The owner was already notified with this message.' : 'Notified the owner ('+a.kind+').'
    } else if (t === 'slack.alert_watch') {
      if (!broker) throw new KitError('setup_required','The Pack’s Slack connector is unavailable.')
      const receipt = await broker('slackAlertWatch',{pack:p.id,action:a.action},signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      result.data = receipt
      result.summary = receipt.channel+' alert watch is '+(receipt.paused ? 'paused: no reactions or replies on new alerts' : 'running')
    } else if (t === 'slack.dm') {
      if (!broker) throw new KitError('setup_required','The Pack’s Slack connector is unavailable.')
      const root = join(p.dir,'..','..')
      let to = String(a.to).trim()
      let person: string | undefined
      const self = /^(?:@?me|myself|the owner)$/i.test(to)
      if (!self && !/^U[A-Z0-9]{6,15}$/.test(to) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        const matches = lookupDossiers(root,p.id,to.replace(/^@/,''))
        if (matches.length!==1) throw new KitError('failed',matches.length ? 'Several people match. Ask the owner which one they mean.'
          : `No contact matches ${to} in People. Ask the owner for their work email or Slack ID.`)
        const match = matches[0]
        person = match.name
        to = match.accounts.find(x=>x.startsWith('slack:'))?.slice(6) || match.email || match.accounts.find(x=>x.startsWith('email:'))?.slice(6) || ''
        if (!to) throw new KitError('failed',`People has no email or Slack ID for ${match.name}. If this is the owner, send to me. Otherwise ask the owner for one.`)
      }
      const receipt = await broker('slackDirectMessage',{pack:p.id,...(c.slackOwnerDM ? {scope:c.slackOwnerDM} : {}),
        input:self ? {self:true,text:a.text} : {to,text:a.text}},signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      if (self) {
        result.data = {to:'owner',user:receipt.user,channel:receipt.channel,ts:receipt.ts}
        result.summary = 'Slack delivered the direct message to you, using your paired Slack account.'
      } else {
      if (person) try {
        rememberPerson(root,p.id,{person,accounts:[`slack:${receipt.user}`]},{source:'owner',label:'Slack, when messaging them'})
      } catch { /* The Slack account link is optional. */ }
      result.data = {to:person ?? to,user:receipt.user,channel:receipt.channel,ts:receipt.ts}
      result.summary = `Slack delivered the direct message to ${person ?? to}.`
      }
    } else if (t === 'people.lookup' || t === 'people.suggest' || t === 'people.remember' || t === 'people.invite') {
      const owner = p.rows(`select e.id, json_extract(e.body,'$.text') text, m.name
        from segments s join events e on e.task=s.task and e.thread=s.thread
        join app_threads chat on chat.id=s.thread and chat.peer is null
        join active_agents m on m.id=chat.owner
        where s.id=? and s.thread=? and chat.owner=? and e.author='owner' and e.kind='text'
          and (json_extract(e.body,'$.peopleOwner')=1 or json_extract(e.body,'$.slackOwnerDM')=1) and not exists(select 1 from groups where id=chat.id)
        order by e.rowid limit 1`, c.run,c.session,c.member)[0]
      if (!owner) throw new KitError('denied','Use People from a direct owner conversation.')
      const root = join(p.dir,'..','..')
      if (t === 'people.invite') {
        const contact = rememberPerson(root,p.id,{person:a.person,email:a.email,github:a.github},
          {source:'owner',ref:String(owner.id),label:`You, in ${owner.name}’s chat`,learnedBy:String(owner.name)})
        const invite = createPersonInvite(root,contact.person.id)
        result.data = {person:invite.name,url:`${publicBase()}/invite/${invite.token}`,expires:new Date(invite.expires).toISOString()}
        result.summary = `One-time invite link for ${invite.name}, valid for 7 days. Send it only to them.`
      } else if (t === 'people.remember') {
        const saved = rememberPerson(root,p.id,a,{source:'owner',ref:String(owner.id),label:`You, in ${owner.name}’s chat`,learnedBy:String(owner.name)})
        result.data = saved
        const changed = [...saved.added,...saved.updated]
        if (changed.length || saved.pending.length || saved.accounts.length) p.event(c.session,p.rows('select task from segments where id=?',c.run)[0]?.task ?? null,c.member,'dossier',
          {person:saved.person,facts:[...changed.map(({kind,value})=>({kind,value})),...saved.accounts.map(value=>({kind:'account',value}))],pending:saved.pending.map(({kind,value})=>({kind,value}))})
        result.summary = `${saved.person.created ? 'Created' : 'Updated'} ${saved.person.name}’s dossier: ${changed.length} saved`+
          (saved.accounts.length ? `, linked ${saved.accounts.join(', ')}` : '')+
          (saved.pending.length ? `, ${saved.pending.length} waiting because they conflict with what the owner said` : '')+
          (saved.unchanged.length ? `, ${saved.unchanged.length} already known` : '')+'.'
      } else if (t === 'people.lookup') {
        const matches = lookupDossiers(root,p.id,a.query)
        result.data = {matches}
        result.summary = matches.length > 1 ? 'Several people match. Ask the owner which person they mean.'
          : matches.length ? 'Found one approved contact for this Pack.' : 'No approved contact matches in this Pack.'
      } else {
        if (typeof owner.text !== 'string' || !requestsPersonSuggestion(owner.text,owner.name))
          throw new KitError('denied','Queue People suggestions only from a direct owner contact statement or “Remember this contact…” request.')
        const {name, aliases, context, email, github, telegram, x} = a
        const suggestion = recordPersonSuggestion(root,owner.id,
          {name,aliases,accounts:[],memberships:[{pack:p.id,context,email,github,telegram,x}]})
        result.data = {suggestion}
        result.summary = 'Contact suggestion queued for owner review in Command Center → People.'
      }
    } else if (t === 'pack.handoff') {
      result.data = alphaHandoff(p,c,a)
      result.summary = a.action==='dispatch' ? 'Assignment recorded in the destination Pack.' : a.action==='result' ? 'Read the verified handoff result.' : a.action==='results' ? 'Read this Slack thread’s handoff receipts.' : 'Read configured Pack leads.'
    } else if (t === 'chief.staff') {
      if (a.action==='find_task' || a.action==='amend_task') {
        result.data = chiefStaffOwnerAmendment(p,c,a)
        result.summary = a.action==='find_task' ? 'Resolved the original tasks named in the current owner instruction.' :
          'The original task recorded the amendment. This receipt does not confirm execution.'
      } else if (['reconcile_question','restore_question','question_receipt'].includes(a.action)) {
        access(p,c,t,a)
        result.data = chiefDeckQuestion(p,c,a)
        result.summary = a.action==='question_receipt' ? 'Read receiving Pack question receipt.' : 'Reconciled the exact question without changing the original task.'
      } else if (a.action==='deck') {
        result.data = await chiefDeck(p,c,a)
        access(p,c,t,a)
        result.summary = 'Read the current Clear the deck queue.'
      } else if (a.action==='librarian') {
        const {consultSharedLibrary} = await import('../librarian-consultation.ts')
        const report = await chiefLibrarians(p,c,a,{signal,guard:()=>access(p,c,t)},consultSharedLibrary).catch(error=>{
          if (error instanceof JobBudgetError) throw new KitError('limited',error.message)
          throw error
        })
        const answered = report.librarians.filter(librarian=>librarian.state==='answered').length
        result.data = report
        result.summary = 'Librarians answered for '+answered+' of '+report.librarians.length+' requested Packs.'
      } else {
        result.data = chiefStaff(p,c,a)
        result.summary = a.action==='dispatch' ? 'Assignment recorded in the destination Pack.' : 'Read Command Center records.'
      }
    } else if (t === 'agentmail.read' || t === 'agentmail.send') {
      if (!broker) throw new KitError('setup_required','AgentMail is not available on this server.')
      if (c.actor==='agent' && !p.rows('select 1 from app_threads where id=? and owner=? and peer is null',c.session,c.member).length)
        deny()
      const sending = t === 'agentmail.send'
      if (sending && !sendMailInput.safeParse(a).success)
        throw new KitError('failed','Provide recipients and a subject, or supply a reply message ID.')
      const remote = await broker('agentMailUse',{pack:p.id,member:c.member,root:c.root,action:sending?'send':'read',input:a},signal)
      if (remote.failure) throw new KitError(remote.failure,remote.message)
      access(p,c,t)
      if (sending) {
        result.data={inbox:remote.inbox,messageId:remote.data.message_id,threadId:remote.data.thread_id}
        result.summary='AgentMail accepted the email from '+remote.inbox+'.'
      } else {
        const cleanMessage = (item: Row) => ({
          messageId:item.message_id,threadId:item.thread_id,from:scrub(item.from),to:item.to.map(scrub),
          subject:scrub(item.subject ?? ''),receivedAt:item.timestamp,labels:item.labels.map(scrub),
          ...(a.messageId ? {text:scrub((item.extracted_text ?? item.text ?? item.preview ?? '').slice(0,12000))}
            : {preview:scrub((item.preview ?? '').slice(0,400))}),
        })
        result.data = a.messageId
          ? {inbox:remote.inbox,message:cleanMessage(remote.data)}
          : {inbox:remote.inbox,messages:remote.data.messages.map(cleanMessage),nextPageToken:remote.data.next_page_token ?? null}
        result.summary = a.messageId ? 'Read an AgentMail message.' : 'Listed AgentMail messages.'
      }
    } else if (t === 'diagnostics.issues') {
      result.data = await storedConnector(p, 'sentry', { deployment: a.deployment, since: a.since }, signal)
    } else if (t.startsWith('index.') || t.startsWith('graph.')) {
      const guard=()=>{access(p,c,t); access(p,c,'source.read'); signal.throwIfAborted()}
      const { repoIndex } = await import('./repo-index.ts')
      result.data=await repoIndex(p,c,t,a,signal,guard,projectResources)
      result.summary=t+' completed'
    } else if (t === 'knowledge.librarian') {
      const task = librarianPreparation?.task ?? p.rows(`select t.* from tasks t join segments s on s.task=t.id
        where s.id=? and t.thread=? and t.owner=?`, c.run, c.session, c.member)[0]
      if (!task) throw new KitError('stale','Ask the Librarian from an active agent task.')
      const { consultPackLibrarian } = await import('../librarian-consultation.ts')
      const library = await consultPackLibrarian(p,task,c,a.question,signal,undefined,key,source=>{
        projectResources.add(source)
        projectResources.add('knowledge.search')
        projectResources.add('source.read')
      }).catch(error=>{
        if (error instanceof JobBudgetError) throw new KitError('limited',error.message)
        throw error
      })
      result.data = library
      result.summary = library.state==='answered' ? 'The Pack Librarian answered with the available project evidence.' : library.reason
    } else if (t === 'knowledge.guide') {
      const guide = packGuide(p)
      const entries = a.entry ? guide.entries.filter(e => e.key === a.entry) : guide.entries
      if (a.entry && !entries.length) throw new KitError('stale','This guide entry changed. List the guide again.')
      for (const entry of entries) {
        if (entry.refs.length) {
          access(p,c,'source.read')
          access(p,c,'knowledge.search')
          projectResources.add('source.read')
          projectResources.add('knowledge.search')
        }
        for (const ref of entry.refs) {
          const source = getSource(p,c,ref.source,true)
          checkIndexedFile(p,c,source,ref.path,ref.hash,projectResources)
          projectResources.add(ref.source)
          result.provenance.push(ref.source+'/'+ref.path+'#'+ref.hash)
        }
        if (entry.key==='layout' || entry.group==='Code map')
          for (const id of guide.resources) {getSource(p,c,id,true);projectResources.add(id)}
        if (entry.group === 'Team memory') {
          access(p,c,'memory.search')
          projectResources.add('memory.search')
          projectResources.add(entry.key)
          for (const s of p.rows("select id from kit_sources where kind='memory'")) projectResources.add(s.id)
          result.provenance.push(entry.key+'@'+entry.version)
        }
      }
      result.data = {state:guide.state, entries:entries.map(e=>({...e,text:a.entry ? e.text : e.text.slice(0,160)}))}
      result.summary = entries.length+' Pack guide entries'
    } else if (t === 'knowledge.search' && originalVaultFormat) {
      const permitted = () => {
        if (!allowedSources(p, c).some((s) => s.id === 'vault')) deny()
      }
      permitted()
      const hits = await p.semantic.search(a.query)
      permitted()
      result.data = hits
      result.provenance = hits.map((h) => 'vault/' + h.id + '@' + h.version)
    } else if (t === 'knowledge.search') {
      const data = await search(p, c, a, signal,projectResources)
      result.data = data
      result.next = data.next
      result.summary = (data.hits.length + ' matches · ' + data.mode +
        (data.freshness ? ' · ' + data.freshness[0].note : '')).slice(0, 600)
      result.provenance = data.hits.map(
        (h) => h.source + '/' + h.path + '#' + h.hash,
      )
    } else if (t === 'source.read') {
      const s = checkSourceRead(p,c,a)
      if (a.revision) await checkTree(p,s)
      const f = await readFile(p,c,s,a.path,a.hash,projectResources),
        line = a.line ?? 1
      if (a.revision) checkSourceRead(p,c,a)
      result.data = {
        source: s.id,
        path: f.path,
        hash: f.hash,
        line,
        text: f.body
          .split('\n')
          .slice(line - 1, line + 29)
          .join('\n')
          .slice(0, 4200),
      }
      result.provenance = [s.id + '/' + f.path + '#' + f.hash]
    } else if (t === 'code.inspect')
      result.data = await inspectCode(p, c, a, signal,projectResources)
    else if (t === 'docs.lookup') result.data = await lookupDocs(p, c, a,projectResources)
    else if (t.startsWith('memory.')) {
      if (a.action === 'promote') access(p, c, 'memory.write')
      result.data = memory(p, c, t, a, key, token)
      if (t !== 'memory.search') {
        const index = p.rows(
          "select s.id from kit_sources s join kit_memory m on m.id=? where s.kind='memory' and m.visibility='shared'",
          (result.data as Row).id,
        )[0]
        if (index) queue(p, index.id)
      }
    } else if (t === 'diagnostics.query') result.data = diagnostics(p, c, a)
    else {
      const evidence: { id: string; kind: string; bytes: Buffer }[] = []
      let browserSource: Row | undefined
      try {access(p,c,'source.read');browserSource=homeSource(p,c)}
      catch(e){if(a.spec || !(e instanceof KitError))throw e}
      const receiptScope=[c.member,c.session,c.root]
      const destination=(path:string)=>hashCodingInput(JSON.stringify([settings.origin,storedWorkspace(p).homebase,path]))
      const saveDestinations=(paths:string[])=>{
        if(!browserReceipt)return
        for(const path of paths)p.run('insert or ignore into kit_browser_targets values(?,?,?,?,?)',...receiptScope,browserReceipt,destination(path))
      }
      if(a.steps?.length||a.spec){
        const fingerprint=hashCodingInput(JSON.stringify([settings.origin,settings.interactions,storedWorkspace(p).homebase,a]))
        const prior=p.rows("select token from kit_receipts where member=? and session=? and root=? and (token=? or (kind='browser.verify' and fingerprint=? and result in ('unknown','running')))",...receiptScope,token??key,fingerprint)[0]
        if(prior)throw new KitError('conflict','This preview action already has a receipt. Inspect the destination with a read-only verification before starting another attempt.')
        const receipt=token??key
        browserReceipt=receipt
        p.tx(()=>{
          p.run("insert into kit_receipts values(?,?,?,?,?,'browser.verify','running')",...receiptScope,receipt,fingerprint)
          if(a.path)saveDestinations([a.path])
        })
      }
      const browser = await verify(p, c, a, signal, (kind, bytes) => {
        if (bytes.length > 2000000)
          throw new KitError('limited', 'Browser evidence exceeded 2 MB.')
        const id = randomUUID()
        evidence.push({ id, kind, bytes })
        return id
      },browserSource,saveDestinations)
      access(p, c, t)
      signal.throwIfAborted()
      if(browserSource){
        access(p,c,'source.read')
        if(homeSource(p,c).id!==browserSource.id)deny()
        projectResources.add('source.read')
        projectResources.add(browserSource.id)
      }
      if(!browserReceipt && a.path && browser.data.status!=null && browser.data.status>=200 && browser.data.status<300)
        inspectedDestination=destination(a.path)
      p.tx(() => {
        for (const e of evidence)
          p.run(
            'insert into kit_evidence values(?,?,?,?,?,?,?)',
            e.id,
            key,
            c.member,
            c.session,
            e.kind,
            e.bytes,
            Date.now() + settings.retention * 86400000,
          )
      })
      if('verification' in browser.data){
        access(p,c,'source.read')
        getSource(p,c,browser.data.verification.source,true)
        projectResources.add(browser.data.verification.source)
      }
      rememberHealth(p,'browser.verify','ready','Verified the approved local preview.',browser.data.version,browser.data.executable,true)
      result.data = browser.data
      result.artifacts = browser.artifacts
      result.summary =
        'Preview HTTP ' +
        (browser.data.status ?? 'unknown') +
        ' · ' +
        browser.data.trace.filter((e) => /error|failed/i.test(e.event)).length +
        ' errors or failed requests'
      if('verification' in browser.data){
        result.summary=browser.data.outline+' · '+browser.data.verification.test
        if(!browser.data.verification.passed)result.outcome='failed'
      }
    }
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
function rememberHealth(p:Pack,id:CodingId,state:string,detail:string,version?:string,location?:string,used=false){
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
      if (!Object.hasOwn(catalog, resource))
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
