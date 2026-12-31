import { answerable } from './answerable.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Principal } from './toolkit/contracts.ts'
import { councilVerdictPacket } from './council.ts'
import type { Pack } from './store.ts'

export const slackConversationMigration = `
  create table if not exists slack_conversations (
    team text not null,
    home text not null references threads(id),
    thread text not null unique references threads(id),
    primary key(team, home)
  );
  create view if not exists app_threads as
    select h.* from active_threads h
    where not exists(select 1 from slack_conversations s where s.thread=h.id);
  pragma user_version=79
`

/** Keep the same agent and Pack, with a different transcript and queue for Slack. */
export function slackConversation(p: Pack, team: string, home: string) {
  const agent = p.one(`select id,owner,binding from app_threads where id=? and peer is null
    and id not in(select id from groups)`, home)
  const existing = p.rows('select thread from slack_conversations where team=? and home=?', team, home)[0]
  if (existing) {
    p.run('update threads set binding=? where id=? and binding!=?', agent.binding, existing.thread, agent.binding)
    return String(existing.thread)
  }
  const thread = randomUUID()
  p.run('insert into threads(id,owner,binding) values(?,?,?)', thread, agent.owner, agent.binding)
  p.run('insert into slack_conversations(team,home,thread) values(?,?,?)', team, home, thread)
  return thread
}

export function isSlackConversation(p: Pack, thread: string) {
  return p.rows('select 1 from slack_conversations where thread=?', thread).length > 0
}

export const slackConciseStyle = 'Keep Slack replies very brief by default: one to three short sentences, or up to three compact bullets. Use dry TARS-like wit (80% humor when appropriate), especially in casual chat. Keep incident, customer and security replies straightforward. Include the actual result, link or specific blocker. Use a longer reply only when the user requests detail or the evidence requires it; link to full reports instead of repeating them.'

export function slackReplyGuidance(p: Pack, thread: string) {
  return isSlackConversation(p, thread)
    ? '\nThis reply will appear in Slack. '+slackConciseStyle+' If a previous attempt might have written or sent something, check its receipt before repeating the action.'
    : ''
}

// Recheck the connector and the exact durable incoming turn before using owner-only tools.
export function currentSlackOwnerDM(p: Pack,scope: NonNullable<Principal['slackOwnerDM']>) {
  const file = resolve(p.dir,'../../server/slack.json')
  try {
    if (statSync(file).mode & 0o077) return false
    const config = JSON.parse(readFileSync(file,'utf8'))
    if (config.team!==scope.team || config.pack!==p.id || config.thread!==scope.home) return false
    const db = new DatabaseSync(resolve(p.dir,'../../server/server.sqlite'),{readOnly:true,timeout:1000})
    try {
      return !!db.prepare(`select 1 from slack_dm_turns t join slack_owners o on o.team=t.team and o.user=t.user
        where t.team=? and t.pack=? and t.thread=? and t.key=? and t.channel like 'D%' and (t.origin=? or t.origin is null)`)
        .get(scope.team,p.id,scope.home,scope.key,scope.origin)
    } finally { db.close() }
  } catch { return false }
}

/** True outside Slack, and for the paired owner's own direct message. */
export function currentSlackOwnerChat(p: Pack, thread: string, origin: string, body: { slackOwnerDM?: number; requestKey?: string }) {
  const slack = p.rows('select team,home from slack_conversations where thread=?',thread)[0]
  return !slack || body.slackOwnerDM===1 && currentSlackOwnerDM(p,{team:slack.team,home:slack.home,origin,key:body.requestKey ?? origin})
}

export const slackOwnerActionGuidance =
  '\nFor Linear and GitHub requests, check the current Pack tools in tracked work, including access questions. Apps connected to this Pack, Linear included, can be read and changed from here: use tools.find to find the matching tool and call it with tools.call. If a change needs the owner’s yes, the question appears in this chat. A setup error from a separate extension says nothing about a connected app. For GitHub, use github.issues for issues and PRs, github.repository for checks and the offered GitHub actions for requested changes. Verify access with a small read before reporting it.' +
  '\nThe paired Slack DM can check the configured Sentry alert channel and add an emoji to its latest alert. For these requests, use slack.channel in tracked work and report the exact alert link and verified result. To send something to a channel, use slack.post in tracked work and link the post. Use slack.edit or slack.delete on the original bot permalink for requested changes, never a replacement post. Use slack.status for permissions, slack.channels for discovery, slack.read for links, slack.reply for threads, slack.react for reactions and slack.upload for files. When someone cannot open a Page, use pages.access in tracked work: check it, then let in the person the owner named. For project questions, use knowledge.librarian when the owner asks for the Librarian or needs that shared Pack knowledge; cite its source paths.'

/** Only owner messages cross between channels. Keep any assistant response, private note,
 * and draft in the conversation where it was produced. */
const commonWords = new Set(['about','app','could','earlier','from','give','have','know','please','should','tell','that','this','what','when','where','which','would','your','slack'])
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []

