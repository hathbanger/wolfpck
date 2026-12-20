import { createHash } from 'node:crypto'
import { recordOwnerHandoff } from '../agent-therapy.ts'
import { trackConversationWork } from '../conversation-work.ts'
import { scrub } from '../credential-redaction.ts'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { workshopIdentity, workshopPack } from './workspace.ts'

const stableId = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const handable = new Set(['waiting_for_input', 'failed', 'blocked', 'interrupted'])
const finished = new Set(['completed', 'failed', 'blocked', 'interrupted', 'cancelled'])

export function installOwnerHandoffs(w: Pack) {
  w.run(`create table if not exists workshop_owner_handoffs(id text primary key, source_pack text not null, source_task text not null,
    source_thread text not null, source_member text not null, card text, card_version integer, task text not null,
    returned integer, created integer not null)`)
  if (!w.rows("select 1 from pragma_table_info('workshop_owner_handoffs') where name='resumed'").length)
    w.run('alter table workshop_owner_handoffs add column resumed integer')
}

function assignmentTitle(task: Row) {
  const input = String(task.input ?? '').replace(/^\/goal\s+/i, '').replace(/\s+/g, ' ').trim()
  const display = String(task.display_title ?? '').replace(/\s+/g, ' ').trim()
  return (display.length >= 40 || !input ? display : input).slice(0, 240)
}

function pendingQuestion(p: Pack, task: string) {
  const card = p.rows(`select id, version, scope from cards where task=? and kind='input' and state='pending' order by rowid desc limit 1`, task)[0]
  if (!card) return
  const scope = JSON.parse(String(card.scope)) as { question?: string; text?: string }
  return { id: String(card.id), version: Number(card.version), text: String(scope.question ?? scope.text ?? '') }
}

export function ownerHandoff(w: Pack, packs: Iterable<Pack>, input: { pack: string; task: string; note?: string }, now = Date.now()) {
  installOwnerHandoffs(w)
  const identity = workshopIdentity(w)
  if (!identity) throw Error('Workshop is unavailable.')
  const p = [...packs].find(pack => pack.id === input.pack)
  if (!p || p === w) throw Error('Choose an assignment from one of your Packs.')
  const source = p.rows(`select t.*, a.name member_name from tasks t join roots r on r.id=t.root join active_agents a on a.id=t.owner
    where t.id=? and r.cancelled=0 and t.parent is null`, input.task)[0] as Row | undefined
  if (!source) throw Error('That assignment is no longer active.')
  if (!handable.has(String(source.state))) throw Error(source.state === 'completed' || source.state === 'cancelled' ? 'That assignment already finished.' : 'That assignment is still moving. Hand off work that’s waiting on you or stuck.')
  const id = stableId(['owner-handoff', p.id, source.id])
  const existing = w.rows('select * from workshop_owner_handoffs where id=?', id)[0]
  if (existing && existing.returned == null) return receipt(w, existing)
  const question = pendingQuestion(p, String(source.id))
  const failure = p.rows(`select json_extract(body,'$.text') text from events where task=? and kind='text' and author=?
    order by rowid desc limit 1`, source.id, source.owner)[0]?.text as string | undefined
  const note = input.note ? scrub(input.note).slice(0, 1200) : undefined
  const packName = String(p.one('select name from pack').name)
  const title = assignmentTitle(source)
  const brief = [
    `Owner hand-off ${id.slice(0, 8)}: The owner handed you a stuck assignment from ${source.member_name} in ${packName}. Take it over and resolve it.`,
    `Assignment: ${scrub(title)}`,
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
    if (raced) return raced
    const root = stableId([id, now])
    w.run('insert into roots(id,objective,request_limit) values(?,?,null)', root, brief)
    const task = w.task(root, identity.dexter, identity.thread, brief)
    const origin = w.event(identity.thread, task, 'owner', 'text', { text: brief, ownerHandoff: id })
    trackConversationWork(w, identity.thread, task, brief, origin)
    w.run(`insert or replace into workshop_owner_handoffs(id,source_pack,source_task,source_thread,source_member,card,card_version,task,returned,created)
      values(?,?,?,?,?,?,?,?,null,?)`, id, p.id, source.id, source.thread, source.owner, question?.id ?? null, question?.version ?? null, task, now)
    return w.one('select * from workshop_owner_handoffs where id=?', id)
  })
  p.tx(() => {
    const event = stableId(['owner-handoff-sent', id, record.task])
    if (!p.rows('select 1 from events where id=?', event).length)
      p.event(String(source.thread), String(source.id), 'system', 'text', { text: 'Handed to Workshop. Dexter is taking this over and will report back here.', ownerHandoff: id }, event)
    recordOwnerHandoff(p, String(source.owner), String(source.id), { question: question?.text ?? failure ?? title, note }, now)
  })
  return receipt(w, record)
}

function receipt(w: Pack, row: Row) {
  const identity = workshopIdentity(w)
  return { handoff: String(row.id), pack: w.id, thread: identity?.thread ?? null, task: String(row.task) }
}

export function syncOwnerHandoffs(w: Pack, now = Date.now()) {
  if (!w.rows("select 1 from sqlite_master where type='table' and name='workshop_owner_handoffs'").length) return
  const identity = workshopIdentity(w)
  if (!identity) return
  for (const row of w.rows(`select h.*, t.state from workshop_owner_handoffs h join tasks t on t.id=h.task where h.returned is null`)) {
    if (!finished.has(String(row.state))) continue
    const p = workshopPack(w, String(row.source_pack))
    if (!p) continue
    const reply = w.rows(`select json_extract(body,'$.text') text from events where task=? and author=? and kind='text'
      order by rowid desc limit 1`, row.task, identity.dexter)[0]?.text as string | undefined
    const result = row.state === 'completed' && reply ? scrub(reply).slice(0, 2400)
      : `Workshop couldn't finish this (${row.state}). It's back with you.`
    p.tx(() => {
      let resumed = false
      if (row.state === 'completed' && row.card) {
        const card = p.rows(`select c.id from cards c join tasks t on t.id=c.task join roots r on r.id=t.root
          where c.id=? and c.version=? and c.state='pending' and t.state='waiting_for_input' and r.cancelled=0`, row.card, row.card_version)[0]
        if (card) {
          p.run("update cards set state='submitted', answer=? where id=?", JSON.stringify({ answer: result, ownerHandoff: row.id }), row.card)
          resumed = !!p.run("update tasks set state='queued', input=? where id=? and state='waiting_for_input'",
            'Workshop handled your question for the owner. Continue with this: ' + result, row.source_task).changes
        }
      } else if (row.state === 'completed') {
        try {
          p.retry(String(row.source_task))
          resumed = ['queued', 'waiting_for_teammate'].includes(String(p.one('select state from tasks where id=?', row.source_task).state))
        } catch { resumed = false }
      }
      const event = stableId(['owner-handoff-result', row.id, row.task])
      if (!p.rows('select 1 from events where id=?', event).length)
        p.event(String(row.source_thread), String(row.source_task), 'system', 'text',
          { text: 'Workshop · ' + result + (row.state === 'completed' && !resumed ? ' It’s back with you.' : ''), ownerHandoff: row.id, resumed }, event)
      w.run('update workshop_owner_handoffs set returned=?, resumed=? where id=?', now, resumed ? 1 : 0, row.id)
    })
  }
}
