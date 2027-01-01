import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { mayRun, readCommands } from '../server/roles.ts'
import { packCommands } from '../runtime/commands/pack.ts'
import type { RuntimeContext } from '../runtime/commands/context.ts'
import { workState, upgrades } from '../ui/wolf-tuner.ts'
import { blueprintRoster, blueprintState, saveBlueprint, compareSignals } from '../runtime/workshop/blueprint.ts'
import { connectWorkshop, createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-blueprint-'))
  const p = new Pack(dir, randomUUID(), 'Demo')
  const other = new Pack(dir, randomUUID(), 'Elsewhere')
  const packs = new Set([p, other])
  const w = createWorkshop(dir, packs, developmentCheckout)
  connectWorkshop(packs)
  const binding = { provider: 'ollama', model: 'test' } as const
  const thread = p.agent('Finch', 'Check the issue.', 'F', binding)
  const id = p.one('select owner from threads where id=?', thread).owner
  other.agent('Finch', 'Separate reviewer.', 'F', binding)
  const oracle = new Pack(dir, randomUUID(), 'Oracle')
  oracle.agent('Maven', 'Oracle', 'M', binding)
  const rt = { packs, workshop: w, engine: { oracles: new Map([[p, oracle]]) } } as unknown as RuntimeContext
  t.after(() => {
    for (const pack of new Set([...packs, w, oracle])) if (pack.db.isOpen) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const now = Date.now()
  const read = (when = now) => blueprintState(p, id, when)
  const edit = (role: string) => ({
    member: id,
    revision: read().revision,
    key: randomUUID(),
    reason: 'Test the handoff',
    changes: { role: { base: read().profile.role, value: role } },
  })
  return { dir, p, w, other, rt, thread, id, read, edit, now }
}
test('only an admin in Workshop can inspect and edit a specific Pack membership', async (t) => {
  const { rt, w, p, id, edit, other } = setup(t)
  for (const name of ['workshopBlueprint', 'workshopBlueprintSave']) {
    assert(!mayRun('member', name))
    assert(!mayRun('operator', name))
    assert(mayRun('admin', name))
    await assert.rejects(packCommands(rt, p, name, { source: p.id, member: id }))
  }
  assert(readCommands.has('workshopBlueprint'))
  assert(!readCommands.has('workshopBlueprintSave'))
  const roster = await packCommands(rt, w, 'workshopBlueprint', {})
  assert.equal(roster.filter((r: any) => r.name === 'Finch').length, 2)
  assert(roster.some((r: any) => r.name === 'Maven' && r.oracle))
  assert(!JSON.stringify(roster).includes('Check the issue.'))
  await assert.rejects(packCommands(rt, w, 'workshopBlueprintSave', { source: other.id, ...edit('Wrong') }))
  await assert.rejects(packCommands(rt, w, 'workshopBlueprint', { source: randomUUID(), member: id }))
  await packCommands(rt, w, 'workshopBlueprintSave', { source: p.id, ...edit('New instruction.') })
  const after = await packCommands(rt, w, 'workshopBlueprint', { source: p.id, member: id })
  assert.equal(after.profile.role, 'New instruction.')
  assert.equal(after.history[0].before.role, 'Check the issue.')
})
test('atomic edits, replay protection, durable history and drift', (t) => {
  const { p, id, edit, read, now } = setup(t)
  const first = edit('Start by reading the issue.')
  const stale = edit('Should not apply.')
  p.run("update agents set memory='Secret notes' where id=?", id)
  assert.throws(() =>
    saveBlueprint(p, { ...first, changes: { ...first.changes, memory: { base: '', value: 'x' } } }, now),
  )
  assert.throws(() =>
    saveBlueprint(p, { ...first, changes: { ...first.changes, ownership: { base: '', value: 'a'.repeat(361) } } }, now),
  )
  assert.equal(read().profile.role, 'Check the issue.')
  saveBlueprint(p, first, now)
  saveBlueprint(p, first, now + 1)
  assert.throws(() => saveBlueprint(p, { ...first, reason: 'other' }, now))
  assert.throws(() => saveBlueprint(p, stale, now + 2))
  assert.equal(read().history.length, 1)
  assert(!JSON.stringify(read()).includes('Secret notes'))
  assert.equal(p.one('select memory from agents where id=?', id).memory, 'Secret notes')
  saveBlueprint(p, edit('Check the issue.'), now + 10)
  assert.equal(read(now + 20).history.length, 2)
  p.run("update agents set role='External edit' where id=?", id)
  assert.equal(read(now + 20).history[0].signal, 'changed')
})
test('before and after count a job once, ignore crossing jobs, stop at the next edit and require enough evidence', (t) => {
  const { p, thread, id, now, read, edit } = setup(t)
  function job(at: number, done: boolean, last = at) {
    const task = p.message(thread, 'A question', true)
    p.run('update events set at=? where task=?', at, task)
    p.run('update tasks set state=? where id=?', done ? 'completed' : 'blocked', task)
    for (let i = 0; i < 2; i++) {
      const event = p.event(thread, task, id, 'text', { text: 'A reply' })
      p.run('update events set at=? where id=?', last, event)
    }
  }
  for (let i = 0; i < 5; i++) job(now - 1000 + i, i < 2)
  saveBlueprint(p, edit('Check the receiver.'), now)
  for (let i = 0; i < 4; i++) job(now + 5 + i, true)
  assert.equal(read(now + 10).history[0].signal, 'early')
  job(now + 11, true)
  job(now - 20, false, now + 12)
  let h = read(now + 20).history[0]
  assert.equal(h.signal, 'up')
  assert.equal(h.prior.completed, 2)
  assert.equal(h.after.completed, 5)
  assert.equal(h.after.stopped, 0)
  saveBlueprint(p, edit('Second edit'), now + 25)
  for (let i = 0; i < 6; i++) job(now + 30 + i, i < 1)
  const latest = read(now + 40).history
  assert.equal(latest[0].signal, 'down')
  assert.equal(latest[1].after.completed, 5)
  assert.equal(latest[1].after.stopped, 0)
})
test('a change in reply feedback can disagree with completion', () => {
  const a = { completed: 2, stopped: 3, positive: 5, rated: 5 }
  const b = { completed: 4, stopped: 1, positive: 1, rated: 5 }
  assert.equal(compareSignals(a, b), 'mixed')
  assert.equal(compareSignals(a, a), 'flat')
})
test('a linked AGENTS.md changes the revision without copying private instructions into history', (t) => {
  const { p, id, edit, read, now } = setup(t)
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'wp-home-')))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'AGENTS.md')
  writeFileSync(file, 'Private linked brief')
  p.run('insert into member_instructions values(?,?,0)', id, file)
  const first = edit('Read the updated brief.')
  assert.equal(read().source?.files[0].name, 'AGENTS.md')
  assert(!JSON.stringify(read()).includes('Private linked brief'))
  writeFileSync(file, 'New private prompt')
  assert.throws(() => saveBlueprint(p, first, now), /changed/)
  saveBlueprint(p, edit('Read the updated brief.'), now)
  assert(!p.one('select record from therapy_blueprint_edits').record.includes('New private prompt'))
  writeFileSync(file, 'Edited again')
  assert.equal(read().history[0].signal, 'changed')
})
test('real feedback follows visible replies, excludes other weeks and survives reopening the Pack', (t) => {
  const { dir, p, id, thread, read, edit, now } = setup(t)
  function rate(at: number, verdict: string, text = 'A visible reply') {
    const event = p.event(thread, null, id, 'text', { text })
    p.run('update events set at=? where id=?', at, event)
    p.run('insert into reply_feedback values(?,?,?,?)', event, verdict, at, '{}')
  }
  for (let i = 0; i < 5; i++) rate(now - 20 + i, 'nailed')
  rate(now - 8 * 86400000, 'missed')
  saveBlueprint(p, edit('Read the brief.'), now)
  for (let i = 0; i < 5; i++) rate(now + 1 + i, i === 0 ? 'nailed' : 'missed')
  rate(now + 6, 'nailed', '')
  rate(now + 8 * 86400000, 'nailed')
  const latest = read(now + 9 * 86400000).history[0]
  assert.equal(latest.prior.rated, 5)
  assert.equal(latest.after.rated, 5)
  assert.equal(latest.after.positive, 1)
  assert.equal(latest.signal, 'down')
  p.db.close()
  const reopened = new Pack(dir, p.id)
  try {
    assert.deepEqual(blueprintState(reopened, id, now + 9 * 86400000).history[0], latest)
  } finally {
    reopened.db.close()
  }
})
test('a different model makes the previous window and the following baseline inconclusive', (t) => {
  const { p, id, edit, read, now, thread } = setup(t)
  function jobs(at: number, completed: number) {
    for (let i = 0; i < 5; i++) {
      const task = p.message(thread, 'Report the result', true)
      p.run('update events set at=? where task=?', at + i, task)
      p.run('update tasks set state=? where id=?', i < completed ? 'completed' : 'blocked', task)
    }
  }
  saveBlueprint(p, edit('First'), now)
  jobs(now + 1, 1)
  p.run("update agents set binding=json_set(binding,'$.model','other') where id=?", id)
  assert.equal(read(now + 8).history[0].signal, 'changed')
  saveBlueprint(p, edit('Second'), now + 10)
  jobs(now + 11, 5)
  const second = read(now + 16).history[0]
  assert.equal(second.prior.completed, 1)
  assert.equal(second.after.completed, 5)
  assert.equal(second.signal, 'changed')
  saveBlueprint(p, edit('Third'), now + 20)
  jobs(now + 21, 1)
  assert.deepEqual(
    read(now + 29).history.map((h) => h.signal),
    ['down', 'changed', 'changed'],
  )
})
test('the tuner counts each settled job once in its own rolling week and separates live work', async (t) => {
  const { rt, w, p, id, thread } = setup(t)
  const now = Date.now(),
    day = 86400000
  const job = (at: number, state: string) => {
    const task = p.message(thread, 'A job', true)
    p.event(thread, task, id, 'text', { text: 'Done' })
    p.run('update events set at=? where task=?', at, task)
    p.run('update tasks set state=? where id=?', state, task)
    return task
  }
  job(now - 200, 'completed')
  job(now - 6 * day - 200, 'completed')
  job(now - 8 * day, 'completed')
  job(now - 15 * day, 'completed')
  job(now - 500, 'blocked')
  job(now - 500, 'cancelled')
  const crossing = job(now - 8 * day, 'completed')
  const extra = p.event(thread, crossing, id, 'text', { text: 'Later' })
  p.run('update events set at=? where id=?', now - 200, extra)
  job(now - 300, 'waiting_for_input')
  const roster = await packCommands(rt, w, 'workshopBlueprint', {})
  const r = roster.find((x: any) => x.id === id)
  assert.equal(r.missing, 4)
  assert.equal(r.activity.completed, 2)
  assert.equal(r.activity.previous, 1)
  assert.equal(r.activity.stopped, 1)
  assert.equal(r.activity.input, 1)
  assert.deepEqual(r.activity.daily, [1, 0, 0, 0, 0, 0, 1])
  assert.equal(roster.find((x: any) => x.name === 'Finch' && x.id !== id).activity.completed, 0)
  assert.equal(r.activity.rated, 0)
  assert(!JSON.stringify(roster).includes('A job'))
})
test('the owner can rate a visible reply from Workshop, with the same verdict in chat', async (t) => {
  const { rt, w, p, id, thread, other } = setup(t)
  const task = p.message(thread, 'Check the result', true, undefined, false, undefined, undefined, undefined, {
    peopleOwner: true,
  })
  const event = p.event(thread, task, id, 'text', { text: 'Private result' })
  p.run("update tasks set state='completed' where id=?", task)
  const args = { member: id, source: p.id, thread, event, target: 'reply', expected: null, verdict: 'nailed' }
  const rate = (o = {}) => packCommands(rt, w, 'workshopBlueprintFeedback', { ...args, ...o })
  for (const name of ['workshopBlueprintReplies', 'workshopBlueprintFeedback']) {
    assert(mayRun('admin', name))
    assert(!mayRun('member', name))
    assert(!mayRun('operator', name))
    assert(!mayRun('viewer', name))
    await assert.rejects(packCommands(rt, p, name, args))
  }
  const replies = () => packCommands(rt, w, 'workshopBlueprintReplies', args)
  const row = async () => (await packCommands(rt, w, 'workshopBlueprint', {})).find((r: any) => r.id === id)
  assert.equal((await replies())[0].text, 'Private result')
  assert(!JSON.stringify(await row()).includes('Private result'))
  await assert.rejects(rate({ source: other.id }))
  await rate()
  assert.equal((await replies())[0].verdict, 'nailed')
  assert.equal((await row()).activity.positive, 1)
  assert.deepEqual(
    (await packCommands(rt, p, 'replyFeedback', { thread })).map((r: any) => ({ ...r })),
    [{ event, verdict: 'nailed', focus: null }],
  )
  await assert.rejects(rate({ verdict: 'missed' }), /changed/)
  await rate({ expected: 'nailed', focus: 'clarity' })
  assert.equal((await replies())[0].focus, 'clarity')
  await assert.rejects(rate({ verdict: 'missed', expected: 'nailed', expectedFocus: null }), /changed/)
  await rate({ verdict: 'missed', expected: 'nailed', expectedFocus: 'clarity' })
  assert.equal((await replies())[0].focus, null)
  assert.equal((await row()).activity.feedback.missed, 1)
  await rate({ verdict: null, expected: 'missed' })
  assert.equal((await row()).activity.rated, 0)
  await rate()
  p.run('insert into hidden_messages(event) values(?)', event)
  assert.deepEqual(await replies(), [])
  assert.equal((await row()).activity.rated, 0)
  await assert.rejects(rate({ expected: 'nailed', verdict: 'missed' }))
})
test('owner reviews are specific to an edit, distinct from outcome counts and reversible', async (t) => {
  const { rt, w, p, id, edit, read, other } = setup(t)
  const a = saveBlueprint(p, edit('First'))
  const b = saveBlueprint(p, edit('Second'))
  const before = read()
  const args = {
    member: id,
    source: p.id,
    target: 'edit',
    edit: a.id,
    expected: null,
    value: 'same',
    note: 'Much clearer.',
  }
  const rate = (o = {}) => packCommands(rt, w, 'workshopBlueprintFeedback', { ...args, ...o })
  await assert.rejects(rate({ source: other.id }))
  await assert.rejects(rate({ edit: b.id + 1 }))
  await assert.rejects(rate({ value: 'nailed' }))
  const score = async () => {
    const result = await packCommands(rt, w, 'workshopEvidence', { connectedOwner: true, days: 7 })
    assert(result.wolves.some((r: any) => r.name === 'Maven' && r.pack.includes('Oracle')))
    assert(!JSON.stringify(result).includes('Much clearer.'))
    return result.wolves.find((r: any) => r.id === id)
  }
  await assert.rejects(packCommands(rt, w, 'workshopEvidence', {}))
  await assert.rejects(packCommands(rt, p, 'workshopEvidence', { connectedOwner: true }))
  const saved = await rate()
  assert.deepEqual(await rate(), saved)
  assert.equal((await score()).review, 1)
  assert.equal((await score()).jobs, 0)
  assert.equal(read().history[1].review?.value, 'same')
  assert.equal(read().history[1].review?.note, 'Much clearer.')
  assert.equal(read().history[0].review, null)
  assert.equal(read().history[1].signal, before.history[1].signal)
  assert.equal(read().revision, before.revision)
  await assert.rejects(rate({ value: 'better' }), /changed/)
  const next = await rate({ value: 'worse', expected: saved.review.at })
  assert.equal((await score()).review, 1)
  await rate({ value: null, expected: next.review.at })
  assert.equal((await score()).review, 0)
  assert.equal(read().history[1].review, null)
  await rate({ edit: b.id, value: 'better' })
  const row = (await packCommands(rt, w, 'workshopBlueprint', {})).find((r: any) => r.id === id)
  assert.equal(row.review, 'better')
  assert(!JSON.stringify(row).includes('Much clearer.'))
})

