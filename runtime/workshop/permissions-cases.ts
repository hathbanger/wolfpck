import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Pack } from '../store.ts'
import { chiefPrincipal, chiefReviewLead } from '../command-center.ts'
import { packAlphaContacts } from '../command-center-home.ts'
import { storedIntakeFiles } from '../chat-uploads.ts'
import { conversationHasUnconfirmedEffects, trackConversationWork } from '../conversation-work.ts'
import { goalForTask, signalOwnerGoal } from '../durable-goals.ts'
import { buildInfo } from '../version.ts'
import { lookupPeopleBindings } from '../people.ts'
import { currentTelegramOwner, inspectPermissionGuest } from '../telegram-guest-access.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import { currentSlackOwnerDM } from '../slack-dm.ts'
import { slackChannelTask, slackPairedOwner } from '../slack-channel.ts'
import { connectionRequest, connectionTarget, connectionResolution, connectedMessageResult, type ConnectionRequest } from '../connected-message-contract.ts'
import { isPluginRead, ownerRoutes, requestsRoutes, routeEpoch, selectedRoutes } from './permission-routes.ts'
import { KitError, packTools, scrub, readOnlyEffects, toolAudience, type Principal, type Row } from '../toolkit/contracts.ts'
import { permissionsResident } from './permissions-resident.ts'
import { recipientRetry } from './permission-retry-receipt.ts'
import { workshopOf, workshopPack, workshopPacks } from './workspace.ts'
import { workshopEngineer } from './watch-engineering.ts'
import { ownerExecution, privateOwnerRequest } from '../toolkit/owner-execution.ts'
import { toolGrantDenial } from '../toolkit/access.ts'
import { verifyPermissionInvocation } from '../toolkit/host.ts'
import { checkApprovalOpen } from '../open-questions.ts'
import { wentUnanswered } from '../unanswered-questions.ts'
import { askToGrant, grantAuthority, withdrawGrantCard, notNow, openFromCard, openGrant, type GrantCard, type GrantChange } from '../authority/grant.ts'
import { decisionLifetime } from '../authority/reader.ts'
import { explainRefusal, mostBlocking, recordedRefusals, settledByAgent, type RecordedRefusal, type RefusalCode } from '../authority/refusals.ts'

export type PermissionsRole = 'owner' | 'alpha' | 'resident' | 'requester' | 'observer'
type Broker = (op:string,args:Row,signal?:AbortSignal)=>Promise<any>
type RepairTool = (p:Pack,input:Row)=>Promise<unknown>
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

/** Messages in this chat always become tracked work, so a fast reply never answers a request to repair access. */
export function isPermissionsChat(p:Pack,thread:string) {
  const w=workshopOf(p)
  return !!w && p===w && permissionsResident(w)?.thread===thread
}

export const alphaOwnershipGuidance = '\nAs Pack Alpha, own the requested outcome. On follow-ups, check prior work and workshop.permissions cases before asking for another inspection. Look for a direct route first with tools.find and toolkit.check. Use team.access for disabled tools. For a requested remote integration, check mcp.connect and use its official endpoint in the original private job. Leave sign-in to the owner, then verify the installed tools with a safe read. When a capability is missing, use the existing owner request to assign the work and track its receipt. A closed inspection with a blocker returns to your job once. If a reproduced Wolfpack defect still needs engineering, use workshop.permissions escalate with that returned case and sanitized evidence. Keep status-only requests informational. Respect stops and check for work already under way. Report what you verified and any exact step only the owner can take.'

export const permissionsRequestGuidance = '\nWhen Wolfpack refuses a tool you need, use workshop.permissions request. It reads the recorded refusal, so describe nothing: with no arguments it takes the newest refusal in this job, or pass resource or invocation to choose one. To help another agent, pass member and pack. It answers at once: the access is on, the owner has a card for that exact change, or the reason and who can fix it. Keep working on anything else while a card is open. When access comes on, call the tool again. If the job had stopped, Wolfpack resumes it. Do not ask for an access change in your own question or tell the owner to change a setting that a card already covers.'

const caseTable = (name:string) => `create table if not exists ${name}(
    id text primary key, source_pack text not null, source_task text not null, source_thread text not null,
    source_member text not null, source_root text not null, source_event text, authority text not null,
    mode text not null, original text not null, request text not null, target_pack text,
    recipient text, task text references tasks, created integer not null, target_member text, blocker text, target_resource text, target_routes text, target_kind text, target_change text, target_invocation text, target_scope text, target_guest_user text, target_guest_scope text, contact_authorized integer not null default 0,
    reported_resource text, reported_member text, retry_build text, repaired integer, retried integer, alpha_build text, alpha_at integer, alpha_return text, alpha_report_answer text,
    code text, result text, card text, blocked_task text, refused integer, detail text)`

