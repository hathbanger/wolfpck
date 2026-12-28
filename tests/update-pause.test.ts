import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { steerConversationWork, trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { pauseForUpdate, restartLimit } from '../runtime/restart-recovery.ts'
import { Pack } from '../runtime/store.ts'
import { recoveryHandoff } from '../runtime/subscription-recovery.ts'
import { exited, launch, serverEnv, wolfpackd } from './fixtures/wolfpackd.ts'

function pack(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolf-update-pause-'))
  const p = new Pack(dir, uuid(), 'Update fixture')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Ash', 'Works', 'A', { provider: 'ollama', model: 'fixture' })
  const state = (task: string) => String(p.one('select state from tasks where id=?', task).state)
  const activity = (row: Record<string, any>, tool: string, outcome: string) => {
    const run = uuid(),
      id = uuid()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, row.id, '{}')
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence)
        values(?,'agent',?,'default',?,?,?,?,'native',0,?,?,'[]')`,
      id,
      row.owner,
      thread,
      run,
      row.root,
      tool,
      Date.now(),
      outcome,
    )
    return id
  }
  return { p, thread, state, activity }
}

const reply = {
  type: 'text/event-stream',
  content:
    'data: ' +
    JSON.stringify({
      id: 'fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture',
      choices: [
        { index: 0, delta: { role: 'assistant', content: 'Finished after the update.' }, finish_reason: 'stop' },
      ],
    }) +
    '\n\ndata: [DONE]\n\n',
}
const until = async (check: () => boolean, what: string) => {
  for (let n = 0; n < 400; n++) {
    if (check()) return
    await new Promise((done) => setTimeout(done, 25))
  }
  assert.fail('Timed out: ' + what)
}

test('an update pauses work between steps and the queue finishes it afterwards', { timeout: 30_000 }, async (t) => {
  const { p, thread, state } = pack(t)
  let calls = 0
  const engine = new Engine(new Set([p]), async (operation) => {
    if (operation !== 'provider') throw Error('Unexpected ' + operation)
    if (++calls === 1) return new Promise(() => {})
    return reply
  })
  const task = p.message(thread, 'Reply in plain text. Use no tools.')
  engine.tick()
  await until(() => calls === 1, 'the first model call')
  engine.pauseForUpdate()
  assert.equal(state(task), 'queued')
  await until(() => engine.inFlight === 0, 'the paused attempt to stop')
  assert.equal(state(task), 'queued')
  engine.tick(false)
  assert.equal(engine.inFlight, 0, 'nothing starts while the update holds new work')
  assert.equal(p.rows("select 1 from events where task=? and kind='error'", task).length, 0)
  engine.tick()
  await until(() => state(task) === 'completed', 'the work to finish')
  const said = p.rows(
    "select json_extract(body,'$.text') text from events where task=? and kind='text' and author!='owner'",
    task,
  )
  assert.deepEqual(
    said.map((row) => row.text),
    ['Finished after the update.'],
  )
})

test('work in the middle of a step, or with an unconfirmed action, is never paused', (t) => {
  const { p, thread, state, activity } = pack(t)
  const task = p.message(thread, 'Post the release notes.')
  const row = p.claim()! as any
  const call = activity(row, 'github.issue_update', 'running')
  assert.equal(pauseForUpdate(p, row), false)
  assert.equal(state(task), 'running')
  p.run("update kit_activity set outcome='unknown' where id=?", call)
  assert.equal(pauseForUpdate(p, row), false)
  assert.equal(state(task), 'running')
  p.run("update kit_activity set outcome='ok' where id=?", call)
  assert.equal(pauseForUpdate(p, row), true)
  assert.equal(state(task), 'queued')
  assert.equal(pauseForUpdate(p, row), false, 'a paused attempt is not paused twice')
})

test('a teammate whose command never reported back does not keep the others running', (t) => {
  const { p, thread, state, activity } = pack(t)
  const side = p.agent('Birch', 'Works', 'B', { provider: 'ollama', model: 'fixture' })
  const task = p.message(thread, 'Post the release notes.')
  const lead = p.claim()! as any
  const helper = p.message(side, 'Check the release notes.')
  const row = p.claim()! as any
  assert.equal(row.id, helper)
  p.run('update tasks set root=?,parent=? where id=?', lead.root, task, helper)
  row.root = lead.root
  const stuck = activity(lead, 'computer.terminal', 'running')
  assert.equal(pauseForUpdate(p, lead), false)
  assert.equal(pauseForUpdate(p, row), true, 'a teammate mid-command holds up only itself')
  const again = { ...(p.claim()! as any), root: lead.root }
  assert.equal(again.id, helper)
  p.run("update kit_activity set outcome='unknown' where id=?", stuck)
  assert.equal(pauseForUpdate(p, lead), false)
  const own = activity(again, 'github.issue_update', 'unknown')
  assert.equal(pauseForUpdate(p, again), false, 'its own unconfirmed action still counts')
  p.run("update kit_activity set outcome='ok' where id=?", own)
  assert.equal(pauseForUpdate(p, again), true)
  assert.equal(state(helper), 'queued')
  assert.equal(state(task), 'running')
})

test('an owner message the agent has not read keeps the whole-job check', (t) => {
  const { p, thread, state, activity } = pack(t)
  const side = p.agent('Birch', 'Works', 'B', { provider: 'ollama', model: 'fixture' })
  const peer = p.one('select owner from app_threads where id=?', side).owner
  const text = 'Post the release notes.'
  const task = p.tx(() => {
    const id = p.message(thread, text)
    trackConversationWork(p, thread, id, text)
    return id
  })
  const row = p.claim()! as any
  activity({ ...row, owner: peer }, 'computer.terminal', 'unknown')
  p.tx(() => steerConversationWork(p, thread, task, 'Mention the new sidebar too.'))
  assert.equal(pauseForUpdate(p, row), false)
  assert.equal(state(task), 'running')
})

test('paused work is told what it already did, and keeps finishing if updates come too often', (t) => {
  const { p, thread, activity } = pack(t)
  const task = p.message(thread, 'Post the release notes.')
  let row = p.claim()! as any
  assert.equal(recoveryHandoff(p, task), '')
  activity(row, 'github.issue_update', 'ok')
  for (let n = 0; n < restartLimit; n++) {
    assert.equal(pauseForUpdate(p, row), true)
    row = p.claim()! as any
    assert.equal(row.id, task)
    assert.match(
      recoveryHandoff(p, task),
      /restart paused this assignment[\s\S]*do not repeat a completed write[\s\S]*github\.issue_update/,
    )
  }
  assert.equal(pauseForUpdate(p, row), false)
})

test(
  'a real server pauses a busy task for an update and finishes it after the restart',
  { timeout: 60_000 },
  async (t) => {
    let calls = 0
    const model = createServer((request, response) => {
      request.resume()
      if (request.method !== 'POST') return void response.writeHead(404).end()
      if (++calls === 1) return
      response.writeHead(200, { 'content-type': reply.type }).end(reply.content)
    })
    await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
    t.after(() => {
      model.closeAllConnections()
      model.close()
    })
    const env = { ...serverEnv, WOLFPACK_OLLAMA_URL: `http://127.0.0.1:${(model.address() as { port: number }).port}` }
    const { root, url, token, command, server } = await wolfpackd(t, env)
    const id = await command('createPack', { name: 'Testing' })
    const p = new Pack(join(root, 'packs'), id, 'Testing')
    t.after(() => p.db.close())
    const drain = async (args: Record<string, unknown>) => {
      const response = await fetch(url + '/v1/desktop/command', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'deploymentDrain', args }),
      })
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      return body.result
    }
    const thread = p.agent('Ash', 'Works', 'A', { provider: 'ollama', model: 'fixture' })
    const task = p.message(thread, 'Reply in plain text. Use no tools.')
    const state = () => p.one('select state from tasks where id=?', task).state
    await until(() => calls === 1, 'the first model call')

    await drain({ mode: 'begin' })
    await new Promise((done) => setTimeout(done, 1000))
    assert.equal(state(), 'running', 'a plain hold waits for the task')
    assert.equal((await drain({ mode: 'status' })).ready, false)
    await drain({ mode: 'begin', pauseAfter: 0 })
    await until(() => state() === 'queued', 'the task to pause')
    let ready = false
    for (let n = 0; n < 100 && !ready; n++) {
      ready = (await drain({ mode: 'status' })).ready
      await new Promise((done) => setTimeout(done, 50))
    }
    assert.ok(ready, 'the server is ready to update')
    assert.equal(calls, 1, 'the paused task does not start again during the update')

    server.child.kill('SIGTERM')
    await exited(server.child)
    const restarted = launch(root, env)
    try {
      await restarted.listening
      await until(() => state() === 'completed', 'the task to finish after the restart')
      const said = p.rows(
        "select 1 from events where task=? and kind='text' and json_extract(body,'$.text')='Finished after the update.'",
        task,
      )
      assert.equal(said.length, 1)
    } finally {
      restarted.child.kill('SIGTERM')
      await exited(restarted.child)
    }
  },
)
