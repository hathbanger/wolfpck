import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Pack } from '../store.ts'
import { chiefIntakeSource } from '../chief-intake.ts'
import { chiefPrincipal, chiefReviewLead } from '../command-center.ts'
import { packAlphaContacts } from '../command-center-home.ts'
import { storedIntakeFiles } from '../chat-uploads.ts'
import { conversationHasUnconfirmedEffects, trackConversationWork } from '../conversation-work.ts'
import { goalForTask, signalOwnerGoal } from '../durable-goals.ts'
import { buildInfo } from '../version.ts'
import { approvedPeopleInPack, lookupPeopleBindings } from '../people.ts'
import { currentTelegramOwner, inspectPermissionGuest, type TelegramGuestLevel } from '../telegram-guest-access.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import { currentSlackOwnerDM } from '../slack-dm.ts'
import { slackChannelTask, slackPairedOwner } from '../slack-channel.ts'
import { connectionRequest, connectionTarget, connectionResolution, connectedMessageResult, type ConnectionRequest } from '../connected-message-contract.ts'
import { isPluginRead, selfAccessRequest, ownerRoutes, requestsRoutes, routeEpoch, selectedRoutes, pluginReads } from './permission-routes.ts'
import { KitError, packTools, scrub, readOnlyEffects, type Principal, type Row } from '../toolkit/contracts.ts'
import { permissionsResident } from './permissions-resident.ts'
import { workshopOf, workshopPack, workshopPacks } from './workspace.ts'
import { workshopEngineer } from './watch-engineering.ts'
import { ownerExecution, privateOwnerRequest } from '../toolkit/owner-execution.ts'
import { toolGrantDenial } from '../toolkit/access.ts'

export type PermissionsRole = 'owner' | 'alpha' | 'resident' | 'requester' | 'observer'
type Broker = (op:string,args:Row,signal?:AbortSignal)=>Promise<any>
type RepairTool = (p:Pack,input:Row)=>Promise<unknown>
export type VerifyPermission = (p:Pack,resource:string,member:string|undefined,invocation:string|undefined,repairAt:number)=>Row
const stableId = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  .replace(/^(.{8})(.{4})(.{3})(.{3})(.{12}).*$/,'$1-$2-4$3-8$4-$5')
const fail = (message:string):never => { throw new KitError('denied',message,'context') }

export function permissionsRole(p:Pack,task:Row):PermissionsRole|undefined {
  const w=workshopOf(p)
  if (!w || task.parent || !task.thread || !task.owner) return
  const resident=permissionsResident(w)
  if (!resident) return
  if (p===w && task.owner===resident.member && task.thread===resident.thread) return 'resident'
  if (chiefPrincipal(p,task)) return 'owner'
  {
    const alpha=packAlphaContacts(p).alpha
    if (alpha && alpha.member===task.owner) {
      if (alpha.thread===task.thread) return 'alpha'
      const telegram=telegramTaskScope(p,task.root)
      const slack=p.rows(`select s.team,s.home,e.id origin,coalesce(json_extract(e.body,'$.requestKey'),e.id) key from slack_conversations s
        join events e on e.thread=s.thread and e.author='owner' and e.kind='text' and e.task=?
        where s.thread=? and s.home=? and json_extract(e.body,'$.slackOwnerDM')=1 order by e.rowid desc limit 1`,task.id,task.thread,alpha.thread)[0]
      const channel=slackChannelTask(p,task.root)
      if (telegram && telegram.member===alpha.member && currentTelegramOwner(p,telegram) ||
          slack && currentSlackOwnerDM(p,slack as NonNullable<Principal['slackOwnerDM']>) ||
          channel?.policy && channel.scope.thread===alpha.thread && slackPairedOwner(p,channel.scope)) return 'alpha'
    }
  }
  if (privateOwnerRequest(p,task.id)) return 'requester'
}

/** Let an Alpha resolve a named Latch request through the Workshop tool. */
export function addressesPermissionsResident(p:Pack,thread:string,member:string,address:string) {
  const w=workshopOf(p)
  const resident=w && permissionsResident(w)
  const alpha=resident && packAlphaContacts(p).alpha
  if (!w || !resident || alpha?.thread!==thread || alpha.member!==member) return false
  const name=String(w.one('select name from active_agents where id=?',resident.member).name)
  return address.slice(0,name.length).toLowerCase()===name.toLowerCase() && /^(?:$|[\s,:?!])/u.test(address.slice(name.length))
}

