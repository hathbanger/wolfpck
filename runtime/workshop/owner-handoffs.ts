import { createHash } from 'node:crypto'
import { recordOwnerHandoff } from '../agent-therapy.ts'
import { trackConversationWork } from '../conversation-work.ts'
import { scrub } from '../credential-redaction.ts'
import { signalOwnerGoal } from '../durable-goals.ts'
import { readOwnerReportPage } from '../owner-report-page.ts'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { workshopIdentity, workshopPack } from './workspace.ts'

const stableId = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const handable = new Set(['waiting_for_input', 'failed', 'blocked', 'interrupted'])
const finished = new Set(['completed', 'failed', 'blocked', 'interrupted', 'cancelled'])

/** A hand-off result can link a Page that stays in Workshop. Open it only through that exact posted result. */
export function readHandoffOwnerPage(p: Pack, w: Pack, id: string) {
  const page = readOwnerReportPage(w, id)
  if (!page) return
  const posted = p.rows(`select e.task,json_extract(e.body,'$.ownerHandoff') handoff from events e
    join active_threads h on h.id=e.thread and h.peer is null
    where e.author='system' and e.kind='text' and instr(json_extract(e.body,'$.text'),?)
      and not exists(select 1 from groups where id=h.id)
      and not exists(select 1 from hidden_messages where event=e.id)`, '](#owner-page/' + id + ')')
  // The hand-off ID binds the source Pack and assignment; Workshop's brief binds it to the Page's task.
  if (posted.some(row => row.handoff === stableId(['owner-handoff', p.id, row.task]) && w.rows(
    "select 1 from events where task=? and author='owner' and json_extract(body,'$.ownerHandoff')=?", page.task, row.handoff).length))
    return page
}

export function installOwnerHandoffs(w: Pack) {
  w.run(`create table if not exists workshop_owner_handoffs(id text primary key, source_pack text not null, source_task text not null,
    source_thread text not null, source_member text not null, card text, card_version integer, task text not null,
    returned integer, created integer not null)`)
  if (!w.rows("select 1 from pragma_table_info('workshop_owner_handoffs') where name='resumed'").length)
    w.run('alter table workshop_owner_handoffs add column resumed integer')
  if (!w.rows("select 1 from pragma_table_info('workshop_owner_handoffs') where name='source_epoch'").length)
    w.run('alter table workshop_owner_handoffs add column source_epoch integer')
  if (!w.rows("select 1 from pragma_table_info('workshop_owner_handoffs') where name='source_state'").length)
    w.run('alter table workshop_owner_handoffs add column source_state text')
  if (!w.rows("select 1 from pragma_table_info('workshop_owner_handoffs') where name='source_note'").length)
    w.run('alter table workshop_owner_handoffs add column source_note text')
  // The current handoff row is replaced on a later intentional handoff.
  // Keep the original receipt independent of that mutable slot.
  w.run('create table if not exists workshop_handoff_receipts(source_pack text, request text, fingerprint text not null, id text not null, task text not null, primary key(source_pack,request))')
}

function assignmentTitle(task: Row) {
  const input = String(task.input ?? '').replace(/^\/goal\s+/i, '').replace(/\s+/g, ' ').trim()
  const display = String(task.display_title ?? '').replace(/\s+/g, ' ').trim()
  return (display.length >= 40 || !input ? display : input).slice(0, 240)
}

// The short title can drop the pull request or issue the work is about.
function assignmentLink(task: Row, title: string) {
  const url = String(task.input ?? '').match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+\b/i)?.[0]
  return url && !title.includes(url) ? url : undefined
}

function pendingQuestion(p: Pack, task: string) {
  const card = p.rows(`select id, version, scope from cards where task=? and kind='input' and state='pending' order by rowid desc limit 1`, task)[0]
  if (!card) return
  const scope = JSON.parse(String(card.scope)) as { question?: string; text?: string }
  return { id: String(card.id), version: Number(card.version), text: String(scope.question ?? scope.text ?? '') }
}

