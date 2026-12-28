import { createHash, randomUUID } from 'node:crypto'
import { packAlphaContacts } from './command-center-home.ts'
import { denPlan, type DenPlan } from './den-schema.ts'
import { createGroupThread } from './group-room.ts'
import type { Pack } from './store.ts'
import { saveTeammateProfile } from './teammate-profile.ts'
import { toolGrantDenial } from './toolkit/access.ts'
import { KitError, scrub, type Principal } from './toolkit/contracts.ts'

export function packDens(p: Pack) {
  const members = p.rows(`select m.den,m.member id,a.name,a.role,a.id is not null active
    from den_members m left join roster_agents a on a.id=m.member order by m.position`)
  return p.rows(`select d.*,h.id is not null and archived.thread is null available,g.members roster
    from dens d left join app_threads h on h.id=d.thread and h.owner=d.lead
    left join group_archive archived on archived.thread=d.thread
    left join groups g on g.id=d.thread order by d.created,d.id`).map(d => {
    const wolves = members.filter(m=>m.den===d.id).map(m=>({id:String(m.id),name:m.name,role:m.role,active:!!m.active}))
    const active = !!d.available && wolves[0]?.id===d.lead && wolves.every(w=>w.active) &&
      (wolves.length===1 ? !d.roster : d.roster===JSON.stringify(wolves.map(w=>w.id)))
    return {id:String(d.id),name:String(d.name),mission:String(d.mission),lead:String(d.lead),
      thread:String(d.thread),active,wolves}
  })
}

export function addressDen(p: Pack, target: string) {
  const key = target.trim().toLowerCase()
  const matches = packDens(p).filter(d=>d.id===key || d.name.toLowerCase()===key)
  if (matches.length!==1) throw Error('Choose a Den by its exact name or ID in this Pack.')
  const den = matches[0]
  if (!den.active) throw Error('This Den’s roster or chat is unavailable. Restore it before assigning work.')
  return den
}

// Bind a send key to one Den and message within the enclosing message transaction.
export function bindDenMessage(p: Pack, key: string, thread: string, text: string, den?: string) {
  const prior = p.rows('select result from commands where id=?', key)[0]
  if (!prior && !den) return
  const binding = 'den-message:'+key
  const digest = den && createHash('sha256').update(JSON.stringify([den,thread,text])).digest('hex')
  if (prior) {
    const saved = p.rows('select result from commands where id=?',binding)[0]
    if (saved?.result!==digest) throw Error('This request already belongs to a different message or Den.')
  } else p.run('insert into commands values(?,?)',binding,digest!)
}

function checkPlan(p: Pack, plan: DenPlan) {
  if (scrub(JSON.stringify(plan))!==JSON.stringify(plan)) throw Error('Keep credentials out of Den plans.')
  if (/^den$/i.test(plan.name) || packDens(p).some(d=>[d.id,d.name.toLowerCase()].includes(plan.name.toLowerCase())))
    throw Error('Choose a unique Den name in this Pack.')
  const names = new Set<string>()
  const contacts = packAlphaContacts(p).contacts
  for (const wolf of plan.wolves) {
    if (names.has(wolf.name.toLowerCase())) throw Error('Each wolf needs a distinct name.')
    names.add(wolf.name.toLowerCase())
    if (wolf.member) {
      if (wolf.role || !contacts.some(x=>x.member===wolf.member && x.name===wolf.name) ||
          !p.rows('select 1 from roster_agents where id=?',wolf.member).length)
        throw Error('Use an existing wolf’s current name and ID without changing their role.')
      if (p.rows('select 1 from den_members where member=?',wolf.member).length)
        throw Error(wolf.name+' already belongs to a Pack Den.')
    } else {
      if (!wolf.role) throw Error('Describe the role for '+wolf.name+'.')
      p.checkAgentName(wolf.name)
    }
  }
}