export function linkedOwnerContext(p: Pack, thread: string, request: string, before?: string) {
  const terms = new Set(words(request).filter(word => !commonWords.has(word)).slice(0, 12))
  const rows = p.rows(`select e.rowid sequence, case when s.home=? then 'Slack' else 'Wolfpack app' end source,
    substr(json_extract(e.body,'$.text'),1,600) text
    from slack_conversations s
    join active_threads home on home.id=s.home
    join active_threads slack on slack.id=s.thread
    join events e on e.thread=case when s.home=? then s.thread else s.home end
    where instr(s.team,':')=0 and (s.home=? or s.thread=?) and e.author='owner' and e.kind='text'
      and json_type(e.body,'$.text')='text' and json_extract(e.body,'$.draft') is null
      and json_extract(e.body,'$.workingRequest') is null
      and json_extract(e.body,'$.relayReceipt') is null
      and not exists(select 1 from hidden_messages h where h.event=e.id)
      and not exists(select 1 from issue_build_chat b where b.task=e.task)
      and (? is null or e.rowid < coalesce((select rowid from events where id=?), e.rowid+1))
    order by e.rowid desc limit ?`, thread, thread, thread, thread, before ?? null, before ?? null, terms.size ? 160 : 6)
  const recent = rows.slice(0, 6)
  const related = rows.slice(6).map(row => ({
    row,
    matches: [...new Set(words(String(row.text)))].filter(word => terms.has(word)).length,
  })).filter(item => item.matches > 0).sort((a, b) => b.matches - a.matches).slice(0, 3)
  return [...recent, ...related.map(item => item.row)].sort((a, b) => a.sequence - b.sequence)
    .map(row => ({ source: String(row.source), text: String(row.text) }))
}

function pendingSlackQuestions(p: Pack, home: string, team: string, origins: string[]) {
  return p.rows(`select e.id,c.id card,c.version,c.task,t.thread,w.origin,
    substr(c.id,1,8)||'-'||c.version reference, json_extract(c.scope,'$.question') question,
    json_extract(c.scope,'$.nextStep') nextStep, json_extract(c.scope,'$.askedBy') agent,
    json_extract(c.scope,'$.context') context, json_extract(c.scope,'$.answers') answers
    from slack_conversations s join active_threads th on th.id=s.thread
    join conversation_work w on w.thread=th.id join tasks lead on lead.id=w.task and lead.parent is null
    join tasks t on t.root=lead.root join roots r on r.id=t.root join cards c on c.task=t.id
    join events e on e.task=t.id and e.thread=th.id and e.kind='card' and json_extract(e.body,'$.id')=c.id
    where s.home=? and s.team=? and w.origin in (select value from json_each(?))
      and c.kind='input' and c.state='pending' and ${answerable} and r.cancelled=0
      and json_extract(c.scope,'$.assignmentQuestion')=1 and json_extract(c.scope,'$.originThread')=th.id
      and not exists(select 1 from hidden_messages m where m.event=e.id)
    order by e.rowid`, home, team, JSON.stringify(origins))
}

export function answerSlackQuestion(p: Pack, home: string, team: string, origins: string[], key: string, reference: string | undefined, answer: string, deliveredQuestions: string[]) {
  const prior = p.rows("select result from commands where id=? and result='slack-question-answered'", key)[0]
  if (prior) return true
  const matching = pendingSlackQuestions(p,home,team,origins).filter(question =>
    reference === undefined ? deliveredQuestions.includes(question.id) : question.reference === reference)
  if (matching.length > 1 && reference === undefined) return 'ambiguous'
  if (matching.length !== 1) return false
  const [question] = matching
  p.answerAssignmentQuestion({ ...question, id: question.card },answer,true)
  p.run('insert into commands values(?,?)',key,'slack-question-answered')
  return true
}

// A background teammate’s result runs on a separate continuation on the lead’s chat.
const slackWork = `left join conversation_work w on w.thread=e.thread and w.task=coalesce((
  select assignment.lead from consultations c join background_assignments assignment on assignment.child=c.child
  where c.continuation=e.task
),e.task)`

function dmVerdict(p:Pack, home:string, team:string, origin:string, reply:string) {
  return p.rows(`select r.id from slack_conversations s
    join council_requests q on q.thread=s.thread and q.origin=?
    join events e on e.id=? and e.thread=q.thread and e.author=q.member and e.task is null
    join council_reports r on r.id=(select report.id from council_reports report where report.session=q.session
      and report.at<=q.delivered order by report.version desc limit 1)
    where s.home=? and s.team=? and length(q.watch)>0
      and e.kind='text' and json_extract(e.body,'$.conversationTurn')=q.origin
      and instr(json_extract(e.body,'$.text'),' council filed its report.')>0
      and instr(json_extract(e.body,'$.text'),q.watch)>0
      and not exists(select 1 from hidden_messages h where h.event=e.id)`,
    origin,reply,home,team)[0]?.id as string | undefined
}

