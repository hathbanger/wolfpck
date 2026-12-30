import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { workshopHome } from '../runtime/workshop/home.ts'
import {
  createOwnerRoutine,
  controlOwnerRoutine,
  rewriteOwnerRoutine,
  createDenRoutines,
} from '../runtime/owner-routines.ts'
import { addressDen } from '../runtime/dens.ts'
import { routineResults } from '../runtime/workshop/routine-results.ts'
import { workBrief } from '../runtime/work-brief.ts'
import { dispatchChatRoutine, stopChatRoutine } from '../runtime/chat-routines.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

test('Workshop routine results distinguish a scheduled reply from completion, failure and a tool receipt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'routine-results-'))
  const p = new Pack(dir, randomUUID(), 'Demo')
  const w = createWorkshop(dir, new Set([p]), developmentCheckout)
  t.after(() => {
    p.db.close()
    w.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  installSkillTables(w)
  installReviews(w)
  const thread = p.agent('Rivet', 'Review', 'R', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const now = Date.now(),
    day = 86400000
  const setup = (instruction: string, occurrences: number | null = null) =>
    createOwnerRoutine(
      p,
      { member, instruction, firstAt: now - 9 * day, everyMinutes: 1440, occurrences },
      now - 10 * day,
    )
  const routine = setup('Count reopened tasks.\nInternal details omitted.')
  const get = (days = 7) => workshopHome(w, [p, p], [], w, { days, routines: true }, now)
  assert.equal(workshopHome(w, [p], [], w).routines, undefined)
  assert.equal(get().routines?.length, 1)
  assert.equal(get().routines?.[0].ticks, 0)
  assert.equal(workshopHome(w, [], [], w, { routines: true }, now).routines?.length, 0)
  const tick = (ago: number) => dispatchChatRoutine(p, now - ago * day, routine.id)!
  const finish = (id: string, state = 'completed') => p.run('update tasks set state=? where id=?', state, id)
  const previous = tick(9)
  finish(previous)
  const a = tick(6)
  p.run("update tasks set state='running' where id=?", a)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, a)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', a), run)
  for (const table of ['tasks', 'segments']) assert.equal((await invoke(p, c, 'pack.schema', { table })).outcome, 'ok')
  p.event(thread, a, member, 'text', { text: 'Received' })
  p.event(thread, a, member, 'text', { text: 'Another line' })
  finish(a)
  const b = tick(5)
  const hidden = p.event(thread, b, member, 'text', { text: 'Hidden' })
  p.run('insert into hidden_messages values(?)', hidden)
  finish(b)
  const failed = tick(4)
  finish(failed, 'blocked')
  setup('Once', 1)
  const stopped = setup('Retired')
  stopChatRoutine(p, stopped.id)
  assert.equal(get().routines?.length, 1)
  const row = get().routines![0]
  assert.deepEqual(
    [row.wolf, row.pack, row.minutes, row.ticks, row.completed, row.replies, row.reads, row.blocked],
    ['Rivet', 'Demo', 1440, 3, 2, 1, 1, 1],
  )
  assert.equal(row.title, 'Count reopened tasks.')
  assert.equal(get(14).routines![0].ticks, 4)
  assert.equal(get(28).routines![0].ticks, 4)
  assert.equal(row.paused, false)
  controlOwnerRoutine(p, routine.id, { action: 'pause', revision: 0 })
  assert.equal(get().routines![0].paused, true)
  assert.equal(get().routines![0].next, null)
  assert.doesNotMatch(JSON.stringify(get().routines), /Internal details|Received|Hidden|Another line/)
})

test('Quiet briefs count even with no change, and a brief plus text is only one report', (t) => {
  const { p, member, thread, now, day, rows } = fixture(t)
  const r = createOwnerRoutine(
    p,
    { member, instruction: 'Report only changes', firstAt: now - 5 * day, everyMinutes: 1440 },
    now - 6 * day,
  )
  for (const offset of [5, 4, 3, 2]) {
    const task = dispatchChatRoutine(p, now - offset * day, r.id)!
    p.run("update tasks set state='running' where id=?", task)
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task)
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
    if (offset !== 2)
      workBrief(p, c, {
        stream: 'health',
        title: 'Private health',
        changes: offset === 4 ? [{ key: 'one', change: 'Found one issue', impact: 'Needs review' }] : [],
      })
    if (offset === 3) p.event(thread, task, member, 'text', { text: 'Also replied' })
    p.run("update tasks set state='completed' where id=?", task)
  }
  const [row] = rows()
  assert.deepEqual([row.completed, row.replies, row.briefs, row.unchanged, row.reported], [4, 1, 3, 2, 3])
  assert.doesNotMatch(JSON.stringify(row), /Private health|Found one issue|Also replied/)
})

