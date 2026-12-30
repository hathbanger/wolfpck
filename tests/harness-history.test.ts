import assert from 'node:assert/strict'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { compare, deployments, reference } from '../scripts/harness-history.ts'
import { serverEnv, wolfpackd } from './fixtures/wolfpackd.ts'

test('a real ready server records its build, including the build already live at midnight', async (t) => {
  const { root } = await wolfpackd(t, { ...serverEnv, WOLFPACK_COMMIT: 'abcd12345678' })
  const file = join(root, 'server', 'deployments.jsonl')
  // The file exists a moment before its first line is written.
  const written = () => (existsSync(file) ? deployments(root, 0, Date.now() + 1) : [])
  for (let i = 0; i < 200 && !written().length; i++) await delay(50)
  const [start] = written()
  assert.equal(start.commit, 'abcd12345678')
  const from = start.at + 1
  for (const [at, commit] of [
    [from + 1, 'def1234'],
    [from + 2, 'abcd12345678'],
    [from + 3, 'outside'],
  ])
    appendFileSync(file, JSON.stringify({ at, commit, dirty: false }) + '\n')
  assert.deepEqual(
    deployments(root, from, from + 3).map((row) => row.commit),
    [start.commit, 'def1234', start.commit],
  )
  assert.deepEqual(
    deployments(root, from + 1, from + 2).map((row) => row.commit),
    ['def1234'],
  )
})

function day(from: number, commit: string, jobs: number) {
  return {
    from,
    to: from + 86400000,
    collected: Date.now(),
    builds: [{ at: from, commit, source: 'ready' as const, dirty: false }],
    cards: { harness: { 'Jobs the owner started': jobs, rate: 40 }, care: { score: {} }, workshop: {}, permission: {} },
  }
}
test('comparisons enforce equal disjoint windows, report both volumes and reject ambiguous commit prefixes', () => {
  const a = day(0, 'abcdef1234', 120),
    b = day(a.to, 'abcdef1432', 23),
    c = day(b.to, '2222222', 45)
  assert.equal(reference([a, b], '1970-01-01', c), a)
  assert.equal(reference([a, b], 'abcdef14', c), b)
  assert.throws(() => reference([a, b], 'abcdef1', c), /Ambiguous/)
  assert.throws(() => compare(a, a), /overlapping/)
  assert.throws(() => compare(a, { ...b, to: b.to + 1 }), /equal-length/)
  assert.ok(compare(a, b).rows.every((row) => row.beforeOwnerJobs === 120 && row.afterOwnerJobs === 23))
  a.builds[0].dirty = true
  assert.equal(reference([a], 'abcdef12', c), undefined)
})
