import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { Pack } from '../runtime/store.ts'
import { pushPayload } from '../server/apns.ts'

test('new owner questions and approvals generate one private push each; history and ineligible requests stay quiet', t => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-attention-'))
  const p = new Pack(dir, uuid(), 'Delivery')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const binding = { provider: 'ollama' as const, model: 'fixture' }
  const chat = p.agent('Dexter', 'Improve the Pack', 'D', binding)
  const agent = p.one('select owner from threads where id=?', chat).owner
  const peerChat = p.agent('Rivet', 'Engineering', 'R', binding)
  const peer = p.one('select owner from threads where id=?', peerChat).owner
  const privateThread = uuid()
  p.run('insert into threads(id,owner,peer) values(?,?,?)', privateThread, agent, peer)
  const task = (thread: string, state: 'waiting_for_input' | 'waiting_for_approval') => {
    const root = uuid()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
    return p.task(root, agent, thread, 'Ask owner', state)
  }
  const question = (thread: string, assignment = false) => {
    const id = task(thread, 'waiting_for_input')
    const card = p.card(p.one('select * from tasks where id=?', id), 'input', {
      question: 'Private decision text', ...(assignment && { assignmentQuestion: true, originThread: chat }),
    })
    return { card, event: p.one("select id from events where task=? and kind='card'", id).id }
  }
  question(chat)
  const feed = desktopMessages()
  feed.watch(p)
  const direct = question(chat)
  const assignment = question(chat, true)
  question(privateThread)
  question(privateThread, true)
  const hidden = question(chat)
  p.run('insert into hidden_messages values(?)', hidden.event)
  const resolved = question(chat)
  p.run("update cards set state='submitted' where id=?", resolved.card)
  const approval = uuid()
  const approvalTask = task(chat, 'waiting_for_approval')
  p.run("insert into operations values(?,?,'team.assignment',?,'pending')", approval, approvalTask,
    JSON.stringify({ question: 'Private approval text' }))
  const approvalEvent = p.event(chat, approvalTask, agent, 'approval', { id: approval })
  const notices = feed.collect(p)
  assert.equal(notices.length, 3)
  for (const event of [direct.event, approvalEvent]) {
    const notice = notices.find(n => n.event === event)
    assert.ok(notice)
    const { sender, ...decisionNotice } = notice
    const {iosPushContext: _, ...desktop} = decisionNotice
    assert.deepEqual(desktop, {
      pack: p.id, thread: chat, event, attention: true, pushOnly: true,
      title: 'Wolfpack', body: 'A decision needs your attention.',
    })
    assert.ok(sender && typeof sender === 'object')
    assert.deepEqual({ ...sender }, {
      member: agent, portrait_index: 0, color: null, pattern: 'solid', glasses: 'none',
    })
    const payload = JSON.parse(pushPayload({ pack: p.id, thread: chat, event, attention: true, sender }, true).body)
    assert.deepEqual(payload.wolfpack, { pack: p.id, thread: chat, event })
    assert.deepEqual(payload.aps.alert, { title: 'Wolfpack', body: 'A decision needs your attention.' })
    assert.equal(payload.aps['mutable-content'], 1)
    const { id, ...traits } = payload.wolfpackSender
    assert.match(id, /^[a-f0-9]{64}$/)
    assert.deepEqual(traits, { portrait: 0, color: 'coral', pattern: 'solid', glasses: 'none' })
  }
  assert.equal(notices.find(n => n.event === assignment.event)?.attention, true)
  assert.equal(notices.find(n => n.event === assignment.event)?.pushOnly, undefined)

  const decision = pushPayload({ pack: p.id, thread: chat, event: approvalEvent, attention: true })
  const reply = pushPayload({ pack: p.id, thread: chat, event: uuid() })
  const otherDecision = pushPayload({ pack: p.id, thread: chat, event: direct.event, attention: true })
  assert.equal(decision.group, reply.group)
  assert.notEqual(decision.collapse, reply.collapse)
  assert.notEqual(decision.collapse, otherDecision.collapse)
  assert.equal(decision.collapse.length, 64)
  assert.deepEqual(JSON.parse(decision.body), {
    aps: { alert: { title: 'Wolfpack', body: 'A decision needs your attention.' }, sound: 'default', 'thread-id': decision.group },
    wolfpack: { pack: p.id, thread: chat, event: approvalEvent },
  })
  assert.deepEqual(feed.collect(p), [])
  const restarted = desktopMessages()
  restarted.watch(p)
  assert.deepEqual(restarted.collect(p), [])
})
