import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { startStream } from '../runtime/workshop/operational-feed.ts'
import { sideFixture } from './fixtures/side-session.ts'

const updated = /Wolfpack was updated since this job was refused or failed at: ([^.]*(?:\.[a-z_][^.]*)*)\. Those/
const missing = { action: 'message', id: randomUUID(), text: 'Look at lint' }
const question = { question: 'Can you steer that session yourself?', answers: ['Yes', 'No'] }

/** A job that was refused, asked nothing, and is queued again. */
async function refusedJob(t: Parameters<typeof sideFixture>[0]) {
  const f = sideFixture(t)
  startStream(f.p)
  const id = f.ask('Keep the importer build green')
  await f.run(async (call, prompt) => {
    assert.doesNotMatch(prompt, updated)
    const refused = await call('work.side', missing)
    assert.notEqual(refused.outcome, 'ok')
    // A read that works says nothing about the action that was refused.
    assert.equal((await call('work.side', { action: 'list' })).outcome, 'ok')
    return 'Wolfpack refused it.'
  })
  const again = () => f.p.run("update tasks set state='queued' where id=?", id)
  const older = () => f.p.run("update segments set manifest=json_set(manifest,'$.build','0000000') where task=?", id)
  const cards = () => f.p.rows("select id from cards where task=? and state='pending'", id).length
  again()
  return { ...f, id, again, older, cards }
}

test('a job continued on a newer version tries what was refused before it asks', async (t) => {
  const f = await refusedJob(t)
  f.older()
  await f.run(async (call, prompt) => {
    assert.equal(prompt.match(updated)?.[1], 'work.side (message)')
    const held = await call('team.ask_owner', question)
    assert.equal(held.outcome, 'ok', held.summary)
    assert.match(held.summary, /^Not posted\..*work\.side \(message\)/)
    assert.equal(f.cards(), 0)
    assert.notEqual((await call('work.side', missing)).outcome, 'ok')
    const asked = await call('team.ask_owner', question)
    assert.equal(asked.outcome, 'ok', asked.summary)
    assert.equal(f.cards(), 1, 'it was refused again, so the question is the owner’s')
    return 'Asked.'
  })
  f.p.run("update cards set state='cancelled' where task=?", f.id)
  f.again()
  await f.run((_, prompt) => {
    assert.doesNotMatch(prompt, updated, 'this version has given its own answer')
    return 'Done.'
  })
})

test('a question that does not depend on the old result is held back only once', async (t) => {
  const f = await refusedJob(t)
  f.older()
  await f.run(async (call) => {
    assert.match((await call('team.ask_owner', question)).summary, /^Not posted/)
    await call('team.ask_owner', question)
    assert.equal(f.cards(), 1)
    return 'Asked.'
  })
})

test('on the same version there is no line and a question is posted at once', async (t) => {
  const f = await refusedJob(t)
  await f.run(async (call, prompt) => {
    assert.doesNotMatch(prompt, updated)
    await call('team.ask_owner', question)
    assert.equal(f.cards(), 1)
    return 'Asked.'
  })
})

test('a refusal that an update cannot lift is not called out of date', async (t) => {
  for (const code of ['owner_hold', 'member_off', 'service', 'unconfirmed']) {
    const f = await refusedJob(t)
    f.older()
    f.p.run('update toolkit_refusals set code=?', code)
    await f.run((_, prompt) => {
      assert.doesNotMatch(prompt, updated, code)
      return 'Done.'
    })
  }
})

test('runs from before versions were recorded count as an earlier version', async (t) => {
  const f = await refusedJob(t)
  f.p.run("update segments set manifest=json_remove(manifest,'$.build') where task=?", f.id)
  await f.run((_, prompt) => {
    assert.match(prompt, updated)
    return 'Done.'
  })
})

test('a call that never fitted its tool, or got through later, is not listed', async (t) => {
  const f = sideFixture(t)
  startStream(f.p)
  const id = f.ask('Keep the importer build green')
  await f.run(async (call) => {
    assert.notEqual((await call('work.side', { action: 'nudge' })).outcome, 'ok')
    assert.notEqual((await call('work.side', missing)).outcome, 'ok')
    // The same call, by its recorded target, as if the session had existed by then.
    await call('work.side', missing)
    return 'Refused.'
  })
  const { last } = f.p.one("select max(rowid) last from kit_activity where tool='work.side'")
  f.p.run("update kit_activity set outcome='ok' where rowid=?", last)
  f.p.run('delete from toolkit_refusals where invocation=(select id from kit_activity where rowid=?)', last)
  f.p.run('delete from toolkit_failures where invocation=(select id from kit_activity where rowid=?)', last)
  f.p.run("update segments set manifest=json_set(manifest,'$.build','0000000') where task=?", id)
  f.p.run("update tasks set state='queued' where id=?", id)
  await f.run((_, prompt) => {
    assert.doesNotMatch(prompt, updated)
    return 'Done.'
  })
})

test('a failed command is named but holds no question back, and a refused one does', async (t) => {
  for (const [tool, code, held] of [
    ['computer.run', 'call', false],
    ['computer.terminal', 'call', false],
    ['computer.run', 'job_scope', true],
  ] as const) {
    const f = await refusedJob(t)
    f.older()
    f.p.run('update kit_activity set tool=? where id in (select invocation from toolkit_failures)', tool)
    f.p.run('update toolkit_refusals set code=?', code)
    f.p.run('update toolkit_failure_inputs set input=?', JSON.stringify({ command: 'npm', args: ['test'] }))
    await f.run(async (call, prompt) => {
      assert.equal(prompt.match(updated)?.[1], tool, code)
      await call('team.ask_owner', question)
      assert.equal(f.cards(), held ? 0 : 1, tool + ' ' + code)
      return 'Asked.'
    })
  }
})