type HandoffAttempt = { request: string; epoch: number; state: string; question: { id: string; version: number } | null }

function currentSource(p: Pack, row: Row) {
  const source = p.rows(`select t.* from tasks t join roots r on r.id=t.root
    where t.id=? and t.parent is null and r.cancelled=0`, row.source_task)[0]
  if (!source || (row.source_epoch != null && source.epoch !== row.source_epoch) ||
      (row.source_state != null && source.state !== row.source_state)) return
  const question = pendingQuestion(p, String(row.source_task))
  if (row.card !== (question?.id ?? null) || row.card_version !== (question?.version ?? null)) return
  return { source, question }
}

function latestText(p: Pack, source: Row) {
  return p.rows(`select json_extract(body,'$.text') text from events where task=? and kind='text' and author=?
    order by rowid desc limit 1`, source.id, source.owner)[0]?.text as string | undefined
}

// Chat keeps one live status line per assignment. Workshop's own answers stay.
function foldEarlierStatus(p: Pack, handoff: string, latest: string) {
  p.run(`insert or ignore into hidden_messages select id from events where id<>? and author='system' and kind='text'
    and json_extract(body,'$.ownerHandoff')=? and (json_extract(body,'$.text') like 'Handed to Workshop.%'
      or json_extract(body,'$.text') like 'Workshop · Workshop couldn''t finish this (%')`, latest, handoff)
}

// The Workshop task and its source confirmation live in separate databases.
// A replay can finish the second write even after a process restart.
function confirmSource(p: Pack, row: Row) {
  p.tx(() => {
    const event = stableId(['owner-handoff-sent', row.id, row.task])
    if (p.rows('select 1 from events where id=?', event).length) return
    const current = currentSource(p, row)
    if (!current) return
    const { source, question } = current
    const note = row.source_note == null ? undefined : String(row.source_note)
    const quote = question?.text ?? latestText(p, source) ?? assignmentTitle(source)
    p.event(String(source.thread), String(source.id), 'system', 'text',
      { text: 'Handed to Workshop. Dexter is taking this over and will report back here.', ownerHandoff: row.id }, event)
    foldEarlierStatus(p, String(row.id), event)
    recordOwnerHandoff(p, String(source.owner), String(source.id), { question: quote, note }, Number(row.created))
  })
}

