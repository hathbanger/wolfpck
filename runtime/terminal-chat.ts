import { answerable } from './answerable.ts'
import {conversationTasks} from './conversation-work.ts'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { defaultOperatorLabel, operatorLabel } from './operator-lane.ts'

const scope = z.object({ pack: z.uuid(), thread: z.uuid() })
const operation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read'), after: z.number().int().nonnegative().optional() }).strict(),
  z.object({ action: z.literal('send'), text: z.string().trim().min(1).max(16000), key: z.uuid(), as: operatorLabel.optional() }).strict(),
  z.object({ action: z.literal('steer'), id: z.uuid(), text:z.string().trim().min(1).max(16000) }).strict(),
  z.object({ action: z.literal('cancel'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('answer'), id: z.uuid(), version: z.number().int().positive(), text: z.string().trim().min(1).max(2000) }).strict(),
])

function ticketPath(dir: string, token: string) {
  return join(dir, 'terminal-' + createHash('sha256').update(token).digest('hex'))
}

// The owner starts the terminal client locally. Only its in-memory token can
// use this ticket, and only for the personal conversation selected at launch.
export function openTerminalChat(dir: string, pack: string, thread: string) {
  const token = randomBytes(32).toString('hex')
  const path = ticketPath(dir, token)
  writeFileSync(path, JSON.stringify(scope.parse({ pack, thread })), { flag: 'wx', mode: 0o600 })
  return { token, close: () => rmSync(path, { force: true }) }
}

export function terminalScope(dir: string, token?: string) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return
  try { return scope.parse(JSON.parse(readFileSync(ticketPath(dir, token), 'utf8'))) } catch { return }
}

const questions = `select c.id,c.version,json_extract(c.scope,'$.question') question,
  coalesce(json_extract(c.scope,'$.askedBy'),a.name) agent from cards c join tasks t on t.id=c.task
  join roots r on r.id=t.root join active_threads h on h.id=t.thread left join agents a on a.id=t.owner
  where c.kind='input' and c.state='pending' and ${answerable} and r.cancelled=0
  and case when json_extract(c.scope,'$.assignmentQuestion')=1
    then json_extract(c.scope,'$.originThread') else t.thread end=?1`

