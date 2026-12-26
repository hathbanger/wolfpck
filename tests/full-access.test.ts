import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fullAccess, fullAccessRun, registerFullAccess, setFullAccess } from '../runtime/full-access.ts'

const run = { actor: 'agent', run: 'run', session: 'session' }
// Stands in for the one query: returns a row only when the run holds an owner app message.
const pack = (fromOwnerApp: boolean) => ({ rows: () => (fromOwnerApp ? [{ 1: 1 }] : []) }) as never

test(
  'full access is off until switched on, and only the owner app message gets it',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'full-access-'))
    t.after(() => {
      registerFullAccess(undefined)
      rmSync(dir, { recursive: true, force: true })
    })
    registerFullAccess(join(dir, 'full-access.json'))
    assert.equal(fullAccess().enabled, false)
    assert.equal(fullAccessRun(pack(true), run), false)
    assert.throws(() => setFullAccess('yes'))
    setFullAccess(true)
    assert.equal(fullAccessRun(pack(true), run), true)
    assert.equal(fullAccessRun(pack(false), run), false)
    assert.equal(fullAccessRun(pack(true), { ...run, scheduled: true }), false)
    assert.equal(fullAccessRun(pack(true), { ...run, actor: 'owner' }), false)
    setFullAccess(false)
    assert.equal(fullAccessRun(pack(true), run), false)
  },
)