export function ownerHandoff(w: Pack, packs: Iterable<Pack>, input: {
  pack: string; task: string; note?: string; attempt?: HandoffAttempt
}, now = Date.now()) {
  installOwnerHandoffs(w)
  const identity = workshopIdentity(w)
  if (!identity) throw Error('Workshop is unavailable.')
  const p = [...packs].find(pack => pack.id === input.pack)
  if (!p || p === w) throw Error('Choose an assignment from one of your Packs.')
  const attempt = input.attempt
  const fingerprint = attempt && stableId([input.task, attempt.epoch, attempt.state,
    attempt.question?.id, attempt.question?.version, input.note ?? ''])
  if (attempt) {
    const prior = w.rows('select * from workshop_handoff_receipts where source_pack=? and request=?', p.id, attempt.request)[0]
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw Error('This handoff was already received with different details.')
      const active = w.rows('select * from workshop_owner_handoffs where id=? and task=? and returned is null', prior.id, prior.task)[0]
      if (active) confirmSource(p, active)
      return receipt(w, prior)
    }
  }
  const source = p.rows(`select t.*, a.name member_name from tasks t join roots r on r.id=t.root join active_agents a on a.id=t.owner
    where t.id=? and r.cancelled=0 and t.parent is null`, input.task)[0] as Row | undefined
  if (!source) throw Error('That assignment is no longer active.')
  if (!handable.has(String(source.state))) throw Error(source.state === 'completed' || source.state === 'cancelled' ? 'That assignment already finished.' : 'That assignment is still moving. Hand off work that’s waiting on you or stuck.')
  const id = stableId(['owner-handoff', p.id, source.id])
  const question = pendingQuestion(p, String(source.id))
  if (attempt && (source.epoch !== attempt.epoch || source.state !== attempt.state ||
    question?.id !== attempt.question?.id || question?.version !== attempt.question?.version))
    throw Error('This assignment changed. Open the latest card before handing it off.')
  function remember(row: Row) {
    if (attempt && fingerprint) w.run('insert into workshop_handoff_receipts(source_pack,request,fingerprint,id,task) values(?,?,?,?,?)',
      input.pack, attempt.request, fingerprint, row.id, row.task)
    return row
  }
  const failure = latestText(p, source)
  const note = input.note ? scrub(input.note).slice(0, 1200) : undefined
  const packName = String(p.one('select name from pack').name)
  const title = assignmentTitle(source)
  const link = assignmentLink(source, title)
  const brief = [
    `Owner hand-off ${id.slice(0, 8)}: The owner handed you a stuck assignment from ${source.member_name} in ${packName}. Take it over and resolve it.`,
    `Assignment: ${scrub(title)}`,
    link ? `First GitHub link in the assignment: ${link}` : undefined,
    `State: ${source.state}`,
    question ? `${source.member_name} asked the owner: ${scrub(question.text)}` : undefined,
    !question && failure ? `Latest from ${source.member_name}: ${scrub(failure).slice(0, 1500)}` : undefined,
    note ? `Owner's note: ${note}` : undefined,
    question
      ? 'Answer the question yourself from the context you can read. Only leave it to the owner if the decision is genuinely theirs. Your final reply goes to the agent as the answer.'
      : `Do the work that unblocks it: read the source, fix or verify what is missing, and supply the evidence ${source.member_name} needs. A plan or status summary does not count. When you finish, ${source.member_name} resumes with your final reply, so end with what you changed or verified and what is left for ${source.member_name}.`,
  ].filter(Boolean).join('\n\n')
  const record = w.tx(() => {
    const raced = w.rows('select * from workshop_owner_handoffs where id=? and returned is null', id)[0]
    if (raced) {
      if (attempt && (raced.source_epoch == null || !currentSource(p, raced)))
        throw Error('Workshop is still handling an earlier attempt.')
      return remember(raced)
    }
    const root = stableId(attempt ? [id, now, attempt.request] : [id, now])
    w.run('insert into roots(id,objective,request_limit) values(?,?,null)', root, brief)
    const task = w.task(root, identity.dexter, identity.thread, brief)
    const origin = w.event(identity.thread, task, 'owner', 'text', { text: brief, ownerHandoff: id })
    trackConversationWork(w, identity.thread, task, brief, origin)
    w.run(`insert or replace into workshop_owner_handoffs(id,source_pack,source_task,source_thread,source_member,card,card_version,task,returned,created,source_epoch,source_state,source_note)
      values(?,?,?,?,?,?,?,?,null,?,?,?,?)`, id, p.id, source.id, source.thread, source.owner, question?.id ?? null, question?.version ?? null, task, now, source.epoch, source.state, note ?? null)
    return remember(w.one('select * from workshop_owner_handoffs where id=?', id))
  })
  confirmSource(p, record)
  return receipt(w, record)
}

const agentResultLimit = 24_000

