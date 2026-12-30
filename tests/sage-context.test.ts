import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acceptConversationMessage, FastConversation, setConversationModel } from '../runtime/fast-conversation.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { dispatchMemoryReviews, finishMemoryReview, guidanceContext, learnedGuidance, memoryReviewForTask, undoMemoryReview } from '../runtime/workshop/memory-reviews.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sage-context-'))
  const p = new Pack(dir, randomUUID(), 'Product')
  const packs = new Set([p])
  t.after(() => { for (const pack of packs) pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const binding = { provider: 'ollama' as const, model: 'fixture' }
  const thread = p.agent('First', 'test', 'F', binding)
  const member = p.one('select owner from threads where id=?', thread).owner
  const w = createWorkshop(dir, packs, developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  setAutonomy(w, p, true)
  let now = Date.now() + 360_000
  function review(topic: string, text: string, guidance: string) {
    p.message(thread, text)
    const task = p.claim()!
    const source = p.one("select id from events where task=? and author='owner'", task.id).id
    p.event(thread, task.id, member, 'text', { text: 'Noted.' })
    p.finish(task, 'completed')
    dispatchMemoryReviews(w, packs, now += 60_000)
    const run = w.claim()!
    finishMemoryReview(w, run, memoryReviewForTask(w, run.id)!, JSON.stringify([{ source, quote: text, topic, guidance }]))
    return { source, task: run.id }
  }
  return { p, w, thread, member, review }
}

test('seven matched owner intents receive their one relevant topic; unrelated chat receives none', t => {
  const { p, w, member, review } = fixture(t)
  const topics = ['invoicing', 'traffic', 'deployments', 'handoffs', 'accessibility', 'calendars', 'budgets']
  for (const topic of topics) review(topic, `For future ${topic} requests, include a date.`, `Include a date for ${topic}.`)
  const received = topics.map(topic => learnedGuidance(p, member, `Check ${topic}.`).map(v => v.topic))
  assert.deepEqual(received, topics.map(topic => [topic]))
  assert.deepEqual(learnedGuidance(p, member, 'What is the weather?'), [])
  setAutonomy(w, p, false)
  assert.deepEqual(learnedGuidance(p, member, 'Check traffic.'), [])
})

test('one-off cannot replace a durable correction; undo restores its predecessor, hidden evidence stays hidden', t => {
  const { p, w, member, review } = fixture(t)
  const first = review('invoices', 'For future invoices, use euros.', 'Price invoices in euros.')
  const correction = review('invoices', 'Correction: for future invoices use francs.', 'Price invoices in francs.')
  review('invoices', 'For this invoice only, use yen.', 'Price invoices in yen.')
  const selected = () => learnedGuidance(p, member, 'Prepare invoices.').map(v => v.guidance)
  assert.deepEqual(selected(), ['Price invoices in francs.'])
  const receipt = w.one('select event from workshop_memory_news where task=?', correction.task)
  assert.equal(undoMemoryReview(w, receipt.event), true)
  assert.deepEqual(selected(), ['Price invoices in euros.'])
  p.run('insert into hidden_messages(event) values(?)', first.source)
  assert.deepEqual(selected(), [])
})

test('a hidden correction retires its own replies without hiding new replies on other topics', t => {
  const { p, member, review } = fixture(t)
  review('invoices', 'For future invoices use francs.', 'Price invoices in francs.')
  review('traffic', 'For future traffic reports include a date.', 'Include a date in traffic reports.')
  const correction = review('invoices', 'For future invoices use euros.', 'Price invoices in euros.')
  const before = guidanceContext(p, member)
  assert.ok(before.learnedVersion)
  p.run('insert into hidden_messages(event) values(?)', correction.source)
  const after = guidanceContext(p, member)
  assert.deepEqual(after.learned.map(value => value.topic), ['traffic'])
  assert.ok(after.learnedVersion)
  assert.ok(after.readableVersions.includes(after.learnedVersion))
  assert.ok(!after.readableVersions.includes(before.learnedVersion))
  review('travel', 'For future travel plans include stops.', 'List stops in travel plans.')
  const later = guidanceContext(p, member)
  assert.ok(later.readableVersions.includes(after.learnedVersion))
  assert.ok(!later.readableVersions.includes(before.learnedVersion))
})

test('seven direct requests persist grounded replies with a fixed preference-reading provider', async t => {
  const { p, thread, member, review } = fixture(t)
  const topics = ['invoicing', 'traffic', 'deployments', 'handoffs', 'accessibility', 'calendars', 'budgets']
  const expected = topics.map((topic, i) => `For ${topic}, choose format ${i + 1}.`)
  topics.forEach((topic, i) => review(topic, `For future ${topic} requests, choose format ${i + 1}.`, expected[i]))
  setConversationModel(p, member, 'fixture')
  const chat = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker') }, () => {}, async (_p, _turn, _binding, _system, payload) => {
    const request = JSON.parse(payload)
    const preference = request.learnedOwnerPreferences.find((v: {topic:string}) => request.request.includes(v.topic))
    return { text: JSON.stringify({ action: 'reply', text: preference?.guidance ?? 'Which format should I use?' }) }
  })
  const answers: string[] = []
  try {
    for (const topic of topics) {
      const { id, worker } = p.tx(() => acceptConversationMessage(p, thread, randomUUID(), `What format do I prefer for ${topic}?`, {}))
      assert.equal(worker, false)
      chat.tick()
      let reply
      for (let n = 0; n < 200 && !reply; n++) {
        reply = p.rows("select json_extract(body,'$.text') text from events where thread=? and author=? and json_extract(body,'$.conversationTurn')=?", thread, member, id)[0]
        if (!reply) await delay(10)
      }
      assert.ok(reply, 'received reply for ' + topic)
      answers.push(reply.text)
    }
  } finally { chat.stop() }
  assert.deepEqual(answers, expected)
})