test('Workshop keeps a retired version and a finished series only while they have results in the period', (t) => {
  const { p, member, now, day, rows } = fixture(t)
  for (const occurrences of [2, null]) {
    const r = createOwnerRoutine(
      p,
      { member, instruction: 'Review ' + occurrences, firstAt: now - 3 * day, everyMinutes: 1440, occurrences },
      now - 4 * day,
    )
    for (const n of [3, 2]) {
      const task = dispatchChatRoutine(p, now - n * day, r.id)!
      p.run("update tasks set state='blocked' where id=?", task)
    }
    if (!occurrences) rewriteOwnerRoutine(p, r.id, 'Review again', now)
  }
  assert.deepEqual(
    rows()
      .filter((r) => r.ended)
      .map((r) => [r.ticks, r.blocked, r.next]),
    [
      [2, 2, null],
      [2, 2, null],
    ],
  )
  assert.deepEqual(
    rows(1).map((r) => r.title),
    ['Review again'],
  )
})

test('An unfinished tick can be overdue even when its scheduler is about to retry', (t) => {
  const { p, member, now, day, rows } = fixture(t)
  const r = createOwnerRoutine(
    p,
    { member, instruction: 'Check replies', firstAt: now - 3 * day, everyMinutes: 1440 },
    now - 4 * day,
  )
  const task = dispatchChatRoutine(p, now - 3 * day, r.id)!
  p.run("update tasks set state='waiting_for_event' where id=?", task)
  dispatchChatRoutine(p, now, r.id)
  const [row] = rows()
  assert.ok(row.next! > now)
  assert.equal(row.unfinished, 1)
  assert.equal(row.stalled, true)
  assert.equal(rows(1)[0].stalled, true)
  assert.equal(rows(1)[0].ticks, 0)
  assert.equal(routineResults([p], now - 4 * day, now - 3 * day)[0].stalled, false)
})

test('Den routines use their instruction as title and distinguish same-name Packs', (t) => {
  const { p, member, thread, now, day, rows } = fixture(t)
  const id = randomUUID()
  p.run("insert into dens values(?,'Engineering','Ship',?,?,?)", id, member, thread, now)
  p.run('insert into den_members values(?,?,0)', id, member)
  createDenRoutines(
    p,
    addressDen(p, id),
    { instruction: 'Review stale pull requests. Private.', everyMinutes: 60, firstAt: now + day },
    now,
  )
  assert.equal(rows()[0].title, 'Review stale pull requests.')
  const { p: another, member: other } = fixture(t)
  createOwnerRoutine(another, { member: other, instruction: 'Another', everyMinutes: 60, firstAt: now + day }, now)
  assert.equal(new Set(routineResults([p, another], now - day, now).map((r) => r.packId)).size, 2)
})

function fixture(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'routine-history-'))
  const p = new Pack(dir, randomUUID(), 'Demo')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Rivet', 'Review', 'R', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const now = Date.now(),
    day = 86400000
  return { p, member, thread, now, day, rows: (days = 7) => routineResults([p], now - days * day, now) }
}
