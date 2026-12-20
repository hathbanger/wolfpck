import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { closeStaleRoutineTicks, staleRoutineTick } from '../runtime/chat-routines.ts'
import { Pack } from '../runtime/store.ts'

const minute = 60_000

function fixture(t: TestContext, occurrences = 3) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-stale-routine-'))
  const p = new Pack(dir, uuid(), 'Widgets')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Scout', 'Alpha', 'H', { provider: 'ollama', model: 'fixture' })
  const request = p.message(thread, 'Check the PR every 8 minutes, 3 times')
  const member = p.one('select owner from tasks where id=?', request).owner
  p.run("update tasks set state='completed' where id=?", request)
  const first = 1_000_000_000_000, routine = uuid()
  p.run(`insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,next_at)
    values(?,?,?,?,?,8,?,?,?)`, routine, member, thread, request, 'Check the PR', occurrences, first, first)
  const tick = (slot: number, state = 'blocked') => {
    const root = uuid()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Check the PR')
    const task = p.task(root, member, thread, 'Check the PR')
    p.run('update tasks set state=? where id=?', state, task)
    p.run('insert into chat_routine_ticks values(?,?,?)', task, routine, slot)
    p.run('insert into chat_routine_tick_schedule values(?,?)', task, first + (slot - 1) * 8 * minute)
    p.event(thread, task, 'system', 'error', { text: 'Codex stopped before returning a complete reply. Retry the task.' })
    return task
  }
  return { p, routine, first, tick }
}

test('a failed routine run is stale once a later run exists', t => {
  const { p, first, tick } = fixture(t)
  const one = tick(1), two = tick(2, 'completed')
  assert.match(String(staleRoutineTick(p, one, first + 9 * minute)), /later run/)
  assert.equal(staleRoutineTick(p, two, first + 9 * minute), undefined)
  assert.throws(() => p.retry(one, true), /later run of this routine replaced it\. Ask again/)
})

test('the last run of a finished routine can be resumed within its interval, then expires', t => {
  const { p, routine, first, tick } = fixture(t)
  const three = tick(3)
  p.run('update chat_routines set next_at=null where id=?', routine)
  const scheduled = first + 16 * minute
  assert.equal(staleRoutineTick(p, three, scheduled + 5 * minute), undefined)
  assert.match(String(staleRoutineTick(p, three, scheduled + 9 * minute)), /finished/)
})

test('an active routine leaves its latest failed run resumable', t => {
  const { p, first, tick } = fixture(t, 10)
  const one = tick(1)
  assert.equal(staleRoutineTick(p, one, first + 3 * 24 * 60 * minute), undefined)
  assert.equal(closeStaleRoutineTicks(p, first + 3 * 24 * 60 * minute), 0)
})

test('cleanup closes out-of-date runs two days later so the tray never offers to replay them', t => {
  const { p, routine, first, tick } = fixture(t)
  const runs = [tick(1), tick(2), tick(3)]
  p.run('update chat_routines set next_at=null where id=?', routine)
  const later = first + 54 * 60 * minute
  assert.equal(closeStaleRoutineTicks(p, later), 3)
  for (const run of runs) assert.equal(p.one('select state from tasks where id=?', run).state, 'cancelled')
  assert.equal(closeStaleRoutineTicks(p, later), 0)
})