export function slackDMVerdict(p:Pack, home:string, team:string, origin:string, reply:string, report:string) {
  if (dmVerdict(p,home,team,origin,reply)!==report) return
  return {name:'council-verdict.pdf',text:councilVerdictPacket(p,report)}
}

type SlackDMReply = {id:string;origin:string;text:string;question?:true;verdict?:string}

export function slackDMReplies(p: Pack, home: string, origins: string[], team?: string, includeQuestions = true, includeVerdicts = false): SlackDMReply[] {
  const replies = p.rows(`select e.id, json_extract(e.body,'$.text') text,
    coalesce(json_extract(e.body,'$.conversationTurn'), w.origin) origin
    from events e join active_threads th on th.id=e.thread
    join active_agents agent on agent.id=e.author ${slackWork}
    where (e.thread=? or e.thread in(select thread from slack_conversations where team=? and home=?))
      and th.peer is null and e.kind='text' and json_type(e.body,'$.text')='text'
      and coalesce(json_extract(e.body,'$.conversationTurn'),w.origin) in (select value from json_each(?))
      and not exists(select 1 from hidden_messages m where m.event=e.id)
    order by e.rowid`, includeQuestions ? home : null, team ?? null, home, JSON.stringify(origins)) as SlackDMReply[]
  if (!team) return replies
  // Error text can contain provider internals. Deliver a recovery message based on
  // the recorded failure category, using only events from the Slack request.
  const failures = p.rows(`select e.id, coalesce(w.origin,ft.id) origin,
    case
      when json_extract(e.body,'$.budgetLimit')=1 then 'The task reached its execution limit.'
      when json_type(e.body,'$.repairAgent')='text' then 'The agent needs a working model configuration.'
      when json_extract(e.body,'$.repairWorkspace')=1 then 'The task needs a working Pack homebase.'
      when t.state='interrupted' then 'The task was interrupted before Wolfpack could confirm the result.'
      when ft.id is not null and json_extract(e.body,'$.text')='The conversation model timed out.' then 'The conversation model timed out.'
      when ft.id is not null then 'The conversation model could not answer.'
      else 'The task stopped before it could return a result.'
    end detail
    from events e join slack_conversations s on s.thread=e.thread join active_threads th on th.id=s.thread
    ${slackWork}
    left join tasks t on t.id=e.task
    left join conversation_turns ft on ft.id=json_extract(e.body,'$.conversationTurn') and ft.thread=e.thread
    where s.home=? and s.team=? and e.kind='error' and e.author='system'
      and (t.state in ('blocked','interrupted') or ft.state='failed')
      and coalesce(w.origin,ft.id) in (select value from json_each(?))
      and not exists(select 1 from hidden_messages m where m.event=e.id)
      and e.rowid=(select max(newer.rowid) from events newer where newer.thread=e.thread and newer.kind='error'
        and (newer.task=e.task or json_extract(newer.body,'$.conversationTurn')=ft.id))
    order by e.rowid`, home, team, JSON.stringify(origins))
  // On daemon recovery there may be an interrupted work event without an error message.
  const interrupted = p.rows(`select change.id,w.origin,json_extract(change.payload,'$.detail') detail
    from slack_conversations s join active_threads th on th.id=s.thread
    join conversation_work w on w.thread=th.id join tasks t on t.id=w.task
    join conversation_work_events change on change.task=t.id
    where s.home=? and s.team=? and w.origin in (select value from json_each(?))
      and t.state='interrupted' and change.kind='interrupted'
      and change.seq=(select max(newer.seq) from conversation_work_events newer where newer.task=t.id)
      and not exists(select 1 from events e where e.task=t.id and e.kind='error' and e.at>=change.at)
    order by change.seq`, home, team, JSON.stringify(origins))
  const notices = [...failures,...interrupted].map(({id, origin, detail}) => ({
    id, origin,
    text: '**Couldn’t finish**\n\n'+detail+' Tell me what to try next in this thread.',
  }))
  const questions = (includeQuestions ? pendingSlackQuestions(p,home,team,origins) : []).map(({ id, origin, reference, question, nextStep, agent, context, answers }) => ({
    id, origin, question: true as const,
    text: [
      '**Needs your input**',
      agent ? agent+' asks: '+question : question,
      context,
      answers && (JSON.parse(answers) as string[]).map(answer => '- '+answer).join('\n'),
      nextStep,
      'Reply here with your answer. If several questions are open, use `answer '+reference+': your answer`.',
    ].filter(Boolean).join('\n\n'),
  }))
  const turns = includeVerdicts ? replies.map(reply=>{
    const verdict = reply.text.includes(' council filed its report.')
      ? dmVerdict(p,home,team,reply.origin,reply.id) : undefined
    return verdict ? {...reply,verdict} : reply
  }) : replies
  return [...turns,...notices,...questions]
}