// A long reply is posted as a link to its Page, which the source agent cannot open. Give the agent the whole text.
function fullResult(w: Pack, task: string, reply: string) {
  const pages = [...reply.matchAll(/#owner-page\/([\da-f]{48})\b/gu)]
    .map(match => readOwnerReportPage(w, match[1]))
    .filter(page => page?.task === task)
  const text = scrub([reply, ...pages.map(page => String(page!.result))].join('\n\n'))
  return text.length <= agentResultLimit ? text : text.slice(0, agentResultLimit) + '\n\n[The rest of this reply was too long to include.]'
}

function receipt(w: Pack, row: Row) {
  const identity = workshopIdentity(w)
  return { handoff: String(row.id), pack: w.id, thread: identity?.thread ?? null, task: String(row.task) }
}

export function syncOwnerHandoffs(w: Pack, now = Date.now()) {
  if (!w.rows("select 1 from sqlite_master where type='table' and name='workshop_owner_handoffs'").length) return
  const identity = workshopIdentity(w)
  if (!identity) return
  // A failed run is returned at once. If its retry then succeeds, the newer reply still has to reach the source.
  for (const row of w.rows(`select h.*, t.state from workshop_owner_handoffs h join tasks t on t.id=h.task where h.returned is null
    or (h.resumed=0 and h.source_epoch is not null and t.state='completed' and exists(
      select 1 from events e where e.task=h.task and e.author=? and e.kind='text' and e.at>h.returned))`, identity.dexter)) {
    if (!finished.has(String(row.state))) continue
    const p = workshopPack(w, String(row.source_pack))
    if (!p) continue
    const reply = w.rows(`select json_extract(body,'$.text') text from events where task=? and author=? and kind='text'
      order by rowid desc limit 1`, row.task, identity.dexter)[0]?.text as string | undefined
    const result = row.state === 'completed' && reply ? scrub(reply).slice(0, 2400)
      : `Workshop couldn't finish this (${row.state}). It's back with you.`
    const full = row.state === 'completed' && reply ? fullResult(w, String(row.task), reply) : result
    // A restart can leave the task runnable before chat has seen the handoff.
    // Confirm before answering the question or advancing the source epoch.
    confirmSource(p, row)
    const delivered = p.tx(() => {
      const event = stableId([row.returned == null ? 'owner-handoff-result' : 'owner-handoff-late-result', row.id, row.task])
      const prior = p.rows("select json_extract(body,'$.resumed') resumed from events where id=?", event)[0]
      if (prior) return Boolean(prior.resumed)
      let resumed = false
      const current = currentSource(p, row)
      if (current && row.state === 'completed' && row.card) {
        if (current.source.state === 'waiting_for_input') {
          p.run("update cards set state='submitted', answer=? where id=?", JSON.stringify({ answer: result, ownerHandoff: row.id }), row.card)
          // The assignment's input stays the owner's own words: merge approvals and teammate hand-offs are checked against it.
          resumed = !!p.run("update tasks set state='queued' where id=? and state='waiting_for_input'", row.source_task).changes
          if (resumed) {
            const text = 'Workshop handled your question for the owner. Continue with this: ' + full, receipt = 'workshop:' + row.id
            // A goal reads only the updates queued for it. Other work reads every continuation.
            if (!signalOwnerGoal(p, String(row.source_task), receipt, text))
              p.event(String(row.source_thread), String(row.source_task), 'system', 'task_continuation', { text, receipt })
          }
        }
      } else if (current && row.state === 'completed') {
        try {
          p.retry(String(row.source_task))
          resumed = ['queued', 'waiting_for_teammate'].includes(String(p.one('select state from tasks where id=?', row.source_task).state))
          const text = 'Workshop looked into what stopped this. Continue with this: ' + full, receipt = 'workshop:' + row.id
          if (resumed && !signalOwnerGoal(p, String(row.source_task), receipt, text))
            p.event(String(row.source_thread), String(row.source_task), 'system', 'task_continuation', { text, receipt })
        } catch { resumed = false }
      }
      p.event(String(row.source_thread), String(row.source_task), 'system', 'text',
        { text: 'Workshop · ' + result + (row.state === 'completed' && !resumed ? ' It’s back with you.' : ''), ownerHandoff: row.id, resumed }, event)
      foldEarlierStatus(p, String(row.id), event)
      return resumed
    })
    w.run('update workshop_owner_handoffs set returned=?, resumed=? where id=? and task=?',
      now, delivered ? 1 : 0, row.id, row.task)
  }
}
