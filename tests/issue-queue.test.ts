import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { startIssueBatch, refreshIssueBatch, serialIssueBatchView } from '../runtime/issue-batches.ts'

test('queue polls keep one observation per issue and record simultaneous activity together', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'issue-queue-'))
  const p = new Pack(dir, randomUUID(), 'Fixture')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Tally', 'Triage', 'T', binding)
  p.agent('Bolt', 'Code fixes', 'B', binding)
  const lead = p.tx(() => p.message(thread, '/goal Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const repository = 'org/wolfpack'
  const first = { url: `https://github.com/${repository}/issues/1`, title: 'First fix', state: 'OPEN' }
  const second = { url: `https://github.com/${repository}/issues/2`, title: 'Second fix', state: 'OPEN', labels: ['needs-decision'] }
  const page = (...issues: (typeof first & { labels?: string[] })[]) => ({ repository, configuredRepository: repository, total: issues.length, next: null, issues })
  const signal = new AbortController().signal
  await startIssueBatch(p, p.tx(() => p.claim())!, signal, async () => page(first, second))
  const rows = () => serialIssueBatchView(p)
  const activity = () => p.rows("select body from events where kind='github_activity' order by rowid")
    .map(event => JSON.parse(event.body))
  assert.equal(activity().length, 1)
  assert.equal(rows()[1].queueState, 'Needs decision')
  const pr = { ...first, triage: { closingPulls: [{ url: `https://github.com/${repository}/pull/9`, state: 'OPEN', base: 'main' }] } }
  const batch = () => p.one('select * from issue_batches where task=?', lead)
  const poll = () => refreshIssueBatch(p, batch(), signal, async () => page(pr, { ...second, labels: ['blocked'] }), async () => 'Waiting for checks')
  await poll()
  assert.equal(rows()[1].queueState, 'Held')
  assert.equal(rows().length, 2)
  assert.equal(rows().filter(row => row.closedAt).length, 0)
  assert.match(rows()[0].queueDetail!, /pull\/9/)
  assert.equal(activity().length, 2)
  assert.deepEqual(activity().at(-1).changes.map(({ url, state }: {url: string; state: string}) => [url, state]),
    [[first.url, 'Waiting'], [second.url, 'Held']])
  const observed = rows().map(row => row.queueObserved)
  await poll()
  assert.equal(activity().length, 2)
  assert.deepEqual(rows().map(row => row.queueObserved), observed)
  await refreshIssueBatch(p, batch(), signal, async (_cursor, _repository, _signal, number) =>
    number === 1 ? page({ ...first, state: 'CLOSED' }) : page(second))
  assert.equal(rows().filter(row => row.closedAt).length, 1)
  assert.equal(rows()[0].queueState, 'Closed')
  assert.equal(activity().length, 3)
  assert.ok(activity().at(-1).changes.some(({url, state}: {url: string; state: string}) =>
    url === first.url && state === 'Closed'))
})