export function proposeDen(p: Pack, c: Principal, input: unknown) {
  const plan = denPlan.parse(input)
  return p.tx(()=>{
    c.guard()
    const alpha = packAlphaContacts(p).alpha
    if (!c.packCapacityAlpha || !c.ownerPeople || alpha?.member!==c.member || alpha.thread!==c.session)
      throw new KitError('denied','Ask the current Alpha in their personal owner chat.')
    const task = p.one('select task from segments where id=? and thread=?',c.run,c.session).task
    const saved = p.rows('select code,plan from den_proposals where task=?',task)[0]
    if (saved) {
      if (saved.plan!==JSON.stringify(plan)) throw Error('A proposal already exists for this request. Revise it in a new message.')
      return {code:String(saved.code),plan}
    }
    checkPlan(p,plan)
    const code = randomUUID().slice(0,8)
    p.run('insert into den_proposals(code,task,alpha,thread,plan,created) values(?,?,?,?,?,?)',
      code,task,c.member,c.session,JSON.stringify(plan),Date.now())
    return {code,plan}
  })
}

// Render the exact stored plan beside the action. The model cannot change the approved roster.
export function denPreview(p: Pack, task: string) {
  const draft = p.rows('select code,plan from den_proposals where task=? and accepted is null',task)[0]
  if (!draft) return
  const plan = denPlan.parse(JSON.parse(draft.plan))
  const command = 'Create Den '+draft.code
  const roster = plan.wolves.map((w,i)=>`• ${w.name}${i?'':' (lead)'} — ${w.member?'existing Pack member':'new wolf · '+w.role}`)
  const destination = plan.wolves.length>1 ? 'a new work group' : 'the wolf’s personal chat'
  return {text:[`**${plan.name}**`,plan.mission,'',...roster,'',`Uses ${destination}. No schedule is added. To approve, choose Create Den or reply “yes”.`].join('\n'),
    replyOptions:[command],replyLabels:{[command]:'Create Den'}}
}

// The caller owns the transaction, including all new chats and the acceptance receipt.
export function createDen(p: Pack, alpha: string, request: string, input: unknown) {
  const plan = denPlan.parse(input)
  const key = 'den:'+request
  const prior = p.rows('select result from commands where id=?',key)[0]
  if (prior) {
    const saved = JSON.parse(prior.result)
    if (saved.plan!==JSON.stringify(plan) || saved.alpha!==alpha) throw Error('This request already created a different Den.')
    return addressDen(p,saved.id)
  }
  const directory = packAlphaContacts(p)
  if (directory.alpha?.member!==alpha) throw Error('The Pack Alpha changed. Request a fresh proposal.')
  checkPlan(p,plan)
  const binding = JSON.parse(p.one('select binding from roster_agents where id=?',alpha).binding)
  // Pin an implicit lone Alpha before adding the second member.
  p.run('insert or ignore into pack_alpha(member,singleton) values(?,1)',alpha)
  const members = plan.wolves.map(w=>{
    if (w.member) return {id:w.member,thread:directory.contacts.find(x=>x.member===w.member)!.thread}
    const thread = p.agent(w.name,w.role!,[...w.name][0].toUpperCase(),binding)
    const id = String(p.one('select owner from threads where id=?',thread).owner)
    p.run('insert or ignore into kit_denials(member,resource) select ?,resource from kit_denials where member=?',id,alpha)
    saveTeammateProfile(p,id,w.role,plan.mission)
    return {id,thread}
  })
  const id = randomUUID()
  const thread = members.length===1 ? members[0].thread : createGroupThread(p,members.map(m=>m.id),plan.name,'work')
  p.run('insert into dens(id,name,mission,lead,thread,created) values(?,?,?,?,?,?)',id,plan.name,plan.mission,members[0].id,thread,Date.now())
  members.forEach((m,i)=>p.run('insert into den_members(den,member,position) values(?,?,?)',id,m.id,i))
  p.run('insert into commands values(?,?)',key,JSON.stringify({id,alpha,plan:JSON.stringify(plan)}))
  return addressDen(p,id)
}

export const denApproval = /^create den ([a-f0-9]{8})$/i