export async function terminalChat(p: Pack, thread: string, raw: unknown, command: (name: string, args: Row) => Promise<any>, sender: 'owner' | 'operator' = 'owner', here = false) {
  const { agent } = p.one(`select a.name agent from active_threads h join active_agents a on a.id=h.owner
    where h.id=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id)`, thread)
  const input = operation.parse(raw)
  if (input.action === 'send') {
    if (input.as !== undefined && sender !== 'operator') throw Error('Only an operator send can carry a label.')
    const accepted = await command('message', { pack: p.id, thread, key: input.key, text: input.text, connectedOwner: /^\s*\/goal\s+swarm\b/i.test(input.text),
      ...(sender === 'operator' && { operator: input.as ?? defaultOperatorLabel, ...(here && { operatorHere: true }) }) })
    // A teammate handoff is accepted as the teammate's task; this chat tracks the lead task in the same root.
    const lead = typeof accepted === 'string' && p.rows(`select w.task from conversation_work w join tasks t on t.id=w.task
      where w.thread=? and t.root=(select root from tasks where id=?) and t.parent is null order by w.rowid limit 1`, thread, accepted)[0]?.task
    return lead && lead !== accepted ? { accepted, task: lead } : accepted
  }
  if (input.action === 'steer' || input.action === 'cancel')
    return command(input.action==='steer' ? 'conversationSteer' : 'conversationCancel',{pack:p.id,thread,id:input.id,...(input.action==='steer' && {text:input.text})})
  if (input.action === 'answer') {
    if (!p.rows(questions + ' and c.id=? and c.version=?', thread, input.id, input.version).length)
      throw Error('This question is no longer pending in this chat.')
    return command('answerInput', { pack: p.id, id: input.id, version: input.version, answer: input.text, typed: true })
  }
  const initial = input.after === undefined
  const messages = p.rows(`select e.rowid seq, e.id, case when e.author='owner' and json_extract(e.body,'$.lane')='operator' then 'operator'
    else coalesce(a.name, e.author) end author, json_extract(e.body,'$.text') text,
    json_extract(e.body,'$.conversationTurn') turn, json_extract(e.body,'$.lane') lane, json_extract(e.body,'$.operator') operator,
    json_extract(e.body,'$.ownerPage') ownerPage
    from events e left join agents a on a.id=e.author
    where e.thread=? and e.rowid>? and e.kind in ('text','outcome','error') and json_type(e.body,'$.text')='text'
      and not exists(select 1 from hidden_messages m where m.event=e.id)
    order by e.rowid ` + (initial ? 'desc limit 3' : 'asc limit 50'), thread, input.after ?? 0)
  if (initial) messages.reverse()
  for (const message of messages) if (message.ownerPage === null) delete message.ownerPage
  return { agent, pack: p.one('select name from pack').name, messages, questions: p.rows(questions + ' order by c.rowid', thread), tasks:conversationTasks(p,thread).slice(0,20).map(task => ({ ...task,
      resultText: task.result ? p.rows("select json_extract(body,'$.text') text from events where id=?", task.result)[0]?.text : undefined,
      ...rootProgress(p, thread, task) })),
    turns: p.rows('select id,state from conversation_turns where thread=? order by queued desc limit 20', thread) }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const personalThreads = `select h.id, a.name agent, (select max(e.at) from events e where e.thread=h.id) last
  from app_threads h join active_agents a on a.id=h.owner
  where h.peer is null and not exists(select 1 from groups g where g.id=h.id) and (h.id=?1 or lower(a.name)=lower(?1))
  order by last desc`

function readPack<T>(dir: string, read: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(join(dir, 'state.sqlite'), { readOnly: true })
  try { return read(db) } finally { db.close() }
}

// Resolves the names an owner types to the IDs a terminal ticket is scoped to.
// It only reads the owner's local profile and grants nothing by itself.
export function resolveTerminalTarget(profile: string, pack: string, agent: string, latest = false) {
  const base = join(profile, 'packs')
  const packs = (existsSync(base) ? readdirSync(base) : [])
    .filter(id => uuid.test(id) && existsSync(join(base, id, 'state.sqlite')))
    .map(id => ({ id, name: readPack(join(base, id), db => (db.prepare('select name from pack').get() as { name: string }).name) }))
  const packMatches = packs.filter(p => p.id === pack.toLowerCase() || p.name.toLowerCase() === pack.toLowerCase())
  if (!packMatches.length)
    throw Error(`No Pack named "${pack}". Packs: ${packs.map(p => p.name + ' (' + p.id + ')').join(', ') || 'none'}.`)
  if (packMatches.length > 1)
    throw Error(`"${pack}" matches ${packMatches.length} Packs. Pass one ID: ${packMatches.map(p => p.id).join(', ')}.`)
  const [target] = packMatches
  const threads = readPack(join(base, target.id), db => db.prepare(personalThreads).all(agent) as { id: string, agent: string, last: number | null }[])
  if (!threads.length) throw Error(`No personal chat with "${agent}" in ${target.name}.`)
  if (threads.length > 1 && (!latest || threads[0].last === threads[1].last))
    throw Error(`${threads[0].agent} has ${threads.length} personal chats in ${target.name}. Pass a thread ID${latest ? ' (the newest two are tied)' : ' or --latest'}:\n` +
      threads.map(t => '  ' + t.id + '  last message ' + (t.last ? new Date(t.last).toISOString() : 'never')).join('\n'))
  return { pack: target.id, thread: threads[0].id, packName: target.name, agent: threads[0].agent }
}

// A lead can complete when it hands work to a teammate; the root is still open until that work settles,
// and the newest reply in this chat from that root is the request's result.
function rootProgress(p: Pack, thread: string, task: Row) {
  const openWork = p.one(`select count(*) n from tasks where root=? and id!=?
    and state not in ('completed','failed','cancelled','interrupted','blocked')`, task.root, task.id).n
  const latest = p.rows(`select e.id, json_extract(e.body,'$.text') text from events e join tasks t on t.id=e.task
    where e.thread=? and t.root=? and e.kind='text' and e.author not in ('owner','system')
      and json_extract(e.body,'$.conversationTurn') is null and json_type(e.body,'$.text')='text'
      and not exists(select 1 from hidden_messages h where h.event=e.id)
    order by e.rowid desc limit 1`, thread, task.root)[0]
  return { openWork, rootResult: latest?.id, rootResultText: latest?.text }
}
