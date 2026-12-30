import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { invoke } from '../runtime/toolkit/host.ts'
import { buildPackSnapshot, snapshotMain } from '../runtime/snapshot-build.ts'
import { snapshotEvents } from '../runtime/snapshot-events.ts'
import { oracleBase } from '../runtime/oracle/store.ts'
import { ideaById } from '../runtime/oracle/map.ts'
import { oracleFixture } from './fixtures/oracle.ts'

const secret = 'MOONBEAM'

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : [],
  )
}

test('nothing said to an Oracle reaches the Pack’s files, its snapshot or its wolves’ reading tools', async (t) => {
  const f = oracleFixture(t)
  f.store.message(f.thread, `Think about ${secret}`, true)
  await invoke(f.store, f.strategist, 'oracle.change', { action: 'add', name: secret, summary: secret })
  await invoke(f.store, f.strategist, 'pack.query', { sql: `select '${secret}' word` })
  await invoke(f.store, f.strategist, 'memory.search', { query: secret })
  await invoke(f.store, f.strategist, 'knowledge.search', { query: secret })
  assert.ok(ideaById(f.store, f.idea.id))

  f.store.db.exec('pragma wal_checkpoint(truncate)')
  const oracles = oracleBase(f.host)
  const holds = (path: string) => readFileSync(path).includes(secret)
  assert.ok(filesUnder(oracles).some(holds), 'the Oracle has it')
  assert.deepEqual(filesUnder(f.host.dir).filter(holds), [], 'the Pack’s folder does not')
  assert.doesNotMatch(
    JSON.stringify(buildPackSnapshot(f.host, true, snapshotMain(f.host, undefined, undefined), snapshotEvents())),
    new RegExp(secret),
  )

  const bolt = f.running(f.host, f.host.message(f.threads.Bolt, 'Look around', true))
  for (const [tool, input] of [
    ['memory.search', { query: secret }],
    ['knowledge.search', { query: secret }],
    ['knowledge.guide', {}],
    ['toolkit.list', {}],
    ['pack.query', { sql: 'select id,name from agents' }],
    ['pack.query', { sql: 'select body from events' }],
  ] as const) {
    const answer = await invoke(f.host, bolt, tool, input)
    assert.doesNotMatch(JSON.stringify([answer.data, answer.provenance]), new RegExp(`${secret}|Sage`), tool)
  }
})