test('changing topic retains an authorized reply; hiding its source still retires that history', async t => {
  const { p, thread, member, review } = fixture(t)
  const { source } = review('invoices', 'For future invoices use francs.', 'Price invoices in francs.')
  setConversationModel(p, member, 'fixture')
  const chat = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker') }, () => {}, async (_p,_t,_b,_s,payload) => {
    const { learnedOwnerPreferences, history } = JSON.parse(payload)
    const previous = history.some((v:{text:string}) => v.text==='Fixture reply in francs.')
    const text = learnedOwnerPreferences.length ? 'Fixture reply in francs.' : previous ? 'Earlier answer is visible.' : 'No accessible answer.'
    return { text:JSON.stringify({action:'reply',text}) }
  })
  async function ask(text: string) {
    const {id} = p.tx(()=>acceptConversationMessage(p,thread,randomUUID(),text,{}))
    chat.tick()
    for (let n=0;n<200;n++) {
      const reply = p.rows("select json_extract(body,'$.text') text from events where thread=? and author=? and json_extract(body,'$.conversationTurn')=?",thread,member,id)[0]
      if (reply) return reply.text
      await delay(10)
    }
    assert.fail('missing reply')
  }
  try {
    assert.equal(await ask('Which currency for invoices?'),'Fixture reply in francs.')
    assert.equal(await ask('What did you just say?'),'Earlier answer is visible.')
    p.run('insert into hidden_messages(event) values(?)',source)
    assert.equal(await ask('What did you just say?'),'No accessible answer.')
  } finally { chat.stop() }
})

test('a reply stays quotable after new and corrected lessons, and goes when one of its own is withdrawn', async t => {
  const { p, w, thread, member, review } = fixture(t)
  review('invoices', 'For future invoices use francs.', 'Price invoices in francs.')
  setConversationModel(p, member, 'fixture')
  const quoted: string[] = []
  const chat = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker') }, () => {}, async (_p,_t,_b,_s,payload) => {
    quoted.push(JSON.parse(payload).quote?.text ?? '')
    return { text:JSON.stringify({action:'reply',text:'Answer ' + quoted.length}) }
  })
  async function ask(text: string, replyTo?: string) {
    const {id} = p.tx(()=>acceptConversationMessage(p,thread,randomUUID(),text,{replyTo}))
    chat.tick()
    for (let n=0;n<200;n++) {
      const reply = p.rows("select id,json_extract(body,'$.text') text from events where thread=? and author=? and json_extract(body,'$.conversationTurn')=?",thread,member,id)[0]
      if (reply) return reply
      await delay(10)
    }
    return undefined
  }
  try {
    const first = await ask('Which currency for invoices?')
    assert.equal(first?.text,'Answer 1')
    review('traffic', 'For future traffic reports, include a date.', 'Include a date in traffic reports.')
    assert.ok(await ask('Where is this?',first.id),'a new lesson')
    const correction = review('invoices', 'Correction: for future invoices use euros.', 'Price invoices in euros.')
    const later = await ask('And where is this?',first.id)
    assert.ok(later,'a corrected lesson')
    assert.deepEqual(quoted,['','Answer 1','Answer 1'])
    // The later reply was written with the correction, the first one without it.
    undoMemoryReview(w, w.one('select event from workshop_memory_news where task=?', correction.task).event)
    assert.equal(await ask('Is this still right?',later.id),undefined,'its own lesson was undone')
    assert.ok(await ask('And this one?',first.id),'its own lessons remain')
  } finally { chat.stop() }
})
