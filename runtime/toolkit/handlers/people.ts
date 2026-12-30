import { readAttachment } from '../../chat-uploads.ts'
import type { ToolHandler } from './index.ts'
import { alphaHandoff } from '../../command-center.ts'
import { chiefLibrarians,chiefDeck,chiefDeckQuestion,chiefStaff,chiefStaffOwnerAmendment } from '../../command-center.ts'
import { notificationAlphaChat } from '../../notification-policy.ts'
import { createPersonInvite,lookupDossiers,recordPersonSuggestion,rememberPerson } from '../../people.ts'
import { requestsPersonSuggestion } from '../../consultation.ts'
import { join } from 'node:path'
import { JobBudgetError } from '../../store.ts'
import {
scrub,
deny,
KitError,
readOnlyEffects,
type Row
} from '../contracts.ts'
import { publicBase } from '../../pages.ts'
import { inOwnChat, signedMessages } from '../../side-origin.ts'
import { sendMailInput } from '../../agentmail.ts'
import { access,broker,type InvokeState } from '../host.ts'

export async function slackChannelTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      if (!broker || !inv.c.slackOwnerDM) throw new KitError('setup_required','The paired Slack connector is unavailable.')
      if (inv.a.action==='react_to_latest_alert' && (!inv.a.emoji || readOnlyEffects(inv.c)))
        throw new KitError('denied','A reaction needs the requested Slack emoji and a writable task.')
      const receipt = await broker('slackOwnerChannel',{pack:inv.p.id,scope:inv.c.slackOwnerDM,input:inv.a},inv.signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      inv.result.data = receipt
      inv.result.provenance = [receipt.permalink]
      inv.result.summary = receipt.reacted ? 'Slack confirmed the reaction on '+receipt.permalink : 'Latest verified Slack alert · '+receipt.permalink
    }

export async function ownerNotifyTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const chat = notificationAlphaChat(inv.p)
      if (!chat || chat.member !== inv.c.member) throw new KitError('denied','Only this Pack’s Alpha can notify the owner.')
      const text = String(inv.a.text).trim()
      const task = inv.p.rows('select s.task from segments s join tasks t on t.id=s.task where s.id=? and t.thread=?',inv.c.run,chat.thread)[0]?.task ?? null
      const prior = inv.p.rows(`select id from events where thread=? and author=? and kind='text' and json_extract(body,'$.ownerNotify')=?
        and json_extract(body,'$.text')=? and at>? limit 1`,chat.thread,chat.member,inv.a.kind,text,Date.now()-3_600_000)[0]?.id
      const event = prior ?? inv.p.event(chat.thread,task,chat.member,'text',{text,ownerNotify:inv.a.kind})
      inv.result.data = {event,kind:inv.a.kind,duplicate:!!prior}
      inv.result.summary = prior ? 'The owner was already notified with this message.' : 'Notified the owner ('+inv.a.kind+').'
    }

export async function slackDmTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      if (!broker) throw new KitError('setup_required','The Pack’s Slack connector is unavailable.')
      const root = join(inv.p.dir,'..','..')
      let to = String(inv.a.to).trim()
      let person: string | undefined
      const self = /^(?:@?me|myself|the owner)$/i.test(to)
      if (!self && !/^U[A-Z0-9]{6,15}$/.test(to) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        const matches = lookupDossiers(root,inv.p.id,to.replace(/^@/,''))
        if (matches.length!==1) throw new KitError('failed',matches.length ? 'Several people match. Ask the owner which one they mean.'
          : `No contact matches ${to} in People. Ask the owner for their work email or Slack ID.`)
        const match = matches[0]
        person = match.name
        to = match.accounts.find(x=>x.startsWith('slack:'))?.slice(6) || match.email || match.accounts.find(x=>x.startsWith('email:'))?.slice(6) || ''
        if (!to) throw new KitError('failed',`People has no email or Slack ID for ${match.name}. If this is the owner, send to me. Otherwise ask the owner for one.`)
      }
      const receipt = await broker('slackDirectMessage',{pack:inv.p.id,...(inv.c.slackOwnerDM ? {scope:inv.c.slackOwnerDM} : {}),
        input:self ? {self:true,text:inv.a.text} : {to,text:inv.a.text}},inv.signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      if (self) {
        inv.result.data = {to:'owner',user:receipt.user,channel:receipt.channel,ts:receipt.ts}
        inv.result.summary = 'Slack delivered the direct message to you, using your paired Slack account.'
      } else {
      if (person) try {
        rememberPerson(root,inv.p.id,{person,accounts:[`slack:${receipt.user}`]},{source:'owner',label:'Slack, when messaging them'})
      } catch { /* The Slack account link is optional. */ }
      inv.result.data = {to:person ?? to,user:receipt.user,channel:receipt.channel,ts:receipt.ts}
      inv.result.summary = `Slack delivered the direct message to ${person ?? to}.`
      }
    }

