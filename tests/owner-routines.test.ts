import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chatRoutineList, dispatchChatRoutine, routineHandoffOrigin, stopChatRoutine } from '../runtime/chat-routines.ts'
import { codeGardenInstruction, createOwnerRoutine } from '../runtime/owner-routines.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import { Pack } from '../runtime/store.ts'
import { receiptInsertionIndex } from '../ui/receipt-position.ts'

test('the owner schedules any instruction for an agent, and each occurrence runs it as a fresh turn with the owner’s authority', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wp-owner-routines-'))
  const p = new Pack(base, randomUUID(), 'Owner routines')
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  const thread = p.agent('Dibs', 'Gardener', 'D', { provider: 'ollama', model: 'test' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const now = Date.parse('2026-12-13T12:00:00Z'), week = 10080 * 60_000
  const firstAt = Date.parse('2026-12-14T16:00:00Z')
  const routine = { member, instruction: codeGardenInstruction, everyMinutes: 10080, firstAt }
  assert.throws(() => createOwnerRoutine(p, { ...routine, firstAt: now - week }, now), /future/)
  assert.throws(() => createOwnerRoutine(p, { ...routine, member: randomUUID() }, now), /personal chat/)
  assert.throws(() => createOwnerRoutine(p, { ...routine, everyMinutes: 1 }, now))
  const made = createOwnerRoutine(p, routine, now)
  assert.equal(createOwnerRoutine(p, routine, now).id, made.id)
  assert.deepEqual([made.thread, made.name, made.instruction, made.everyMinutes, made.nextAt, made.status], [thread, 'Dibs', codeGardenInstruction, 10080, firstAt, 'scheduled'])
  const request = p.one("select t.state,t.input,json_extract(e.body,'$.text') text from tasks t join events e on e.task=t.id and e.author='owner' where t.thread=?", thread)
  assert.equal(request.state, 'completed')
  assert.equal(request.text, request.input)
  assert.match(request.text, /^Routine · Every week, first run 2026-12-14 16:00 UTC:\n\nCode garden round\./)
  assert.equal(p.claim(), undefined)
  assert.equal(dispatchChatRoutine(p, firstAt - 1), undefined)
  for (let n = 0; n < 2; n++) {
    const tick = dispatchChatRoutine(p, firstAt + n * week)!
    assert.ok(tick)
    const task = p.claim()!
    assert.equal(task.id, tick)
    assert.equal(task.input, codeGardenInstruction)
    assert.equal(routineHandoffOrigin(p, task.id)?.instruction, codeGardenInstruction)
    p.finish(task, 'completed')
  }
  assert.equal(chatRoutineList(p, thread)[0].nextAt, firstAt + 2 * week)
  stopChatRoutine(p, made.id)
  assert.equal(dispatchChatRoutine(p, firstAt + 2 * week), undefined)
  p.run("insert into kit_disabled(tool) values('routine.chat')")
  assert.throws(() => createOwnerRoutine(p, { ...routine, firstAt: firstAt + week }, now), /turned off/)
})

test('routine receipts stay with their own requests after replies and reopening, independently of first run', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wp-routine-receipts-'))
  const packId = randomUUID()
  let p = new Pack(base, packId, 'Receipt proof')
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  const thread = p.agent('Dibs', 'Gardener', 'D', { provider: 'ollama', model: 'test' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const firstAt = Date.now() + 24 * 60 * 60_000
  const first = createOwnerRoutine(p, { member, instruction: 'Check the garden', everyMinutes: 60, firstAt })
  const expectedFirst = { id: first.id, nextAt: firstAt }
  const origin = (id: string) => p.one(`select e.id,e.at from events e join chat_routines r on r.request_task=e.task
    where r.id=? and e.thread=r.thread and e.author='owner'`, id)
  const request = origin(first.id)
  const verify = (expected: { id: string; nextAt: number }[]) => {
    const receipts = actionReceipts(p)[thread].receipts
    assert.equal(receipts.length, expected.length)
    assert.equal(chatRoutineList(p, thread).length, expected.length)
    const timeline = p.rows('select id,at from events where thread=? order by rowid', thread)
    for (const { id, nextAt } of expected) {
      const receipt = receipts.find(r => r.id === 'routine/' + id)
      assert.ok(receipt)
      const anchor = origin(id)
      assert.equal(receipt.label, 'Routine created')
      assert.equal(receipt.at, anchor.at)
      assert.equal(receipt.anchorEvent, anchor.id)
      assert.deepEqual(receipt.target, { kind: 'routine', id })
      assert.equal(chatRoutineList(p, thread, id)[0].nextAt, nextAt)
      const position = receiptInsertionIndex(timeline, receipt)
      assert.ok(position !== undefined)
      timeline.splice(position, 0, receipt)
    }
    for (const { id } of expected) {
      assert.equal(timeline[timeline.findIndex(e => e.id === 'routine/' + id) - 1].id, origin(id).id)
    }
  }
  verify([expectedFirst])
  for (let turn = 1; turn <= 2; turn++) {
    p.event(thread, null, 'owner', 'text', { text: `Unrelated message ${turn}` })
    p.event(thread, null, member, 'text', { text: `Unrelated reply ${turn}` })
    // Same-millisecond events must not pull the receipt away from its request.
    p.run('update events set at=? where thread=? and id!=?', request.at, thread, request.id)
    verify([expectedFirst])
  }
  p.db.close()
  p = new Pack(base, packId, 'Receipt proof')
  verify([expectedFirst])
  const secondAt = firstAt + 60 * 60_000
  const second = createOwnerRoutine(p, { member, instruction: 'Check the seed trays', everyMinutes: 60, firstAt: secondAt })
  assert.notEqual(second.id, first.id)
  verify([expectedFirst, { id: second.id, nextAt: secondAt }])
  assert.equal(receiptInsertionIndex([{ id: 'unrelated', at: request.at }], { at: request.at, anchorEvent: request.id }), undefined)
})
