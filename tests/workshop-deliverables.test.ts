import { saveOwnerReportPage } from '../runtime/owner-report-page.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previousDeliveryReview } from '../runtime/workshop/deliverables.ts'
import { packQuery } from '../runtime/pack-query.ts'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { controlOwnerRoutine, createOwnerRoutine, rewriteOwnerRoutine } from '../runtime/owner-routines.ts'
import { dispatchChatRoutine, stopChatRoutine } from '../runtime/chat-routines.ts'
import { workshopDeliverables, reviewDelivery } from '../runtime/workshop/deliverables.ts'
import { packCommands } from '../runtime/commands/pack.ts'
import type { RuntimeContext } from '../runtime/commands/context.ts'
import { createWorkshop, connectWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'

const day = 86400000
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-results-'))
  const p = new Pack(dir, randomUUID(), 'Demo')
  const thread = p.agent('Rivet', 'Review the queue', 'R', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const now = Date.now() - day
  const id = createOwnerRoutine(
    p,
    { member, firstAt: now, instruction: 'Summarize queue changes.', everyMinutes: 1440 },
    now - 1000,
  ).id
  const ref = { source: p.id, routine: id }
  const tick = (i = 0) => dispatchChatRoutine(p, now + i * day, id)!
  const finish = (task: string, body?: string, state = 'completed') => {
    const event = body ? p.event(thread, task, member, 'text', { text: body }) : undefined
    p.run('update tasks set state=? where id=?', state, task)
    return event
  }
  const read = () => workshopDeliverables([p], ref).items[0]
  t.after(() => {
    if (p.db.isOpen) p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, p, thread, member, now, id, tick, ref, finish, read }
}

test('latest scheduled output, unchanged briefs, missing results, hidden replies and stopped history stay separate', (t) => {
  const { p, id, ref, read, tick, finish, member, thread, now } = setup(t)
  assert.equal(workshopDeliverables([p], {}, now - 1).items[0].kind, 'Upcoming')
  assert.equal(read().kind, 'Overdue')
  const task = tick()
  assert.equal(read().kind, 'In progress')
  finish(task, 'The original report.')
  p.event(thread, task, member, 'text', { text: 'Unsent', draft: true })
  p.event(thread, task, member, 'text', { text: 'Held', heldReceipt: true })
  assert.equal(read().content, 'The original report.')
  const missing = tick(1)
  finish(missing)
  assert.equal(read().kind, 'Missing')
  const quiet = tick(2)
  p.run("insert into work_brief_runs values(?,null,0,'Quiet','No material changes.')", quiet)
  finish(quiet)
  assert.equal(read().kind, 'Quiet brief')
  const hidden = tick(3)
  const event = finish(hidden, 'Do not show me.')
  assert(event)
  p.run('insert into hidden_messages(event) values(?)', event)
  assert.equal(read().kind, 'Restricted')
  assert.equal(read().content, '')
  const cancelled = tick(4)
  finish(cancelled, 'Partial', 'cancelled')
  assert.equal(read().kind, 'Stopped early')
  assert.equal(workshopDeliverables([p], {}).items.length, 1)
  assert.deepEqual(
    workshopDeliverables([p], ref).items.map((x) => x.task),
    [cancelled, hidden, quiet, missing, task],
  )
  stopChatRoutine(p, id)
  assert.equal(workshopDeliverables([p], {}).items.length, 0)
  assert.equal(workshopDeliverables([p], { ended: true }).items[0].reviewable, false)
})

test('owner feedback survives restart, reaches just the next scheduled turn and is recorded at the receiving segment', async (t) => {
  const { dir, p, id, ref, now, tick, finish, read } = setup(t)
  const job = tick()
  finish(job, 'An actual result')
  const request = { ...ref, task: job, artifact: read().artifact, focus: 'proof', expected: null }
  const saved = reviewDelivery(p, request)
  assert.deepEqual(reviewDelivery(p, request), saved)
  assert.throws(() => reviewDelivery(p, { ...request, focus: 'next' }), /Feedback changed/)
  assert.throws(() => reviewDelivery(p, { ...request, focus: 'arbitrary text' }))
  assert.throws(() => reviewDelivery(p, { ...request, routine: randomUUID() }))
  assert.throws(() => reviewDelivery(p, { ...request, source: randomUUID() }))
  p.db.close()
  const reopened = new Pack(dir, p.id)
  try {
    const prompts: string[] = []
    const engine = new Engine(new Set([reopened]), async (_op, args) => {
      prompts.push(JSON.stringify(JSON.parse(args.body).messages))
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n'
      return {
        type: 'text/event-stream',
        content:
          chunk({ role: 'assistant', content: 'Three new tickets according to the queue.' }, null) +
          chunk({}, 'stop') +
          'data: [DONE]\n\n',
      }
    })
    for (const slot of [1, 2]) {
      const job = dispatchChatRoutine(reopened, now + slot * day, id)!
      assert(job)
      assert.equal(dispatchChatRoutine(reopened, now + slot * day, id), undefined)
      const task = reopened.claim()!
      assert.equal(task.id, job)
      assert.equal(task.input, 'Summarize queue changes.')
      await engine.run(reopened, task, new AbortController())
      const items = workshopDeliverables([reopened], ref).items
      assert.equal(items.length, slot + 1)
      assert.equal(items[0].kind, 'Reply')
      assert.equal(items[0].applied?.revision, slot === 1 ? items.at(-1)?.review?.revision : undefined)
      assert.equal(items[0].applied?.focus, slot === 1 ? 'proof' : undefined)
      assert.throws(() => reviewDelivery(reopened, request), /run has changed/)
    }
    assert.match(prompts[0], /Name the source and what you verified/i)
    assert.doesNotMatch(prompts.at(-1)!, /Name the source and what you verified/i)
  } finally {
    reopened.db.close()
  }
})

test('an independent baseline is tied to the exact member and instruction and never counted as a run', async (t) => {
  const { p, ref, member, read, now } = setup(t)
  const request = {
    ...ref,
    baseline: true,
    at: now,
    report: 'Five open items.',
    member,
    instructionHash: read().instructionHash,
  }
  assert.throws(() => reviewDelivery(p, { ...request, member: randomUUID() }))
  assert.throws(() => reviewDelivery(p, { ...request, instructionHash: '0'.repeat(64) }))
  reviewDelivery(p, request)
  reviewDelivery(p, request)
  assert.throws(() => reviewDelivery(p, { ...request, report: 'Six open items.' }))
  assert.equal(read().baseline?.report, request.report)
  assert.equal(read().task, null)
  assert.equal(read().reviewable, true)
  const first = read()
  reviewDelivery(p, { ...ref, task: null, artifact: first.artifact, expected: null, focus: 'change' })
  assert.equal(read().review?.focus, 'change')
  await assert.rejects(packQuery(p, 'select * from routine_baselines'))
  await assert.rejects(packQuery(p, 'select * from routine_delivery_reviews'))
})

test('owner Workshop covers Command Center and each Pack once and refuses unrelated sources', async (t) => {
  const { dir, p, ref } = setup(t)
  const packs = new Set<Pack>()
  const w = createWorkshop(dir, packs, developmentCheckout)
  connectWorkshop(packs)
  const rt = { packs, workshop: w, commandCenter: p } as unknown as RuntimeContext
  try {
    const name = 'workshopDeliverables'
    await assert.rejects(packCommands(rt, w, name, {}))
    await assert.rejects(packCommands(rt, p, name, { connectedOwner: true }))
    await assert.rejects(packCommands(rt, w, name, { connectedOwner: true, ...ref, source: randomUUID() }))
    const result = () => packCommands(rt, w, name, { connectedOwner: true })
    assert.equal((await result()).items.length, 1)
    packs.add(p)
    assert.equal((await result()).items.length, 1)
    await assert.rejects(packCommands(rt, w, 'workshopDeliveryReview', { ...ref }))
  } finally {
    w.db.close()
  }
})

test('overdue next runs stay visible, missed slots survive a later report, and history pages do not overlap', (t) => {
  const { p, ref, now, tick, finish, read } = setup(t)
  finish(tick(), 'First result.')
  const late = workshopDeliverables([p], {}, now + day * 2).items[0]
  assert(late.overdue)
  assert.equal(late.content, 'First result.')
  finish(tick(3), 'Fourth result.')
  assert.deepEqual(read().ranges, [{ first: 2, due: now + day, interval: day, count: 2 }])
  for (let i = 4; i < 15; i++) finish(tick(i), 'Weekly check.')
  const first = workshopDeliverables([p], ref)
  assert(first.more)
  const older = workshopDeliverables([p], { ...ref, before: first.items.at(-1)?.slot })
  assert(!older.more)
  assert.deepEqual(
    older.items.map((x) => x.slot),
    [5, 4, 1],
  )
  assert.equal(older.items[1].ranges[0].count, 2)
})

test('a withdrawn source stops its preference and a reviewed starting report can replace it', (t) => {
  const { p, ref, tick, read, finish, now, member, id } = setup(t)
  const task = tick()
  const event = finish(task, 'A new report.')
  assert(event)
  const item = read()
  reviewDelivery(p, { ...ref, task, artifact: item.artifact, focus: 'proof', expected: null })
  assert.equal(previousDeliveryReview(p, id, 2)?.focus, 'proof')
  p.run('insert into hidden_messages(event) values(?)', event)
  assert.equal(read().review, null)
  assert.equal(previousDeliveryReview(p, id, 2), undefined)
  reviewDelivery(p, {
    ...ref,
    baseline: true,
    at: now,
    report: 'One run recorded.',
    member,
    instructionHash: item.instructionHash,
  })
  reviewDelivery(p, { ...ref, task, artifact: read().artifact, focus: 'next', expected: null })
  tick(1)
  assert.equal(previousDeliveryReview(p, id, 2)?.focus, 'next')
})
test('a finite deadline leaves the last missed slots even with no later tick or after a restart', (t) => {
  const { p, dir, member, now } = setup(t)
  const routine = createOwnerRoutine(
    p,
    { member, firstAt: now, instruction: 'Summarize releases.', everyMinutes: 1440, occurrences: 3 },
    now - 5000,
  ).id
  const task = dispatchChatRoutine(p, now, routine)!
  p.run("update tasks set state='completed' where id=?", task)
  assert.equal(dispatchChatRoutine(p, now + 4 * day, routine), undefined)
  p.db.close()
  const restarted = new Pack(dir, p.id)
  try {
    assert.equal(dispatchChatRoutine(restarted, now + 5 * day, routine), undefined)
    const result = workshopDeliverables([restarted], { source: p.id, routine }).items[0]
    assert(result.ended)
    assert.deepEqual(result.ranges, [{ first: 2, due: now + day, interval: day, count: 2 }])
    assert.equal(restarted.one('select count(*) n from chat_routine_ticks where routine=?', routine).n, 1)
  } finally {
    restarted.db.close()
  }
})

test('withdrawing the underlying owner Page invalidates feedback even if its receipt remains', (t) => {
  const { p, member, thread, id, tick, ref, read, finish } = setup(t)
  const task = tick()
  const segment = randomUUID()
  const source = p.event(thread, task, 'owner', 'text', { text: 'Show a report.', peopleOwner: true })
  p.run("insert into segments(id,task,thread,manifest) values(?,?,?,'{}')", segment, task, thread)
  const ownerPage = saveOwnerReportPage(
    p,
    { id: task, root: p.one('select root from tasks where id=?', task).root, thread, owner: member },
    segment,
    source,
    'Actual result.',
  )
  assert(ownerPage)
  p.event(thread, task, member, 'text', { text: 'A receipt.', ownerPage })
  finish(task)
  assert.equal(read().content, 'Actual result.')
  reviewDelivery(p, { ...ref, task, artifact: read().artifact, focus: 'proof', expected: null })
  assert.equal(previousDeliveryReview(p, id, 2)?.focus, 'proof')
  p.run('insert into hidden_messages(event) values(?)', source)
  assert.equal(read().kind, 'Restricted')
  assert.equal(read().content, '')
  assert.equal(previousDeliveryReview(p, id, 2), undefined)
})

test('all missed timestamps remain addressable and a stop leaves the due time without dispatching', (t) => {
  const { p, id, tick, finish, read, now, member } = setup(t)
  finish(tick(80), 'Result.')
  const [range] = read().ranges
  assert.equal(range.count, 80)
  assert.equal(range.due + 79 * range.interval, now + 79 * day)
  const due = createOwnerRoutine(
    p,
    { member, firstAt: now, instruction: 'Summarize open items.', everyMinutes: 60 },
    now - 5000,
  )
  stopChatRoutine(p, due.id)
  const stopped = workshopDeliverables([p], { source: p.id, routine: due.id }).items[0]
  assert.deepEqual(stopped.ranges, [{ first: 1, count: 25, due: now, interval: 3600000 }])
  assert.equal(dispatchChatRoutine(p, now + day, due.id), undefined)
  assert.notEqual(id, due.id)
})

test('pausing before stop preserves elapsed times and never counts the paused interval', (t) => {
  const { p, id, now, read } = setup(t)
  controlOwnerRoutine(p, id, { action: 'pause', revision: 0 }, now + 1000)
  assert.equal(read().paused, true)
  stopChatRoutine(p, id)
  const ended = read()
  assert.equal(ended.ended, true)
  assert(ended.latestHold)
  assert.deepEqual(
    ended.holds.map((h) => ({ ...h })),
    [{ due: now, reason: 'Paused', slots: 1, interval: day }],
  )
  assert.equal(ended.skipped, 0)
  assert.equal(ended.task, null)
})

test('editing the interval preserves only the outstanding finite dates under the old schedule', (t) => {
  const { p, member, now } = setup(t)
  const id = createOwnerRoutine(
    p,
    { member, firstAt: now, instruction: 'Summarize unresolved requests.', everyMinutes: 60, occurrences: 4 },
    now - 5000,
  ).id
  const task = dispatchChatRoutine(p, now, id)!
  p.run("update tasks set state='completed' where id=?", task)
  controlOwnerRoutine(p, id, { action: 'edit', revision: 0, everyMinutes: 120, nextAt: now + 2 * day }, now + day)
  const result = workshopDeliverables([p], { source: p.id, routine: id }).items[0]
  assert.deepEqual(
    result.holds.map((h) => ({ ...h })),
    [{ due: now + 3600000, reason: 'Rescheduled', slots: 3, interval: 3600000 }],
  )
  assert.equal(result.task, task)
  assert.equal(result.due, now + 2 * day)
})

test('replacing instructions during a busy retry keeps old due times only on the predecessor', (t) => {
  const { p, id, now, read, thread, member } = setup(t)
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Busy chat')
  p.task(root, member, thread, 'Busy chat', 'running')
  assert.equal(dispatchChatRoutine(p, now + day, id), undefined)
  assert(read().due! > now + day)
  const replacement = rewriteOwnerRoutine(p, id, 'Review open work.', now + day + 1)
  assert(read().ended)
  assert.deepEqual(
    read().holds.map((h) => ({ ...h })),
    [{ due: now, reason: 'Replaced', slots: 2, interval: day }],
  )
  const next = workshopDeliverables([p], { source: p.id, routine: replacement.id }).items[0]
  assert.deepEqual(next.holds, [])
  assert.equal(next.task, null)
  assert.equal(next.baseline, null)
})