export async function slackActionTool(inv:InvokeState):Promise<void> {
  if (!broker) throw new KitError('setup_required','The Pack’s Slack connector is unavailable.')
  const task = inv.p.rows('select task from segments where id=? and thread=?',inv.c.run,inv.c.session)[0]?.task
  if (!task) throw new KitError('stale','This run is no longer active.')
  const input:Row = {...inv.a,action:inv.tool.slice(6)}
  if (input.action==='upload' && input.content===undefined) {
    const files = inv.p.rows(`select e.id,json_extract(f.value,'$.hash') hash from events e join json_each(e.body,'$.files') f
      where e.thread=? and e.task=? and e.kind='upload' and e.author='owner' and json_extract(f.value,'$.name')=?`,inv.c.session,task,input.filename)
    if (files.length!==1) throw new KitError('failed','Specify one unique filename attached to this request, or supply plain text content.')
    input.bytes = readAttachment(inv.p,{thread:inv.c.session,event:files[0].id,hash:files[0].hash}).bytes
  }
  const receipt = await broker('slackMessageAction',{pack:inv.p.id,request:task,...(inv.c.slackOwnerDM ? {scope:inv.c.slackOwnerDM} : {}),input},inv.signal)
  if (receipt.failure) throw new KitError('failed',receipt.failure)
  inv.result.data = receipt
  inv.result.provenance = receipt.permalink ? [receipt.permalink] : []
  inv.result.summary = receipt.summary
}

