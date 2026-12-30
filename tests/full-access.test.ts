import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fullAccess, fullAccessRun, registerFullAccess, setFullAccess } from '../runtime/full-access.ts'
import { tempPack } from './fixtures/pack.ts'

/** A run in the agent's chat, opened by an owner message that came from their signed-in app, or not. */
function chat(t: TestContext, fromOwnerApp: boolean) {
  const { p, threads } = tempPack(t, { agents: ['Bolt'] })
  const session = threads.Bolt
  p.message(session, 'Check the disk', false, undefined, false, undefined, undefined, undefined, {
    peopleOwner: fromOwnerApp,
  })
  const task = p.claim()!
  const run = crypto.randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, session, task.id)
  return (more = {}) => fullAccessRun(p, { actor: 'agent', run, session, ...more })
}

test(
  'full access is off until switched on, and only the owner app message gets it',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'full-access-'))
    t.after(() => {
      registerFullAccess(undefined)
      rmSync(dir, { recursive: true, force: true })
    })
    const [owner, other] = [chat(t, true), chat(t, false)]
    registerFullAccess(join(dir, 'full-access.json'))
    assert.equal(fullAccess().enabled, false)
    assert.equal(owner(), false)
    assert.throws(() => setFullAccess('yes'))
    setFullAccess(true)
    assert.equal(owner(), true)
    assert.equal(other(), false)
    assert.equal(owner({ scheduled: true }), false)
    assert.equal(owner({ actor: 'owner' }), false)
    setFullAccess(false)
    assert.equal(owner(), false)
  },
)
