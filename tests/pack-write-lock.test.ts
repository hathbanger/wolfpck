import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'

test('an engine tick completes queued work after a second connection releases the Pack write lock', { timeout: 8000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-write-lock-'))
  const pack = new Pack(dir, crypto.randomUUID(), 'Write lock fixture')
  const task = pack.message(pack.agent('Fixture agent', 'Fixture', 'F', { provider: 'ollama', model: 'fixture' }), 'Queued work', true)
  const engine = new Engine(new Set([pack]), async () => { throw Error('Unexpected provider call') })
  // Only provider execution is stubbed; the tick claims and finishes a real task.
  t.mock.method(engine, 'run', async (_pack: Pack, claimed: Parameters<Engine['run']>[1]) => {
    try { pack.finish(claimed, 'completed') }
    finally { engine.active.delete(claimed.id) }
  })

  // A separate thread can commit while synchronous SQLite blocks this thread.
  const phase = new Int32Array(new SharedArrayBuffer(4))
  const writer = new Worker(`
    const { DatabaseSync } = require('node:sqlite');
    const { workerData } = require('node:worker_threads');
    const { path, phase } = workerData;
    if (Atomics.wait(phase, 0, 0, 4000) === 'timed-out') throw Error('Engine did not start');
    const db = new DatabaseSync(path);
    try {
      db.exec('BEGIN IMMEDIATE');
      Atomics.store(phase, 0, 2);
      Atomics.notify(phase, 0);
      Atomics.wait(phase, 0, 2, 75);
      db.exec('COMMIT');
    } finally { db.close(); }
  `, { eval: true, workerData: { path: join(pack.dir, 'state.sqlite'), phase } })
  const stopped = once(writer, 'exit')
  t.after(async () => {
    await writer.terminate()
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(pack.one('select state from tasks where id=?', task).state, 'queued')
  await delay(0)
  Atomics.store(phase, 0, 1)
  Atomics.notify(phase, 0)
  assert.notEqual(Atomics.wait(phase, 0, 1, 4000), 'timed-out', 'Fixture writer did not acquire the lock')
  assert.equal(Atomics.load(phase, 0), 2)
  assert.doesNotThrow(() => engine.tick())
  assert.deepEqual(await stopped, [0])
  assert.equal(pack.one('select state from tasks where id=?', task).state, 'completed')
  assert.doesNotThrow(() => engine.tick())
})