export async function slackPostTool(inv: InvokeState): Promise<void> {
      if (!broker) throw new KitError('setup_required','The Pack’s Slack connector is unavailable.')
      const task = inv.p.rows('select task from segments where id=?',inv.c.run)[0]?.task
      if (!task) throw new KitError('stale','This run is no longer active.')
      const channel = String(inv.a.channel).replace(/^#/,''), text = String(inv.a.text)
      const receipt = await broker('slackChannelPost',{pack:inv.p.id,...(inv.c.slackOwnerDM ? {scope:inv.c.slackOwnerDM} : {}),
        input:{request:task,channel,text}},inv.signal)
      if (receipt.failure) throw new KitError('failed',receipt.failure)
      inv.result.data = receipt
      inv.result.provenance = [receipt.permalink]
      inv.result.summary = (receipt.duplicate ? 'This was already posted to ' : 'Slack posted the message to ')+(/^[CG][A-Z0-9]{8,}$/.test(channel) ? channel : '#'+channel)+' · '+receipt.permalink
    }

export async function peopleLookupTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "people.invite" | "people.lookup" | "people.remember" | "people.suggest"
      const asker = inv.p.rows(`select t.*,m.name from segments s join tasks t on t.id=s.task join active_agents m on m.id=t.owner
        where s.id=? and s.thread=? and t.owner=? and t.parent is null`,
        inv.c.run,inv.c.session,inv.c.member)[0]
      const said = asker && inOwnChat(inv.p,asker) ? signedMessages(inv.p,asker,true).map(({id,body}) => ({id,text:JSON.parse(body).text,name:asker.name})) : []
      const owner = t === 'people.suggest' ? said.find(({text,name}) => typeof text === 'string' && requestsPersonSuggestion(text,name)) ?? said[0] : said[0]
      if (!owner) throw new KitError('denied','Use People from a direct owner conversation.')
      const root = join(inv.p.dir,'..','..')
      if (t === 'people.invite') {
        const contact = rememberPerson(root,inv.p.id,{person:inv.a.person,email:inv.a.email,github:inv.a.github},
          {source:'owner',ref:String(owner.id),label:`You, in ${owner.name}’s chat`,learnedBy:String(owner.name)})
        const invite = createPersonInvite(root,contact.person.id)
        inv.result.data = {person:invite.name,url:`${publicBase()}/invite/${invite.token}`,expires:new Date(invite.expires).toISOString()}
        inv.result.summary = `One-time invite link for ${invite.name}, valid for 7 days. Send it only to them.`
      } else if (t === 'people.remember') {
        const saved = rememberPerson(root,inv.p.id,inv.a,{source:'owner',ref:String(owner.id),label:`You, in ${owner.name}’s chat`,learnedBy:String(owner.name)})
        inv.result.data = saved
        const changed = [...saved.added,...saved.updated]
        if (changed.length || saved.pending.length || saved.accounts.length) inv.p.event(inv.c.session,inv.p.rows('select task from segments where id=?',inv.c.run)[0]?.task ?? null,inv.c.member,'dossier',
          {person:saved.person,facts:[...changed.map(({kind,value})=>({kind,value})),...saved.accounts.map(value=>({kind:'account',value}))],pending:saved.pending.map(({kind,value})=>({kind,value}))})
        inv.result.summary = `${saved.person.created ? 'Created' : 'Updated'} ${saved.person.name}’s dossier: ${changed.length} saved`+
          (saved.accounts.length ? `, linked ${saved.accounts.join(', ')}` : '')+
          (saved.pending.length ? `, ${saved.pending.length} waiting because they conflict with what the owner said` : '')+
          (saved.unchanged.length ? `, ${saved.unchanged.length} already known` : '')+'.'
      } else if (t === 'people.lookup') {
        const matches = lookupDossiers(root,inv.p.id,inv.a.query)
        inv.result.data = {matches}
        inv.result.summary = matches.length > 1 ? 'Several people match. Ask the owner which person they mean.'
          : matches.length ? 'Found one approved contact for this Pack.' : 'No approved contact matches in this Pack.'
      } else {
        if (typeof owner.text !== 'string' || !requestsPersonSuggestion(owner.text,owner.name))
          throw new KitError('denied','Queue People suggestions only from a direct owner contact statement or “Remember this contact…” request.')
        const {name, aliases, context, email, github, telegram, x} = inv.a
        const suggestion = recordPersonSuggestion(root,owner.id,
          {name,aliases,accounts:[],memberships:[{pack:inv.p.id,context,email,github,telegram,x}]})
        inv.result.data = {suggestion}
        inv.result.summary = 'Contact suggestion queued for owner review in Command Center → People.'
      }
    }

export async function chiefStaffTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "chief.staff"
      if (inv.a.action==='find_task' || inv.a.action==='amend_task') {
        inv.result.data = chiefStaffOwnerAmendment(inv.p,inv.c,inv.a)
        inv.result.summary = inv.a.action==='find_task' ? 'Resolved the original tasks named in the current owner instruction.' :
          'The original task recorded the amendment. This receipt does not confirm execution.'
      } else if (['reconcile_question','restore_question','question_receipt'].includes(inv.a.action)) {
        access(inv.p,inv.c,t,inv.a)
        inv.result.data = chiefDeckQuestion(inv.p,inv.c,inv.a)
        inv.result.summary = inv.a.action==='question_receipt' ? 'Read receiving Pack question receipt.' : 'Reconciled the exact question without changing the original task.'
      } else if (inv.a.action==='deck') {
        inv.result.data = await chiefDeck(inv.p,inv.c,inv.a)
        access(inv.p,inv.c,t,inv.a)
        inv.result.summary = 'Read the current Clear the deck queue.'
      } else if (inv.a.action==='librarian') {
        const {consultSharedLibrary} = await import('../../librarian-consultation.ts')
        const report = await chiefLibrarians(inv.p,inv.c,inv.a,{signal: inv.signal,guard:()=>access(inv.p,inv.c,t)},consultSharedLibrary).catch(error=>{
          if (error instanceof JobBudgetError) throw new KitError('limited',error.message)
          throw error
        })
        const answered = report.librarians.filter(librarian=>librarian.state==='answered').length
        inv.result.data = report
        inv.result.summary = 'Librarians answered for '+answered+' of '+report.librarians.length+' requested Packs.'
      } else {
        inv.result.data = chiefStaff(inv.p,inv.c,inv.a)
        inv.result.summary = inv.a.action==='dispatch' ? 'Assignment recorded in the destination Pack.' : 'Read Command Center records.'
      }
    }