const agree = String.raw`(?:yes|yep|yeah|yup|ok(?:ay)?|sure|approved?|go ahead|go for it|do it|(?:make|create) (?:it|them)|sounds good|looks good|lgtm|👍)`
const bareYes = new RegExp(String.raw`^\s*${agree}(?:[\s,.!]+(?:${agree}|please|pls|plz|thanks|now))*[\s.!]*$`, 'iu')
const denOrder = /^\s*(?:(?:no|yes|yep|yeah|yup|ok(?:ay)?|sure|please|pls|just|go ahead and)[\s,.!]+)*(?:make|create|add|build|set up|spin up) (?:(?:the|this|that) )?(.+?)(?:[\s,]+(?:please|pls|plz|now))*[\s.!]*$/iu
const answerWindow = 10 * 60000

// Resolve a typed yes against the one proposal it can only mean. Anything unclear stays an ordinary message.
export function denAnswer(p: Pack, thread: string, text: string, replyTo?: string) {
  const named = denOrder.exec(text)?.[1].toLowerCase()
  const agreed = bareYes.test(text)
  if (!agreed && !named) return
  const alpha = packAlphaContacts(p).alpha
  if (!alpha || alpha.thread!==thread || toolGrantDenial(p,'team.den',[alpha.member])) return
  const now = Date.now()
  const shown = p.rows(`select d.code,d.plan,d.accepted,e.rowid seq,e.id event,e.at from den_proposals d
    join tasks t on t.id=d.task join roots r on r.id=t.root
    join events e on e.thread=d.thread and e.author=d.alpha and e.kind='text' and e.at>=d.created
      and exists(select 1 from json_each(e.body,'$.replyOptions') where value='Create Den '||d.code)
    where d.thread=? and d.alpha=? and d.created>? and t.state='completed' and r.cancelled=0
    order by e.rowid desc limit 1`,thread,alpha.member,now-7*86400000)[0]
  if (!shown || shown.accepted || (replyTo && replyTo!==shown.event)) return
  const plan = denPlan.parse(JSON.parse(shown.plan))
  if (!agreed && named!=='den' && named!==plan.name.toLowerCase() && named!==plan.name.toLowerCase()+' den') return
  if (!replyTo) {
    const since = p.rows(`select author,json_extract(body,'$.text') text,json_extract(body,'$.replyOptions') options
      from events where thread=? and rowid>? and kind='text'`,thread,shown.seq)
    if (since.length && now-shown.at>answerWindow) return
    if (agreed && since.some(e=>e.author==='owner' || e.options || String(e.text).includes('?'))) return
    if (agreed && p.rows(`select 1 from cards c join tasks t on t.id=c.task
      where t.thread=? and c.state='pending'`,thread).length) return
  }
  try { checkPlan(p,plan) } catch { return }
  return String(shown.code)
}

export function acceptDen(p: Pack, thread: string, key: string, text: string, code: string) {
  const draft = p.rows(`select d.* from den_proposals d join tasks t on t.id=d.task
    join roots r on r.id=t.root where d.code=? and d.thread=? and t.state='completed' and r.cancelled=0`,
    code.toLowerCase(),thread)[0]
  const alpha = packAlphaContacts(p).alpha
  if (!draft || !alpha || alpha.thread!==thread || alpha.member!==draft.alpha || toolGrantDenial(p,'team.den',[alpha.member]))
    throw Error('Open an available proposal in the current Alpha’s personal chat.')
  const prior = p.rows('select result from commands where id=?',key)[0]
  if (prior) {
    if (!p.rows("select 1 from events where id=? and thread=? and json_extract(body,'$.text')=?",prior.result,thread,text).length)
      throw Error('This request already belongs to another message.')
    return prior.result
  }
  if (!draft.accepted && Date.now()-draft.created>7*86400000) throw Error('This proposal expired. Ask the Alpha to refresh it.')
  const den = draft.accepted ? addressDen(p,draft.accepted) : createDen(p,alpha.member,draft.task,JSON.parse(draft.plan))
  const event = p.event(thread,null,'owner','text',{text,requestKey:key},key)
  p.run('update den_proposals set accepted=? where code=?',den.id,draft.code)
  p.run('insert into commands values(?,?)',key,event)
  p.event(thread,null,alpha.member,'text',{text:`${den.name} ${draft.accepted?'already exists':'is ready'} in this Pack. ${den.wolves.map(w=>w.name).join(', ')}. ${den.wolves.length>1?'Open the work group':'Open the personal chat'} to give the Den a task.`,den:den.id})
  return event
}
