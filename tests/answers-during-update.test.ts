import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { exited, launch, wolfpackd } from './fixtures/wolfpackd.ts'

test(
  'answers given while the server prepares an update are saved, held, and kept across the restart',
  { timeout: 60_000 },
  async (t) => {
    const { root, url, token, command, server } = await wolfpackd(t)
    const id = await command('createPack', { name: 'Testing' })
    const p = new Pack(join(root, 'packs'), id, 'Testing')
    t.after(() => p.db.close())
    const thread = p.agent('Ash', 'Fixture', 'A', { provider: 'ollama', model: 'fixture' })
    const owner = p.one('select owner from threads where id=?', thread).owner
    const ask = (kind = 'input', scope: Record<string, unknown> = { question: 'Raise the revision?' }) => {
      const job = uuid()
      p.run('insert into roots(id,objective) values(?,?)', job, 'Fixture')
      const task = p.task(job, owner, thread, 'Fixture', 'waiting_for_input')
      return { task, card: p.card(p.one('select * from tasks where id=?', task), kind, scope) }
    }
    const assignment = { question: 'Which one?', assignmentQuestion: true, originThread: thread }
    const typed = ask(),
      assigned = ask('input', assignment)
    const picked = ask('choice', { options: [] }),
      dismissed = ask(),
      handoff = ask(),
      chat = ask('input', assignment)

    const drain = await fetch(url + '/v1/desktop/command', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'deploymentDrain', args: { mode: 'begin' } }),
    })
    assert.equal(drain.status, 200)

    const listed = (await command('personalChat', { pack: id, thread, operation: { action: 'read' } })).questions
    assert.deepEqual(
      new Set(listed.map((question: { id: string }) => question.id)),
      new Set([typed, assigned, dismissed, handoff, chat].map((job) => job.card)),
      'a chat lists every question it is waiting on, even during an update',
    )
    await command('answerInput', { pack: id, id: typed.card, version: 1, answer: 'Yes for both' })
    await command('answerInput', { pack: id, id: typed.card, version: 1, answer: 'Yes for both' })
    assert.equal(
      p.one("select count(*) n from events where json_extract(body,'$.request')=?", typed.card).n,
      1,
      'repeating a saved answer records it once',
    )
    await command('answerInput', { pack: id, id: assigned.card, version: 1, answer: 'The first' })
    await command('choice', { pack: id, id: picked.card, version: 1, answer: 'Mine', custom: true })
    await command('choice', { pack: id, id: picked.card, version: 1, answer: 'Mine', custom: true })
    await assert.rejects(command('choice', { pack: id, id: picked.card, version: 1, answer: 'Other', custom: true }))
    await command('cancelCard', { pack: id, id: dismissed.card, version: 1 })
    await command('personalChat', {
      pack: id,
      thread,
      operation: { action: 'answer', id: chat.card, version: 1, text: 'From the CLI' },
    })
    await assert.rejects(
      command('answerInput', { pack: id, id: handoff.card, version: 1, answer: '/delegate-public-issue' }),
      /finishing active work/,
    )
    await assert.rejects(
      command('message', { pack: id, thread, key: uuid(), text: 'New work' }),
      /finishing active work/,
    )
    await assert.rejects(command('answerInput', { pack: id, id: typed.card, version: 1, answer: 'Again' }))

    await new Promise((done) => setTimeout(done, 1200))
    const state = (job: { task: string }) => p.one('select state from tasks where id=?', job.task).state
    const held = [typed, assigned, picked, chat]
    assert.deepEqual(
      held.map(state),
      held.map(() => 'queued'),
      'no answered task starts before the restart',
    )
    assert.deepEqual([state(dismissed), state(handoff)], ['cancelled', 'waiting_for_input'])

    server.child.kill('SIGTERM')
    await exited(server.child)
    const restarted = launch(root)
    try {
      await restarted.listening
      const deadline = Date.now() + 20_000
      while (held.some((job) => state(job) === 'queued') && Date.now() < deadline)
        await new Promise((done) => setTimeout(done, 100))
      assert.notEqual(state(typed), 'queued', 'the answered task continues after the restart')
      assert.equal(JSON.parse(p.one('select answer from cards where id=?', typed.card).answer).answer, 'Yes for both')
    } finally {
      restarted.child.kill('SIGTERM')
      await exited(restarted.child)
    }
  },
)
