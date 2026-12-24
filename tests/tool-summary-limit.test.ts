import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { KitError } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const repo = 'example/console'

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tool-summary-')))
  const packs = join(dir, 'profile', 'packs')
  mkdirSync(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'Summary fixture')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const checkout = managedHomebase(packs, p.id)
  mkdirSync(checkout, { recursive: true })
  saveWorkspace(
    p,
    'Summary fixture',
    resolveWorkspace({ homebase: checkout }, packs, { path: checkout, repository: repo }).settings,
  )
  const thread = p.agent('Reviewer', 'Review', 'W', { provider: 'ollama', model: 'fixture' })
  const task = p.tx(() => p.message(thread, 'Review the pull request'))
  const run = randomUUID()
  p.run("update tasks set state='running' where id=?", task)
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, task)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
  // A tool that fails with the given explanation, counting how often it actually ran.
  const state = { attempts: 0 }
  const call = (message: string) =>
    invoke(p, c, 'github.repository', { action: 'workflows' }, undefined, undefined, false, undefined, {
      async resolveRemotes() {
        state.attempts++
        throw new KitError('failed', message)
      },
      async connect() {
        assert.fail('The provider must not be reached')
      },
      async readJobLog() {
        assert.fail('The provider must not be reached')
      },
    })
  const recorded = () => p.one("select detail from kit_integrations where tool='github.repository'").detail
  const calls = () => p.rows('select id,outcome from kit_activity where run=?', run)
  return { call, recorded, calls, state }
}

const explanation = (length: number) => 'Start of the failure. '.padEnd(length - 14, 'x') + ' Then do this.'

test('a tool summary within 600 characters is returned and recorded unchanged', async (t) => {
  const { call, recorded } = fixture(t)
  const message = explanation(600)
  assert.equal(message.length, 600)
  const result = await call(message)
  assert.equal(result.outcome, 'failed')
  assert.equal(result.summary, message)
  assert.equal(recorded(), message)
})

test('an overlong tool summary is shortened once and the run keeps going', async (t) => {
  const { call, recorded, calls, state } = fixture(t)
  for (const length of [601, 5000]) {
    const message = explanation(length)
    const result = await call(message)
    assert.equal(result.outcome, 'failed')
    assert.equal(result.summary, message.slice(0, 599) + '…')
    assert.equal(recorded(), result.summary)
    assert.deepEqual(
      calls()
        .filter((row) => row.id === result.id)
        .map((row) => row.outcome),
      ['failed'],
    )
  }
  assert.equal(calls().length, 2)
  assert.equal(state.attempts, 2)
  assert.equal((await call('Short failure.')).summary, 'Short failure.')
})