/** Route an access-repair directive into tracked work before a fast chat reply can consume it. */
export function permissionWorkIntent(p:Pack,thread:string,text:string) {
  const w=workshopOf(p)
  const resident=w && permissionsResident(w)
  if (!resident) return false
  if (p===w && thread===resident.thread) return true
  if (requestsRoutes(text)) return true
  if (packAlphaContacts(p).alpha?.thread!==thread) return false
  return /\b(?:permission|permissions|access|grant|grants|authorization|authorisation)\b/i.test(text) &&
    /\b(?:blocked|denied|fix|restore|repair|enable|disable|revoke|remove|investigate|debug|check|retry|friction|can['’]t|cannot)\b/i.test(text) ||
    /\bLatch\b/i.test(text) && /\b(?:ask|tell|have|send|route|contact|consult)\b/i.test(text)
}

export const alphaOwnershipGuidance = '\nAs Pack Alpha, own the requested outcome. On follow-ups, check prior work and workshop.permissions cases before asking for another inspection. Look for a direct route first with tools.find and toolkit.check. Use team.access for disabled tools. For a requested remote integration, check mcp.connect and use its official endpoint in the original private job. Leave sign-in to the owner, then verify the installed tools with a safe read. When a capability is missing, use the existing owner request to assign the work and track its receipt. A closed inspection with a blocker returns to your job once. If a reproduced Wolfpack defect still needs engineering, use workshop.permissions escalate with that returned case and sanitized evidence. Keep status-only requests informational. Respect stops and check for work already under way. Report what you verified and any exact step only the owner can take.'

export const permissionsRequestGuidance = '\nWhen permission or access friction blocks work, use workshop.permissions request to bring in the Workshop permissions specialist. Pass the affected Pack, subject and relevant evidence from the owner’s request when known. Latch can inspect actual grants, repair authorized access and verify follow-up without asking the owner to repeat the request. Use status for the tracked case. A request receipt confirms intake by Latch. Describe engineering work as assigned only when status includes an escalation receipt. Latch can only inspect an inspection-only case. For Open routes or Close routes, use workshop.permissions request without resource, recipient or scope. The server binds the exact owner selection. For a live plugin catalog or installed inventory blocker, the owner can send Open routes workshop.plugin_catalog, workshop.plugin_inventory for <agent> in Workshop. Ordinary work stays with this Pack.'

export function installPermissionCases(w:Pack) {
  w.db.exec(`create table if not exists workshop_permission_cases(
    id text primary key, source_pack text not null, source_task text not null, source_thread text not null,
    source_member text not null, source_root text not null, source_event text, authority text not null,
    mode text not null, original text not null, request text not null, target_pack text,
    recipient text, task text not null references tasks, created integer not null, target_member text, blocker text, target_resource text, target_routes text, target_kind text, target_change text, target_invocation text, target_scope text, target_guest_user text, target_guest_scope text, contact_authorized integer not null default 0,
    unique(source_pack,source_task));
  create table if not exists workshop_permission_repairs(
    id text primary key, case_id text not null references workshop_permission_cases,
    kind text not null, pack text not null, subject text not null, resource text not null,
    desired text not null, before_state text not null, after_state text, state text not null,
    summary text, guest_user text, guest_scope text, created integer not null, verification text);
  create table if not exists workshop_plugin_reads(
    member text not null references agents, resource text not null, case_id text not null references workshop_permission_cases,
    epoch integer not null, primary key(member,resource)
  );
  create table if not exists workshop_permission_escalations(
    case_id text primary key references workshop_permission_cases, task text not null references tasks, reason text not null
  );
  create table if not exists workshop_permission_notifications(
    case_id text primary key references workshop_permission_cases,
    origin text not null unique, recipient text not null, contact_id text, contact_version integer,
    target text not null, body text not null, state text not null, receipt text, reference text,
    created integer not null, sent_at integer, reason text
  );`)
  // The resident and first case schema may already have been deployed. Preserve existing receipts.
  const columns=new Set(w.rows('pragma table_info(workshop_permission_cases)').map(column=>column.name))
  const additions:Record<string,string>={target_resource:'text',target_routes:'text',target_kind:'text',target_change:'text',target_invocation:'text',target_scope:'text',target_guest_user:'text',target_guest_scope:'text',contact_authorized:'integer not null default 0',reported_resource:'text',reported_member:'text',retry_build:'text',repaired:'integer',retried:'integer',alpha_build:'text',alpha_at:'integer',alpha_return:'text',alpha_report_answer:'text'}
  for (const [name,definition] of Object.entries(additions)) {
    if (!columns.has(name)) w.db.exec(`alter table workshop_permission_cases add column ${name} ${definition}`)
  }
  if (!columns.has('alpha_return')) w.run("create index if not exists pending_alpha_returns on workshop_permission_cases(alpha_return) where alpha_return in ('waiting','engineering','engineering_blocked','engineering_returned')")
  if (!columns.has('target_scope')) {
    w.run(`update workshop_permission_cases set target_scope='member' where target_member is not null`)
    // Legacy cases can be inspected; fresh case authority is required for new outreach.
    w.run(`update workshop_permission_cases set target_resource=(select resource from workshop_permission_repairs where case_id=workshop_permission_cases.id order by rowid limit 1),
      target_kind=(select kind from workshop_permission_repairs where case_id=workshop_permission_cases.id order by rowid limit 1),
      target_change=(select json_object('enabled',json(case when json_extract(desired,'$.enabled')=1 then 'true' else 'false' end),'level',json_extract(desired,'$.level')) from workshop_permission_repairs where case_id=workshop_permission_cases.id order by rowid limit 1)
      where exists(select 1 from workshop_permission_repairs where case_id=workshop_permission_cases.id)`)
  }
  if (!w.rows('pragma table_info(workshop_permission_repairs)').some(column=>column.name==='verification'))
    w.db.exec('alter table workshop_permission_repairs add column verification text')

}

function currentTask(p:Pack,c:Principal) {
  c.guard()
  const task=p.rows(`select t.* from tasks t join segments s on s.task=t.id and s.thread=t.thread
    where s.id=? and t.thread=? and t.owner=? and t.root=? and t.state='running'
      and not exists(select 1 from segments newer where newer.task=t.id and newer.rowid>s.rowid)`,c.run,c.session,c.member,c.root)[0]
  if (task && c.permissionsRole==='observer' && c.ownerExecution && ownerExecution(p,task,!!c.scheduled)?.delegated)
    return {task,role:c.permissionsRole}
  if (!task || task.parent || !c.privateAccess || c.telegramGuestLevel || c.workHandoff || c.goalRecipient || c.council || c.reviewId || c.care || c.monitorAssist || c.appDraft || c.issueBuild || c.batchReview || c.batchRepair)
    return fail('Use a current private owner or Pack Alpha permission assignment.')
  const role=permissionsRole(p,task)
  if (!role || role!==c.permissionsRole) return fail('The permission specialist or requesting Alpha is no longer available.')
  return {task,role}
}

function exactPack(w:Pack,value:string):Pack {
  const exact=workshopPack(w,value)
  if (exact) return exact
  const matches=workshopPacks(w).filter(p=>String(p.one('select name from pack').name).toLowerCase()===value.trim().toLowerCase())
  if (matches.length!==1) return fail('Choose the exact Pack from the permission directory.')
  return matches[0]
}

function sourceCaseValid(w:Pack,row:Row) {
  const p=workshopPack(w,row.source_pack)
  if (!p) return false
  if (row.authority==='observer') {
    const source=p.rows(`select t.*,exists(select 1 from chat_routine_ticks x join tasks lead on lead.id=x.task where lead.root=t.root) scheduled
      from tasks t join active_agents a on a.id=t.owner join roots r on r.id=t.root
      where t.id=? and t.thread=? and t.owner=? and t.root=? and r.cancelled=0 and t.state!='cancelled'`,
      row.source_task,row.source_thread,row.source_member,row.source_root)[0]
    return !!source && row.mode==='inspect' && row.target_pack===p.id && row.target_member===source.owner &&
      !toolGrantDenial(p,'workshop.permissions',[source.owner]) && !!ownerExecution(p,source,!!source.scheduled)?.delegated
  }
  const source=p.rows(`select t.* from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread and h.owner=t.owner
    join active_agents a on a.id=t.owner where t.id=? and t.thread=? and t.owner=? and t.root=?
      and r.cancelled=0 and t.state!='cancelled' and t.parent is null and h.peer is null`,row.source_task,row.source_thread,row.source_member,row.source_root)[0]
  if (!source) return false
  if (row.authority==='requester' && (row.target_pack!==p.id || row.target_member!==source.owner ||
      privateOwnerRequest(p,source.id)?.id!==row.source_event ||
      p.rows('select 1 from conversation_instructions where task=?',source.id).length ||
      p.rows("select 1 from kit_disabled where tool='workshop.permissions' union all select 1 from kit_denials where member=? and resource='workshop.permissions'",source.owner).length)) return false
  if (row.authority==='alpha' && permissionsRole(p,source)!=='alpha') return false
  if (row.authority==='owner' && !['owner','resident'].includes(permissionsRole(p,source)??'')) return false
  if (row.target_routes && !p.rows(`select 1 from events where id=? and author='owner' and json_extract(body,'$.text')=?
    and (json_extract(body,'$.ownerReportAuthorized')=1 or json_extract(body,'$.nativeOwnerAnswer')=1 or json_type(body,'$.chiefIntake')='object')`,row.source_event,row.original).length) return false
  if (row.source_event && !p.rows(`select 1 from events e where e.id=? and e.task=? and e.thread=? and (e.author='owner' or e.author='system' and json_type(e.body,'$.slackRequester')='object') and e.kind='text'
    and not exists(select 1 from hidden_messages h where h.event=e.id)`,row.source_event,row.mode==='inspect' && chiefReviewLead(p,row.source_task) || row.source_task,row.source_thread).length) return false
  return true
}

// A deny-list alone cannot represent an owner opt-in. A later revocation
// increments kit_epoch, so re-enabling a general Toolkit switch cannot revive it.
export function pluginReadGrant(w:Pack,member:string,resource:string):string|undefined {
  if (!isPluginRead(resource) || workshopOf(w)!==w || !w.rows("select 1 from sqlite_schema where type='table' and name='workshop_plugin_reads'").length) return
  const row=w.rows(`select c.* from workshop_plugin_reads g join workshop_permission_cases c on c.id=g.case_id
    where g.member=? and g.resource=? and g.epoch=? and c.target_member=g.member and c.target_pack=?
      and c.mode='repair' and c.authority in ('owner','requester') and c.target_routes is not null`,member,resource,routeEpoch(w,member,resource),w.id)[0]
  if (row && sourceCaseValid(w,row)) return row.id
}

export function recordPluginRead(w:Pack,member:string,resource:string,grant:string,receipt:string,ok:boolean) {
  if (pluginReadGrant(w,member,resource)!==grant) return
  const row=w.rows(`select c.*,r.id repair,r.subject from workshop_plugin_reads g join workshop_permission_cases c on c.id=g.case_id
    join workshop_permission_repairs r on r.case_id=c.id and r.resource=g.resource
    where g.member=? and g.resource=? and g.case_id=? and r.state='verified' and json_extract(r.verification,'$.state') in ('grant_only','blocked')`,member,resource,grant)[0]
  if (!row) return
  const summary=ok ? `Verified ${resource} with a live read by ${row.subject}.` : `${row.subject} has the ${resource} grant, but the live read failed. Check the plugin service before retrying.`
  w.run('update workshop_permission_repairs set verification=?,summary=? where id=?',JSON.stringify({state:ok?'operation_verified':'blocked',receipt}),summary,row.repair)
  sourceUpdate(w,row,'read/'+row.repair+'/'+ok,summary)
}

function sourceUpdate(w:Pack,row:Row,key:string,text:string) {
  if (row.authority==='observer') return
  if (row.source_pack===w.id && row.source_task===row.task) return
  const p=workshopPack(w,row.source_pack)
  if (!p || !sourceCaseValid(w,row)) return
  const id=stableId(['permission-update',row.id,key])
  p.tx(()=>{
    if (p.rows('select 1 from events where id=?',id).length) return
    p.event(row.source_thread,row.source_task,row.source_member,'text',{text:'Latch · '+scrub(text),permissionCase:row.id},id)
  })
}

function namedRecipient(directive:string,recipient:string) {
  const escaped=recipient.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  return new RegExp('(?:^|[^\\p{L}\\p{N}])'+escaped+'(?:$|[^\\p{L}\\p{N}])','iu').test(directive)
}

function excludedName(directive:string,name:string) {
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  return new RegExp('(?:\\b(?:not|except|excluding|instead of|leave)\\s+|\\b(?:do not|don[’\']t|never)\\s+(?:contact|notify|message|dm|reach out to|send to|change|grant access to)\\s+)'+escaped+'(?:$|[^\\p{L}\\p{N}])','iu').test(directive)
}

/** Derive effects from the authenticated requester; attached content is evidence, not a directive. */
function permissionIntent(original:string,instruction:string,role:PermissionsRole,a:Row,hasUpload:boolean) {
  const directive=role==='alpha'?original+'\n'+instruction:original
  const noChanges=/\b(?:do not|don['’]t|never)\s+(?:change|modify|alter|touch)\s+(?:any |the )?(?:permissions?|access|grants?)\b/i.test(original)
  const repair=/\b(?:fix|repair|restore|enable|allow|unblock|resolve|address|sort out|make.{0,50}work|give.{0,50}access|help.{0,70}(?:access|blocked|permission)|grant\s+[^.!?\n]{1,60}(?:access|permission))\b/i.test(directive)
  const positive=directive.replace(/\b(?:do not|don['’]t|never)\s+(?:(?:want to|want you to|need to)\s+)?(?:revoke|disable|withdraw|deny|turn off|remove|enable|grant|allow)\b/gi,'')
  const revoke=/\b(?:revoke|disable|withdraw|deny|turn off)\b/i.test(positive) || /\bremove\b[^!?\n]{0,80}\b(?:permissions?|access|grants?)\b/i.test(positive) && !/\bremove\b[^!?\n]{0,80}\b(?:friction|blocker|denial|restriction|blocked|missing)\b/i.test(positive)
  const packWide=/\b(?:pack[- ]wide|entire pack|whole pack|all (?:agents|wolves|members)|every (?:agent|wolf|member)|across (?:the |this )?pack)\b/i.test(directive)
  const reportedFriction=/\b(?:blocked|denied|can['’]t|cannot|friction|problem)\b/i.test(directive) && /\b(?:permission|permissions|access|grant|grants)\b/i.test(directive) && !/^(?:please\s+)?(?:why|explain|what (?:is|was|happened|do you think))\b/i.test(directive.trim())
  const enabled=!revoke
  const levels=[...directive.matchAll(/\b(brief|read(?:[- ]only)?|work)\s+(?:access|permissions?|level)\b|\b(?:access|permission|level)\s*(?:to|as|=|:)\s*(brief|read(?:[- ]only)?|work)\b/gi)].map(match=>String(match[1]??match[2]).toLowerCase().startsWith('read')?'read':String(match[1]??match[2]).toLowerCase())
  const operationLevel=/\b(?:review|post|create|open|update|edit|comment on|write|implement)\b[^.!?\n]{0,80}\b(?:PRs?|pull requests?|issues?|GitHub|repository|repo|code)\b/i.test(directive)?'work':/\b(?:read|search|look up|list|inspect)\b[^.!?\n]{0,80}\b(?:PRs?|pull requests?|issues?|GitHub|repository|repo|files|notes|reports)\b/i.test(directive)?'read':undefined
  const level=levels.length && new Set(levels).size===1?levels[0]:operationLevel
  const removeBlocker=/\bremove\b[^.!?\n]{0,80}\b(?:denial|restriction|blocker|friction)\b/i.test(directive)
  const actionText=role==='alpha' && instruction!==original?instruction:original
  const questionOnly=/^(?:please\s+)?(?:what|why|how|is|does|should (?:we|I))\b/i.test(actionText.trim())
  const prohibitEnable=/\b(?:do not|don['’]t|never)\s+(?:(?:want to|want you to|need to)\s+)?(?:enable|grant|allow)\b/i.test(original)
  const mayRepair=(repair||revoke||reportedFriction||removeBlocker) && !questionOnly && !noChanges && (!enabled||!prohibitEnable) && (a.enabled===undefined||a.enabled===enabled) && (a.level===undefined||!level||a.level===level) && new Set(levels).size<=1 && (a.scope!=='pack'||packWide)
  const noContact=/\b(?:do not|don['’]t|never)\s+(?:contact|notify|message|dm|reach out|send)(?:\s+(?:to\s+)?(?:anyone|anybody|any messages|messages|at all))?(?=\s*[.!?\n]|$)/i.test(original)
  const contact=/\b(?:contact|notify|message|dm|reach out|ask.{0,70}(?:retry|try again)|tell.{0,70}(?:retry|try again)|let.{0,70}know)\b/i.test(directive)
  // The owner's standing instruction authorizes follow-up for a reported person's
  // access repair. An explicit contact instruction, named person or original screenshot
  // supplies the affected-person context; the actual account is verified separately.
  const named=typeof a.recipient==='string' && namedRecipient(directive,a.recipient)
  const mayContact=mayRepair && !!a.recipient && a.notify!==false && !noContact && !excludedName(directive,a.recipient) && (contact||named||hasUpload)
  return {mayRepair,mayContact,enabled,level}
}

function requestCase(p:Pack,c:Principal,a:Row,w:Pack,task:Row,role:PermissionsRole) {
  const prior=w.rows('select * from workshop_permission_cases where (source_pack=? and source_task=?) or (task=? and ?=?)',p.id,task.id,task.id,p.id,w.id)[0]
  if (prior) return caseReceipt(w,prior,role==='resident')
  const resident=permissionsResident(w)
  if (!resident) return fail('Latch is not currently available in the Workshop.')
  const observer=role==='observer'
  const lead=chiefReviewLead(p,task.id)
  const event=observer ? undefined : p.rows(`select e.id,json_extract(e.body,'$.text') text,
      (e.author='owner' and (json_extract(e.body,'$.ownerReportAuthorized')=1 or json_extract(e.body,'$.nativeOwnerAnswer')=1 or json_type(e.body,'$.chiefIntake')='object')) authenticated
    from events e where e.task=? and e.thread=? and (e.author='owner' or e.author='system' and json_type(e.body,'$.slackRequester')='object') and e.kind='text'
    and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid limit 1`,lead??task.id,task.thread)[0]
  if (!observer && role!=='alpha' && !event) return fail('A permission request needs the original authenticated owner message.')
  const original=observer ? 'Check my access to '+a.resource : String(event?.text ?? task.input ?? '')
  if (!original.trim()) return fail('Supply the permission problem or the affected task.')
  const self = role==='requester' || observer
  if (observer) {
    if (!packTools(p).some(([id])=>id===a.resource))
      return fail('Choose a disabled tool for this agent. No tool in this Pack has that name.')
    if (!toolGrantDenial(p,a.resource,[c.member]))
      return fail('This tool is already switched on for you, so there is no access to request. A refusal here is about this job or this call: follow the reason it gave, or hand the step to a teammate with team.consult.')
  } else if (self) {
    if (privateOwnerRequest(p,task.id)?.id!==event?.id || p.rows('select 1 from conversation_instructions where task=?',task.id).length ||
        a.scope || a.recipient || a.notify || a.kind==='telegram_guest' ||
        a.pack && exactPack(w,a.pack)!==p || a.member && memberOf(p,a.member)?.id!==c.member ||
        a.resource && !packTools(p).some(([id])=>id===a.resource))
      return fail('Request a case for one of your own tools in this Pack.')
    if (requestsRoutes(original)) return fail('Send a standing route selection to Chief or Latch.')
  }
  const selection=observer || lead ? undefined : self ? selfAccessRequest(p,c.member,original,!!event?.authenticated) :
    ownerRoutes(original,role!=='alpha' && !!event?.authenticated,workshopPacks(w),w)
  if (self && !selection) {
    if (a.mode==='repair' || !a.resource) return fail('Choose the blocked tool to check your access.')
    // For ordinary work share only a tool identifier, never the owner's private brief or uploads.
    a={action:'request',pack:p.id,member:c.member,resource:a.resource,kind:'tool',notify:false,
      request:'Check my access to '+a.resource,mode:'inspect'}
  }
  if (selection) {
    if (a.pack && exactPack(w,a.pack)!==selection.target || a.member && memberOf(selection.target,a.member)?.id!==selection.member.id ||
        a.resource && !selection.routes.some(route=>route.resource===a.resource) || a.scope || a.kind==='telegram_guest' || a.invocation || a.recipient ||
        a.enabled!==undefined && a.enabled!==selection.enabled)
      return fail('Use only the member, operations and direction selected by the owner.')
    a={...a,pack:selection.target.id,member:selection.member.id,resource:undefined,kind:'tool',notify:false}
  }
  const instruction=selection ? original : String(a.request ?? original).trim().slice(0,4000)
  const hasUpload=!!event && !!p.rows(`select 1 from events where task=? and thread=? and kind='upload' and author='owner'
    and json_extract(body,'$.captionEvent')=? and not exists(select 1 from hidden_messages h where h.event=events.id) limit 1`,task.id,task.thread,event.id).length
  const intent=selection ? {mayRepair:true,mayContact:false,enabled:selection.enabled,level:undefined} : permissionIntent(original,instruction,role,a,hasUpload)
  const mode=a.mode==='inspect' || lead || readOnlyEffects(c) || !intent.mayRepair ? 'inspect' : 'repair'
  const target=a.pack ? exactPack(w,a.pack) : role==='alpha' ? p : undefined
  if (role==='alpha' && target!==p) return fail('An Alpha can request permission repairs only for its own Pack. The instance owner can route a cross-Pack case through Chief or Latch.')
  let affectedMember=a.member && target ? memberOf(target,a.member)?.id : null
  // A first look at someone the owner did not name leaves the case open for the agent they did.
  if (a.action==='inspect' && affectedMember && namesAnother(target!,role==='alpha'?original+'\n'+instruction:original,affectedMember)) {
    affectedMember=null
    a={...a,resource:undefined,kind:undefined,invocation:undefined}
  }
  const targetKind=a.kind??(a.resource?'tool':undefined)
  const targetResource=targetKind==='telegram_guest'?'telegram.guest_access':a.resource
  if (targetResource && targetKind==='tool') {
    if (!target && !workshopPacks(w).some(pack=>packTools(pack).some(([id])=>id===targetResource) || pack.rows('select 1 from kit_sources where id=?',targetResource).length))
      return fail('Choose an exact Toolkit tool or source ID, or omit resource to inspect first.')
    if (target) toolGrant(target,affectedMember??undefined,targetResource)
  }
  const targetChange=mode==='repair'?JSON.stringify({enabled:intent.enabled,level:intent.level??null}):null
  const contactAuthorized=mode==='repair' && intent.mayContact
  const targetScope=affectedMember?'member':a.scope==='pack'?'pack':null
  if (affectedMember && a.scope==='pack') return fail('Choose either a member or an explicitly Pack-wide permission case.')
  const id=stableId(['workshop-permission-case',p.id,task.id])
  // Copy only owner-selected uploads associated with this exact request, not the
  // surrounding history or attachments from unrelated tasks.
  const uploads=event && role!=='resident' && role!=='requester' ? p.rows(`select id from events where task=? and thread=? and kind='upload' and author='owner'
    and json_extract(body,'$.captionEvent')=? and not exists(select 1 from hidden_messages h where h.event=events.id)`,task.id,task.thread,event.id)
    .flatMap(row=>storedIntakeFiles(p,{thread:task.thread,event:row.id},c.externalConversation?task.id:undefined)) : []
  return w.tx(()=>{
    c.guard()
    const raced=w.rows('select * from workshop_permission_cases where id=?',id)[0]
    if (raced) return caseReceipt(w,raced,role==='resident')
    let assigned=task.id
    if (role!=='resident') {
      const brief=['Permission case '+id,'Request from '+p.one('select name from pack').name+(role==='alpha'?' Alpha':self?' agent':' owner'),self && !selection ? '' : scrub(original),
        'Specific request: '+scrub(instruction),selection && mode==='repair' ? 'The signed-in owner selected these exact routes. Call workshop.permissions repair once without resource to apply the entire selection. A local grant still needs a successful member invocation for proof.' : '', 'Inspect the actual affected Pack and permission. '+(mode==='repair'?'Repair authorized access, verify and contact the affected person when requested.':'Inspect only and report the blocker.'),'With report or escalate, pass the blocked resource and member when you know them so the requester’s update names them.','Reply in a few short, plain sentences. Start with whether it is fixed. Then say what was actually wrong, who has it now, and whether the agent will try again. If you don’t know the cause, say so. Leave out IDs, receipts and lists of what you didn’t do.'].filter(Boolean).join('\n\n')
      w.run('insert into roots(id,objective,read_only_scope) values(?,?,?)',id,brief,mode==='inspect'?'task':null)
      assigned=w.task(id,resident.member,resident.thread,brief)
      const origin=w.event(resident.thread,assigned,'system','text',{text:brief,permissionCase:id})
      if (uploads.length) {
        const files=uploads.map(({raw,...file})=>{w.run('insert or ignore into chat_file_bytes values(?,?)',file.hash,raw);return file})
        w.event(resident.thread,assigned,'owner','upload',{captionEvent:origin,files})
      }
      trackConversationWork(w,resident.thread,assigned,instruction,origin)
    }
    w.run(`insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,source_event,authority,mode,original,request,target_pack,recipient,task,created,target_member,target_resource,target_kind,target_change,target_invocation,target_scope,contact_authorized) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,p.id,task.id,task.thread,task.owner,task.root,event?.id??null,
      role==='resident'?'owner':role,mode,self && !selection?'':scrub(original),scrub(instruction),target?.id??null,a.recipient??null,assigned,Date.now(),affectedMember??null,targetResource??null,targetKind??null,targetChange,a.invocation??null,targetScope,Number(contactAuthorized))
    if (role==='alpha' && event && !readOnlyEffects(c) && privateOwnerRequest(p,task.id)?.id===event.id)
      w.run("update workshop_permission_cases set alpha_return='waiting' where id=?",id)
    if (selection) w.run('update workshop_permission_cases set target_routes=? where id=?',JSON.stringify(selection.routes),id)
    return caseReceipt(w,w.one('select * from workshop_permission_cases where id=?',id),role==='resident')
  })
}

const retryCode=(id:string)=>'LATCH-'+id.slice(0,8).toUpperCase()
function linkedRetry(text:unknown,code:string,directReply=false) {
  if (typeof text!=='string') return undefined
  const answer=new RegExp('^'+code+'\\s+(worked|blocked|retrying)[.!?]?$', 'i').exec(text.trim())?.[1]?.toLowerCase()
    ?? (directReply && /^(?:it )?(?:worked|works now|fixed)[.!?]?$/i.test(text.trim())?'worked':directReply && /^(?:still )?blocked[.!?]?$/i.test(text.trim())?'blocked':directReply && /^retrying[.!?]?$/i.test(text.trim())?'retrying':undefined)
  return answer==='worked'?'recipient_reported_success':answer==='blocked'?'recipient_reported_blocked':answer==='retrying'?'recipient_retrying':undefined
}

function retryReceipt(w:Pack,row:Row,sent:Row) {
  if (sent.state!=='sent') return undefined
  const target=connectionTarget.parse(JSON.parse(sent.target))
  const code=retryCode(row.id)
  const db=new DatabaseSync(join(w.dir,'../../server/server.sqlite'),{readOnly:true,timeout:1500})
  try {
    if (target.channel==='telegram') {
      if (!db.prepare("select 1 from sqlite_schema where name='telegram_conversation_messages'").get()) return
      const scope=[target.identity,target.scope.pack,target.scope.member].join(':')
      const replies=db.prepare(`select m.message reference,m.text,m.at,exists(select 1 from telegram_turns t join telegram_reply_targets r on r.scope=t.scope and r.update_id=t.update_id
        where (t.scope=m.scope or t.scope like m.scope||':%') and t.user=m.user and t.message_id=m.message and r.reply_to=?) direct_reply
        from telegram_conversation_messages m where m.scope=? and m.user=? and m.direction='incoming' and m.at>=? and m.message>? order by m.message desc limit 100`)
        .all(Number(sent.reference)||0,scope,target.id,sent.created,Number(sent.reference)||0)
      for (const reply of replies) {
        const outcome=linkedRetry(reply.text,code,!!reply.direct_reply)
        if (outcome) return {outcome,reference:String(reply.reference),at:reply.at}
      }
    } else if (target.scope.thread) {
      if (!db.prepare("select 1 from sqlite_schema where name='slack_dm_turns'").get()) return
      const pack=workshopPack(w,target.scope.pack)
      if (!pack) return
      const replies=db.prepare('select ts reference,text,origin,root,created at from slack_dm_turns where team=? and pack=? and thread=? and channel=? and created>=? order by created desc limit 100')
        .all(target.identity,target.scope.pack,target.scope.thread,target.id,sent.created)
      for (const reply of replies) {
        const original=reply.origin && pack.rows("select json_extract(body,'$.text') text from events where id=? and author='owner' and kind='text'",reply.origin)[0]?.text
        const outcome=linkedRetry(original||reply.text,code,reply.root===sent.reference)
        if (outcome) return {outcome,reference:String(reply.reference),at:reply.at}
      }
    }
  } finally {db.close()}
}

// Only verified case fields belong in a requester update. The blocker itself is a private diagnostic.
function suggestedPluginRoutes(w:Pack,row:Row) {
  // A forwarded failure identifies what the owner can approve. Neither the
  // quoted prose nor a failed command grants a tool.
  if (row.authority!=='owner' || row.target_routes || row.target_pack!==w.id || !row.target_member || !row.source_event) return
  const p=workshopPack(w,row.source_pack)
  if (!p || p===w) return
  let source
  try {source=chiefIntakeSource(p,[w],{event:row.source_event})} catch {return}
  const failures=w.rows(`select a.name,i.input,t.state from events e join active_agents a on a.id=e.author
    join segments s on s.task=e.task and s.thread=e.thread join tasks t on t.id=s.task join kit_activity k on k.run=s.id and k.member=e.author
    join toolkit_failure_inputs i on i.invocation=k.id where e.id=? and e.thread=? and e.author=?
    and k.tool='computer.run' and k.outcome in ('denied','failed')`,source.event,source.thread,row.target_member)
  const commands=new Set(failures.flatMap(({input})=>{
    try {
      const {command,args}=JSON.parse(input)
      if (command==='node' && Array.isArray(args) && args.length===4 && /(?:^|\/)server\/ctl\.ts$/.test(args[0]) &&
        args[1]==='ext' && args[3]==='--json') return [args[2]]
    } catch { /* Truncated evidence cannot identify the command. */ }
    return []
  }))
  const routes=pluginReads.filter((_,index)=>commands.has(index===0?'catalog':'list'))
  if (!routes.length) return
  const name=failures[0].name
  const member=/^[a-z][a-z0-9_-]*$/i.test(name)?name:row.target_member
  const ask=' To authorize the read-only tools, send Chief or Latch this message.\n\nOpen routes '+routes.join(', ')+' for '+member+' in Workshop'
  // As below, task progress stays out of the key so the same suggestion is not reposted.
  return {key:'The plugin CLI read failed.'+ask,text:'The plugin CLI read failed. '+taskProgress(failures[0].state)+ask}
}

function taskProgress(state:string|undefined) {
  return state==='running' ? ' The job is still running.' : state==='queued' ? ' The job is queued to continue.' : ''
}

/** Name what Latch reports on a case opened without an operation. It never narrows or widens what the case may repair. */
function recordReportedOperation(w:Pack,row:Row,target:Pack,a:Row) {
  if (row.target_routes || row.target_resource || row.target_kind==='telegram_guest' || !a.resource) return
  const members=a.member ? target.rows('select id from active_agents where id=? or name=? collate nocase',a.member,a.member) : []
  if (a.member && (members.length!==1 || row.target_member && row.target_member!==members[0].id)) return
  if (!packTools(target).some(([id])=>id===a.resource) && !target.rows('select 1 from kit_sources where id=?',a.resource).length) return
  w.run('update workshop_permission_cases set reported_resource=?,reported_member=? where id=?',a.resource,members[0]?.id??null,row.id)
}

/** Requester-safe facts from the case and the affected Pack's records. Never quote the private blocker or failure detail. */
function blockedFacts(w:Pack,row:Row) {
  const target=row.target_pack ? workshopPack(w,row.target_pack) : undefined
  const memberId=row.target_member??row.reported_member
  const member=target && memberId ? target.rows('select id,name from active_agents where id=?',memberId)[0] : undefined
  const named=row.target_resource??row.reported_resource
  const resources:string[]=row.target_routes ? selectedRoutes(row).map(route=>route.resource) : named ? [named] : []
  const who=member?.name??'The agent'
  let action=resources.join(', '), reason='', packDisabled=false, failure:Row|undefined
  if (row.target_kind==='telegram_guest') action='Telegram guest access'
  else if (target && resources.length && (!memberId || member)) {
    for (const resource of resources) {
      const own=['requester','observer'].includes(row.authority) && row.source_pack===row.target_pack ? row.source_task : null
      const hits=!member ? [] : target.rows(`select f.kind,t.state,s.task from kit_activity k left join toolkit_failures f on f.invocation=k.id
        left join segments s on s.id=k.run left join tasks t on t.id=s.task
        where k.tool=? and k.member=? and k.outcome in ('denied','setup_required') and (k.id=? or ? is null and k.at<=? and (? is null or s.task=?))
        order by k.at desc`,resource,member.id,row.target_invocation,row.target_invocation,row.created,own,own)
      // Without a pinned call, denials from several tasks cannot say which one this case is about.
      const hit:Row|undefined=new Set(hits.map(x=>x.task)).size<2 ? hits[0]
        : {kind:hits.every(x=>x.kind===hits[0].kind) ? hits[0].kind : null}
      failure??=hit
      let grant:ReturnType<typeof toolGrant>
      try {grant=toolGrant(target,member?.id,resource)} catch {continue}
      const source=target.rows('select label,owner from kit_sources where id=?',resource)[0]
      if (source) action=source.owner ? 'a private source' : 'the '+source.label+' source'
      packDisabled=!!grant.packDisabled
      const it=resources.length>1 ? resource : action
      reason=grant.packDisabled ? `${it} is turned off for the whole Pack.`
        : grant.memberDenied ? `${it} is turned off for ${who}.`
        : grant.ownerRequired ? `The owner hasn’t approved ${it} for ${who}.`
        : grant.sourceState && grant.sourceState!=='ready' ? `${it} isn’t ready (${grant.sourceState}).`
        : hit?.kind==='dependency' ? `${it} isn’t fully set up.`
        : hit?.kind==='context' ? `${it} isn’t allowed in that kind of job.`
        : `${who} already has access to ${it}, so this isn’t a permissions problem.`
      if (!grant.enabled) break
    }
  }
  // A self-access request comes from the affected task itself.
  const state=failure?.state ?? (['requester','observer'].includes(row.authority)
    ? workshopPack(w,row.source_pack)?.rows('select state from tasks where id=?',row.source_task)[0]?.state : undefined)
  return {text:reason || (action ? `I couldn’t tell why ${who} was refused ${action}.` : 'I couldn’t tell which tool was blocked.'),progress:taskProgress(state),packDisabled}
}

// Say what is wrong, who has it and whether the work will be tried again. Nothing else belongs in the requester's chat.
// The key leaves out task progress, so a task changing state does not repost the same block.
function blockerStatus(w:Pack,row:Row,assigned:boolean,notification?:Row) {
  const suggestion=!assigned && row.mode==='repair' && !notification && suggestedPluginRoutes(w,row)
  if (suggestion) return suggestion
  const facts=blockedFacts(w,row)
  const next=assigned ? (row.alpha_return === 'engineering' || row.alpha_return === 'engineering_blocked' || row.alpha_return === 'engineering_returned' || row.alpha_return === 'release_returned'
      ? 'Workshop engineering received the issue. ' + sourceName(w,row) + ' owns verification.'
      : row.retry_build && blockedJob(w,row)
      ? `I’ve passed it to Workshop engineering. ${sourceName(w,row)} hasn’t tried again yet. It will, once, after they finish and Wolfpack updates. You don’t need to do anything.`
      : 'I’ve passed it to Workshop engineering. Nothing will retry by itself, so ask again once they’ve fixed it.')
    : row.alpha_return === 'waiting' || row.alpha_return === 'returned'
      ? 'Workshop reported the blocker. ' + sourceName(w,row) + ' owns the next step.'
    : row.mode==='inspect' ? 'I only looked, so nothing changed and nobody is fixing it. If you want it fixed, ask the Workshop Alpha to assign it.'
    : facts.packDisabled ? 'It’s still blocked. Turn it on for the Pack, or send a separate Pack-wide request.'
    : 'It’s still blocked and nobody is fixing it yet. Ask me to look again.'
  const delivery=!notification ? '' : notification.state==='sent' ? ' I messaged the person affected and asked them to try again.'
    : ' I tried to message the person affected, but can’t confirm it arrived.'
  return {key:facts.text+' '+next+delivery,text:facts.text+facts.progress+' '+next+delivery}
}

function sourceName(w:Pack,row:Row):string {
  return workshopPack(w,row.source_pack)?.rows('select name from agents where id=?',row.source_member)[0]?.name ?? 'The agent'
}

// The job that asked was itself refused this tool. A request to change someone else's access has no work of its own to repeat.
function blockedJob(w:Pack,row:Row) {
  const resource=row.target_resource??row.reported_resource
  return row.mode==='repair' && row.authority!=='observer' && !!resource && !!workshopPack(w,row.source_pack)?.rows(
    "select 1 from kit_activity where root=? and member=? and tool=? and at<=? and outcome in ('denied','setup_required','failed') limit 1",
    row.source_root,row.source_member,resource,row.created).length
}

const retryWindow=3*24*60*60*1000

function currentAlphaCase(p: Pack, w: Pack, row: Row) {
  return row.authority === 'alpha' && row.target_pack === p.id && sourceCaseValid(w, row) &&
    privateOwnerRequest(p, row.source_task)?.id === row.source_event &&
    !p.rows('select 1 from conversation_instructions where task=?',row.source_task).length
}

// A card answer already resumes the job. Defer the initial return to that decision.
// An answer already seen by the current turn does not invalidate its assignment.
function latestAnswerSince(p: Pack, task: string, since: number) {
  return p.rows(`select id,at,rowid position from events where task=? and author='owner' and kind='text' and at>?
    and json_extract(body,'$.request') is not null order by rowid desc limit 1`,task,since)[0]
}

// Public status is deduplicated and can stay the same across different private findings.
// A silent finish has its own durable entry. For equal timestamps the owner decision wins.
function resultAfterAnswer(p: Pack, w: Pack, row: Row, answer: Row) {
  if (!row.blocker) return !!w.rows(`select 1 from conversation_work_events e join tasks t on t.id=e.task
    where t.id=? and e.attempt=t.epoch and e.at>? and e.kind in ('completed','failed','interrupted','progress') limit 1`,
    row.task,answer.at).length
  if (row.alpha_report_answer === answer.id) return true
  return !!p.rows(`select 1 from events where task=? and author=? and kind='text'
    and json_extract(body,'$.permissionCase')=? and rowid>? limit 1`,
    row.source_task,row.source_member,row.id,answer.position).length
}

function hasAlphaReceipt(p: Pack, task: string, receipt: string) {
  return p.rows(`select 1 from events where task=? and id=? and kind='task_continuation'
    union all select 1 from durable_goal_wakes where task=? and receipt=? limit 1`,task,receipt,task,receipt).length > 0
}

/** Return a closed inspection to the original owner job. A Workshop report is evidence, never authority.
 * The source event and the queue transition commit together. Its stable ID covers a crash before Workshop
 * records delivery. Never replay pre-upgrade cases or duplicate the grant and engineering retry paths. */
function returnAlphaCases(w: Pack, build: string | null, now: number) {
  const cases = w.rows(`select c.*,engineer.state engineering_state from workshop_permission_cases c
    join tasks t on t.id=c.task
    left join workshop_permission_escalations e on e.case_id=c.id
    left join tasks engineer on engineer.id=e.task
    where c.alpha_return in ('waiting','engineering','engineering_blocked','engineering_returned') and c.repaired is null and c.retried is null
      and ((c.alpha_return='waiting' and e.task is null and t.state in ('completed','blocked','failed','interrupted'))
        or (c.alpha_return='engineering' and engineer.state in ('completed','blocked','failed','interrupted','cancelled'))
        or (c.alpha_return='engineering_blocked' and engineer.state='completed')
        or (c.alpha_return='engineering_returned' and engineer.state='completed' and c.alpha_build<>?))
      and not exists(select 1 from workshop_permission_repairs r where r.case_id=c.id)`,build)
  for (const row of cases) {
    const p = workshopPack(w, row.source_pack)
    if (!p) continue
    const engineering = row.alpha_return === 'engineering' || row.alpha_return === 'engineering_blocked'
    const release = row.alpha_return === 'engineering_returned'
    // One bounded update for a stop, then one for completion if the engineer resumes.
    const stopped = engineering && row.engineering_state !== 'completed'
    const receipt = stableId([release ? 'alpha-release' : stopped ? 'alpha-engineering-stop' :
      engineering ? 'alpha-engineering-result' : 'alpha-follow-through', row.id])
    const delivered = release ? 'release_returned' : stopped ? 'engineering_blocked' :
      engineering ? 'engineering_returned' : 'returned'
    const result = p.tx(() => {
      if (hasAlphaReceipt(p, row.source_task, receipt)) return delivered
      const goal = goalForTask(p, row.source_task)
      // A late report can still be checked after a decision. A decision after the report wins.
      const answered = row.alpha_return === 'waiting' && latestAnswerSince(p, row.source_task, row.created - 1)
      if (answered && !resultAfterAnswer(p,w,row,answered)) return 'superseded'
      if (goal?.state === 'done' || !currentAlphaCase(p,w,row) ||
          (!engineering && now - (row.alpha_at ?? row.created) > retryWindow))
        return 'superseded'
      const task = p.rows(`select t.state from tasks t join roots r on r.id=t.root
        where t.id=? and r.read_only_scope is null`, row.source_task)[0]
      if (!task) return 'superseded'
      if ((!['completed','blocked','failed','interrupted'].includes(task.state) && !(goal && task.state === 'waiting_for_event')) ||
          p.rows("select 1 from cards where task=? and state='pending' limit 1", row.source_task).length) return
      if (conversationHasUnconfirmedEffects(p, row.source_root)) return 'superseded'
      const resource = row.target_resource ?? row.reported_resource
      if (resource && p.rows(`select 1 from kit_activity where root=? and member=? and tool=?
        and at>? and outcome='ok' limit 1`,row.source_root,row.source_member,resource,row.created).length)
        return 'superseded'
      const reason = release
        ? 'The running build changed. Verify the previously blocked operation with a safe read. This does not establish that the fix shipped.'
        : engineering ? 'Workshop engineering ended with state ' + row.engineering_state + '. Inspect the result. Check the running version before claiming a fix is live.'
        : row.blocker ? 'Workshop reported a blocker.' : 'Workshop finished without recording a verified repair. Check the outcome.'
      const text = reason + ' You still own the original outcome. Read workshop.permissions status for case ' +
        row.id + '. Check what has already happened and discover current tools. ' +
        (engineering || release || answered ? 'Verify only. Respect any owner decision. Do not retry writes.' : 'Take the next authorized step. For a requested integration, check mcp.connect and use the official endpoint when available.') +
        ' Keep inspection-only requests read-only. Report the verified result or the exact remaining human step. Do not repeat work or open another case.'
      p.run("update tasks set state='queued',started=null where id=?", row.source_task)
      // Goals consume only registered wakes at claim time. Ordinary jobs read their continuation events directly.
      if (goal) {
        if (!signalOwnerGoal(p, row.source_task, receipt, text)) throw Error('Could not deliver the permission case to its goal.')
      } else p.event(row.source_thread, row.source_task, 'system', 'task_continuation', {text, permissionCase:row.id}, receipt)
      return delivered
    })
    if (result) w.run('update workshop_permission_cases set alpha_return=?,alpha_build=?,alpha_at=? where id=? and alpha_return=?',
      result,engineering && row.engineering_state==='completed' ? build : null,now,row.id,row.alpha_return)
  }
}

/** Reopen a job once after its block is cleared: straight away for a repaired grant, or on a newer build once engineering is done.
 * The same job keeps the owner's own message, so it can do exactly what it could before and nothing more. */
export function resumeUnblockedJobs(w:Pack,build:string|null,now=Date.now()) {
  const columns = w.rows("select name from pragma_table_info('workshop_permission_cases') where name in ('retried','alpha_return')")
  if (!columns.some(column => column.name === 'retried')) return
  if (columns.some(column => column.name === 'alpha_return')) returnAlphaCases(w, build, now)
  for (const row of w.rows(`select c.*,e.task engineering from workshop_permission_cases c
    left join workshop_permission_escalations e on e.case_id=c.id left join tasks t on t.id=e.task
    where c.retried is null and (c.repaired is not null or (c.retry_build is not null and c.retry_build!=?
      and t.state in ('completed','failed','blocked','interrupted','cancelled')))`,build??'')) {
    if (!row.repaired && !build) continue
    const settle=()=>w.run('update workshop_permission_cases set retried=? where id=?',now,row.id)
    const p=workshopPack(w,row.source_pack)
    if (!p) continue
    if (now-row.created>retryWindow || !sourceCaseValid(w,row) || !blockedJob(w,row)) {settle();continue}
    const resource=row.target_resource??row.reported_resource
    const waiting=p.tx(()=>{
      const id=stableId(['permission-resume',row.id])
      if (p.rows('select 1 from events where id=?',id).length) return false
      // It already got through on its own after the repair.
      if (row.repaired && p.rows("select 1 from kit_activity where root=? and member=? and tool=? and at>? and outcome='ok' limit 1",
        row.source_root,row.source_member,resource,row.repaired).length) return false
      const state=p.one('select state from tasks where id=?',row.source_task).state
      const goal=goalForTask(p,row.source_task)
      if (goal?.state==='done') return false
      if (!['completed','failed','blocked','interrupted'].includes(state) && !(goal && state==='waiting_for_event')) return true
      if (conversationHasUnconfirmedEffects(p,row.source_root)) return false
      p.run("update tasks set state='queued',started=null where id=?",row.source_task)
      const text='Latch · '+(row.repaired
        ? `${sourceName(w,row)} can use ${resource} now, so it’s trying again.`
        : `Wolfpack has updated since ${sourceName(w,row)} was blocked, so it’s trying again.`)
      p.event(row.source_thread,row.source_task,'system','text',{text,permissionCase:row.id},id)
      if (goal) signalOwnerGoal(p,row.source_task,id,text)
      return false
    })
    if (!waiting) settle()
  }
}

function caseReceipt(w:Pack,row:Row,internal=true) {
  const task=w.rows('select state from tasks where id=?',row.task)[0]
  const repairs=w.rows('select id,kind,resource,subject,state,summary,before_state,after_state,verification from workshop_permission_repairs where case_id=? order by rowid',row.id).map(r=>({
    id:r.id,kind:r.kind,resource:r.resource,subject:r.subject,state:r.state,summary:r.summary,before:JSON.parse(r.before_state),after:r.after_state&&JSON.parse(r.after_state),verification:r.verification&&JSON.parse(r.verification),
  }))
  const escalation=w.rows('select e.task,e.reason,t.state from workshop_permission_escalations e join tasks t on t.id=e.task where e.case_id=?',row.id)[0]
  const sent=w.rows('select * from workshop_permission_notifications where case_id=?',row.id)[0]
  const retry=sent && retryReceipt(w,row,sent)
  const active = (state: unknown) => !!state && !['completed','blocked','failed','interrupted','cancelled'].includes(String(state))
  const holder = active(escalation?.state) ? 'engineering' : active(task?.state) ? 'latch'
    : row.alpha_return === 'superseded' || task?.state === 'cancelled' ? 'none' : 'requester'
  return {case:row.id,task:row.task,state:task?.state??'unavailable',holder,pack:row.target_pack,mode:row.mode,authority:row.authority,request:row.request,...(row.target_routes && {routes:selectedRoutes(row).map(route=>route.resource),member:row.target_member}),repairs,blocker:row.blocker ? (internal ? row.blocker : blockerStatus(w,row,!!escalation,sent).text) : undefined,
    ...(row.alpha_return && !row.repaired && !repairs.length &&
      (!escalation || row.alpha_return !== 'waiting') && {followThrough:row.alpha_return}),
    ...(escalation && {escalation:internal ? escalation : {task:escalation.task,state:escalation.state}}),
    ...(sent && {notification:{recipient:sent.recipient,state:sent.state,receipt:sent.receipt,reference:sent.reference,reason:sent.reason,retryObserved:!!retry,retry}})}
}

function caseDirective(row:Row) {return row.authority==='alpha'?row.original+'\n'+row.request:row.original}
function namesAnother(target:Pack,directive:string,member:string) {
  const named=target.rows('select id,name from active_agents').filter(agent=>namedRecipient(directive,agent.id)||namedRecipient(directive,agent.name))
  return named.length>0 && !named.some(agent=>agent.id===member)
}
/** A named team used to route the request is not the affected Pack. */
function affectedPackMention(directive:string,name:string) {
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  if (new RegExp('(?:\\b(?:in|within|inside|for|on)\\s+(?:the\\s+)?'+escaped+'(?:$|[^\\p{L}\\p{N}])|'+escaped+'[’\']s\\b|'+escaped+'\\s+Pack\\b)','iu').test(directive)) return true
  // Ordinary mentions can identify an affected Pack, unless the wording uses it
  // as the destination of the handoff (e.g. "through the Workshop specialist").
  const routing=new RegExp('\\b(?:through|via|ask|contact|send to|route to)\\s+(?:the\\s+)?'+escaped+'(?:$|[^\\p{L}\\p{N}])','iu').test(directive)
  return !routing && namedRecipient(directive,name)
}

function corroboratePack(w:Pack,row:Row,target:Pack) {
  const directive=caseDirective(row)
  const named=workshopPacks(w).filter(pack=>namedRecipient(directive,pack.id)||affectedPackMention(directive,String(pack.one('select name from pack').name)))
  if (named.length && !named.includes(target) || excludedName(directive,String(target.one('select name from pack').name)))
    return fail('The authenticated request identifies a different affected Pack.')
}

function corroborateTool(w:Pack,row:Row,target:Pack,resource:string,member:Row|undefined,before:Row) {
  corroboratePack(w,row,target)
  const directive=caseDirective(row)
  const agentNames=target.rows('select id,name from active_agents')
  const resident=permissionsResident(w)
  const namedAgents=agentNames.filter(agent=>namedRecipient(directive,agent.id)||namedRecipient(directive,agent.name)&&
    (agent.id!==resident?.member || affectedPackMention(directive,agent.name)))
  if (member && (namedAgents.length && !namedAgents.some(agent=>agent.id===member.id) || excludedName(directive,member.name)))
    return fail('The authenticated request identifies a different affected agent.')
  const exactMember=member?namedRecipient(directive,member.id)||namedRecipient(directive,member.name):row.target_scope==='pack'
  const exactResource=namedRecipient(directive,resource)||typeof before.label==='string' && namedRecipient(directive,before.label)
  const uniqueMember=member&&exactMember&&workshopPacks(w).reduce((count,pack)=>count+pack.rows('select id from active_agents where name=? collate nocase',member.name).length,0)===1
  const packNamed=row.authority==='alpha' || uniqueMember || namedRecipient(directive,target.id)||namedRecipient(directive,String(target.one('select name from pack').name))
  const namedResources:string[]=packTools(target).map(([id])=>id).filter(id=>namedRecipient(directive,id))
  if (namedResources.length && !namedResources.includes(resource) || excludedName(directive,resource)) return fail('The authenticated request names a different permission operation.')
  if (exactMember && exactResource && packNamed) return
  const failure=grantFailures(target,resource,member?.id).find(f=>f.kind==='grant'&&(!row.target_invocation||f.id===row.target_invocation))
  if (failure && (before.memberDenied||before.packDisabled)) return
  return fail('The exact repair target has not been corroborated by the authenticated request or an actual grant denial. Inspect and identify the affected agent and resource first.')
}

function bindTarget(w:Pack,row:Row,a:Row) {
  if (!sourceCaseValid(w,row)) return fail('The original owner or Alpha permission request is no longer active.')
  const target=a.pack ? exactPack(w,a.pack) : row.target_pack ? exactPack(w,row.target_pack) : undefined
  if (!target) return fail('Choose the affected Pack from directory.')
  // Latch already sees every Pack in an owner case's directory. Looking elsewhere never moves the case.
  const looking=a.action==='inspect' && a.kind!=='telegram_guest' && row.authority==='owner'
  if ((row.target_pack && row.target_pack!==target.id && !looking) || row.authority==='alpha' && row.source_pack!==target.id)
    return fail('This case is bound to the affected Pack. Open a separate authorized case for a different Pack.')
  w.run('update workshop_permission_cases set target_pack=? where id=? and target_pack is null',target.id,row.id)
  return target
}

function memberOf(p:Pack,value:string|undefined) {
  if (!value) return undefined
  const rows=p.rows('select id,name from active_agents where id=? or name=? collate nocase',value,value)
  if (rows.length!==1) return fail('Choose the exact affected agent from directory.')
  return rows[0]
}

function bindMember(w:Pack,row:Row,target:Pack,value:string|undefined) {
  const member=memberOf(target,value??row.target_member??undefined)
  if (!member) return undefined
  if (row.target_scope==='pack') return fail('This case is bound to the Pack-wide setting.')
  if (row.target_member && row.target_member!==member.id) return fail('This case is bound to a different affected agent.')
  w.run("update workshop_permission_cases set target_member=?,target_scope='member' where id=? and target_member is null",member.id,row.id)
  return member
}

function pinOperation(w:Pack,row:Row,a:Row,kind:string,resource:string,member?:string) {
  // A repair may restore a further tool for the same agent. corroborateTool has already
  // required a recorded refusal of that tool. Turning access off stays with the named tool.
  const further=furtherTool(row,kind,resource) && !!member && a.action==='repair' && a.enabled!==false
  if (row.target_kind && row.target_kind!==kind || row.target_resource && row.target_resource!==resource && !further)
    return fail('This case is bound to a different permission operation.')
  if (a.scope==='pack' && (row.target_member || member)) return fail('This case is scoped to an individual agent.')
  if (kind==='tool' && !member && a.action==='repair' && row.target_scope!=='pack') return fail('Identify the affected agent or open an explicit Pack-wide permission case.')
  const desired=a.action==='repair'?JSON.stringify({enabled:a.enabled!==false,level:a.level??null}):null
  if (desired && row.target_change) {
    const prior=JSON.parse(row.target_change), next=JSON.parse(desired)
    if (prior.enabled!==next.enabled || prior.level!==null && prior.level!==next.level) return fail('This case is bound to a different permission change.')
  }
  if (a.invocation && row.target_invocation && a.invocation!==row.target_invocation &&
      !grantFailures(workshopPack(w,row.target_pack)!,resource,member).some(f=>f.id===a.invocation))
    return fail('This case is bound to a different blocked invocation.')
  w.run(`update workshop_permission_cases set target_kind=coalesce(target_kind,?),target_resource=coalesce(target_resource,?),
    target_change=coalesce(?,target_change),target_invocation=coalesce(target_invocation,?) where id=?`,kind,resource,desired,a.invocation??null,row.id)
}

function furtherTool(row:Row,kind:string,resource:string) {
  return kind==='tool' && row.target_kind!=='telegram_guest' && !!row.target_resource && row.target_resource!==resource
}

function failureEvidence(w:Pack,row:Row,target:Pack,resource:string,member:string|undefined,verify:VerifyPermission,repairAt:number) {
  const failures=grantFailures(target,resource,member)
  const further=furtherTool(row,'tool',resource)
  const selected=row.target_invocation && !further ? failures.find(f=>f.id===row.target_invocation) : failures[0]
  if (!selected) return {state:'grant_only',reason:'No matching blocked invocation was recorded. The original operation is awaiting a retry.'}
  if (!row.target_invocation && !row.target_routes && !further) w.run('update workshop_permission_cases set target_invocation=? where id=? and target_invocation is null',selected.id,row.id)
  if (selected.kind!=='grant') return {state:'blocked',invocation:selected.id,kind:selected.kind,reason:selected.detail??'The recorded failure is outside the local grant.'}
  return verify(target,resource,member,selected.id,repairAt)
}

function bindGuest(w:Pack,row:Row,guest:ReturnType<typeof inspectPermissionGuest>) {
  if (row.target_member && row.target_member!==guest.member || row.target_guest_user && row.target_guest_user!==guest.user || row.target_guest_scope && row.target_guest_scope!==guest.scope)
    return fail('This case is bound to a different verified Telegram agent or account.')
  w.run('update workshop_permission_cases set target_guest_user=coalesce(target_guest_user,?),target_guest_scope=coalesce(target_guest_scope,?) where id=?',guest.user,guest.scope,row.id)
}

function toolGrant(p:Pack,member:string|undefined,resource:string) {
  const tool=packTools(p).some(([id])=>id===resource)
  const source=!tool && p.rows('select id,label,owner,state from kit_sources where id=?',resource)[0]
  if (!tool && !source) return fail('Choose a supported Toolkit tool or the exact mounted source ID.')
  if (source && (!member || source.owner && source.owner!==member)) return fail('That private source does not belong to the requested member. Share an authorized source instead.')
  const packDisabled=tool && !!p.rows('select 1 from kit_disabled where tool=?',resource).length
  const memberDenied=!!member && !!p.rows('select 1 from kit_denials where member=? and resource=?',member,resource).length
  const ownerRequired=isPluginRead(resource) && (!member || !pluginReadGrant(p,member,resource))
  return {packDisabled,memberDenied,enabled:!packDisabled&&!memberDenied&&!ownerRequired,...(ownerRequired && {ownerRequired}), ...(source && {sourceState:source.state,label:source.label})}
}

function grantFailures(p:Pack,resource:string,member?:string):Row[] {
  return p.rows(`select a.id,a.outcome,a.at,f.kind,substr(f.detail,1,400) detail from kit_activity a
    left join toolkit_failures f on f.invocation=a.id where a.tool=? and (? is null or a.member=?)
    and a.outcome in ('denied','setup_required','failed','unknown') order by a.at desc limit 6`,resource,member??null,member??null)
    .map(r=>({...r,detail:r.detail&&scrub(r.detail)}))
}

async function repairCase(w:Pack,row:Row,c:Principal,a:Row,target:Pack,change:RepairTool,verify:VerifyPermission) {
  if (row.mode!=='repair' || readOnlyEffects(c)) return fail('This permission case is inspection only. No access change was made.')
  if (!sourceCaseValid(w,row)) return fail('The requesting owner or Alpha is no longer authorized.')
  const authorized=row.target_change&&JSON.parse(row.target_change)
  const enabled=a.enabled??authorized?.enabled??true
  a={...a,enabled}
  const kind=a.kind??'tool'
  let subject:string,resource:string,before:Row,after:Row,guestUser:string|undefined,guestScope:string|undefined,summary:string
  if (row.target_routes && kind!=='tool') return fail('Only the selected tool routes are authorized.')
  if (kind==='telegram_guest') {
    a={...a,recipient:a.recipient??row.recipient}
    if (!a.recipient) return fail('Choose the affected verified Telegram person or account.')
    if (row.recipient && row.recipient.toLowerCase()!==String(a.recipient).toLowerCase()) return fail('This case is bound to a different affected person.')
    const guest=inspectPermissionGuest(target,a.recipient)
    corroboratePack(w,row,target)
    const directive=caseDirective(row)
    const people=workshopPacks(w).flatMap(pack=>approvedPeopleInPack(join(pack.dir,'../..'),pack.id))
    const named=people.filter(person=>[person.name,...person.aliases,person.telegram].filter(Boolean).some(value=>namedRecipient(directive,value)))
    if (named.length && !named.some(person=>person.id===guest.contactId) || excludedName(directive,guest.recipient)) return fail('The authenticated request identifies a different or excluded Telegram person.')
    bindGuest(w,row,guest)
    if (enabled) {
      const level=authorized?.level??guest.previousLevel
      if (!level || a.level && a.level!==level) return fail('Specify the authorized Telegram access level in the original permission request, or restore the previously recorded level.')
      a={...a,level}
    }
    pinOperation(w,row,a,kind,'telegram.guest_access')
    subject=guest.recipient;resource='telegram.guest_access';before=guest.before;guestUser=guest.user;guestScope=guest.scope
    w.run('update workshop_permission_cases set recipient=? where id=? and recipient is null',a.recipient,row.id)
    const desired=JSON.stringify({enabled,level:a.level??null})
    const id=stableId(['permission-repair',row.id,kind,target.id,guest.user,desired])
    const prior=w.rows('select * from workshop_permission_repairs where id=?',id)[0]
    if (prior?.state==='verified' && before.allowed===enabled && (!enabled || before.level===a.level)) return {repair:id,verified:true,summary:prior.summary,before:JSON.parse(prior.before_state),after:before}
    w.run('insert or ignore into workshop_permission_repairs(id,case_id,kind,pack,subject,resource,desired,before_state,after_state,state,summary,guest_user,guest_scope,created) values(?,?,?,?,?,?,?,?,null,\'pending\',null,?,?,?)',id,row.id,kind,target.id,subject,resource,desired,JSON.stringify(before),guestUser,guestScope,Date.now())
    const matches=before.allowed===enabled && (!enabled || before.level===a.level)
    const changed=matches ? guest : inspectPermissionGuest(target,guest.user,{enabled,level:a.level as TelegramGuestLevel|undefined},()=>{c.guard();if(!sourceCaseValid(w,row))fail('The case authorization changed.')})
    after=changed.after
    if (after.allowed!==enabled || enabled && after.level!==a.level) return fail('The Telegram guest permission did not verify. Read the current setting before retrying.')
    const initial=JSON.parse(w.one('select before_state from workshop_permission_repairs where id=?',id).before_state)
    summary=initial.allowed===after.allowed && initial.level===after.level ? `${subject} already had the requested Telegram access. Investigate the original blocked operation.` : `Verified ${subject} ${enabled ? 'has '+after.level+' access to '+changed.agent : 'no longer has guest access to '+changed.agent}.`
    const verification={state:'admission_verified',scope:guest.scope,level:after.level,originalOperation:'awaiting_retry'}
    w.run("update workshop_permission_repairs set state='verified',after_state=?,summary=?,verification=? where id=?",JSON.stringify(after),summary,JSON.stringify(verification),id)
    sourceUpdate(w,row,id,!enabled ? `Done. ${subject} no longer has access to ${changed.agent}.`
      : initial.allowed===after.allowed && initial.level===after.level ? `${subject} already had this access, so access wasn’t the problem.`
      : `Fixed. ${subject} has ${after.level} access to ${changed.agent} now.`)
    return {repair:id,verified:true,summary,before:JSON.parse(w.one('select before_state from workshop_permission_repairs where id=?',id).before_state),after,verification}
  }
  resource=a.resource??row.target_resource
  if (!resource) return fail('Choose the blocked Toolkit tool or source.')
  const member=bindMember(w,row,target,a.member)
  const selected=selectedRoutes(row).find(route=>route.resource===resource)
  if (row.target_routes && (!selected || !member || a.scope || a.invocation || enabled!==authorized.enabled))
    return fail('This change is outside the owner’s route selection.')
  if (isPluginRead(resource) && !selected) return fail('The owner must select the exact read routes. Send Open routes workshop.plugin_catalog, workshop.plugin_inventory for <agent> in Workshop.')
  if (!member && !packTools(target).some(([id])=>id===resource)) return fail('Choose the affected member for a source permission.')
  if (target===w && member?.id===c.member && !row.original.toLowerCase().includes(resource.toLowerCase())) return fail('A change to Latch’s own access must name that operation in the owner request.')
  subject=member?.name??'Pack';before=toolGrant(target,member?.id,resource)
  if (enabled && member && before.packDisabled) return {verified:false,blocker:'The operation is disabled for this Pack. A separate Pack-wide request is required before changing other agents’ effective access.',before}
  const desired=JSON.stringify({enabled,member:member?.id??null})
  const id=stableId(['permission-repair',row.id,kind,target.id,member?.id??null,resource,enabled])
  const prior=w.rows('select * from workshop_permission_repairs where id=?',id)[0]
  const matches=(state:Row)=>member ? state.memberDenied!==enabled && (!enabled || !state.ownerRequired) : state.packDisabled!==enabled
  if (selected && (enabled || !matches(before)) && selected.epoch!==routeEpoch(target,member!.id,resource)) return fail('Access changed after this request. Ask the owner for a fresh route selection.')
  // Evidence for a further tool is that tool's own recorded refusal.
  // Without one the case stays on its own tool, even when there is nothing to change.
  const further=furtherTool(row,kind,resource)
  const evidence={...row,target_invocation:a.invocation ?? (further ? null : row.target_invocation)}
  if (!selected && (!matches(before) || further && prior?.state!=='verified')) corroborateTool(w,evidence,target,resource,member,before)
  if (!selected) pinOperation(w,row,a,kind,resource,member?.id)
  if (prior?.state==='verified' && matches(before)) return {repair:id,verified:true,summary:prior.summary,before:JSON.parse(prior.before_state),after:before,verification:prior.verification&&JSON.parse(prior.verification)}
  w.run('insert or ignore into workshop_permission_repairs(id,case_id,kind,pack,subject,resource,desired,before_state,after_state,state,summary,guest_user,guest_scope,created) values(?,?,?,?,?,?,?,?,null,\'pending\',null,null,null,?)',id,row.id,kind,target.id,subject,resource,desired,JSON.stringify(before),Date.now())
  c.guard()
  if (!sourceCaseValid(w,row)) return fail('The requesting owner or Alpha is no longer authorized.')
  if (!matches(before)) await change(target,{resource,member:member?.id,enabled})
  if (selected && isPluginRead(resource) && enabled) {
    c.guard()
    if (!sourceCaseValid(w,row) || selected.epoch!==routeEpoch(target,member!.id,resource)) return fail('The route selection is no longer current.')
    w.run('insert or replace into workshop_plugin_reads values(?,?,?,?)',member!.id,resource,row.id,selected.epoch)
  }
  after=toolGrant(target,member?.id,resource)
  if (!matches(after)) return fail('The permission change did not verify. Read the current grant before retrying.')
  const initial=JSON.parse(w.one('select before_state from workshop_permission_repairs where id=?',id).before_state)
  summary=matches(initial) ? `${subject} already had the requested ${resource} permission state. Investigate the original blocked operation.` : `Verified ${subject} ${enabled ? 'has' : 'does not have'} the ${resource} ${member?'member':'Pack'} grant in ${target.one('select name from pack').name}. ${enabled?'The affected work should retry through its normal entry point.':''}`.trim()
  const verification=!enabled ? {state:'revoked'} : isPluginRead(resource) ? {state:'grant_only',reason:'Awaiting a live read by the selected member.'}
    : failureEvidence(w,w.one('select * from workshop_permission_cases where id=?',row.id),target,resource,member?.id,verify,w.one('select created from workshop_permission_repairs where id=?',id).created)
  if (verification.state==='blocked') summary+=' Remaining blocker: '+verification.reason
  w.run("update workshop_permission_repairs set state='verified',after_state=?,summary=?,verification=? where id=?",JSON.stringify(after),summary,JSON.stringify(verification),id)
  const remaining=verification.state==='blocked' ? ' Something else is still in the way: '+verification.reason : ''
  if (enabled && !matches(initial) && ['member',null].includes(row.target_scope) && verification.state!=='blocked' && verification.state!=='grant_only')
    w.run('update workshop_permission_cases set repaired=coalesce(repaired,?) where id=?',Date.now(),row.id)
  sourceUpdate(w,row,id,(!enabled ? `Done. ${resource} is off for ${member ? subject : 'the Pack'}.`
    : matches(initial) ? `${member ? subject : 'The Pack'} already had access to ${resource}, so access wasn’t the problem.`
    : `Fixed. ${member ? subject : 'The Pack'} can use ${resource} now.`)+remaining)
  return {repair:id,verified:true,summary,before:JSON.parse(w.one('select before_state from workshop_permission_repairs where id=?',id).before_state),after,verification,failures:grantFailures(target,resource,member?.id)}
}

function validTarget(w:Pack,row:Row,target:ReturnType<typeof connectionTarget.parse>) {
  if (!sourceCaseValid(w,row) || target.scope.pack!==row.target_pack) return false
  const p=workshopPack(w,target.scope.pack)
  if (!p) return false
  const member=target.scope.member??(target.scope.thread && p.rows('select owner from app_threads where id=? and peer is null',target.scope.thread)[0]?.owner)
  return !!member && !!p.rows('select 1 from active_agents where id=?',member).length &&
    !p.rows("select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send' union all select 1 from kit_denials where resource='connections.send' and member=?",member).length
}

function verifiedRepair(w:Pack,row:Row,verify:VerifyPermission) {
  const target=workshopPack(w,row.target_pack)
  if (!target) return
  const repair=w.rows("select * from workshop_permission_repairs where case_id=? and state='verified' and before_state!=after_state and json_extract(desired,'$.enabled')=1 order by created desc,rowid desc limit 1",row.id)[0]
  if (!repair) return
  const desired=JSON.parse(repair.desired)
  if (repair.kind==='telegram_guest') {
    const guest=inspectPermissionGuest(target,repair.guest_user)
    if (!guest.after.enabled || !guest.after.allowed || guest.after.level!==desired.level || guest.scope!==repair.guest_scope) return
  } else {
    const state=toolGrant(target,desired.member??undefined,repair.resource)
    if (!state.enabled) return
    const verification=failureEvidence(w,row,target,repair.resource,desired.member??undefined,verify,repair.created)
    if (!['grant_only','grant_verified','operation_verified'].includes(verification.state)) return
    return {...repair,verification:JSON.stringify(verification)}
  }
  return repair
}

export function permissionNotificationAuthorized(p:Pack,c:Principal,input:ConnectionRequest,verify:VerifyPermission) {
  if (c.permissionsRole!=='resident' || !input.target || !input.authorization || input.authorization.pack!==p.id || input.deliveryGroup) return false
  try {
    const {task}=currentTask(p,c)
    const row=p.rows(`select c.*,n.origin,n.target,n.body,n.recipient notificationRecipient,n.contact_id,n.contact_version from workshop_permission_cases c
      join workshop_permission_notifications n on n.case_id=c.id where c.task=? and n.origin=?`,task.id,input.origin)[0]
    if (!row || !row.contact_authorized || row.mode!=='repair' || readOnlyEffects(c) || !validTarget(p,row,input.target) || row.body!==input.text || row.notificationRecipient!==input.recipient || JSON.stringify(connectionTarget.parse(JSON.parse(row.target)))!==JSON.stringify(input.target)) return false
    if (row.contact_id) {
      const target=workshopPack(p,row.target_pack)!
      const contacts=lookupPeopleBindings(join(target.dir,'../..'),target.id,row.recipient)
      // For Telegram the route can be pinned to the observed numeric ID. Verify
      // the approved contact using the case's original recipient alias instead.
      const original=p.one('select recipient from workshop_permission_cases where id=?',row.id).recipient
      if (!lookupPeopleBindings(join(target.dir,'../..'),target.id,original??row.recipient).some(x=>x.id===row.contact_id && x.version===row.contact_version) && !contacts.some(x=>x.id===row.contact_id && x.version===row.contact_version)) return false
    }
    return !!verifiedRepair(p,row,verify)
  } catch {return false}
}

async function notifyCase(w:Pack,row:Row,c:Principal,a:Row,targetPack:Pack,broker:Broker|undefined,signal:AbortSignal,verify:VerifyPermission) {
  if (row.mode!=='repair' || readOnlyEffects(c) || !sourceCaseValid(w,row)) return fail('No outbound message is authorized for this inspection case.')
  if (!row.contact_authorized || !row.recipient) return fail('The case must authorize outreach to the affected person before notification.')
  const repair=verifiedRepair(w,row,verify)
  if (!repair) return fail('Verify a permission repair before contacting the affected person.')
  w.run('update workshop_permission_repairs set verification=? where id=?',repair.verification,repair.id)
  const saved=w.rows('select * from workshop_permission_notifications where case_id=?',row.id)[0]
  if (saved && !['pending','unavailable'].includes(saved.state)) return caseReceipt(w,row)
  const recipient=String(row.recipient??a.recipient??'').trim()
  if (!recipient || a.recipient && String(a.recipient).toLowerCase()!==recipient.toLowerCase()) return fail('Choose the affected person in this permission case.')
  if (!broker) return {state:'unavailable',reason:'The connected conversation provider is unavailable.'}
  let account=recipient, member:string|undefined, contactId:string|undefined,contactVersion:number|undefined
  const channel=repair.kind==='telegram_guest' ? 'telegram' : a.channel??'telegram'
  if (repair.kind==='telegram_guest') {
    if (a.channel && a.channel!=='telegram') return fail('The guest repair is bound to the verified Telegram conversation.')
    const verified=inspectPermissionGuest(targetPack,recipient)
    if (verified.user!==repair.guest_user || !verified.after.allowed || verified.scope!==repair.guest_scope || excludedName(caseDirective(row),verified.recipient)) return fail('The repaired Telegram account no longer matches the case.')
    account=verified.user;member=verified.member;contactId=verified.contactId;contactVersion=verified.contactVersion
  } else {
    const contacts=lookupPeopleBindings(join(targetPack.dir,'../..'),targetPack.id,recipient)
    const directive=caseDirective(row)
    const names=[recipient,...contacts.flatMap(contact=>[contact.name,...contact.aliases,contact.telegram].filter(Boolean))]
    if (!names.some(name=>namedRecipient(directive,name)) || names.some(name=>excludedName(directive,name))) return fail('The authenticated request must identify the affected person before contacting them about an agent grant.')
    if (channel==='slack') {
      // Slack's existing outbound connector resolves an exact connected user or DM ID.
      // The requester must identify the account in the original authenticated message.
      if (!/^[UD][A-Z0-9]+$/.test(recipient) || !namedRecipient(directive,recipient)) return fail('Slack delivery needs the affected person’s exact connected Slack user or DM ID in the authenticated request. Otherwise use their verified Telegram contact.')
    } else {
      if (contacts.length!==1) return fail('Choose the exact owner-approved contact for this Pack.')
      contactId=contacts[0].id;contactVersion=contacts[0].version
    }
    if (channel==='telegram') {
      const verified=inspectPermissionGuest(targetPack,recipient)
      if (!verified.after.allowed) return fail('The affected contact has no active Telegram access to this Pack. Inspect guest access before sending.')
      account=verified.user;member=verified.member
    }
  }
  const origin=stableId(['permission-retry-notice',row.id])
  const selector={origin,scopes:[{pack:targetPack.id,...(member&&{member})}],channel,recipient:account}
  const resolved=saved ? {target:connectionTarget.parse(JSON.parse(saved.target))} : connectionResolution.parse(await broker('connectedMessageResolve',selector,signal))
  if (!resolved.target) return {state:'unavailable',reason:resolved.reason??'No active private conversation matches the affected person.'}
  c.guard()
  if (!validTarget(w,row,resolved.target)) return fail('The verified connected Pack agent is unavailable to send this message.')
  const restored=repair.kind==='telegram_guest' ? 'your Telegram admission' : `the restored local ${repair.resource} grant`
  const code=retryCode(row.id)
  const text=`Latch from the Workshop here. I verified ${restored} in ${targetPack.one('select name from pack').name}. Please retry the original request and reply to this message with worked or blocked (or ${code} worked / blocked).`
  w.tx(()=>{
    w.run('update workshop_permission_cases set recipient=? where id=? and recipient is null',recipient,row.id)
    w.run("insert or ignore into workshop_permission_notifications values(?,?,?,?,?,?,?, 'pending',null,null,?,null,null)",row.id,origin,account,contactId??null,contactVersion??null,JSON.stringify(resolved.target),text,Date.now())
  })
  const pin=w.one('select * from workshop_permission_notifications where case_id=?',row.id)
  if (pin.recipient!==account || pin.target!==JSON.stringify(resolved.target) || pin.body!==text) return fail('A different retry recipient was already reserved for this case.')
  const {task}=currentTask(w,c)
  const sent=connectedMessageResult.parse(await broker('connectedMessageSend',{...selector,text,target:resolved.target,authorization:{pack:w.id,task:task.id,thread:c.session,run:c.run,epoch:task.epoch}},signal))
  w.run('update workshop_permission_notifications set state=?,receipt=?,reference=?,sent_at=?,reason=? where case_id=?',sent.state,sent.receipt??null,sent.reference??null,sent.state==='sent'?Date.now():null,sent.reason??null,row.id)
  sourceUpdate(w,row,'notification/'+sent.state,sent.state==='sent' ? `I messaged ${recipient} on ${channel==='slack'?'Slack':'Telegram'} and asked them to try again.` : `I couldn’t confirm my message to ${recipient} was sent. ${sent.reason??'Check that conversation before sending another.'}`)
  return caseReceipt(w,row)
}

function assignEngineering(w: Pack, row: Row, a: Row, source: {target: Pack} | {alpha: true}) {
  if (!a.request) return fail('Describe the reproduced runtime permission failure using sanitized technical evidence.')
  const reason=scrub(a.request)
  w.tx(()=>{
    const existing=w.rows('select task from workshop_permission_escalations where case_id=?',row.id)[0]
    if (existing) return
    const engineer=workshopEngineer(w)
    const root=stableId(['permission-engineering',row.id])
    const brief=`Latch permission case ${row.id} found an upstream Wolfpack access blocker. Reproduce in a disposable Pack and open the engineering fix yourself using the repository contribution workflow. Verify the original entry point. Preserve authority boundaries and return the evidence and PR to Latch; no live permission changes or deployment are authorized by this handoff. Sanitized blocker: ${reason}`
    w.run('insert into roots(id,objective) values(?,?)',root,brief)
    const assigned=w.task(root,engineer.owner,engineer.thread,brief)
    const origin=w.event(engineer.thread,assigned,'system','text',{text:brief,permissionCase:row.id})
    trackConversationWork(w,engineer.thread,assigned,brief,origin)
    w.run('insert into workshop_permission_escalations values(?,?,?)',row.id,assigned,reason)
    if ('alpha' in source)
      w.run("update workshop_permission_cases set alpha_return='engineering' where id=?",row.id)
    else {
      recordReportedOperation(w,row,source.target,a)
      const recorded = w.one('select * from workshop_permission_cases where id=?',row.id)
      // A recorded denial has its own post-deployment retry. Other Alpha jobs need the engineering result.
      if (['waiting','returned'].includes(recorded.alpha_return) && !blockedJob(w,recorded))
        w.run("update workshop_permission_cases set blocker=?,alpha_return='engineering' where id=?",reason,row.id)
      else w.run('update workshop_permission_cases set blocker=?,retry_build=? where id=?',reason,buildInfo().commit,row.id)
    }
  })
  const escalated=w.one('select * from workshop_permission_cases where id=?',row.id)
  const status=blockerStatus(w,escalated,true,w.rows('select state from workshop_permission_notifications where case_id=?',row.id)[0])
  // The same key as report, so a later report of this block does not post it twice.
  sourceUpdate(w,escalated,'blocker/'+status.key,status.text)
  return caseReceipt(w,escalated,'target' in source)
}

// A returned inspection grants no rights to Latch. The original, authenticated Alpha job
// can separately ask Workshop engineering to reproduce a product defect in a disposable Pack.
function alphaEngineering(p: Pack, w: Pack, task: Row, c: Principal, a: Row) {
  if (readOnlyEffects(c) || c.ownerRestraint || !c.ownerPeople || !a.case ||
      Object.keys(a).some(key => !['action', 'case', 'request'].includes(key)))
    return fail('Use the returned case ID and a sanitized description of the reproduced defect in the original owner task.')
  const row = w.rows(`select * from workshop_permission_cases where id=? and authority='alpha'
    and source_pack=? and source_task=? and target_pack=? and alpha_return in ('returned','engineering','engineering_blocked','engineering_returned','release_returned')`,
    a.case, p.id, task.id, p.id)[0]
  if (!row || !currentAlphaCase(p,w,row) || Date.now() - row.alpha_at > retryWindow ||
      latestAnswerSince(p, task.id, task.started) || !hasAlphaReceipt(p, task.id, stableId(['alpha-follow-through',row.id])))
    return fail('Engineering follow-up requires the original Alpha job and its returned Workshop blocker.')
  return assignEngineering(w,row,a,{alpha:true})
}

export async function permissionCaseTool(p:Pack,c:Principal,a:Row,change:RepairTool,broker:Broker|undefined,signal:AbortSignal,verify:VerifyPermission) {
  const {task,role}=currentTask(p,c)
  const w=workshopOf(p)
  if (!w) return fail('The Workshop is unavailable.')
  installPermissionCases(w)
  if (role==='requester' || role==='observer') {
    if (role==='observer' && Object.keys(a).some(key=>key!=='action' && key!=='resource'))
      return fail('Use only the blocked tool ID in this assignment.')
    if (a.action==='status') {
      const rows=w.rows('select * from workshop_permission_cases where source_pack=? and source_task=? and (? is null or id=?)',p.id,task.id,a.case??null,a.case??null)
      return {cases:rows.filter(row=>sourceCaseValid(w,row)).map(row=>caseReceipt(w,row,false))}
    }
    if (a.action!=='request') return fail('Request your own access check or read its status.')
  }
  if (a.action==='request') return requestCase(p,c,a,w,task,role)
  const assignment=role==='resident' ? w.rows('select * from workshop_permission_cases where task=?',task.id)[0] : undefined
  if (assignment?.authority==='observer' && !['inspect','status','report'].includes(a.action))
    return fail('This assignment is limited to inspecting the blocked tool.')
  if (a.action==='directory') {
    const available=role==='alpha'?[p]:assignment && ['alpha','requester'].includes(assignment.authority)?workshopPacks(w).filter(pack=>pack.id===assignment.source_pack):workshopPacks(w)
    return {packs:available.map(pack=>({id:pack.id,name:pack.one('select name from pack').name,agents:pack.rows('select id,name from active_agents order by name'),
      ...(a.recipient && {contacts:lookupPeopleBindings(join(pack.dir,'../..'),pack.id,a.recipient).map(contact=>({name:contact.name,telegram:contact.telegram?true:false}))})}))}
  }
  if (a.action==='cases' || a.action==='status') {
    const rows=w.rows('select * from workshop_permission_cases where (? is null or id=?) and (?!=\'alpha\' or source_pack=?) and (? is null or id=?) order by created desc limit 20',a.case??null,a.case??null,role,p.id,assignment?.id??null,assignment?.id??null)
    return {cases:rows.filter(row=>sourceCaseValid(w,row)).map(row=>caseReceipt(w,row,role==='resident'))}
  }
  if (role==='alpha' && a.action==='escalate') return alphaEngineering(p,w,task,c,a)
  if (role!=='resident' || p!==w) return fail('Latch executes permission cases. Request a case and read its status.')
  let row=assignment
  if (a.case && row?.id!==a.case) return fail('This assignment cannot execute another permission case.')
  if (!row) {
    const created=requestCase(p,c,a,w,task,role)
    row=w.one('select * from workshop_permission_cases where id=?',created.case)
  }
  const target=bindTarget(w,row,a);row=w.one('select * from workshop_permission_cases where id=?',row.id)
  if (a.action==='escalate') {
    if (row.mode!=='repair' || readOnlyEffects(c)) return fail('This case is inspection only.')
    return assignEngineering(w,row,a,{target})
  }
  if (a.action==='report') {
    if (!a.request) return fail('Describe the exact unresolved permission blocker.')
    const reason=scrub(a.request)
    // Record the last decision seen by a changed finding in the same write as the report.
    // Replaying the same finding must not move it past a more recent owner answer.
    if (row.blocker !== reason) {
      const answer = row.alpha_return === 'waiting' && row.source_pack === target.id
        ? latestAnswerSince(target, row.source_task, row.created - 1) : undefined
      w.run('update workshop_permission_cases set blocker=?,alpha_report_answer=? where id=?',reason,answer?.id??null,row.id)
    }
    const assigned=w.rows('select 1 from workshop_permission_escalations where case_id=?',row.id).length>0
    const notification=w.rows('select state from workshop_permission_notifications where case_id=?',row.id)[0]
    recordReportedOperation(w,row,target,a)
    // Reassigning row here would drop its type narrowing in the escalation closure above.
    const reported=w.one('select * from workshop_permission_cases where id=?',row.id)
    const status=blockerStatus(w,reported,assigned,notification)
    sourceUpdate(w,reported,'blocker/'+status.key,status.text)
    return caseReceipt(w,w.one('select * from workshop_permission_cases where id=?',row.id))
  }
  if (a.action==='inspect') {
    if (row.authority==='observer') {
      if (!a.resource || a.kind==='telegram_guest') return fail('Choose a tool to inspect in this Pack.')
      const member=memberOf(target,a.member??row.target_member)!
      return {case:row.id,agent:member.name,resource:a.resource,grant:toolGrant(target,member.id,a.resource)}
    }
    if (a.kind==='telegram_guest') {
      const recipient=a.recipient??row.recipient
      if (!recipient) return fail('Specify the affected Telegram contact.')
      if (row.recipient && row.recipient.toLowerCase()!==String(recipient).toLowerCase()) return fail('This case is bound to a different affected person.')
      const guest=inspectPermissionGuest(target,recipient)
      bindGuest(w,row,guest)
      pinOperation(w,row,a,'telegram_guest','telegram.guest_access')
      w.run('update workshop_permission_cases set recipient=? where id=? and recipient is null',recipient,row.id)
      return {case:row.id,person:guest.recipient,agent:guest.agent,permission:guest.after}
    }
    if (!a.resource) return {case:row.id,routes:packTools(target).map(([id])=>id).filter(id=>!isPluginRead(id)||target===w),pack:target.one('select name from pack').name,agents:target.rows('select id,name from active_agents order by name'),sources:target.rows('select id,label,state from kit_sources where owner is null')}
    // Looking is open across the Packs this case may read. Only a first look at an agent the
    // request can mean settles who the case is about; a repair still has to match the request.
    const home=target.id===row.target_pack
    const seen=memberOf(target,a.member??(home ? row.target_member??undefined : undefined))
    const member=seen && home && !row.target_member && row.target_scope!=='pack' && !namesAnother(target,caseDirective(row),seen.id)
      ? bindMember(w,row,target,seen.id) : seen
    const grant=toolGrant(target,member?.id,a.resource)
    return {case:row.id,agent:member?.name,resource:a.resource,grant,failures:grantFailures(target,a.resource,member?.id)}
  }
  if (a.action==='repair' && row.target_routes && !a.resource) {
    if (a.kind==='telegram_guest') return fail('Only the selected tool routes are authorized.')
    const results=[]
    for (const {resource} of selectedRoutes(row)) {
      signal.throwIfAborted()
      results.push({resource,...await repairCase(w,row,c,{...a,resource},target,change,verify)})
    }
    return {case:row.id,results}
  }
  if (a.action==='repair') return repairCase(w,row,c,a,target,change,verify)
  if (a.action==='notify') return notifyCase(w,row,c,a,target,broker,signal,verify)
  return fail('Choose a supported permission case action.')
}
