import type { SharingBlock } from '../goal-consultation.ts'
import { sharingDenial } from '../watering-refusals.ts'
import { isPluginRead, routeEpoch } from '../workshop/permission-routes.ts'
import { limitsWork, ownerExecution, requestedPluginRead, restrainedByBrief, restrainsChanges, sameOwnerExecution } from './owner-execution.ts'
import { takeAnswers } from '../open-questions.ts'
import { chainBriefs, heldToReading, leadLimitText, readingLimitedBy, takeLeadUpdates } from '../lead-brief.ts'
import { chainMembers } from './owner-chain.ts'
import { mayAskToMerge, ownerRequest as ownerWords } from '../authority/owner-request.ts'
import { settleBabysittingQuestions, settleUnansweredQuestions } from '../unanswered-questions.ts'
import { continueStoppedWork } from '../self-continue.ts'
import { refreshMounts } from './mount-identity.ts'
import { joinQueue, nextTurn, beginInvocation,checkToolBudget,explainFailure,parseToolInput,recordUse,settleInvocation,claimSlot } from './invocation.ts'
import { executionTool, prAction } from './contracts.ts'
import { toolHandler } from './handlers/index.ts'
import { requestedReadOnlyScope,strictestReadOnlyScope } from '../read-only.ts'
import { nativeXHandoffIntent,requestsNativeX } from '../x-dm-intent.ts'
import { connectedMessageIntent,connectedMessageRecipients,connectedRoutineIntent,connectedScheduleIntent } from '../connected-message.ts'
import { connectedAssignment,connectedMessageResult,connectionTarget,connectionRequest,type ConnectedAssignment } from '../connected-message-contract.ts'
import { currentTelegramGuestLevel,currentTelegramOwner } from '../telegram-guest-access.ts'
import { slackChannelTask,slackPairedOwner } from '../slack-channel.ts'
import { currentSlackOwnerDM } from '../slack-dm.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import { extensionEnabledFor,extensionPrincipal,extensionTool,ownerExtensionFacts } from '../extensions/registry.ts'
import type { ConnectorScope,ToolContext } from '../extensions/api.ts'
import { ownerConnectedPacks,chiefPrincipal,checkChiefStaff,chiefNativeXDestination,chiefAssignmentOrigin } from '../command-center.ts'
import { isPackResident } from '../pack-resident.ts'
import { routineHandoffOrigin } from '../chat-routines.ts'
import { sourceAccessProof } from '../work-watches.ts'
import { workProofSource } from '../work-proof.ts'
import { reviewForTask } from '../workshop/reviews.ts'
import { sentryMedia } from './sentry-mcp.ts'
import { workshopOf,workshopIdentity } from '../workshop/workspace.ts'
import { permissionsRole,permissionNotificationAuthorized, pluginReadGrant } from '../workshop/permissions-cases.ts'
import { nativeModelReview } from '../workshop/model-finding.ts'
import { registeredModelEvaluator } from '../workshop/model-evaluations.ts'
import { modelAdvisor } from '../workshop/model-advisor.ts'
import { steward } from '../workshop/steward.ts'
import { desktopPublication } from './desktop-proof.ts'
import { toolCallActivity } from './schema.ts'
import { jobToolAllowance } from '../job-budget-renewals.ts'
import { checkIssueCreateInput } from './create-issue.ts'
import { githubItemLink } from './evidence-url.ts'
import { homeSource } from './coding/local.ts'
import { codingSettings,isCoding,config as codingConfig,options as codingOptions,type CodingId } from './coding/settings.ts'
import { health as codingHealth } from './coding/dispatch.ts'
import { retireSerena } from './coding/serena.ts'
import { decideEdit } from './coding/edits.ts'
import { stopChatRoutine } from '../chat-routines.ts'
import { assignedReviewInput,checkIssueUpdateScope } from './issue-update.ts'
import { assignmentOptions, buildIssueActions, watchIssueActions, reviewActions, repairActions } from './assignment-options.ts'
import { checkHandoffHomebase, homebaseUnavailable, scopedDescription } from './assignment-limits.ts'
import { checkProjectDirectoryScope,projectDirectory,unreadableSettings,type RepositoryProvider } from './github-repository.ts'
import { reviewOnlyWatch } from '../apps/watch-review-ready.ts'
import { commandSetupError } from './computer.ts'
import { describeInputError } from './input-errors.ts'
import { packSecondContacts } from '../command-center-home.ts'
import { notificationAlpha } from '../notification-policy.ts'
import { defaultAsk,type Ask } from '../agent-therapy.ts'
import { outsideReaders } from './outside-readers.ts'
import { checkPullRequestScope } from './pull-request.ts'
import { signedInGoogle,isExternal,configureIntegration,connectionRecord,integrationSettings } from './integrations.ts'
import { checkProjectScope } from './project.ts'
import { MissingIssueLookup } from '../work-handoffs.ts'
import { authenticatedIssueHandoff,publicIssueHandoffAllowed } from '../public-issue-handoff.ts'
import { chiefConsultation,prepareConsultation } from '../goal-consultation.ts'
import { lookupPeople,lookupPeopleBindings,reviewedOwnerProfile } from '../people.ts'
import { namedTeammates,ownerCommandText } from '../consultation.ts'
import { safeProviderErrors } from '../provider-errors.ts'
import { nativeWindowObservation,scheduledWorkWatchDescription,scheduledWorkWatchInput,toolAudience,toolSpec,toolOutput,isCoreTool,packTools } from './contracts.ts'
import { requestsWindowPilot } from '../browser-intent.ts'
import { openToolAccess, toolGrantDenial } from './access.ts'
import { basename,isAbsolute,join,normalize } from 'node:path'
import { storedWorkspace } from '../pack-config.ts'
import { stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash,randomUUID } from 'node:crypto'
import { z } from 'zod'
import { type Pack } from '../store.ts'
import { councilDiscussing,councilTurn,isCouncil } from '../council.ts'
import { hearingOpen } from '../council-hearing.ts'
import { activeIssueBuild, buildLeadFor } from '../issue-builder-view.ts'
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
allowedSources,getSource,
checkIndexedFile,
checkSourceRead,
mountedRoot,
resolveIndexedPath,
queue,
tick,
cancelJob,
mount,
freshnessFact,
knownFreshness
} from './sources.ts'
import { maintainStartupMemory } from './startup-memory.ts'
import { checkCodeSource,checkDocsSource } from './workspace.ts'
import { legacySourceCards,recoverLegacySourceCards,recoverSourceWaits } from './source-recovery.ts'
import { knowledgeGraph } from './graph.ts'
import { pageLinks } from '../pages.ts'
import {
previewOrigin,
closeBrowsers,
browserInstalled,
} from './browser.ts'
import { railwayId } from '../railway-broker.ts'
import { connections,disconnect } from '../mcp-connections.ts'