export async function agentmailReadTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "agentmail.read" | "agentmail.send"
      if (!broker) throw new KitError('setup_required','AgentMail is not available on this server.')
      if (inv.c.actor==='agent' && !inv.p.rows('select 1 from app_threads where id=? and owner=? and peer is null',inv.c.session,inv.c.member).length)
        deny()
      const sending = t === 'agentmail.send'
      if (sending && !sendMailInput.safeParse(inv.a).success)
        throw new KitError('failed','Provide recipients and a subject, or supply a reply message ID.')
      const remote = await broker('agentMailUse',{pack:inv.p.id,member:inv.c.member,root:inv.c.root,action:sending?'send':'read',input:inv.a},inv.signal)
      if (remote.failure) throw new KitError(remote.failure,remote.message)
      access(inv.p,inv.c,t)
      if (sending) {
        inv.result.data={inbox:remote.inbox,messageId:remote.data.message_id,threadId:remote.data.thread_id}
        inv.result.summary='AgentMail accepted the email from '+remote.inbox+'.'
      } else {
        const cleanMessage = (item: Row) => ({
          messageId:item.message_id,threadId:item.thread_id,from:scrub(item.from),to:item.to.map(scrub),
          subject:scrub(item.subject ?? ''),receivedAt:item.timestamp,labels:item.labels.map(scrub),
          ...(inv.a.messageId ? {text:scrub((item.extracted_text ?? item.text ?? item.preview ?? '').slice(0,12000))}
            : {preview:scrub((item.preview ?? '').slice(0,400))}),
        })
        inv.result.data = inv.a.messageId
          ? {inbox:remote.inbox,message:cleanMessage(remote.data)}
          : {inbox:remote.inbox,messages:remote.data.messages.map(cleanMessage),nextPageToken:remote.data.next_page_token ?? null}
        inv.result.summary = inv.a.messageId ? 'Read an AgentMail message.' : 'Listed AgentMail messages.'
      }
    }

async function packHandoffTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      result.data = alphaHandoff(p,c,a)
      result.summary = a.action==='dispatch' ? 'Assignment recorded in the destination Pack.' : a.action==='result' ? 'Read the verified handoff result.' : a.action==='results' ? 'Read this Slack thread’s handoff receipts.' : 'Read configured Pack leads.'
}

export const peopleHandlers = {
  'agentmail.read': agentmailReadTool,
  'agentmail.send': agentmailReadTool,
  'slack.channel': slackChannelTool,
  'owner.notify': ownerNotifyTool,
  'slack.dm': slackDmTool,
  'slack.status': slackActionTool,
  'slack.channels': slackActionTool,
  'slack.read': slackActionTool,
  'slack.edit': slackActionTool,
  'slack.delete': slackActionTool,
  'slack.reply': slackActionTool,
  'slack.react': slackActionTool,
  'slack.upload': slackActionTool,
  'slack.post': slackPostTool,
  'people.invite': peopleLookupTool,
  'people.lookup': peopleLookupTool,
  'people.remember': peopleLookupTool,
  'people.suggest': peopleLookupTool,
  'pack.handoff': packHandoffTool,
  'chief.staff': chiefStaffTool,
} satisfies Record<string, ToolHandler>