test('the tuner distinguishes a missing update from idle time and suggests traits only for repeated ratings', (t) => {
  const { p, id, read } = setup(t)
  const wolf = blueprintRoster(p).find((r) => r.id === id)!
  const { activity } = wolf
  const profile = read().profile
  assert.equal(workState(activity, true).label, 'Unknown')
  assert.equal(workState({ ...activity, packPaused: true }).label, 'Pack paused')
  assert.equal(workState({ ...activity, packPaused: false }).label, 'Available')
  assert.equal(workState({ ...activity, packPaused: false, running: 1, input: 1 }).label, '1 needs input')
  assert.equal(workState({ ...activity, packPaused: false, paused: 2 }).label, '2 paused')
  assert.equal(upgrades(wolf)[0].title, 'Clarify ownership')
  activity.feedback.missed = 1
  assert.equal(
    upgrades(wolf, profile).some((i) => i.rule),
    false,
  )
  activity.feedback.missed = 2
  const idea = upgrades(wolf, profile)[0]
  assert.match(idea.title, /Finish the loop/)
  assert(idea.rule)
  assert.equal(upgrades(wolf, { ...profile, role: idea.rule })[0].target, 'replies')
  assert.equal(upgrades(wolf, { ...profile, role: 'x'.repeat(3990) })[0].target, 'replies')
  assert.equal(upgrades({ ...wolf, review: 'worse' }, profile)[0].target, 'history')
  assert.deepEqual(read().profile, profile)
})
test('Review replies only pairs personal requests with the latest answer, before visibility and limits', async (t) => {
  const { p, id, thread, w, rt } = setup(t)
  const ask = (text: string) =>
    p.message(thread, text, true, undefined, false, undefined, undefined, undefined, { peopleOwner: true })
  const direct = ask('What changed?')
  const event = p.event(thread, direct, id, 'text', { text: 'The patch landed.' })
  const opts = { member: id, source: p.id, connectedOwner: true }
  p.run("update tasks set state='running' where id=?", direct)
  assert.deepEqual(await packCommands(rt, w, 'workshopBlueprintReplies', opts), [])
  await assert.rejects(
    packCommands(rt, w, 'workshopBlueprintFeedback', {
      ...opts,
      thread,
      event,
      target: 'reply',
      expected: null,
      verdict: 'nailed',
    }),
  )
  assert.equal(p.one('select count(*) n from reply_feedback').n, 0)
  p.run("update tasks set state='completed' where id=?", direct)
  const turn = p.event(thread, null, 'owner', 'text', { text: 'Hello', peopleOwner: 1 })
  const fast = p.event(thread, null, id, 'text', { text: 'Hi', conversationTurn: turn })
  const hidden = ask('Try both')
  p.event(thread, hidden, id, 'text', { text: 'I tried one.' })
  const withdrawn = p.event(thread, hidden, id, 'text', { text: 'I tried two.' })
  p.run('insert into hidden_messages(event) values(?)', withdrawn)
  const privateAsk = ask('Keep this private')
  p.run("insert into hidden_messages(event) select id from events where task=? and author='owner'", privateAsk)
  p.event(thread, privateAsk, id, 'text', { text: 'Hidden source' })
  p.event(thread, ask('Make a plan'), id, 'text', { text: 'Working', acknowledgment: true })
  p.event(thread, ask('Ask the team'), id, 'text', { text: 'Consulting', consultationOpening: 1 })
  for (let i = 0; i < 12; i++) {
    const automated = ask('Operator')
    p.run("update events set body=json_set(body,'$.lane','operator','$.wateringHole',1) where task=?", automated)
    p.event(thread, automated, id, 'text', { text: 'An internal review' })
  }
  p.run("update tasks set state='completed' where thread=?", thread)
  const replies = await packCommands(rt, w, 'workshopBlueprintReplies', opts)
  assert.deepEqual(
    replies.map((r: any) => [r.event, r.question]),
    [
      [fast, 'Hello'],
      [event, 'What changed?'],
    ],
  )
  const prompts = await packCommands(rt, w, 'workshopBlueprintReplies', { ...opts, replay: true })
  assert(!JSON.stringify(prompts).match(/Operator|Keep this private|Hidden source/))
})
test('DM preview runs saved and draft system instructions without sending tasks or changing the profile', async (t) => {
  const { p, id, thread, w, rt, read, edit, other } = setup(t)
  const name = 'workshopBlueprintPreview'
  assert(mayRun('admin', name))
  assert(!readCommands.has(name))
  for (const role of ['operator', 'member', 'viewer'] as const) assert(!mayRun(role, name))
  for (let i = 0; i < 12; i++) p.event(thread, null, 'owner', 'text', { text: 'Question ' + i, peopleOwner: 1 })
  const scope = { source: p.id, member: id, connectedOwner: true }
  const list = () => packCommands(rt, w, 'workshopBlueprintReplies', { ...scope, replay: true })
  const entries = await list()
  assert.equal(entries.length, 10)
  assert.equal(entries[0].question, 'Question 11')
  assert.equal(entries.at(-1).question, 'Question 2')
  const { revision, changes } = edit('Keep it short. Be kind.')
  const { id: prompt, version } = entries[0]
  const input = { ...scope, sample: { id: prompt, version }, changes, revision }
  const run = (args = {}) => packCommands(rt, w, name, { ...input, ...args })
  const counts = () =>
    p.one(
      'select (select count(*) from events) events,(select count(*) from tasks) tasks,(select count(*) from reply_feedback) ratings',
    )
  const before = counts()
  const models: string[] = []
  rt.broker = async (op, args) => {
    assert.equal(op, 'provider')
    assert.equal(args.member, id)
    assert.equal(args.pack, p.id)
    const body = JSON.parse(String(args.body))
    assert(!body.tools)
    assert.equal(body.model, 'test')
    const [system, user] = body.messages
    assert.match(system.content, /Finch/)
    assert.equal(JSON.parse(user.content).request, 'Question 11')
    assert(!user.content.includes('Question 10'))
    models.push(system.content)
    return {
      content: JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ action: 'reply', text: 'Hi there!' }) } }],
      }),
    }
  }
  await assert.rejects(run({ connectedOwner: false }))
  await assert.rejects(run({ source: other.id }))
  await assert.rejects(run({ sample: { id: prompt, version: 'a'.repeat(64) } }))
  await assert.rejects(run({ revision: '0'.repeat(64) }))
  await assert.rejects(run({ changes: { role: { base: 'changed', value: 'Edit' } } }))
  await assert.rejects(run({ changes: { role: { base: read().profile.role, value: '' } } }))
  await assert.rejects(run({ sample: { text: '  ' } }))
  assert.equal(models.length, 0)
  assert.equal((await run({ changes: {} })).text, 'Hi there!')
  assert.equal((await run()).model, 'test')
  assert(models[0].includes('Check the issue.'))
  assert(!models[0].includes('Keep it short. Be kind.'))
  assert(models[1].includes('Keep it short. Be kind.'))
  assert(!models[1].includes('Check the issue.'))
  assert.deepEqual(counts(), before)
  assert.equal(read().revision, revision)
  assert.equal(read().history.length, 0)
  assert.equal(p.one("select count(*) n from model_usage where surface='blueprint-preview'").n, 2)
  const broker = rt.broker
  rt.broker = async (op, args) => {
    const response = await broker(op, args)
    p.run('insert into hidden_messages(event) values(?)', prompt)
    return response
  }
  await assert.rejects(run(), /changed/)
  await assert.rejects(run(), /changed/)
  assert.equal(models.length, 3)
})