type DiagnosticsBroker = (op: string, args: Row,signal?:AbortSignal) => Promise<any>
export let broker: DiagnosticsBroker | undefined
let therapyAskOverride: ((p: Pack, member: string) => Ask) | undefined
export function setTherapyAsk(override: ((p: Pack, member: string) => Ask) | undefined) { therapyAskOverride = override }
export const therapyAsk = (p: Pack, member: string) => therapyAskOverride?.(p, member) ??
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
export const queued = new Map<string,{
  p:Pack,c:Principal,tool:ToolId,abort:AbortController,source?:string,task?:string,limit:number,wake:()=>void
}>()
export function active(p: Pack, member: string) {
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
  if (care) Object.assign(care,{
    repositories: p.rows(`select distinct lower(w.repository) repository from github_watches w where w.member=?
      and not exists(select 1 from json_each(w.resources) source where source.value not in (select id from kit_sources)
        or source.value in (select resource from kit_denials where member=w.member))`,c.owner).map(row => row.repository),
    unreadable: unreadableSettings(p,care.watch),
    reviewOnly: reviewOnlyWatch(p,care.watch),
  })
  const issueBuild = activeIssueBuild(p,c.id)
  const buildLead = buildLeadFor(p,c.owner,issueBuild)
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
    for (const member of new Set([c.owner, ...(handoff ? [handoff.lead] : []), ...(c.parent ? chainMembers(p,c.id) : [])])) {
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
  const keeper = workshopOf(p) === p ? steward(p) : undefined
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
  const planRow=p.rows(`select w.kind,w.task,w.member,json_type(g.body,'$.plan') plan from page_work w join pages g on g.token=w.page where w.root=?`,c.root)[0]
  const planWork=planRow?.kind
  const workshopModelReview = !!c.parent && !!nativeModelReview(p, c.id)
  const briefs = chainBriefs(p,c.id)
  const held = heldToReading(briefs)
  const ownScope = strictestReadOnlyScope(
    workshopModelReview ? 'task' : undefined,
    ...(execution?.updates.map(update=>requestedReadOnlyScope(update.text)) ?? []),
    ...(execution?.answers.map(answer=>requestedReadOnlyScope(answer)) ?? []),
    root.read_only_scope ?? requestedReadOnlyScope(root.objective),
    chiefReadOnly && (chiefReadOnly.scope === 'workspace' ? 'workspace' : 'task'),
    schedule && (schedule.read_only_scope ?? requestedReadOnlyScope(schedule.objective)),
  )
  const scope = strictestReadOnlyScope(held ? 'task' : undefined, ownScope)
  const leadLimit = ownScope === 'task' ? undefined : readingLimitedBy(briefs) ??
    (execution && restrainedByBrief(execution) ? briefs.find(({note}) => note && limitsWork(note))?.lead : undefined)
  const readOnlyRole = teammateChoiceReview || telegram?.level==='read' || schedule?.leadTask === c.id && !!schedule?.watch ||
    !!p.rows("select 1 from events where task=? and author='owner' and kind='text' and json_extract(body,'$.groupCheckIn')=1",c.id).length ||
    // A read-only step stays read-only through every handoff below it.
    !!p.rows(`with recursive up(id) as (select ? union select t.parent from up join tasks t on t.id=up.id where t.parent is not null)
      select 1 from up join consultation_steps s on s.child=up.id and s.read_only=1 limit 1`,c.id).length
  return {
    planReportTask: planRow?.plan === 'object' && planRow.task === c.id && planRow.member === c.owner ? c.id : undefined,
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
    ownerRestraint: !!execution && restrainsChanges(execution),
    leadLimit,
    ownerMerge: !telegram && !c.grouped && !care && !issueBuild && !batchReview && !batchRepair && mayAskToMerge(ownerWords(p,c),!!schedule),
    pluginRead,
    reviewApps: workshopOf(p) === p && !!p.rows("select 1 from improvement_reviews r join dexter_review_access a on a.task=r.task where r.task=? and json_array_length(r.snapshot,'$.apps')>0",c.id).length,
    reviewId: workshopOf(p) === p ? reviewForTask(p,c.id) : undefined,
    dexter: workshopOf(p) === p && workshopIdentity(p)?.dexter === c.owner,
    modelAdvisor: meter?.member === c.owner && meter?.thread === c.thread,
    steward: keeper?.member === c.owner && keeper?.thread === c.thread,
    workshopCrew: workshopOf(p) === p && !telegram && !care && !issueBuild && !batchReview && !batchRepair && !isCouncil(p,c.thread) &&
      !p.rows('select 1 from public_issue_handoffs where child=?',c.id).length && !p.rows('select 1 from app_build_assignments where task=?',c.id).length &&
      !outsideReaders(p,c.root),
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
        ...(c.parent ? chainMembers(p,c.id) : []),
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
      const lately = c.parent && !held ? readingLimitedBy(chainBriefs(p,c.id)) : undefined
      if (lately) throw new KitError('denied',limitAdded(lately),'context')
      const now = execution && ownerExecution(p,c,!!schedule)
      if (now && !restrainsChanges(execution) && restrainedByBrief(now))
        throw new KitError('denied',limitAdded(chainBriefs(p,c.id).find(({note}) => note && limitsWork(note))?.lead ?? 'Your lead'),'context')
      if (execution && !sameOwnerExecution(execution,now))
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

const freshRequest = 'The owner can send a new request that names the teammate and the work, such as “Assign Robin to review the release notes”, '
const sharingBlocks: Record<SharingBlock, string> = {
  empty: 'Blocked by: no work described in the request. ' + freshRequest + 'in one message.',
  chief: 'Blocked by: no usable owner request behind this Chief assignment. ' + freshRequest + 'to Chief or directly in this Pack.',
}

function consultationContextError(p: Pack, c: Principal) {
  const scope = c.consultationScope
  if (scope?.kind === 'restricted')
    return new KitError('denied',sharingDenial + (scope.block ? ' ' + sharingBlocks[scope.block] : ''),'context','request-context')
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
export function prInterfaceAllowed(c: Principal, id: ToolId) {
  const action = prAction(id)
  if (!action || action === 'inspect') return true
  if (c.batchReview && !reviewActions.includes(action) || (c.batchRepair || c.care) && !repairActions.includes(action)) return false
  if (c.readOnlyScope === 'task' && action !== 'check') return false
  if (c.telegramOwnerRepository) {
    if (c.readOnlyTask) return false
    if (!c.connectorOperator) return c.privateAccess && !!c.connectorPublisher && action !== 'update'
  }
  return true
}

// The same work without its lead's limit. It only decides which explanation a refusal gives.
const withoutLimit = (c: Principal): Principal =>
  ({...c,readOnlyScope:undefined,readOnlyTask:false,readOnlyRole:false,ownerRestraint:false})

export function checkAccessPolicy(p:Pack,c:Principal,t:ToolId,input?:Row) {
  if (!prInterfaceAllowed(c, t))
    throw new KitError('denied', c.leadLimit && prInterfaceAllowed(withoutLimit(c), t) ? leadLimitText(c.leadLimit) : t+' is unavailable in this assignment.','context')
  const action = prAction(t)
  if (action) {
    t = executionTool(t)
    if (input) input = { ...input, action }
  }
  if (c.authenticatedIssue && !publicIssueHandoffAllowed(p,c.authenticatedIssue.child))
    throw new KitError('denied','The issue handoff scope is no longer authorized.','grant')
  if (!isCoreTool(t) && !extensionEnabledFor(p,t.split('.',1)[0]))
    throw new KitError('denied',t+' is not enabled for this Pack.','grant')
  if (input) checkHostAction(c,t,input)
  if((isCoding(t) || t === 'slack.channel' || t === 'slack.post' || t === 'pages.access' || t === 'connections.send' || t === 'desktop.app' || t === 'computer.terminal' || t === 'computer.chrome' || t === 'computer.window' || !!extensionTool(t)?.spec.newestRunOnly) && c.actor==='agent' && !p.rows('select 1 from segments s where s.id=? and s.thread=? and not exists(select 1 from segments later where later.task=s.task and later.thread=s.thread and later.rowid>s.rowid)',c.run,c.session).length)
    throw new KitError('stale','A newer run owns this task. Use its current tool session.')
  if (!sessionAllows(c, t)) {
    if (t === 'team.consult') {
      const blocked = consultationContextError(p,c)
      if (blocked) throw blocked
    }
    if (c.leadLimit && sessionAllows(withoutLimit(c), t)) throw new KitError('denied', leadLimitText(c.leadLimit), 'context')
    const next = t === 'slack.dm'
      ? 'Nothing was sent by this call. Ask the owner to request the DM in the agent’s personal chat, naming the recipient and the material to send. Check prior delivery before sending; do not change grants.'
      : t === 'computer.chrome' || t === 'computer.terminal' || t === 'desktop.app' || t === 'computer.window'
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
export function verifyPermissionInvocation(p:Pack,resource:string,member:string|undefined,invocation:string|undefined,repairAt:number):Row {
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

/** Answers the owner gave while this run was working. One can approve a merge, so read that approval again. */
export function newOwnerAnswers(p: Pack, c: Principal) {
  if (c.actor !== 'agent' || c.council || !c.run) return
  const task = p.rows(`select t.* from segments s join tasks t on t.id=s.task join cards k on k.task=t.id
    where s.id=? and t.state='running' and k.state in ('submitted','cancelled') and json_extract(k.answer,'$.unread')=1 limit 1`,c.run)[0]
  if (!task) return
  try { c.guard() } catch { return }
  return p.tx(() => {
    c.ownerMerge = agentPrincipal(p,task as Parameters<typeof agentPrincipal>[1],c.run!).ownerMerge
    return takeAnswers(p,c.run!)
  })
}

/** Wording the lead added while this run was working. A new limit stops the run at its guard instead. */
export function newLeadWording(p: Pack, c: Principal) {
  if (c.actor !== 'agent' || c.council || !c.run) return
  const task = p.rows("select t.id from segments s join tasks t on t.id=s.task where s.id=? and t.state='running' and t.parent is not null",c.run)[0]
  if (!task) return
  try { c.guard() } catch { return }
  return p.tx(() => takeLeadUpdates(p,task.id))
}
const limitAdded = (lead: string) => lead+' just added a limit to this job, so this run stops here. End your turn with what you have.'

export type DesktopImageReceipt = { tool: 'computer.window' | 'computer.chrome'; invocation: string; ref: string }

// A command needs an owner message in this chat, or a directive that reached this
// task through Chief or a teammate. The guard rebuilds that chain at the time of use.
export function ownerCommand(p: Pack, c: Principal, denied: string) {
  const here = p.rows(`select 1 from segments s join events e on e.task=s.task and e.thread=s.thread
    where s.id=? and s.thread=? and e.author='owner' and e.kind='text' limit 1`, c.run, c.session).length
  if (here || !c.ownerExecution) return ownerRequest(p,c,denied)
  c.guard()
  // Read the directive again: the owner may have added a limit since this turn started.
  const task = p.rows('select t.* from segments s join tasks t on t.id=s.task where s.id=? and s.thread=?', c.run, c.session)[0]
  const execution = task && ownerExecution(p, task, !!c.scheduled)
  if (!execution) throw new KitError('denied', denied, 'context')
  if (restrainsChanges(execution))
    throw new KitError('denied', c.leadLimit ? leadLimitText(c.leadLimit) : 'The owner limited changes for this work, so its command line is off here. Use an inspection tool or return the finding.', 'context')
}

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
  const description = scopedDescription(c, id, d.description)
  const scopeActions = (c.readOnlyScope === 'task' || id==='github.issue_update' && c.workHandoff && c.ownerExecution && !c.prReview) && (readOnlyActions[id as ToolId] ?? extensionTool(id)?.spec.readOnlyActions)
  return {...d,description,input:assignmentOptions(c, id, input, scopeActions || undefined)}
}

export function discover(p: Pack, c: Principal) {
  c.guard()
  return packTools(p, true).map(([id, d]) => ({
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
    enabled: (!isExternal(id) || !!p.rows('select 1 from kit_integrations where tool=?',id).length) && !p.rows('select 1 from kit_disabled where tool=?', executionTool(id)).length,
    allowed: prInterfaceAllowed(c, id) && sessionAllows(c, executionTool(id)) && (id!=='computer.terminal' || !terminalWorkspaceDenied(p,c)) && !p.rows(
      'select 1 from kit_denials where resource=? and member in(select value from json_each(?))',
      executionTool(id),
      JSON.stringify(toolAudience(c,executionTool(id))),
    ).length,
  }))
}
export function diagnostics(p: Pack, c: Principal, a: Row) {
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
export async function withIssueLookup<T>(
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

export function consultInputHint(c: Principal, error: z.ZodError) {
  const topicTooLong = error.issues.some(issue => issue.code === 'too_big' && issue.path.at(-1) === 'topic')
  if (topicTooLong && c.privateAccess && !c.scheduled && !c.issueBuild)
    return ' Shorten topic and attach reports with replyId or contextReplyId. The owner’s messages are sent with every handoff.'
  return ' For a build dependency, retry with the backlog lead as member, the assigned issue URL as topic, and focus=constraint for a scope question.'
}

// These are local assignment decisions. Preflight and execution evaluate the same
// arguments, including the host-owned destination normalization, without provider calls.
export function checkHostAction(c: Principal, t: ToolId, a: Row) {
  checkReadOnlyAction(c,t,a)
  if (t === 'team.consult') checkHandoffHomebase(c, a)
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
      if (!(target.kind==='PR' ? action==='review' : (action==='comment' || action==='close' && !('mode' in github.app))))
        throw new KitError('denied','From Slack, publish a review on a pull request or a comment on an issue.','context')
      if (!github.targets.includes(target.url))
        throw new KitError('denied',`The Slack request does not name ${target.kind} #${target.number}. Ask the requester to reply with that number and tag you, then publish.`,'context')
      if ('mode' in github.app && !github.several && new Set(github.targets.map(url=>url.split('/').at(-1))).size!==1)
        throw new KitError('denied','The Slack request names more than one item. Ask the requester to reply with the one number to publish on and tag you.','context')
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
      !buildIssueActions.includes(action) || (action==='comment' && target?.url!==c.issueBuild.url))
      throw new KitError('denied','Inspect the assigned repository or comment on the exact build issue.','context')
  }
  if (c.batchReview && t==='github.pull_request' &&
      (githubItemLink(a.target)?.url!==c.batchReview.url || !reviewActions.includes(a.action ?? 'inspect') ||
      ((a.action==='check') && (a.edits || a.formatPaths || a.reuseDraft || a.revision!==c.batchReview.head))))
    throw new KitError('denied','Inspect the assigned pull request or check its reviewed head without edits.','context')
  if (c.batchRepair && t==='github.pull_request' &&
      (githubItemLink(a.target)?.url!==c.batchRepair.url || !repairActions.includes(a.action ?? 'inspect') ||
      (['check','update'].includes(a.action) && a.revision!==c.batchRepair.head)))
    throw new KitError('denied','Inspect, check or update the assigned pull request at its repair head.','context')
  if (t === 'github.watch' && (!c.privateAccess || c.goalRecipient) && !(a.action === 'start' && a.watcher) && !(a.action === 'merge_when_ready' && c.ownerMerge))
    throw new KitError('denied','Start a watch with a named assignee from this shared assignment.','context')
  if (c.chiefOfStaffHandoff) {
    const {name,alpha,alphaMember} = c.chiefOfStaffHandoff
    const watcher = typeof a.watcher === 'string' ? a.watcher.trim().toLowerCase() : ''
    if (t === 'github.watch' && a.action === 'start' && (!watcher || watcher === alpha.toLowerCase() || watcher === alphaMember))
      throw new KitError('denied',`Hand this watch to ${name}, your Chief of Staff: start it with watcher=${name}, or use team.consult mode=assign including what to watch and the finish condition.`,'context')
  }
  if (c.care) {
    const pr = githubItemLink(c.care.url)!
    // A watch may read any item in the repositories its agent watches. Writes stay on its own pull request.
    const readable = (repo?: string) => !!repo && (repo === pr.repo || !!c.care!.repositories?.includes(repo))
    const action = a.action ?? 'inspect'
    const read = t === 'github.issue_update' && ['inspect','diff'].includes(action) || t === 'github.pull_request' && action === 'inspect'
    if (t === 'github.issues') {
      if (!a.author && !a.kind && !a.label && !a.triage && !a.cursor) a.number ??= pr.number
      a.expectedRepository = pr.repo
    }
    // Delegated work on another item would write to it through a teammate.
    if (t === 'team.consult' && [a, ...(a.additional ?? [])].some((handoff: Row) => [handoff.issueTarget, handoff.reviewTarget]
      .some(item => item && githubItemLink(item)?.url !== pr.url)))
      throw new KitError('denied','Hand off work only for the pull request assigned to this watch.','context')
    if (['github.pull_request','github.issue_update','github.watch'].includes(t)) {
      // Naming a base reads that branch of the repository instead of the pull request.
      const branch = read && t === 'github.pull_request' && !!a.base && !a.target
      if (read && !branch) a.target ??= c.care.url
      const short = read && t === 'github.pull_request' && /^#([1-9]\d{0,8})$/.exec(String(a.target).trim())?.[1]
      if (short) a.target = 'https://github.com/'+pr.repo+'/pull/'+short
      const target = githubItemLink(a.target)
      const listAssignment = t === 'github.watch' && a.action === 'list'
      if (read ? !branch && !(t === 'github.issue_update' ? readable(target?.repo) : target?.repo === pr.repo) : !listAssignment && target?.url !== pr.url)
        throw new KitError('denied',read ? 'Read issues and pull requests in the watched repository, using their full URL.' : 'Use the exact pull request assigned to this watch.','context')
      if (t === 'github.watch' && !['list','report','rerun_failed'].includes(a.action)) throw new KitError('denied','List, report or retry a verified failed run on the assigned watch.','context')
      if (t === 'github.pull_request' && !repairActions.includes(a.action ?? 'inspect')) throw new KitError('denied','Inspect, check or update the assigned pull request.','context')
      if (t === 'github.issue_update' && !watchIssueActions.includes(action)) throw new KitError('denied','Inspect, diff, comment or resolve a thread on the assigned pull request.','context')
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

function homebaseRoute(a: Row) {
  const args: string[] = Array.isArray(a.args) ? a.args.map(String) : []
  if (a.command !== 'git') return ' If the check needs this Mac or the homebase itself, report it as unverified and say that an owner chat assignment can run it.'
  if (args[0] === 'grep') return ' To search code, use knowledge.search. To read a file at an exact commit, use github.repository with revision and path.'
  if (['show','cat-file','ls-tree'].includes(args[0])) return ' To read a file or folder at an exact commit, use github.repository with revision and path.'
  return ' For branch heads, commits and pull request changes, use github.repository or github.pull_request with action=inspect.'
}

export function checkCommandSource(p: Pack,c: Principal,t: ToolId,a: Row) {
  const patch = t === 'workspace.edit'
  if (patch) access(p,c,'computer.run')
  const pinned = !!(a.files || a.source)
  if (a.source && !a.files)
    throw new KitError('failed','source is the ID of an indexed source and only works together with files. To run in the live homebase, use location=workspace and leave source out. It is not a separate copy.')
  if (!!a.files !== !!a.source || (pinned && a.location === 'workspace'))
    throw new KitError('failed','Use source and revision-pinned files together in the temporary directory.')
  const direct = hasWorkspaceSession(c)
  const useWorkspace = patch || a.location === 'workspace' ||
    (!a.location && !pinned && direct && !!storedWorkspace(p).homebase)
  if (!useWorkspace && !pinned) return {useWorkspace,source:undefined}
  if (useWorkspace && !direct)
    throw new KitError('denied',homebaseUnavailable + homebaseRoute(a),'context')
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
  const root=await projectDirectory(p,c,{directory},resources,true)
  return {source,root,directory}
}

export async function checkAction(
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
    const interfaceTool = toolId(args.tool)
    const id = executionTool(interfaceTool)
    access(p, c, interfaceTool)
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
    const schema = id === 'work.watch' && c.workWatch ? scheduledWorkWatchInput : toolSpec(interfaceTool).input
    const parsed = schema.safeParse(args.input ?? {})
    if (!parsed.success)
      return {
        status: 'needs_input',
        reason: describeInputError(schema,parsed.error) + (id === 'team.consult' ? consultInputHint(c, parsed.error) : ''),
      }
    const action = prAction(interfaceTool)
    const input: Row = action ? { ...parsed.data, action } : parsed.data
    checkHostAction(c,id,input)
    if (id === 'apps.invoke' && c.readOnlyScope === 'task') {
      const {checkAgentAppInvocation} = await import('../apps/runtime.ts')
      try { checkAgentAppInvocation(p,c,parsed.data) }
      catch (error) {
        if (error instanceof KitError) throw error
        throw new KitError('setup_required',scrub(String((error as Error).message)))
      }
    }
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
    if (id === 'github.repository' || id === 'npm.trust' || id === 'workspace.push' || id === 'github.run_workflow') {
      if (id === 'workspace.push') access(p,c,'source.read')
      checkProjectDirectoryScope(p,c,input,new Set())
    }
    if (id === 'github.pull_request') {
      checkPullRequestScope(p,c,input)
      checkProjectDirectoryScope(p,c,input,new Set())
      if (input.desktopProof) {
        access(p,c,'desktop.verify')
        access(p,c,'source.read')
        desktopPublication(p,c,input.desktopProof,homeSource(p,c).id)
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

export type { InvokeState } from './invocation.ts'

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
  const abort = new AbortController()
  const waiting = AbortSignal.any([abort.signal, ...(parent ? [parent] : [])])
  const allowance = jobToolAllowance(p,c.root)
  const interfaceTool = toolId(id)
  const inv = beginInvocation({ p, c, tool: executionTool(interfaceTool), interfaceTool, input, signal: waiting, token, originalVaultFormat, librarianPreparation, repositoryProvider }, allowance)
  const { key, tool: t, result } = inv
  try {
    access(p, c, interfaceTool)
    checkToolBudget(inv, allowance)
    joinQueue(inv, abort, waiting)
    while (!claimSlot(inv, abort, waiting)) await nextTurn(inv)
    parseToolInput(inv)
    if (await toolHandler(t)(inv) === 'settled') return result
    await recordUse(inv)
  } catch (e) {
    explainFailure(inv, e)
  } finally {
    running.delete(key)
    queued.delete(key)
    settleInvocation(inv)
  }
  return {...envelope.parse(result), ...((result.outcome==='ok' || (t==='computer.chrome' && !!inv.desktopReadback && result.outcome==='unknown')) && inv.visualImage ? {visualImage:inv.visualImage} : {})}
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
    // Finding a search model changes nobody's access, so open app views and waiting approvals stay valid.
    if (changed)
      for (const source of p.rows('select id from kit_sources'))
        queue(p, source.id)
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
    } else if (t.category === 'Team' && id !== 'team.den' && id !== 'team.access' && id !== 'routine.chat' && id !== 'chat.suggest_actions') {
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
      ...Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'input' && k !== 'output')),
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
  if (action === 'toolkitConnections') return connections(p)
  if (action === 'toolkitDisconnect') {
    await disconnect(p,z.uuid().parse(a.id),broker)
    return connections(p)
  }
  if (action === 'toolkitDisallow') {
    p.run('delete from mcp_allowed where connection=? and tool=?',z.uuid().parse(a.id),z.string().max(200).parse(a.tool))
    return connections(p)
  }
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
    if (prAction(resource)) throw Error('Manage access to these PR interfaces through the github.pull_request grant.')
    if (a.member) {
      active(p, a.member)
      if (!isCoreTool(resource) && !extensionTool(resource))
        p.one('select id from kit_sources where id=?', resource)
      if (yes)
        openToolAccess(p, resource, String(a.member))
      else
        p.run(
          'insert or ignore into kit_denials values(?,?)',
          a.member,
          resource,
        )
    } else {
      toolId(resource)
      if (yes) openToolAccess(p, resource)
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
        budget: z.number().int().min(1).max(512),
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
    settleBabysittingQuestions(p, now)
    continueStoppedWork(p, now)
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
    if (!p.rows("select 1 from kit_jobs where state in ('queued','running') limit 1").length)
      void maintainStartupMemory(p)
    await recoverSourceWaits(p, task => agentPrincipal(p,p.one('select * from tasks where id=?',task),'').audience)
  })
}
