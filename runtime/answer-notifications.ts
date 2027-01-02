import { createHash } from 'node:crypto'
import { ownerCommandText } from './consultation.ts'
import { scrub } from './credential-redaction.ts'
import { notificationAuthor } from './notification-author.ts'
import type { Pack } from './store.ts'

export type AnswerMode = 'automatic' | 'manual'
export type DirectAnswer = {
  pack: string; thread: string; event: string
  title: string; body: string; answerMode: AnswerMode
}

const mentionsNotificationPrivacy = (request: string) => /\b(?:notif\w*|ping\w*|alert\w*|banner\w*|preview\w*|lock[ -]?screen|push|private|confidential)\b/iu.test(request)

// Device enrollment is the standing consent for ordinary direct questions.
// A message about notification delivery is left neutral. A user can explicitly
// select a saved answer for a one-time preview through the authenticated action.
function isDirectQuestion(text: string): boolean {
  const request = ownerCommandText(text).replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|"[^"]*"|‘[^’]*’|(^|\s)'[^'\r\n]*'(?=\s|[.,?!]|$)/gu,' ').replace(/^\s*>.*$/gm,' ')
  if (mentionsNotificationPrivacy(request)) return false
  if (/^\/goal\b/i.test(request)) return false
  return /\?/u.test(request) || /^(?:(?:please|hey|yo)\s+)*(?:what|why|how|where|when|who|which|can|could|would|will|do|does|did|is|are|should|have|has)\b/iu.test(request)
}

function replyOrigin(p: Pack, thread: string, row: Record<string, any>) {
  const recordedOrigin = row.origin && p.rows("select case when kind='upload' then json_extract(body,'$.captionEvent') else id end id from events where id=? and thread=?",row.origin,thread)[0]?.id
  const originId = recordedOrigin || row.turn || p.rows(`select id from events where task=? and thread=? and author='owner' and kind='text'
    and rowid<? order by rowid limit 1`,row.task,thread,row.rowid)[0]?.id
  if (!originId) return
  const origin = p.rows(`select body from events where id=? and thread=? and author='owner' and kind='text' and rowid<?
    and not exists(select 1 from hidden_messages where event=events.id)
    and not expired_task(events.task)
    and not context_expired(json_extract(events.body,'$.segment'))`,originId,thread,row.rowid)[0]
  if (!origin) return
  return JSON.parse(origin.body)
}

// A privacy-sensitive owner request keeps even the supplemental alert copy neutral.
export function replyNeedsNeutralPush(p: Pack, thread: string, row: Record<string, any>) {
  const source = replyOrigin(p,thread,row)
  return typeof source?.text === 'string' && mentionsNotificationPrivacy(ownerCommandText(source.text))
}

