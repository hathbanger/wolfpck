import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { packAlphaContacts } from '../runtime/command-center-home.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }
const muse = { skill: 'design', name: 'Muse', role: 'Design and review fictional product screens.' }

function fixture(t: TestContext, name = 'Studio') {
  const dir = mkdtempSync(join(tmpdir(), 'wp-owner-hire-'))
  const id = uuid()
  let p = new Pack(dir, id, name)
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Rowan', 'Pack Alpha', 'R', binding)
  const alpha = packAlphaContacts(p).alpha!.member
  const run = (task: string) => {
    const row = p.one('select * from tasks where id=?', task)
    const segment = uuid()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, thread, task)
    const others = p.rows('select id,name from roster_agents where id<>?', alpha)
    return agentPrincipal(
      p,
      row,
      segment,
      others.map((m) => ({ id: m.id, name: m.name })),
    )
  }
  const ask = (text: string, owner = true) => {
    const turn = acceptConversationMessage(p, thread, uuid(), text, {
      peopleOwner: owner,
      connectedOwner: owner,
      fresh: true,
    })
    p.run("update tasks set state='running' where id=?", turn.id)
    return String(turn.id)
  }
  return {
    alpha,
    run,
    ask,
    pack: () => p,
    hire: (task: string, input = muse) => invoke(p, run(task), 'team.hire', input),
    roster: () => p.rows('select name from roster_agents order by name').map((row) => row.name),
    finish: (task: string) => p.run("update tasks set state='completed' where id=?", task),
    resume: (task: string) => p.run("update tasks set state='running' where id=?", task),
    reopen: () => {
      p.db.close()
      p = new Pack(dir, id)
    },
  }
}

test('an owner request naming one new member adds exactly that member once, without a Den or a shortage', async (t) => {
  const f = fixture(t)
  f.pack().run("insert into kit_denials values(?,'workspace.push')", f.alpha)
  const task = f.ask('Add Muse please. No new den.')
  const other = await f.hire(task, { ...muse, name: 'Echo' })
  assert.equal(other.outcome, 'denied', other.summary)
  assert.deepEqual(f.roster(), ['Rowan'])

  const added = await f.hire(task)
  assert.equal(added.outcome, 'ok', added.summary)
  const { member, reused } = added.data as { member: string; reused: boolean }
  assert.equal(reused, false)
  assert.deepEqual(f.roster(), ['Muse', 'Rowan'])
  for (const table of ['dens', 'groups', 'capacity_hires', 'consultation_capacity_routes'])
    assert.equal(f.pack().rows(`select * from ${table}`).length, 0, table)
  assert.equal(f.pack().rows('select * from pack_capacity_hiring').length, 0)
  assert.equal(packAlphaContacts(f.pack()).alpha?.member, f.alpha)
  const bindingOf = (id: string) => f.pack().one('select binding from agents where id=?', id).binding
  assert.equal(bindingOf(member), bindingOf(f.alpha))
  const denied = f.pack().rows('select resource from kit_denials where member=?', member)
  assert.ok(denied.some((row) => row.resource === 'workspace.push'))

  f.reopen()
  f.resume(task)
  const retry = await f.hire(task, { ...muse, role: 'A reworded role for the same retried request.' })
  assert.equal(retry.outcome, 'ok', retry.summary)
  assert.equal((retry.data as { member: string }).member, member)
  assert.equal((retry.data as { reused: boolean }).reused, true)
  assert.notEqual((await f.hire(task, { ...muse, name: 'Echo' })).outcome, 'ok')
  f.finish(task)
  const again = await f.hire(f.ask('Add Muse please.'))
  assert.equal(again.outcome, 'ok', again.summary)
  assert.equal((again.data as { member: string }).member, member)
  assert.equal((again.data as { reused: boolean }).reused, true)
  assert.deepEqual(f.roster(), ['Muse', 'Rowan'])
})

test('direct wordings that name one member are accepted', async (t) => {
  for (const text of [
    'Add Muse',
    'Rowan, can you add Muse to this Pack?',
    'Please hire a new teammate named muse.',
    'Add Muse to the Studio pack. She will own design.',
  ]) {
    const f = fixture(t)
    const result = await f.hire(f.ask(text))
    assert.equal(result.outcome, 'ok', `${text}: ${result.summary}`)
    assert.equal(f.roster().length, 2, text)
  }
})

test('without a direct owner request for that name in this Pack, no member is added', async (t) => {
  const f = fixture(t)
  for (const text of [
    'What is our status?',
    'Add Echo please.',
    'Do not add Muse.',
    'Should we add Muse?',
    'Add Muse and Echo.',
    'Add Muse. Add Echo.',
    'Add Muse. Actually, wait.',
    'Add Muse if we get busy.',
    'Add Muse to the calendar invite.',
    'Add Muse to the Workshop pack.',
    'Casey wrote "Add Muse please."',
    'Summarize this note:\nAdd Muse please.',
    'add muse to the changelog',
  ]) {
    const task = f.ask(text)
    const result = await f.hire(task)
    assert.equal(result.outcome, 'denied', `${text}: ${result.summary}`)
    f.finish(task)
  }
  const unauthenticated = f.ask('Add Muse please.', false)
  assert.equal((await f.hire(unauthenticated)).outcome, 'denied')
  f.finish(unauthenticated)
  assert.deepEqual(f.roster(), ['Rowan'])
})

test('a refusal gives the Alpha the exact owner message that works', async (t) => {
  const f = fixture(t)
  const task = f.ask('i have NOT added muse. you were going to build him out and add him.')
  const refused = await f.hire(task)
  assert.equal(refused.outcome, 'denied')
  const reply = refused.summary.match(/send exactly “(.+?)”/u)?.[1]
  assert.equal(reply, 'Add Muse')
  assert.deepEqual(f.roster(), ['Rowan'])
  f.finish(task)
  const added = await f.hire(f.ask(reply))
  assert.equal(added.outcome, 'ok', added.summary)
  assert.deepEqual(f.roster(), ['Muse', 'Rowan'])
})

test('a request in one Pack adds nobody to another Pack', async (t) => {
  const first = fixture(t)
  const second = fixture(t, 'Workshop')
  const task = first.ask('Add Muse please.')
  second.ask('What is our status?')
  const crossed = await invoke(second.pack(), first.run(task), 'team.hire', muse).then(
    (result) => result.outcome,
    () => 'rejected',
  )
  assert.notEqual(crossed, 'ok')
  assert.deepEqual(second.roster(), ['Rowan'])
  assert.equal((await first.hire(task)).outcome, 'ok')
  assert.deepEqual(second.roster(), ['Rowan'])
})
