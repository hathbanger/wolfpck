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
import { blueprintState, saveBlueprint, compareSignals } from '../runtime/workshop/blueprint.ts'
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