export function installPermissionCases(w:Pack) {
  w.db.exec(`${caseTable('workshop_permission_cases')};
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
  if (!w.rows('pragma table_info(workshop_permission_repairs)').some(column=>column.name==='verification'))
    w.db.exec('alter table workshop_permission_repairs add column verification text')
  // Earlier versions kept one case per job, so a second blocked tool was refused. Existing receipts are kept.
  const columns=w.rows('pragma table_info(workshop_permission_cases)').map(column=>String(column.name))
  if (!columns.includes('code')) {
    const scoped=columns.includes('target_scope')
    w.db.exec('pragma foreign_keys=off')
    try {
      w.tx(()=>{
        w.db.exec(`drop table if exists workshop_permission_cases_next;${caseTable('workshop_permission_cases_next')};
          insert into workshop_permission_cases_next(${columns.join(',')}) select ${columns.join(',')} from workshop_permission_cases;
          drop table workshop_permission_cases;
          alter table workshop_permission_cases_next rename to workshop_permission_cases;`)
        if (!scoped) w.run(`update workshop_permission_cases set target_scope='member' where target_member is not null`)
      })
    } finally { w.db.exec('pragma foreign_keys=on') }
  }
  w.run("create index if not exists pending_alpha_returns on workshop_permission_cases(alpha_return) where alpha_return in ('waiting','engineering','engineering_blocked','engineering_returned')")
  w.run("create index if not exists permission_cases_by_job on workshop_permission_cases(source_pack,source_task)")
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
    return !!source && row.target_pack===p.id && row.target_member===source.owner &&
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
  if (key.startsWith('blocker/') && legacyOpenTool(w,row) && !w.rows('select 1 from workshop_permission_notifications where case_id=?',row.id).length) return
  const id=stableId(['permission-update',row.id,key])
  p.tx(()=>{
    if (p.rows('select 1 from events where id=?',id).length) return
    p.event(row.source_thread,row.source_task,row.source_member,'text',{text:'Latch · '+scrub(text),permissionCase:row.id},id)
  })
}

function packWith(w:Pack,member:string) {
  const having=workshopPacks(w).filter(p=>p.rows('select 1 from active_agents where id=? or name=? collate nocase',member,member).length)
  if (having.length>1) return fail('Choose the exact Pack from the permission directory.')
  return having[0]
}

type Target = ReturnType<typeof caseTarget>
/** The Pack, agent and tool a request is about. Exact names and recorded refusals only; nothing is read from wording. */
function caseTarget(w:Pack,p:Pack,c:Principal,a:Row,task:Row,role:PermissionsRole,assignment:Row|undefined) {
  const self=role==='requester' || role==='observer'
  const owned=assignment && assignment.authority!=='owner' ? workshopPack(w,assignment.source_pack) : undefined
  let pack=a.pack ? exactPack(w,a.pack) : assignment?.target_pack ? exactPack(w,assignment.target_pack) : undefined
  if (self && (pack && pack!==p || a.member && memberOf(p,a.member)?.id!==c.member || a.recipient || a.kind==='telegram_guest'))
    return fail('Request a case for one of your own tools in this Pack.')
  if (role==='alpha' && pack && pack!==p) return fail('An Alpha can request permission repairs only for its own Pack. The instance owner can route a cross-Pack case through Chief or Latch.')
  if (owned && pack && pack!==owned) return fail('This case is bound to the affected Pack. Open a separate authorized case for a different Pack.')
  if (!pack && a.member && role!=='alpha') pack=packWith(w,a.member)
  pack??=p
  const member=memberOf(pack,a.member ?? assignment?.target_member ?? (pack===p ? c.member : undefined))
  const own=pack===p && member?.id===c.member
  const recorded=recordedRefusals(pack,{member:member?.id,...(own && {root:String(task.root)})})
  const picked=a.invocation ? recorded.find(one=>one.invocation===a.invocation)
    : a.resource ? recorded.find(one=>one.tool===a.resource || one.resource===a.resource) : mostBlocking(recorded)
  const tool=picked ? picked.resource ?? picked.tool : a.invocation ? undefined : a.resource as string|undefined
  return {pack,member,own,recorded,picked,tool}
}

/** What is wrong now. The switches are read again, because they can change after a refusal was recorded. */
function currentBlock(c:Principal,{pack,member,own,picked,tool}:Target):{code:RefusalCode|'open_now';agents:{id:string;name:string}[]}|undefined {
  if (!tool || !member) return
  const known=packTools(pack).some(([id])=>id===tool) || pack.rows('select 1 from kit_sources where id=? and (owner is null or owner=?)',tool,member.id).length>0
  if (!known) return picked && {code:picked.code==='member_off' || picked.code==='pack_off' ? 'plugin_off' : picked.code,agents:[]}
  if (isPluginRead(tool)) return pluginReadGrant(pack,member.id,tool) ? undefined : {code:'owner_route',agents:[]}
  const audience=[...new Set([member.id as string,...(own ? toolAudience(c,tool) : [])])]
  const denial=toolGrantDenial(pack,tool,audience)
  if (denial==='pack_disabled') return {code:'pack_off',agents:[]}
  if (denial==='member_denied') return {code:'member_off',agents:pack.rows(`select a.id,a.name from kit_denials d join active_agents a on a.id=d.member
    where d.resource=? and d.member in (select value from json_each(?)) order by a.name`,tool,JSON.stringify(audience)) as {id:string;name:string}[]}
  if (!picked) return
  return {code:picked.code==='member_off' || picked.code==='pack_off' ? 'open_now' : picked.code,agents:[]}
}

const listed=(refusals:RecordedRefusal[])=>refusals.slice(0,8).map(({invocation,tool,code,at})=>({invocation,tool,code,at}))
const nothingRecorded=(target:Target)=>({
  result:'nothing_recorded',recorded:listed(target.recorded),
  text:(target.own ? 'Wolfpack has no refusal on record for that in this job' : 'Wolfpack has no recent refusal on record for that agent and tool')+', and nothing is switched off, so there is no access to repair. '+
    (target.recorded.length ? 'Choose one of the recorded failures by invocation.' : target.own ? 'Try the tool itself first.' : 'Name the exact agent and tool, or have that agent try it again.'),
})

const caseId=(p:Pack,task:Row,fields:Row)=>stableId(['permission-case',p.id,task.id,fields.target_pack,fields.target_member??null,fields.target_kind??null,fields.target_resource??null])

function openCase(w:Pack,p:Pack,task:Row,role:PermissionsRole,mode:'inspect'|'repair',fields:Row) {
  const self=role==='requester' || role==='observer'
  const id=caseId(p,task,fields)
  const event=role==='observer' ? undefined : openingMessage(p,task)
  const row:Row={source_event:event?.id??null,original:self ? '' : scrub(String(event?.text ?? task.input ?? '')),request:'',repaired:null,retried:null,card:null,blocker:null,...fields}
  const names=Object.keys(row)
  w.run(`insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,created,${names.join(',')})
    values(?,?,?,?,?,?,?,?,?,${names.map(()=>'?').join(',')}) on conflict(id) do update set mode=excluded.mode,${names.map(name=>`${name}=excluded.${name}`).join(',')}`,
    id,p.id,task.id,task.thread,task.owner,task.root,role==='resident'?'owner':role,mode,Date.now(),...names.map(name=>row[name] ?? null))
  return w.one('select * from workshop_permission_cases where id=?',id)
}

function openingMessage(p:Pack,task:Row) {
  return p.rows(`select e.id,json_extract(e.body,'$.text') text,
      (e.author='owner' and (json_extract(e.body,'$.ownerReportAuthorized')=1 or json_extract(e.body,'$.nativeOwnerAnswer')=1 or json_type(e.body,'$.chiefIntake')='object')) authenticated
    from events e where e.task=? and e.thread=? and (e.author='owner' or e.author='system' and json_type(e.body,'$.slackRequester')='object') and e.kind='text'
    and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid limit 1`,chiefReviewLead(p,task.id)??task.id,task.thread)[0]
}

/** Find what was refused, see what would fix it, and fix it, ask the owner once, or say who can. */
async function resolveBlock(p:Pack,c:Principal,a:Row,w:Pack,task:Row,role:PermissionsRole,assignment:Row|undefined,signal:AbortSignal) {
  settleCards(w)
  const target=caseTarget(w,p,c,a,task,role,assignment)
  if (!assignment && a.invocation && target.member && (!a.resource || a.resource==='github.pull_request')) {
    const fields={target_pack:target.pack.id,target_member:target.member.id,target_resource:'github.pull_request',target_kind:'tool',target_invocation:a.invocation}
    const finding=pinnedPrFinding(target.pack,{...fields,authority:role,source_task:task.id,created:Date.now()})
    if (finding) {
      const prior=w.rows('select * from workshop_permission_cases where id=? and target_invocation=?',caseId(p,task,fields),a.invocation)[0]
      if (prior) return caseReceipt(w,prior,role==='resident')
      const details={...fields,request:finding}
      if (role==='resident') return caseReceipt(w,openCase(w,p,task,role,'inspect',{...details,result:'latch',task:task.id}))
      return assignLatch(w,p,c,task,role,'inspect',details)
    }
  }
  const block=currentBlock(c,target)
  const {pack,member,picked,tool}=target
  if (!block || !tool || !member) return nothingRecorded(target)
  const inspect=a.mode==='inspect' || readOnlyEffects(c)
  const fields:Row={target_pack:pack.id,target_member:member.id,target_resource:tool,target_kind:'tool',target_scope:block.code==='pack_off' ? 'pack' : 'member',
    target_invocation:picked?.invocation??null,blocked_task:picked?.task??null,refused:picked?.at??null,code:block.code,detail:target.own && picked ? picked.detail : null,
    request:role==='requester' || role==='observer' ? 'Check my access to '+tool : scrub(String(a.request ?? 'Check access to '+tool)).slice(0,4000)}
  const internal=role==='resident'
  if ((role==='owner' || internal) && !inspect && !chiefReviewLead(p,task.id) && picked?.code==='member_off' &&
      block.code==='member_off' && block.agents.length===1 && block.agents[0].id===member.id) {
    const event=openingMessage(p,task)
    if (event?.authenticated) fields.recipient=ownerNoticeRecipient(w,pack,member,tool,event.text)??null
  }
  const saved=()=>w.rows('select * from workshop_permission_cases where id=?',caseId(p,task,fields))[0]
  // An open card and a finished fix keep their record until the job has resumed.
  const settle=(result:string,code=block.code)=>{
    const now=saved()
    return caseResult(w,now?.result==='asked' || now?.result==='fixed' && result==='open_now' ? {...now,result,code}
      : openCase(w,p,task,role,inspect || result==='declined' ? 'inspect' : 'repair',{...fields,result,code}),internal)
  }
  // The agent settles these by itself, so they are answered without opening a case.
  if (settledByAgent.some(code=>code===block.code)) {
    const {reason,next}=explainRefusal(block.code as RefusalCode,tool,member.name)
    return {result:'explained',code:block.code,resource:tool,recorded:listed(target.recorded),text:[reason,next,fields.detail && 'The refusal said: '+fields.detail].filter(Boolean).join(' ')}
  }
  if (block.code==='open_now') return settle('open_now')
  if (block.code==='bug') {
    if (internal) return caseResult(w,openCase(w,p,task,role,inspect ? 'inspect' : 'repair',{...fields,result:'latch',task:task.id}),internal)
    const active=w.rows(`select c.* from workshop_permission_cases c join tasks t on t.id=c.task where c.source_pack=? and c.source_task=? and c.target_resource=? and c.target_member=?
      and c.result='latch' and c.target_invocation is ?`,p.id,task.id,tool,member.id,fields.target_invocation)[0]
    return active ? caseResult(w,active,false) : assignLatch(w,p,c,task,role,inspect ? 'inspect' : 'repair',fields)
  }
  if (block.code!=='member_off' && block.code!=='pack_off') return settle('explained')
  if (inspect) return a.mode==='inspect' && !readOnlyEffects(c) ? settle('explained') : settle('held',c.leadLimit ? 'lead_limit' : 'owner_hold')
  const change:GrantChange={pack:pack.id,packName:String(pack.one('select name from pack').name),tool,agents:block.code==='pack_off' ? [] : block.agents}
  const authority=await grantAuthority(p,task,pack,change,!!c.scheduled,signal)
  signal.throwIfAborted()
  currentTask(p,c)
  if (authority.state==='changed') throw new KitError('stale','The owner wrote something new while this was checked. Read it, then try again.')
  if (authority.state==='declined') {
    const refused=settle('declined')
    return authority.quote ? {...refused,text:`${tool} stays off for ${member.name}, because the owner asked for that: “${authority.quote}” Do not ask again unless the owner says otherwise. Finish without it or report what is left.`} : refused
  }
  if (authority.state==='limited') return settle('held','lead_limit')
  if (authority.state==='nobody') return settle('explained')
  if (authority.state==='ask') {
    const asked=askToGrant(p,c,task,pack,change,authority.why)
    if (!('card' in asked) || !asked.card) return settle(asked.state)
    const row=openCase(w,p,task,role,'repair',{...fields,result:'asked',card:asked.card})
    return {...caseResult(w,{...row,result:asked.state},internal),card:asked.card,open:true}
  }
  const row=openCase(w,p,task,role,'repair',{...fields,result:'fixing'})
  const repairs=change.agents.map(agent=>startRepair(w,row,pack,tool,agent,authority.event))
  openGrant(pack,{tool,agents:change.agents.map(({id})=>id)})
  finishRepairs(w,row,pack,repairs)
  withdrawGrantCard(p,change)
  return caseResult(w,saved(),internal)
}

/** Written before the switch changes, so a restart in between can still check it and resume the work. */
function startRepair(w:Pack,row:Row,pack:Pack,tool:string,agent:{id:string;name:string}|undefined,by:string) {
  const id=stableId(['permission-repair',row.id,'tool',pack.id,agent?.id??null,tool,by])
  w.run(`insert or ignore into workshop_permission_repairs(id,case_id,kind,pack,subject,resource,desired,before_state,state,created) values(?,?,'tool',?,?,?,?,?,'pending',?)`,
    id,row.id,pack.id,agent?.name??'Pack',tool,JSON.stringify({enabled:true,member:agent?.id??null}),JSON.stringify(row.recipient && row.target_kind==='tool' ? toolGrant(pack,agent?.id,tool) : agent ? {memberDenied:true,enabled:false} : {packDisabled:true,enabled:false}),Date.now())
  return id
}

/** Reads the switches back and rechecks the refused call before anything is reported as fixed. */
function finishRepairs(w:Pack,row:Row,pack:Pack,ids:string[]) {
  const repairs=ids.map(id=>w.one('select * from workshop_permission_repairs where id=?',id))
  const states=repairs.map(repair=>toolGrant(pack,JSON.parse(repair.desired).member??undefined,repair.resource))
  const on=repairs.length>0 && states.every((state,at)=>JSON.parse(repairs[at].desired).member ? !state.memberDenied : !state.packDisabled)
  if (!on) {
    w.run("update workshop_permission_cases set result='not_applied' where id=?",row.id)
    return
  }
  const tool=row.target_resource
  const called=row.target_invocation && pack.rows('select tool from kit_activity where id=?',row.target_invocation)[0]?.tool
  const verification=called ? verifyPermissionInvocation(pack,called,row.target_member??undefined,row.target_invocation,repairs[0].created)
    : {state:'grant_only',reason:'No refused call was recorded, so only the switch was checked.'}
  const blocked=verification.state==='blocked'
  const names=repairs.map(repair=>repair.subject==='Pack' ? 'Everyone in the Pack' : repair.subject).join(' and ')
  const text=`Fixed. ${names} can use ${tool} now.`+(blocked ? ' Something else is still in the way: '+verification.reason : '')
  w.tx(()=>{
    for (const [at,repair] of repairs.entries())
      w.run("update workshop_permission_repairs set state='verified',after_state=?,summary=?,verification=? where id=?",JSON.stringify(states[at]),text,JSON.stringify(verification),repair.id)
    w.run('update workshop_permission_cases set result=?,repaired=?,retried=null where id=?',blocked ? 'still_blocked' : 'fixed',blocked ? null : Date.now(),row.id)
    if (!blocked && row.recipient && repairs.length===1 && JSON.parse(repairs[0].before_state).memberDenied && states[0].enabled)
      queueRepairNotice(w,row,pack)
  })
  sourceUpdate(w,row,repairs[0].id,text)
}

// Only the entire authenticated owner message can authorize this extra action. An
// attachment, quote, partial match, agent's summary or tool argument cannot do it.
function ownerNoticeRecipient(w:Pack,pack:Pack,member:Row,tool:string,text:unknown) {
  const request=typeof text==='string' && /^Restore ([\w.:-]+) for ([^\r\n]+?) in ([^\r\n]+?) and notify Slack ([UW][A-Z0-9]+) to retry[.]?$/u.exec(text.trim())
  if (!request || request[1]!==tool) return
  const [, , name, packName, recipient]=request
  const packs=workshopPacks(w).filter(p=>p.id===packName || String(p.one('select name from pack').name).toLowerCase()===packName.toLowerCase())
  const people=pack.rows('select id from active_agents where id=? or name=? collate nocase',name,name)
  if (packs.length===1 && packs[0].id===pack.id && people.length===1 && people[0].id===member.id) return recipient
}

function queueRepairNotice(w:Pack,row:Row,pack:Pack) {
  const resident=permissionsResident(w)
  if (!resident || row.task || row.mode!=='repair' || row.authority!=='owner' || !sourceCaseValid(w,row)) return
  const root=stableId(['permission-notice-work',row.id])
  if (w.rows('select 1 from roots where id=?',root).length) return
  const brief=`Permission case ${row.id}: the exact member tool grant was verified. Call workshop.permissions notify with this case ID to use the established destination if it still verifies. Use status to read the outbound receipt, any direct recipient reply and the original operation result separately. Do not send through another tool.`
  w.run('insert into roots(id,objective) values(?,?)',root,brief)
  const task=w.task(root,resident.member,resident.thread,brief)
  const origin=w.event(resident.thread,task,'system','text',{text:brief,permissionCase:row.id})
  trackConversationWork(w,resident.thread,task,brief,origin)
  w.run('update workshop_permission_cases set task=?,contact_authorized=1,target_change=? where id=?',task,
    JSON.stringify({epoch:routeEpoch(pack,row.target_member,row.target_resource)}),row.id)
}

/** Every answer names what happened and what comes next. */
function caseResult(w:Pack,row:Row,internal:boolean) {
  const pack=workshopPack(w,row.target_pack)
  const who=String(pack?.rows('select name from agents where id=?',row.target_member)[0]?.name ?? 'the agent'), tool=row.target_resource
  const {reason,next}=row.code && row.code!=='open_now' ? explainRefusal(row.code,tool,who) : {reason:'',next:''}
  const said:Record<string,string>={
    fixed:`Fixed. ${tool} is on for ${who} and was checked. Call it again now. If the job already stopped, Wolfpack resumes it once.`,
    still_blocked:`${tool} is on for ${who} now, but the call would still be refused. Read the verification reason.`,
    not_applied:`${tool} is still off for ${who}. The setting changed while this was running, so nothing was opened. Request it again.`,
    open_now:`${tool} is on for ${who} now. Call it again.`,
    asked:`${reason} The owner has one card for exactly that change. Go on with work that does not need it. The job continues when they answer.`,
    waiting:'The owner already has a card open that has to be answered first. Do not ask again. Go on with work that does not need it.',
    unanswered:`${reason} The owner left the last question on this job unanswered, so no card was posted. Finish what you can and report this as the open step.`,
    answered:`${reason} The owner answered the card without turning it on. Follow what they wrote, and do not ask again.`,
    declined:`${reason} The owner said no or asked to hold it, so it stays off. Do not ask again unless the owner says otherwise. Finish without it or report what is left.`,
    held:`${reason} ${next}`,
    latch:`${reason} Latch in the Workshop has it.`,
    explained:[reason,next,row.detail && 'The refusal said: '+row.detail].filter(Boolean).join(' '),
  }
  return {...caseReceipt(w,row,internal),text:(said[row.result] ?? said.explained).trim()}
}

function assignLatch(w:Pack,p:Pack,c:Principal,task:Row,role:PermissionsRole,mode:'inspect'|'repair',fields:Row) {
  const resident=permissionsResident(w)
  if (!resident) return fail('Latch is not currently available in the Workshop.')
  const self=role==='requester' || role==='observer', event=openingMessage(p,task)
  // Copy only owner-selected uploads associated with this exact request, not the
  // surrounding history or attachments from unrelated tasks.
  const uploads=event && !self ? p.rows(`select id from events where task=? and thread=? and kind='upload' and author='owner'
    and json_extract(body,'$.captionEvent')=? and not exists(select 1 from hidden_messages h where h.event=events.id)`,task.id,task.thread,event.id)
    .flatMap(row=>storedIntakeFiles(p,{thread:task.thread,event:row.id},c.externalConversation?task.id:undefined)) : []
  return w.tx(()=>{
    c.guard()
    const row=openCase(w,p,task,role,mode,{...fields,result:'latch'})
    const root=stableId(['permission-case-work',row.id,fields.target_invocation??null])
    const brief=['Permission case '+row.id,'Request from '+p.one('select name from pack').name+(role==='alpha'?' Alpha':self?' agent':' owner'),row.original,
      'Specific request: '+row.request,
      row.target_routes ? 'The signed-in owner selected these exact routes. Call workshop.permissions repair once without resource to apply the entire selection. A local grant still needs a successful member invocation for proof.'
        : row.target_kind==='telegram_guest' ? 'Inspect the Telegram guest, then call repair with kind=telegram_guest and the level. The owner gets one card for that exact change. Call repair again once they answer.'
        : fields.target_resource==='github.pull_request' && fields.target_invocation && pinnedPrFinding(workshopPack(w,fields.target_pack)!,row) ? 'Report the protected PR operation. No permission change is needed.'
        : `Wolfpack recorded a fault of its own when ${row.target_resource} was called (invocation ${row.target_invocation}). No access change fixes it. Reproduce it, then `+(mode==='repair' ? 'escalate it to Workshop engineering.' : 'report what you found.'),
      'With report or escalate, pass the blocked resource and member when you know them so the requester’s update names them.','Reply in a few short, plain sentences. Start with whether it is fixed. Then say what was actually wrong, who has it now, and whether the agent will try again. If you don’t know the cause, say so. Leave out IDs, receipts and lists of what you didn’t do.'].filter(Boolean).join('\n\n')
    w.run('insert into roots(id,objective,read_only_scope) values(?,?,?)',root,brief,mode==='inspect'?'task':null)
    const assigned=w.task(root,resident.member,resident.thread,brief)
    const origin=w.event(resident.thread,assigned,'system','text',{text:brief,permissionCase:row.id})
    if (uploads.length) {
      const files=uploads.map(({raw,...file})=>{w.run('insert or ignore into chat_file_bytes values(?,?)',file.hash,raw);return file})
      w.event(resident.thread,assigned,'owner','upload',{captionEvent:origin,files})
    }
    trackConversationWork(w,resident.thread,assigned,row.request || brief,origin)
    w.run('update workshop_permission_cases set task=? where id=?',assigned,row.id)
    if (role==='alpha' && event && !readOnlyEffects(c) && privateOwnerRequest(p,task.id)?.id===event.id)
      w.run("update workshop_permission_cases set alpha_return='waiting' where id=?",row.id)
    return caseResult(w,w.one('select * from workshop_permission_cases where id=?',row.id),false)
  })
}

/** The owner's exact Open routes or Close routes command, or a Telegram guest. Latch carries both out. */
function requestForLatch(p:Pack,c:Principal,a:Row,w:Pack,task:Row,role:PermissionsRole) {
  const event=role==='observer' ? undefined : openingMessage(p,task), original=String(event?.text ?? '')
  const self=role==='requester' || role==='observer'
  if (requestsRoutes(original) && !chiefReviewLead(p,task.id)) {
    if (self) return fail('Send a standing route selection to Chief or Latch.')
    const selection=ownerRoutes(original,role!=='alpha' && !!event?.authenticated,workshopPacks(w),w)!
    if (a.pack && exactPack(w,a.pack)!==selection.target || a.member && memberOf(selection.target,a.member)?.id!==selection.member.id ||
        a.resource && !selection.routes.some(route=>route.resource===a.resource) || a.kind==='telegram_guest' || a.invocation || a.recipient)
      return fail('Use only the member, operations and direction selected by the owner.')
    return {target_pack:selection.target.id,target_member:selection.member.id,target_kind:'tool',target_scope:'member',target_change:JSON.stringify({enabled:selection.enabled}),
      target_routes:JSON.stringify(selection.routes),request:scrub(original)}
  }
  if (a.kind!=='telegram_guest') return
  if (self) return fail('Request a case for one of your own tools in this Pack.')
  const pack=a.pack ? exactPack(w,a.pack) : p
  if (role==='alpha' && pack!==p) return fail('An Alpha can request permission repairs only for its own Pack. The instance owner can route a cross-Pack case through Chief or Latch.')
  if (!a.recipient) return fail('Choose the affected verified Telegram person or account.')
  return {target_pack:pack.id,target_kind:'telegram_guest',target_resource:'telegram.guest_access',recipient:a.recipient,target_change:JSON.stringify({level:a.level??null}),
    request:scrub(String(a.request ?? 'Check Telegram guest access')).slice(0,4000)}
}

function requestCase(p:Pack,c:Principal,a:Row,w:Pack,task:Row,role:PermissionsRole,signal:AbortSignal) {
  const mine=w.rows('select * from workshop_permission_cases where task=? and ?=?',task.id,p.id,w.id)[0]
  if (mine) return caseReceipt(w,mine)
  const special=requestForLatch(p,c,a,w,task,role)
  if (!special) return resolveBlock(p,c,a,w,task,role,undefined,signal)
  const mode=a.mode==='inspect' || readOnlyEffects(c) || chiefReviewLead(p,task.id) ? 'inspect' : 'repair'
  const prior=w.rows('select * from workshop_permission_cases where source_pack=? and source_task=? and target_kind=? and target_resource is ? and (target_routes is not null)=?',
    p.id,task.id,special.target_kind,special.target_resource??null,Number(!!special.target_routes))[0]
  if (prior) return caseReceipt(w,prior,role==='resident')
  if (role==='resident') return caseReceipt(w,openCase(w,p,task,role,mode,{...special,result:'latch',task:task.id}))
  return assignLatch(w,p,c,task,role,mode,special)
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
function pinnedPrFinding(target:Pack,row:Row) {
  if (!row.target_invocation || row.target_resource!=='github.pull_request' || !row.target_member || row.target_routes) return
  const own=['requester','observer'].includes(row.authority) ? row.source_task : null
  const hit=target.rows(`select k.outcome,f.detail,r.reason,case when json_valid(i.input) then json_extract(i.input,'$.action') end as action
    from kit_activity k join toolkit_failures f on f.invocation=k.id left join toolkit_failure_inputs i on i.invocation=k.id
    left join toolkit_failure_reasons r on r.invocation=k.id
    join segments s on s.id=k.run where k.id=? and k.tool='github.pull_request' and k.member=? and k.at<=? and (? is null or s.task=?)`,row.target_invocation,row.target_member,row.created,own,own)[0]
  if (!hit) return
  const op=hit.action==='update' ? 'github.pr_update' : hit.action==='check' ? 'github.pr_check' : 'The PR operation'
  if (hit.outcome==='denied' && hit.detail.endsWith(' contains protected material and cannot be rewritten.')) return op+' stopped because the formatter would rewrite a file containing protected material. Leave that file unchanged. Repository CI must verify formatting before the PR can proceed.'
  if (hit.outcome!=='conflict') return
  // Only older invocations lack the path-free classification. Their clipped detail is best-effort.
  if (hit.reason==='pr-format-protected-text' || (!hit.reason && hit.detail.startsWith('Formatting ') && hit.detail.endsWith(' would reveal protected text. Send the lines CI names as edits instead, and leave the protected value as it is. No extra permission is needed.'))) return op+' stopped because the formatter would reveal protected text. Send the lines CI names as edits instead, and leave the protected value as it is. No extra permission is needed.'
  if (hit.reason==='pr-edit-protected-text' || (!hit.reason && hit.detail.startsWith('This edit changes how protected text is displayed in ') && hit.detail.endsWith('. Select a different source snippet.'))) return op+' stopped because the edit would change protected text. Only an edit confined to visible, unprotected text can proceed.'
}

function legacyOpenTool(w:Pack,row:Row) {
  if (row.code || row.result || row.target_invocation || row.target_routes || row.target_kind==='telegram_guest' || !row.target_member || !row.target_resource) return
  const pack=workshopPack(w,row.target_pack)
  if (!pack || !packTools(pack).some(([id])=>id===row.target_resource)) return
  const member=pack.rows('select id,name from active_agents where id=?',row.target_member)[0]
  if (!member) return
  const grant=toolGrant(pack,member.id,row.target_resource)
  return grant.enabled && !grant.ownerRequired && (!grant.sourceState || grant.sourceState==='ready') ? member : undefined
}

function blockedFacts(w:Pack,row:Row) {
  const target=row.target_pack ? workshopPack(w,row.target_pack) : undefined
  const memberId=row.target_member??row.reported_member
  const who=String(memberId && target?.rows('select name from active_agents where id=?',memberId)[0]?.name || 'The agent')
  const tool=row.target_kind==='telegram_guest' ? 'Telegram guest access' : row.target_routes ? selectedRoutes(row).map(route=>route.resource).join(', ') : row.target_resource??row.reported_resource
  const state=row.blocked_task ? target?.rows('select state from tasks where id=?',row.blocked_task)[0]?.state : undefined
  return {text:!tool ? 'I couldn’t tell which tool was blocked.' : row.code && row.code!=='open_now' ? explainRefusal(row.code,tool,who).reason : `I couldn’t tell why ${who} was refused ${tool}.`,progress:taskProgress(state)}
}

// Say what is wrong, who has it and whether the work will be tried again. Nothing else belongs in the requester's chat.
// The key leaves out task progress, so a task changing state does not repost the same block.
function blockerStatus(w:Pack,row:Row,assigned:boolean,notification?:Row) {
  const pack=row.target_invocation && workshopPack(w,row.target_pack)
  const finding=pack && pinnedPrFinding(pack,row)
  if (finding && !assigned && !notification) return {key:finding,text:finding}
  const open=legacyOpenTool(w,row)
  if (open && !notification) {
    const text=`${open.name} already has access to ${row.target_resource}, so this isn’t a permissions problem.`
    return {key:text,text}
  }
  const facts=blockedFacts(w,row)
  const next=assigned ? (row.alpha_return === 'engineering' || row.alpha_return === 'engineering_blocked' || row.alpha_return === 'engineering_returned' || row.alpha_return === 'release_returned'
      ? 'Workshop engineering received the issue. ' + sourceName(w,row) + ' owns verification.'
      : row.retry_build && blockedJob(w,row)
      ? `I’ve passed it to Workshop engineering. ${blockedName(w,row)} hasn’t tried again yet. It will, once, after they finish and Wolfpack updates. You don’t need to do anything.`
      : 'I’ve passed it to Workshop engineering. Nothing will retry by itself, so ask again once they’ve fixed it.')
    : row.alpha_return === 'waiting' || row.alpha_return === 'returned'
      ? 'Workshop reported the blocker. ' + sourceName(w,row) + ' owns the next step.'
    : row.mode==='inspect' ? 'I only looked, so nothing changed and nobody is fixing it. If you want it fixed, ask the Workshop Alpha to assign it.'
    : 'It’s still blocked and nobody is fixing it yet. Ask me to look again.'
  const delivery=!notification ? '' : notification.state==='sent' ? ' I messaged the person affected and asked them to try again.'
    : ' I tried to message the person affected, but can’t confirm it arrived.'
  return {key:facts.text+' '+next+delivery,text:facts.text+facts.progress+' '+next+delivery}
}

function sourceName(w:Pack,row:Row):string {
  return workshopPack(w,row.source_pack)?.rows('select name from agents where id=?',row.source_member)[0]?.name ?? 'The agent'
}

/** The job whose call was refused. It can belong to another agent than the one that asked. Older cases only know their own job. */
function blockedJob(w:Pack,row:Row) {
  const pack=workshopPack(w,row.blocked_task ? row.target_pack : row.source_pack), resource=row.target_resource??row.reported_resource
  if (!pack || !resource || row.mode!=='repair') return
  const task=pack.rows(`select t.*,a.name from tasks t join roots r on r.id=t.root and r.cancelled=0 join active_agents a on a.id=t.owner
    join active_threads h on h.id=t.thread where t.id=? and t.state!='cancelled'`,row.blocked_task??row.source_task)[0]
  if (!task || !row.blocked_task && !pack.rows("select 1 from kit_activity where root=? and member=? and tool=? and at<=? and outcome in ('denied','setup_required','failed') limit 1",
    row.source_root,row.source_member,resource,row.created).length) return
  const tool=row.target_invocation && pack.rows('select tool from kit_activity where id=?',row.target_invocation)[0]?.tool
  return {pack,task,tool:String(tool || resource)}
}
const blockedName=(w:Pack,row:Row)=>String(blockedJob(w,row)?.task.name ?? sourceName(w,row))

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

/** Finish what an owner's button or a restart left open. The switch is always read back before a case counts as fixed. */
function settleCards(w:Pack) {
  for (const row of w.rows("select * from workshop_permission_cases where result in ('asked','fixing')")) {
    const p=workshopPack(w,row.source_pack), pack=workshopPack(w,row.target_pack)
    if (!p || !pack) continue
    if (row.result==='fixing') {
      finishRepairs(w,row,pack,w.rows("select id from workshop_permission_repairs where case_id=? and state='pending'",row.id).map(repair=>String(repair.id)))
      continue
    }
    const card=p.rows('select state,scope,answer from cards where id=?',row.card)[0]
    if (card?.state==='pending' || card?.state==='queued') continue
    const grant=card && JSON.parse(card.scope).grant as GrantCard, answer=card?.state==='submitted' && JSON.parse(card.answer ?? '{}').answer
    if (!grant || answer!==grant.button) {
      w.run('update workshop_permission_cases set result=? where id=?',answer===notNow ? 'declined' : 'answered',row.id)
      continue
    }
    const agents=grant.agents.map(id=>pack.rows('select id,name from agents where id=?',id)[0] as {id:string;name:string})
    const repairs=(agents.length ? agents : [undefined]).map(agent=>startRepair(w,row,pack,grant.tool,agent,row.card))
    // In the owner's own Pack the answer already opened it.
    if (pack!==p && sourceCaseValid(w,row)) openFromCard(pack,grant)
    finishRepairs(w,row,pack,repairs)
  }
}

/** Reopen a job once after its block is cleared: straight away for a repaired grant, or on a newer build once engineering is done.
 * The same job keeps the owner's own message, so it can do exactly what it could before and nothing more. */
export function resumeUnblockedJobs(w:Pack,build:string|null,now=Date.now()) {
  if (!w.rows("select 1 from sqlite_schema where type='table' and name='workshop_permission_cases'").length) return
  installPermissionCases(w)
  settleCards(w)
  returnAlphaCases(w, build, now)
  for (const row of w.rows(`select c.*,e.task engineering from workshop_permission_cases c
    left join workshop_permission_escalations e on e.case_id=c.id left join tasks t on t.id=e.task
    where c.retried is null and (c.repaired is not null or (c.retry_build is not null and c.retry_build!=?
      and t.state in ('completed','failed','blocked','interrupted','cancelled')))`,build??'')) {
    if (!row.repaired && !build) continue
    const settle=()=>w.run('update workshop_permission_cases set retried=? where id=?',now,row.id)
    if (!workshopPack(w,row.source_pack)) continue
    const job=blockedJob(w,row)
    if (!job || now-(row.repaired??row.created)>retryWindow || !sourceCaseValid(w,row)) {settle();continue}
    const {pack:p,task:blocked,tool}=job
    const waiting=p.tx(()=>{
      const id=stableId(['permission-resume',row.id,...(row.blocked_task ? [row.repaired??row.retry_build] : [])])
      if (p.rows('select 1 from events where id=?',id).length) return false
      // It has already run again, or got through, since the repair.
      if (row.repaired && (blocked.started>row.repaired || p.rows("select 1 from kit_activity where root=? and member=? and tool=? and at>? and outcome='ok' limit 1",
        blocked.root,blocked.owner,tool,row.repaired).length)) return false
      const goal=goalForTask(p,blocked.id)
      if (goal?.state==='done') return false
      if (!['completed','failed','blocked','interrupted'].includes(blocked.state) && !(goal && blocked.state==='waiting_for_event')) return true
      // A finished assignment has already returned its result to the lead.
      if (blocked.parent && blocked.state==='completed') return false
      if (conversationHasUnconfirmedEffects(p,blocked.root)) return false
      p.run("update tasks set state='queued',started=null where id=?",blocked.id)
      const text='Latch · '+(row.repaired
        ? `${blocked.name} can use ${tool} now, so it’s trying again.`
        : `Wolfpack has updated since ${blocked.name} was blocked, so it’s trying again.`)
      p.event(blocked.thread,blocked.id,'system','text',{text,permissionCase:row.id},id)
      if (goal) signalOwnerGoal(p,blocked.id,id,text)
      return false
    })
    if (!waiting) settle()
  }
}

function caseReceipt(w:Pack,row:Row,internal=true) {
  const task=row.task ? w.rows('select state from tasks where id=?',row.task)[0] : undefined
  const target=row.target_invocation && workshopPack(w,row.target_pack)
  const called=target && target.rows('select tool from kit_activity where id=?',row.target_invocation)[0]?.tool
  const repairs=w.rows('select id,kind,resource,subject,state,summary,before_state,after_state,verification,created from workshop_permission_repairs where case_id=? order by rowid',row.id).map(r=>({
    id:r.id,kind:r.kind,resource:r.resource,subject:r.subject,state:r.state,summary:r.summary,before:JSON.parse(r.before_state),after:r.after_state&&JSON.parse(r.after_state),
    verification:called && target && r.kind==='tool' && r.state==='verified' && row.repaired
      ? verifyPermissionInvocation(target,called,row.target_member??undefined,row.target_invocation,r.created)
      : r.verification&&JSON.parse(r.verification),
  }))
  const escalation=w.rows('select e.task,e.reason,t.state from workshop_permission_escalations e join tasks t on t.id=e.task where e.case_id=?',row.id)[0]
  const sent=w.rows('select * from workshop_permission_notifications where case_id=?',row.id)[0]
  const retry=sent && recipientRetry(w,sent)
  const active = (state: unknown) => !!state && !['completed','blocked','failed','interrupted','cancelled'].includes(String(state))
  const holder = active(escalation?.state) ? 'engineering' : active(task?.state) ? 'latch' : row.result==='asked' ? 'owner'
    : row.alpha_return === 'superseded' || task?.state === 'cancelled' ? 'none' : 'requester'
  return {case:row.id,...(row.task && {task:row.task}),state:task?.state??(row.task ? 'unavailable' : 'settled'),result:row.result,code:row.code,holder,pack:row.target_pack,resource:row.target_resource,mode:row.mode,authority:row.authority,request:row.request,...(row.target_routes && {routes:selectedRoutes(row).map(route=>route.resource),member:row.target_member}),repairs,blocker:row.blocker ? (internal ? row.blocker : blockerStatus(w,row,!!escalation,sent).text) : undefined,
    ...(row.alpha_return && !row.repaired && !repairs.length &&
      (!escalation || row.alpha_return !== 'waiting') && {followThrough:row.alpha_return}),
    ...(escalation && {escalation:internal ? escalation : {task:escalation.task,state:escalation.state}}),
    ...(sent && {notification:{recipient:sent.recipient,state:sent.state,receipt:sent.receipt,reference:sent.reference,reason:sent.reason,retryObserved:!!retry,retry}})}
}

function bindTarget(w:Pack,row:Row,a:Row) {
  if (!sourceCaseValid(w,row)) return fail('The original owner or Alpha permission request is no longer active.')
  const target=a.pack ? exactPack(w,a.pack) : row.target_pack ? exactPack(w,row.target_pack) : undefined
  if (!target) return fail('Choose the affected Pack from directory.')
  // Latch already sees every Pack in an owner case's directory. Looking elsewhere never moves the case.
  const looking=a.action==='inspect' && a.kind!=='telegram_guest' && row.authority==='owner'
  if (row.target_pack && row.target_pack!==target.id && !looking || row.authority==='alpha' && row.source_pack!==target.id)
    return fail('This case is bound to the affected Pack. Open a separate authorized case for a different Pack.')
  return target
}

function memberOf(p:Pack,value:string|undefined) {
  if (!value) return undefined
  const rows=p.rows('select id,name from active_agents where id=? or name=? collate nocase',value,value)
  if (rows.length!==1) return fail('Choose the exact affected agent from directory.')
  return rows[0]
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
  return p.rows(`select a.id,a.outcome,a.at,f.kind,r.code,substr(f.detail,1,400) detail from kit_activity a
    left join toolkit_failures f on f.invocation=a.id left join toolkit_refusals r on r.invocation=a.id where a.tool=? and (? is null or a.member=?)
    and a.outcome in ('denied','setup_required','failed','unknown') order by a.at desc limit 6`,resource,member??null,member??null)
    .map(r=>({...r,detail:r.detail&&scrub(r.detail)}))
}

/** Apply one route from the owner's exact Open routes or Close routes command. */
async function repairRoute(w:Pack,row:Row,c:Principal,a:Row,target:Pack,change:RepairTool) {
  if (row.mode!=='repair' || readOnlyEffects(c)) return fail('This permission case is inspection only. No access change was made.')
  if (!sourceCaseValid(w,row)) return fail('The requesting owner or Alpha is no longer authorized.')
  const {enabled}=JSON.parse(row.target_change), resource=a.resource
  const member=memberOf(target,a.member??row.target_member)!
  const selected=selectedRoutes(row).find(route=>route.resource===resource)
  if (!selected || member.id!==row.target_member || a.invocation || a.kind==='telegram_guest') return fail('This change is outside the owner’s route selection.')
  const subject=member.name, before:Row=toolGrant(target,member.id,resource)
  if (enabled && before.packDisabled) return {verified:false,blocker:'The operation is disabled for this Pack. The owner has to turn it on for everyone first.',before}
  const id=stableId(['permission-repair',row.id,'tool',target.id,member.id,resource,enabled])
  const prior=w.rows('select * from workshop_permission_repairs where id=?',id)[0]
  const matches=(state:Row)=>state.memberDenied!==enabled && (!enabled || !state.ownerRequired)
  if ((enabled || !matches(before)) && selected.epoch!==routeEpoch(target,member.id,resource)) return fail('Access changed after this request. Ask the owner for a fresh route selection.')
  if (prior?.state==='verified' && matches(before)) return {repair:id,verified:true,summary:prior.summary,before:JSON.parse(prior.before_state),after:before,verification:prior.verification&&JSON.parse(prior.verification)}
  w.run('insert or ignore into workshop_permission_repairs(id,case_id,kind,pack,subject,resource,desired,before_state,after_state,state,summary,guest_user,guest_scope,created) values(?,?,?,?,?,?,?,?,null,\'pending\',null,null,null,?)',id,row.id,'tool',target.id,subject,resource,JSON.stringify({enabled,member:member.id}),JSON.stringify(before),Date.now())
  c.guard()
  if (!matches(before)) await change(target,{resource,member:member.id,enabled})
  if (isPluginRead(resource) && enabled) {
    c.guard()
    if (!sourceCaseValid(w,row) || selected.epoch!==routeEpoch(target,member.id,resource)) return fail('The route selection is no longer current.')
    w.run('insert or replace into workshop_plugin_reads values(?,?,?,?)',member.id,resource,row.id,selected.epoch)
  }
  const after=toolGrant(target,member.id,resource)
  if (!matches(after)) return fail('The permission change did not verify. Read the current grant before retrying.')
  const initial=JSON.parse(w.one('select before_state from workshop_permission_repairs where id=?',id).before_state)
  const summary=matches(initial) ? `${subject} already had the requested ${resource} permission state. Investigate the original blocked operation.` : `Verified ${subject} ${enabled ? 'has' : 'does not have'} the ${resource} member grant in ${target.one('select name from pack').name}. ${enabled?'The affected work should retry through its normal entry point.':''}`.trim()
  const verification=enabled ? {state:'grant_only',reason:'Awaiting a live call by the selected member.'} : {state:'revoked'}
  w.run("update workshop_permission_repairs set state='verified',after_state=?,summary=?,verification=? where id=?",JSON.stringify(after),summary,JSON.stringify(verification),id)
  w.run("update workshop_permission_cases set result='fixed' where id=?",row.id)
  sourceUpdate(w,row,id,!enabled ? `Done. ${resource} is off for ${subject}.`
    : matches(initial) ? `${subject} already had access to ${resource}, so access wasn’t the problem.`
    : `Fixed. ${subject} can use ${resource} now.`)
  return {repair:id,verified:true,summary,before:initial,after,verification}
}

const giveAccess='Give access', giveAndTell='Give access and tell them'
/** Someone outside the Pack gets access only from a card that names the person, the level and the agent. Telling them is a second, separate button. */
function repairGuest(w:Pack,row:Row,c:Principal,a:Row,target:Pack,task:Row) {
  if (row.mode!=='repair' || readOnlyEffects(c)) return fail('This permission case is inspection only. No access change was made.')
  if (!sourceCaseValid(w,row)) return fail('The requesting owner or Alpha is no longer authorized.')
  const guest=readGuest(w,row,a,target)
  const level=a.level ?? JSON.parse(row.target_change ?? '{}').level ?? guest.previousLevel
  if (!level) return fail('Say which access level to ask for: brief, read or work.')
  if (guest.before.allowed && guest.before.level===level) {
    const prior=w.rows("select * from workshop_permission_repairs where case_id=? and state='verified'",row.id)[0]
    return {verified:true,...(prior && {repair:prior.id}),summary:prior?.summary ?? `${guest.recipient} already has ${level} access to ${guest.agent}. Investigate the original blocked operation.`,after:guest.before}
  }
  const grant={kind:'telegram_guest',case:row.id,pack:target.id,user:guest.user,scope:guest.scope,level,before:guest.before}
  const card=w.rows("select * from cards where task=? and json_extract(scope,'$.grant.case')=? order by rowid desc limit 1",task.id,row.id)[0]
  const shown=card && JSON.stringify(JSON.parse(card.scope).grant)===JSON.stringify(grant)
  if (card && ['pending','queued'].includes(card.state)) return {verified:false,result:'waiting',card:card.id,text:'The owner has the card. Call repair again once they answer.'}
  const answered=card?.state==='submitted' && w.rows("select at from events where author='owner' and json_extract(body,'$.request')=?",card.id)[0]?.at
  const answer=card?.state==='submitted' && JSON.parse(card.answer ?? '{}').answer
  if (shown && answered && (![giveAccess,giveAndTell].includes(answer) || answered+decisionLifetime<=Date.now())) {
    w.run("update workshop_permission_cases set result='declined' where id=?",row.id)
    return {verified:false,result:'declined',text:'The owner did not approve this. Do not ask again. Report that the access stays as it is.'}
  }
  if (!shown || !answered) return w.tx(()=>{
    c.guard()
    checkApprovalOpen(w,task.id)
    if (wentUnanswered(w,task.id)) return {verified:false,result:'unanswered',text:'The owner left the question unanswered. Report this as the open step.'}
    const id=w.askOwner(task,`Give ${guest.recipient} ${level} access to ${guest.agent} on Telegram?`,[giveAccess,giveAndTell,notNow],
      'If you give access, it stays until you take it away.',
      [`Person: ${guest.recipient} (Telegram ID ${guest.user})`,`Pack: ${target.one('select name from pack').name}`,`Now: ${guest.before.allowed ? guest.before.level+' access' : 'no access'}`].join('\n\n'),undefined,true)
    w.run("update cards set scope=json_set(scope,'$.grant',json(?)) where id=?",JSON.stringify(grant),id)
    w.run("update workshop_permission_cases set result='asked_guest',card=? where id=?",id,row.id)
    return {verified:false,result:'asked',card:id,open:true,text:'The owner has one card for this exact person, agent and level. Call repair again once they answer.'}
  })
  const id=stableId(['permission-repair',row.id,'telegram_guest',card.id])
  w.run('insert or ignore into workshop_permission_repairs(id,case_id,kind,pack,subject,resource,desired,before_state,after_state,state,summary,guest_user,guest_scope,created) values(?,?,?,?,?,?,?,?,null,\'pending\',null,?,?,?)',id,row.id,'telegram_guest',target.id,guest.recipient,'telegram.guest_access',JSON.stringify({enabled:true,level}),JSON.stringify(guest.before),guest.user,guest.scope,Date.now())
  const {after}=inspectPermissionGuest(target,guest.user,{enabled:true,level},()=>{c.guard();if(!sourceCaseValid(w,row))fail('The case authorization changed.')})
  if (!after.allowed || after.level!==level) return fail('The Telegram guest permission did not verify. Read the current setting before retrying.')
  const summary=`Verified ${guest.recipient} has ${level} access to ${guest.agent}.`
  const verification={state:'admission_verified',scope:guest.scope,level,originalOperation:'awaiting_retry'}
  w.run("update workshop_permission_repairs set state='verified',after_state=?,summary=?,verification=? where id=?",JSON.stringify(after),summary,JSON.stringify(verification),id)
  w.run("update workshop_permission_cases set result='fixed',contact_authorized=? where id=?",Number(answer===giveAndTell),row.id)
  sourceUpdate(w,row,id,`Fixed. ${guest.recipient} has ${level} access to ${guest.agent} now.`)
  return {repair:id,verified:true,summary,before:guest.before,after,verification}
}

function readGuest(w:Pack,row:Row,a:Row,target:Pack) {
  const recipient=a.recipient??row.recipient
  if (!recipient) return fail('Choose the affected verified Telegram person or account.')
  if (row.recipient && row.recipient.toLowerCase()!==String(recipient).toLowerCase()) return fail('This case is bound to a different affected person.')
  const guest=inspectPermissionGuest(target,recipient)
  if (row.target_guest_user && row.target_guest_user!==guest.user || row.target_guest_scope && row.target_guest_scope!==guest.scope)
    return fail('This case is bound to a different verified Telegram agent or account.')
  w.run('update workshop_permission_cases set target_guest_user=coalesce(target_guest_user,?),target_guest_scope=coalesce(target_guest_scope,?),recipient=coalesce(recipient,?) where id=?',guest.user,guest.scope,recipient,row.id)
  return guest
}

function validTarget(w:Pack,row:Row,target:ReturnType<typeof connectionTarget.parse>) {
  if (!sourceCaseValid(w,row) || target.scope.pack!==row.target_pack) return false
  const p=workshopPack(w,target.scope.pack)
  if (!p) return false
  const member=target.scope.member??(target.scope.thread && p.rows('select owner from app_threads where id=? and peer is null',target.scope.thread)[0]?.owner)
  return !!member && !!p.rows('select 1 from active_agents where id=?',member).length &&
    !p.rows("select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send' union all select 1 from kit_denials where resource='connections.send' and member=?",member).length
}

function verifiedRepair(w:Pack,row:Row) {
  const target=workshopPack(w,row.target_pack)
  const repairs=w.rows("select * from workshop_permission_repairs where case_id=? and state='verified'",row.id)
  if (!target || repairs.length!==1) return
  const [repair]=repairs, before=JSON.parse(repair.before_state), desired=JSON.parse(repair.desired)
  if (repair.kind==='telegram_guest') {
    if (before.allowed && before.level===desired.level) return
    const guest=inspectPermissionGuest(target,repair.guest_user)
    if (guest.after.enabled && guest.after.allowed && guest.after.level===desired.level && guest.scope===repair.guest_scope) return repair
    return
  }
  if (row.authority!=='owner' || row.target_routes || row.target_scope!=='member' || row.code!=='member_off' || row.result!=='fixed' ||
      !row.target_invocation || repair.kind!=='tool' || repair.pack!==target.id || repair.resource!==row.target_resource ||
      !desired.enabled || desired.member!==row.target_member || !before.memberDenied ||
      routeEpoch(target,desired.member,repair.resource)!==JSON.parse(row.target_change??'{}').epoch ||
      !toolGrant(target,desired.member,repair.resource).enabled) return
  const source=workshopPack(w,row.source_pack)
  const task=source?.rows('select * from tasks where id=?',row.source_task)[0]
  const event=task && source && openingMessage(source,task)
  const member=target.rows('select id,name from active_agents where id=?',row.target_member)[0]
  if (!source || !member || !event?.authenticated || event.id!==row.source_event ||
      ownerNoticeRecipient(w,target,member,repair.resource,event.text)!==row.recipient ||
      source.rows(`select 1 from events where task=? and author='owner' and kind='text' and id<>?
        and json_extract(body,'$.request') is not ? limit 1`,row.source_task,row.source_event,row.card??'').length) return
  return repair
}

export function permissionNotificationAuthorized(p:Pack,c:Principal,input:ConnectionRequest) {
  if (c.permissionsRole!=='resident' || !input.target || !input.authorization || input.authorization.pack!==p.id || input.deliveryGroup) return false
  try {
    const {task}=currentTask(p,c)
    const row=p.rows(`select c.*,n.origin,n.target,n.body,n.recipient notificationRecipient,n.contact_id,n.contact_version from workshop_permission_cases c
      join workshop_permission_notifications n on n.case_id=c.id where c.task=? and n.origin=?`,task.id,input.origin)[0]
    if (!row || !row.contact_authorized || row.mode!=='repair' || readOnlyEffects(c) || !validTarget(p,row,input.target) || row.body!==input.text || row.notificationRecipient!==input.recipient || JSON.stringify(connectionTarget.parse(JSON.parse(row.target)))!==JSON.stringify(input.target)) return false
    if (row.contact_id) {
      const target=workshopPack(p,row.target_pack)!
      const contacts=lookupPeopleBindings(join(target.dir,'../..'),target.id,row.notificationRecipient)
      // For Telegram the route can be pinned to the observed numeric ID. Verify
      // the approved contact using the case's original recipient alias instead.
      if (!lookupPeopleBindings(join(target.dir,'../..'),target.id,row.recipient).some(x=>x.id===row.contact_id && x.version===row.contact_version) && !contacts.some(x=>x.id===row.contact_id && x.version===row.contact_version)) return false
    }
    const repair=verifiedRepair(p,row)
    return !!repair && (repair.kind==='telegram_guest'
      ? input.target.channel==='telegram' && input.recipient===repair.guest_user
      : input.target.channel==='slack' && !!input.target.scope.thread && /^D[A-Z0-9]+$/.test(input.target.id) && input.recipient===row.recipient)
  } catch {return false}
}

async function notifyCase(w:Pack,row:Row,c:Principal,a:Row,targetPack:Pack,broker:Broker|undefined,signal:AbortSignal) {
  if (row.mode!=='repair' || readOnlyEffects(c) || !sourceCaseValid(w,row)) return fail('No outbound message is authorized for this inspection case.')
  if (!row.contact_authorized || !row.recipient) return fail('The owner has not chosen to tell this person.')
  const repair=verifiedRepair(w,row)
  if (!repair) return fail('Verify a permission repair before contacting the affected person.')
  const saved=w.rows('select * from workshop_permission_notifications where case_id=?',row.id)[0]
  if (saved && !['pending','unavailable'].includes(saved.state)) return caseReceipt(w,row)
  if (a.recipient && String(a.recipient).toLowerCase()!==row.recipient.toLowerCase()) return fail('Choose the affected person in this permission case.')
  if (!broker) return {state:'unavailable',reason:'The connected conversation provider is unavailable.'}
  const guest=repair.kind==='telegram_guest' ? inspectPermissionGuest(targetPack,row.recipient) : undefined
  if (guest && (guest.user!==repair.guest_user || !guest.after.allowed || guest.scope!==repair.guest_scope)) return fail('The repaired Telegram account no longer matches the case.')
  const channel=guest ? 'telegram' : 'slack', origin=stableId(['permission-retry-notice',row.id])
  const recipient=guest?.user??row.recipient
  const selector={origin,scopes:[{pack:targetPack.id,...(guest && {member:guest.member})}],channel,recipient}
  const resolved=saved ? {target:connectionTarget.parse(JSON.parse(saved.target))} : connectionResolution.parse(await broker('connectedMessageResolve',selector,signal))
  if (!resolved.target) return {state:'unavailable',reason:resolved.reason??'No active private conversation matches the affected person.'}
  c.guard()
  if (resolved.target.channel!==channel || !validTarget(w,row,resolved.target) ||
      (guest ? resolved.target.scope.member!==guest.member : !resolved.target.scope.thread || !/^D[A-Z0-9]+$/.test(resolved.target.id)))
    return fail('The verified connected Pack agent is unavailable to send this message.')
  const name=targetPack.one('select name from pack').name
  const text=saved?.body??(guest
    ? `You have ${guest.after.level} access to ${guest.agent} in ${name} now. Please send your request again. Reply directly here with “worked” or “blocked” to report how it went.`
    : `The ${repair.resource} grant for ${repair.subject} in ${name} has been restored. Please try the original request again and reply in this thread with “worked” or “blocked”.`)
  w.run("insert or ignore into workshop_permission_notifications values(?,?,?,?,?,?,?, 'pending',null,null,?,null,null)",row.id,origin,recipient,guest?.contactId??null,guest?.contactVersion??null,JSON.stringify(resolved.target),text,Date.now())
  const pin=w.one('select * from workshop_permission_notifications where case_id=?',row.id)
  if (pin.recipient!==recipient || pin.target!==JSON.stringify(resolved.target) || pin.body!==text) return fail('A different retry recipient was already reserved for this case.')
  const {task}=currentTask(w,c)
  const sent=connectedMessageResult.parse(await broker('connectedMessageSend',{...selector,text,target:resolved.target,authorization:{pack:w.id,task:task.id,thread:c.session,run:c.run,epoch:task.epoch}},signal))
  w.run('update workshop_permission_notifications set state=?,receipt=?,reference=?,sent_at=?,reason=? where case_id=?',sent.state,sent.receipt??null,sent.reference??null,sent.state==='sent'?Date.now():null,sent.reason??null,row.id)
  sourceUpdate(w,row,'notification/'+sent.state,sent.state==='sent' ? `I messaged ${row.recipient} on ${channel==='slack' ? 'Slack' : 'Telegram'} and asked them to try again.` : `I couldn’t confirm my message to ${row.recipient} was sent. ${sent.reason??'Check that conversation before sending another.'}`)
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
      // Another agent's blocked job has its own post-deployment retry. An Alpha's own job needs the engineering result.
      if (['waiting','returned'].includes(recorded.alpha_return) && (recorded.blocked_task===recorded.source_task || !blockedJob(w,recorded)))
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
export async function permissionCaseTool(p:Pack,c:Principal,a:Row,change:RepairTool,broker:Broker|undefined,signal:AbortSignal):Promise<unknown> {
  const {task,role}=currentTask(p,c)
  const w=workshopOf(p)
  if (!w) return fail('The Workshop is unavailable.')
  if (a.recipient && !a.kind && a.action!=='directory') a={...a,kind:'telegram_guest'}
  installPermissionCases(w)
  if (role==='requester' || role==='observer') {
    if (role==='observer' && Object.keys(a).some(key=>key!=='action' && key!=='resource' && key!=='invocation'))
      return fail('Use only the blocked tool ID in this assignment.')
    if (a.action==='status') {
      const rows=w.rows('select * from workshop_permission_cases where source_pack=? and source_task=? and (? is null or id=?)',p.id,task.id,a.case??null,a.case??null)
      return {cases:rows.filter(row=>sourceCaseValid(w,row)).map(row=>caseReceipt(w,row,false))}
    }
    if (a.action!=='request') return fail('Request your own access check or read its status.')
  }
  if (a.action==='request') return requestCase(p,c,a,w,task,role,signal)
  const assignment=role==='resident' ? w.rows('select * from workshop_permission_cases where task=? order by created limit 1',task.id)[0] : undefined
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
  if (a.case && assignment?.id!==a.case) return fail('This assignment cannot execute another permission case.')
  let row=assignment
  if (!row) {
    const special=requestForLatch(p,c,a,w,task,role)
    if (special) row=openCase(w,p,task,role,readOnlyEffects(c)?'inspect':'repair',{...special,result:'latch',task:task.id})
  }
  // A tool switch always goes through the same decision, whether the case or the owner's own chat brought Latch here.
  if (a.action==='repair' && !row?.target_routes && a.kind!=='telegram_guest') {
    if (row && (row.mode!=='repair' || !sourceCaseValid(w,row))) return fail('This permission case is inspection only, or its request is no longer active. No access change was made.')
    return resolveBlock(p,c,a,w,task,role,row,signal)
  }
  if (a.action==='inspect' && !row) row={authority:'owner'}
  if (!row) row=openCase(w,p,task,role,readOnlyEffects(c)?'inspect':'repair',{target_pack:a.pack?exactPack(w,a.pack).id:p.id,target_member:null,target_kind:null,code:'bug',result:'latch',task:task.id,request:scrub(String(a.request ?? '')).slice(0,4000)})
  const target=row.id ? bindTarget(w,row,a) : a.pack ? exactPack(w,a.pack) : a.member ? packWith(w,a.member) ?? w : w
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
    if (a.kind==='telegram_guest') {
      if (row.authority==='observer' || !row.id) return fail('Request a case for that person first.')
      const guest=readGuest(w,row,a,target)
      return {case:row.id,person:guest.recipient,agent:guest.agent,permission:guest.after}
    }
    if (row.authority==='observer') {
      if (!a.resource) return fail('Choose a tool to inspect in this Pack.')
      const member=memberOf(target,a.member??row.target_member)!
      return {case:row.id,agent:member.name,resource:a.resource,grant:toolGrant(target,member.id,a.resource)}
    }
    if (!a.resource) return {case:row.id,routes:packTools(target).map(([id])=>id).filter(id=>!isPluginRead(id)||target===w),pack:target.one('select name from pack').name,agents:target.rows('select id,name from active_agents order by name'),sources:target.rows('select id,label,state from kit_sources where owner is null')}
    const member=memberOf(target,a.member??(target.id===row.target_pack ? row.target_member??undefined : undefined))
    return {case:row.id,agent:member?.name,resource:a.resource,grant:toolGrant(target,member?.id,a.resource),failures:grantFailures(target,a.resource,member?.id)}
  }
  if (a.action==='repair' && a.kind==='telegram_guest') {
    if (row.target_routes || row.target_kind!=='telegram_guest') return fail('Request a case for that person first.')
    return repairGuest(w,row,c,a,target,task)
  }
  if (a.action==='repair') {
    if (a.resource) return repairRoute(w,row,c,a,target,change)
    const results=[]
    for (const {resource} of selectedRoutes(row)) {
      signal.throwIfAborted()
      results.push({resource,...await repairRoute(w,row,c,{...a,resource},target,change)})
    }
    return {case:row.id,results}
  }
  if (a.action==='notify') return notifyCase(w,row,c,a,target,broker,signal)
  return fail('Choose a supported permission case action.')
}
