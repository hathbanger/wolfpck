import type { Pack } from './store.ts'
import { requestedReadOnlyScope } from './read-only.ts'
import { scopedIssueAccess, verifyScopedIssue } from './scoped-issue-access.ts'
import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import type { Row } from './toolkit/contracts.ts'

export const publicIssueHandoffSchema = `
  create table if not exists public_issue_handoffs(
    child text primary key references tasks(id), card text not null references cards(id),
    request text not null references events(id), consent text not null references events(id),
    lead text not null references tasks(id), recipient text not null references agents(id),
    url text not null, role text not null check(role in ('engineering','qa')),
    revision integer not null, epochs text not null, unique(card,role), unique(card,recipient)
  );`

const issue = /^(https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100})\/issues\/([1-9]\d{0,8}))$/i
const handle = /^[a-z0-9][a-z0-9_.-]{0,79}$/i
const noDelegation = /\b(?:no (?:delegation|consultation|outreach|sharing)|(?:do not|don['’]t|never) (?:delegate|consult|contact|involve|hand off|share (?:this|the (?:task|issue))|send (?:this|the (?:task|issue)))|(?:work|operate) (?:solo|alone)|only if|unless|wait until|hold off)\b/iu
const natural = /^Continue (https:\/\/github\.com\/[^\s]+)\. Assign ([a-z0-9_.-]+) to engineering and ([a-z0-9_.-]+) to independent QA\. Share only the issue and disposable fixtures\.$/i
const resume = '/resume-scoped-issue'
const approvedNumber = /\bapprov(?:e|ed)\s+(?:the\s+)?(?:scoped\s+)?(?:issue\s+)?#([1-9]\d{0,8})\s+(?:implementation|engineering)\s+and\s+independent QA\b/i
const approvedRecipients = /\b(?:route|assign|delegate)\s+(?:to\s+)?([a-z0-9_.-]+)\s+and\s+([a-z0-9_.-]+)\s+using\s+(?:the\s+)?(?:public\s+)?issue\s+and\s+disposable\s+fixtures\s+only\b/i
export const isPublicIssueAnswer = (text: string) => /^\/delegate-public-issue(?:\s|$)/.test(text.trim()) ||
  text.trim() === resume || text.trim().startsWith(resume+' ') || natural.test(text.trim())
/** The handoff replaces a waiting turn. While the agent is still working, its owner's answer goes to it like any other. */
export const agentStillWorking = (p: Pack, card: string) =>
  p.rows("select 1 from cards c join tasks t on t.id=c.task where c.id=? and c.state='pending' and t.state='running'", card).length > 0
const refusal = () => Error('Public-issue delegation is not authorized for this owner card, issue, or recipient.')

function parse(answer: string, recoveryUrl?: string) {
  const number=approvedNumber.exec(answer), recipients=approvedRecipients.exec(answer)
  if (recoveryUrl && number && recipients && !noDelegation.test(answer)) {
    const target=issue.exec(recoveryUrl)
    if (!target || target[3] !== number[1] || !handle.test(recipients[1]) || !handle.test(recipients[2])) throw refusal()
    return {url:target[1],repo:target[2].toLowerCase(),number:Number(target[3]),implementation:recipients[1],qa:recipients[2],scoped:true}
  }
  const scoped = natural.exec(answer.trim())
  const [command, url, implementation, qa, extra] = scoped ?? answer.trim().split(/[ \t]+/)
  const target = issue.exec(url ?? '')
  if ((!scoped && command !== '/delegate-public-issue') || !target || extra !== undefined ||
      /^\.{1,2}$/.test(target[2].split('/')[1]) || !handle.test(implementation ?? '') || qa !== undefined && !handle.test(qa)) throw refusal()
  return { url: target[1], repo: target[2].toLowerCase(), number: Number(target[3]), implementation, qa, scoped: !!scoped }
}

function repoMatches(p: Pack, repo: string, scoped = false) {
  const workspace = p.one('select repository,location from pack_workspace where id=1')
  const configured = workspace.repository as string
  if (!configured && scoped && ['local','server'].includes(workspace.location)) return true
  return configured.toLowerCase().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '') === repo
}

function grants(p: Pack, sender: string, recipient: string) {
  return !p.rows(`select 1 from kit_disabled where tool in ('team.consult','github.issue_update')
    union all select 1 from kit_denials where member in (?,?) and resource in ('team.consult','github.issue_update')`, sender, recipient).length
}

function epochs(p: Pack, sender: string, recipient: string) {
  return JSON.stringify(p.rows(`select member,resource,epoch from kit_epoch where member in (?,?)
    and resource in ('team.consult','github.issue_update') order by member,resource`, sender, recipient))
}

function origin(p: Pack, card: string, version: number) {
  return p.rows(`select c.*,t.thread,t.owner,t.root,t.input,r.objective,r.read_only_scope,
    o.id request,json_extract(o.body,'$.text') instruction, coalesce(w.revision,0) revision,t.state taskState,r.context_root
    from cards c join tasks t on t.id=c.task and t.parent is null
    join roots r on r.id=t.root and r.cancelled=0
    join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    join active_agents a on a.id=t.owner join pack_alpha alpha on alpha.member=a.id
    join events o on o.id=(select id from events where task=t.id and thread=t.thread and author='owner'
      and kind='text' and json_extract(body,'$.request') is null order by rowid limit 1)
    left join conversation_work w on w.task=t.id
    where c.id=? and c.version=? and c.kind='input' and json_extract(c.scope,'$.assignmentQuestion')=1
    and json_extract(c.scope,'$.originThread')=t.thread and (select paused from pack)=0
    and not exists(select 1 from groups where id=h.id)
    and not exists(select 1 from hidden_messages where event=o.id)
    and not exists(select 1 from slack_conversations where thread=h.id)
    and not exists(select 1 from telegram_owner_chats where thread=h.id)
    and not exists(select 1 from team_message_batches where task=t.id)
    and ((c.state='pending' and t.state='waiting_for_input') or c.state='submitted')`, card, version)[0]
}

function authorize(p: Pack, card: string, version: number, answer: string, recoveryUrl?: string) {
  const target = parse(answer,recoveryUrl)
  const o = origin(p, card, version)
  const matchingUrl=(o?.instruction as string|undefined)?.match(/https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/issues\/[1-9]\d*(?=$|[\s)>,.])/gi)
    ?.some(url => url.toLowerCase() === target.url.toLowerCase())
  const matchingNumber=target.scoped && approvedNumber.exec(answer) && new RegExp('(?:^|[^\\w])#'+target.number+'(?![0-9])').test(o?.instruction??'')
  if (!o?.instruction || !repoMatches(p, target.repo,target.scoped) || (!target.scoped && o.context_root) || o.read_only_scope ||
      requestedReadOnlyScope(o.objective) || requestedReadOnlyScope(o.instruction) || noDelegation.test(o.instruction) ||
      (!matchingUrl && !matchingNumber)) throw refusal()
  if (natural.test(o.instruction.trim()) && o.instruction.trim() !== answer.trim()) throw refusal()
  return { target, o }
}

function recipient(p: Pack, name: string, sender: string) {
  const matches = p.rows('select id from roster_agents where lower(name)=lower(?) or id=?', name, name)
  if (matches.length !== 1 || matches[0].id === sender || !grants(p, sender, matches[0].id)) throw refusal()
  return matches[0].id as string
}

// Anonymous GitHub evidence only. No configured auth, arbitrary origin,
// redirects, issue body, or credentials may enter the handoff.
async function publicIssue(target: ReturnType<typeof parse>, request: typeof fetch) {
  const res = await request(`https://api.github.com/repos/${target.repo}/issues/${target.number}`, {
    headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) return false
  const found = await res.json()
  return !found.pull_request && found.state === 'open' && found.number === target.number &&
    found.html_url?.toLowerCase() === target.url.toLowerCase() &&
    found.repository_url?.toLowerCase() === `https://api.github.com/repos/${target.repo}`
}

function cardAnswer(o: Row): string | undefined {
  return o.answer ? JSON.parse(o.answer).answer : undefined
}

function recordedConsent(p: Pack, o: Row, answer: string) {
  if (cardAnswer(o) !== answer) return undefined
  if (o.instruction === answer && natural.test(answer.trim())) return o.request as string
  const events = p.rows(`select id from events where task=? and thread=? and author='owner' and kind='text'
    and json_extract(body,'$.request')=? and json_extract(body,'$.text')=?
    and not exists(select 1 from hidden_messages where event=events.id)`, o.task, o.thread, o.id, answer)
  return events.length === 1 ? events[0].id as string : undefined
}

// Call only from the authenticated owner answerInput command. Resume is a
// lookup, never consent: retain the exact stored owner answer, or use the
// original direct instruction if it already is a complete scoped directive.
export async function answerPublicIssue(p: Pack, card: string, version: number, input: string, request = fetch, verify = verifyScopedIssue) {
  const initial = origin(p, card, version)
  if (!initial) throw refusal()
  const recovery = input.trim().split(/\s+/)
  const recovering = recovery[0] === resume && recovery.length <= 2
  const recoveryUrl = recovering ? recovery[1] : undefined
  const originalConsent = recovering && initial.state === 'pending'
  const answer = recovering ? (originalConsent ? initial.instruction : cardAnswer(initial)) : input
  if (typeof answer !== 'string' || recovering && !natural.test(answer.trim()) && !recoveryUrl) throw refusal()
  const { o, target } = authorize(p, card, version, answer,recoveryUrl)
  const prior = () => {
    const saved = p.rows('select child,role from public_issue_handoffs where card=? order by role', card)
    if (!saved.length) return undefined
    const current = origin(p, card, version)
    if (!current || cardAnswer(current) !== answer || saved.some(row => !publicIssueHandoffAllowed(p, row.child))) throw refusal()
    return saved.map(({ child, role }) => ({ child, role }))
  }
  const existing = prior()
  if (existing) return existing
  // Do not recover through a generic re-answer or interrupt in-flight work.
  const savedConsent = recovering && !originalConsent ? recordedConsent(p, o, answer) : undefined
  if (o.state !== 'pending' && (!savedConsent || !['queued','waiting_for_input','waiting_for_teammate','completed'].includes(o.taskState) || conversationHasUnconfirmedEffects(p,o.root))) throw refusal()
  const resolve = () => {
    const workers = [{ role: 'engineering', id: recipient(p, target.implementation, o.owner) }]
    if (target.qa) workers.push({ role: 'qa', id: recipient(p, target.qa, o.owner) })
    if (new Set(workers.map(worker => worker.id)).size !== workers.length) throw refusal()
    return workers.map(worker => {
      const access = target.scoped ? scopedIssueAccess(p, o.owner, worker.id) : undefined
      if (target.scoped && !access) throw refusal()
      return { ...worker, access, epochs: access ? JSON.stringify(access) : epochs(p, o.owner, worker.id) }
    })
  }
  const selected = resolve()
  const verified = target.scoped ? verify(p, target, selected[0].access!.homebase) : publicIssue(target, request)
  if (!await verified.catch(() => false)) throw Error('Could not verify an open, accessible GitHub issue. No assignment was sent.')
  return p.tx(() => {
    const replay = prior()
    if (replay) return replay
    const current = authorize(p, card, version, answer,recoveryUrl).o
    if (current.state !== o.state || current.taskState !== o.taskState || current.task !== o.task || current.request !== o.request ||
        current.revision !== o.revision || JSON.stringify(resolve()) !== JSON.stringify(selected)) throw refusal()
    if (savedConsent) {
      if (recordedConsent(p, current, answer) !== savedConsent) throw refusal()
    } else if (originalConsent) {
      if (!p.run("update cards set state='submitted',answer=? where id=? and version=? and state='pending'",
        JSON.stringify({ answer }), card, version).changes) throw refusal()
      p.event(o.thread, o.task, 'system', 'issue_handoff_recovered', { request: o.request, card })
    } else {
      p.answerAssignmentQuestion(current, answer)
    }
    const consent = savedConsent ?? recordedConsent(p, { ...current, answer: JSON.stringify({ answer }) }, answer)
    if (!consent) throw refusal()
    const lead = p.one('select * from tasks where id=?', o.task)
    const result = selected.map(({ role, id, epochs }) => {
      if (p.rows('select 1 from tasks where parent=? and owner=?',o.task,id).length) throw refusal()
      const scope = target.scoped ? 'Use only the issue through the Pack connector and disposable fixtures.'
        : 'Use only public evidence and disposable fixtures.'
      const question = role === 'engineering'
        ? `Continue the engineering work specified by the issue ${target.url}. ${scope} Do not merge or deploy.`
        : `Independently verify the acceptance criteria at ${target.url}. ${scope} Do not merge or deploy.`
      const criteria = role === 'engineering'
        ? 'Return the revision, checks and remaining blockers against the issue acceptance criteria.'
        : 'Return an independent verdict, exact tested revision, receiving evidence and remaining blockers.'
      const shared = p.event(o.thread, o.task, 'system', 'public_issue_handoff', { text: question })
      const child = p.consult(lead, id, shared, question, criteria, undefined, { publicIssueOnly: true })
      p.run('insert into public_issue_handoffs values(?,?,?,?,?,?,?,?,?,?)', child, card, o.request, consent,
        lead.id, id, target.url, role, o.revision, epochs)
      return { child, role }
    })
    p.run("update tasks set state='waiting_for_teammate' where id=? and state in ('queued','waiting_for_input','completed')", lead.id)
    return result
  })
}

export function publicIssueHandoffAllowed(p: Pack, child: string) {
  const h: Row | undefined = p.rows(`select h.*,c.version,c.answer,t.owner,t.parent,t.root from public_issue_handoffs h
    join tasks t on t.id=h.child left join cards c on c.id=h.card where h.child=?`, child)[0]
  if (!h) return true
  if (!h.answer) return false
  let t: ReturnType<typeof parse>, answer: string
  try { answer = JSON.parse(h.answer).answer; t = parse(answer,h.url) } catch { return false }
  const o = origin(p, h.card, h.version)
  return !!(o && o.state === 'submitted' && o.request === h.request && o.task === h.parent && h.lead === o.task &&
    o.revision === h.revision && o.root === h.root && h.owner === h.recipient &&
    t.url === h.url && repoMatches(p, t.repo,t.scoped) && grants(p, o.owner, h.recipient) &&
    h.epochs === (t.scoped ? JSON.stringify(scopedIssueAccess(p, o.owner, h.recipient)) : epochs(p, o.owner, h.recipient)) &&
    p.rows('select 1 from roster_agents where id=?', h.recipient).length &&
    recordedConsent(p, o, answer) === h.consent)
}

export function authenticatedIssueHandoff(p: Pack, child: string): { child: string; url: string; role: 'engineering' | 'qa' } | undefined {
  const h = p.rows(`select h.url,h.role from public_issue_handoffs h where h.child=?
    and case when json_valid(h.epochs) then json_type(h.epochs)='object' else 0 end`, child)[0]
  if (h) return { child, url: h.url, role:h.role }
}
