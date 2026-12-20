import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

test('slow Pack statements are aggregated with their query plan and logged once per statement', () => {
  const script = `
    import { mkdtempSync } from 'node:fs'
    import { join } from 'node:path'
    import { tmpdir } from 'node:os'
    import { randomUUID } from 'node:crypto'
    const { Pack, slowQueries } = await import('./runtime/store.ts')
    const p = new Pack(join(mkdtempSync(join(tmpdir(), 'wolfpack-slow-')), 'packs'), randomUUID(), 'Slow')
    for (let i = 0; i < 3; i++) p.rows('with recursive n(x) as (select 1 union all select x+1 from n where x<200000) select count(*) c from n where x>?', i)
    console.log(JSON.stringify(slowQueries()))
  `
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, WOLFPACK_SLOW_SQL_MS: '1' }, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const slow = JSON.parse(run.stdout.trim().split('\n').at(-1)!)
  const entry = slow.find((s: { sql: string }) => s.sql.includes('with recursive n(x)'))
  assert.equal(entry.count, 3)
  assert.ok(entry.maxMs >= 1 && entry.totalMs >= entry.maxMs)
  assert.ok(entry.plan.length > 0)
  const logged = run.stderr.split('\n').filter(l => l.includes('"sql.slow"') && l.includes('with recursive n(x)'))
  assert.equal(logged.length, 1)
})