export function directAnswer(p: Pack, thread: string, event: string, force = false): DirectAnswer | undefined {
  const row = p.rows(`select e.body,e.task,e.author,e.rowid,a.name,t.state,t.owner,
    c.id turn,c.state turnState,w.origin
    from events e join app_threads h on h.id=e.thread and h.owner=e.author and h.peer is null
    join active_agents a on a.id=e.author
    left join tasks t on t.id=e.task and t.parent is null and t.owner=e.author
    left join conversation_work w on w.task=t.id and w.thread=e.thread
    left join conversation_turns c on c.id=json_extract(e.body,'$.conversationTurn') and c.thread=e.thread and c.member=e.author
    where e.id=? and e.thread=? and e.kind='text' and (t.state='completed' or (e.task is null and c.state='completed'))
      and not exists(select 1 from groups where id=h.id)
      and not exists(select 1 from slack_conversations where thread=h.id)
      and not exists(select 1 from telegram_owner_chats where thread=h.id)
      and not exists(select 1 from hidden_messages where event=e.id)
      and not expired_task(e.task)
      and not context_expired(json_extract(e.body,'$.segment'))
      and not exists(select 1 from issue_build_chat where task=e.task)`,event,thread)[0]
  if (!row) return
  const body = JSON.parse(row.body)
  if (typeof body.text !== 'string' || !body.text.trim() || body.acknowledgment || body.forwardedFrom || body.heldReceipt ||
      body.lane === 'operator' || body.appBuild || body.routine || body.routineId || body.chiefReceipt || body.ownerPage || body.pageReportNotification || body.routinePageReport) return
  // Reports have a dedicated alert. A direct answer should have no second alert for the same event.
  if (p.rows("select 1 from sqlite_master where type='table' and name='report_push_notified'").length &&
      p.rows('select 1 from report_push_notified where event=?',event).length) return
  const source = replyOrigin(p,thread,row)
  if (!source) return
  if (typeof source.text !== 'string' || source.lane === 'operator' || source.chiefConnector || source.slackOwnerDM || source.telegramOwner || source.connectedAssignment) return
  const outcome = resolution(p,row,source)
  if (outcome === 'skip' && !force) return
  const resolved = outcome === 'skip' ? undefined : outcome
  if (!force && !resolved && source.peopleOwner !== 1 && source.ownerReportAuthorized !== 1 && source.nativeOwnerAnswer !== 1 && source.chiefDirectOwnerAmendment !== true) return
  if (!force && !resolved && !isDirectQuestion(source.text)) return
  const text = scrub(body.text).replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\s]+\)/g,'$1').replace(/\*\*|__|`/g,'').replace(/\s+/g,' ').trim()
  if (!text) return
  const chars = Array.from(text)
  if (resolved) {
    const {label,status} = typeof resolved === 'string' ? {label:resolved,status:'Resolved'} : resolved
    const line = Array.from(label+' · '+text)
    return {pack:p.id,thread,event,title:String(row.name)+' · '+status,body:line.length>240 ? line.slice(0,239).join('').trimEnd()+'…' : line.join(''),
      answerMode: force ? 'manual' : 'automatic'}
  }
  return {pack:p.id,thread,event,title:String(row.name),body:chars.length>240 ? chars.slice(0,239).join('').trimEnd()+'…' : text,
    answerMode: force ? 'manual' : 'automatic'}
}

// Work the owner unblocked, by answering its question or handing it to
// Workshop, gets one alert when it finishes: on the final reply of the task
// that resumed, or on Workshop's reply when nothing else will resume.
function resolution(p: Pack, row: Record<string, any>, source: Record<string, any>): string | {label:string,status:string} | 'skip' | undefined {
  if (!row.task) return
  const last = p.rows(`select max(rowid) n from events where task=? and author=? and kind='text'`,row.task,row.owner)[0]?.n
  const title = () => String(p.rows('select coalesce(display_title,input) title from tasks where id=?',row.task)[0]?.title ?? '').replace(/\s+/g,' ').slice(0,80)
  if (typeof source.ownerHandoff === 'string') {
    if (last !== row.rowid) return 'skip'
    const handoff = p.rows("select 1 from sqlite_master where type='table' and name='workshop_owner_handoffs'").length
      ? p.rows('select card,returned,resumed from workshop_owner_handoffs where id=?',source.ownerHandoff)[0] : undefined
    if (!handoff || handoff.card || handoff.resumed) return 'skip'
    return handoff.returned == null ? 'skip' : {label:'Workshop reported back',status:'Back with you'}
  }
  const answered = p.rows(`select 1 from cards where task=? and kind='input' and state='submitted' limit 1`,row.task).length ||
    p.rows(`select 1 from events where task=? and author='system' and json_extract(body,'$.ownerHandoff') is not null
      and json_extract(body,'$.resumed')=1 limit 1`,row.task).length
  if (!answered) return
  return last === row.rowid ? title() || 'Done' : 'skip'
}

export function directAnswerForPush(p: Pack, thread: string, event: string, force: boolean) {
  const answer = directAnswer(p,thread,event,force)
  return answer ? {...answer,sender:notificationAuthor(p,answer.thread,answer.event)} : null
}

const schema = `create table if not exists answer_push_cursor(id integer primary key check(id=1), event_row integer not null);
  create table if not exists answer_push_pending(event text primary key, thread text not null);
  create table if not exists answer_push_notified(event text primary key);`

export function answerNotice(answer: DirectAnswer) {
  return {...answer,answer:createHash('sha256').update('answer/'+answer.pack+'/'+answer.event).digest('hex'),pushOnly:true}
}

export function answerNotifications() {
  const watched = new WeakSet<Pack>()
  function watch(p: Pack) {
    if (watched.has(p)) return
    p.db.exec(schema)
    p.run('insert or ignore into answer_push_cursor values(1,(select coalesce(max(rowid),0) from events))')
    watched.add(p)
  }
  function collect(p: Pack) {
    watch(p)
    const cursor = p.one('select event_row from answer_push_cursor where id=1').event_row
    const end = p.one('select coalesce(max(rowid),0) n from events').n
    const recent = p.rows("select rowid,thread,id from events where rowid>? and rowid<=? and kind='text' and author not in ('owner','system') and thread is not null order by rowid limit 100",cursor,end)
    if (cursor === end && !p.rows('select 1 from answer_push_pending limit 1').length) return []
    return p.tx(()=>{
      for (const row of recent) p.run('insert or ignore into answer_push_pending values(?,?)',row.id,row.thread)
      const next = recent.length === 100 ? recent.at(-1)!.rowid : end
      if (next !== cursor) p.run('update answer_push_cursor set event_row=? where id=1',next)
      const notices: {event:string;notice:Record<string,unknown>}[] = []
      for (const row of p.rows('select * from answer_push_pending limit 100')) {
        const answer = directAnswer(p,row.thread,row.event)
        if (!answer || p.rows('select 1 from answer_push_notified where event=?',row.event).length) {
          p.run('delete from answer_push_pending where event=?',row.event)
          continue
        }
        notices.push({event:row.event,notice:answerNotice(answer)})
      }
      return notices
    })
  }
  function acknowledge(p: Pack,event: string) {
    p.tx(()=>{p.run('insert or ignore into answer_push_notified values(?)',event);p.run('delete from answer_push_pending where event=?',event)})
  }
  return {watch,collect,acknowledge}
}
