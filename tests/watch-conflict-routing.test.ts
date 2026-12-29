import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal, type invoke } from '../runtime/toolkit/host.ts'
import { manageWatches, dispatchWatch, runWatchCheck } from '../runtime/github-watches.ts'

async function fixture(t: { after: (fn: () => void) => void }, options: Record<string, unknown> = {}) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-conflict-')))
  const p = new Pack(path, randomUUID(), 'Conflicts')
  t.after(() => {
    p.db.close()
    rmSync(path, { recursive: true, force: true })
  })
  const member = p.one(
    'select owner from threads where id=?',
    p.agent('Tally', 'Watches PRs', 'T', { provider: 'ollama', model: 'fixture' }),
  ).owner
  const tracking = {
    ci: 'SUCCESS',
    draft: false,
    head: '1'.repeat(40),
    linked: [],
    review: '',
    reviews: 0,
    comments: 0,
    mergeable: 'MERGEABLE',
    failed: [] as string[],
    assignees: [],
    threads: 0,
    latestInline: null,
    checks: [],
  }
  const pr = {
    number: 41,
    kind: 'pull_request',
    url: 'https://github.com/org/repo/pull/41',
    title: 'PR 41',
    labels: [],
    state: 'OPEN',
    baseBranch: 'main',
    tracking,
  }
  const lookup = async () => ({ issues: [pr], configuredRepository: 'org/repo' })
  const read: typeof invoke = async (_p, principal) => {
    principal.guard()
    return {
      id: randomUUID(),
      outcome: 'ok',
      summary: 'OK',
      data: await lookup(),
      provenance: [],
      artifacts: [],
      next: null,
    }
  }
  const c = ownerPrincipal(p, member)
  const started = await manageWatches(p, c, { action: 'start', target: '#41', ...options }, lookup, c.guard)
  const watch = (started.watches[0] as { watchId?: string }).watchId!
  const poll = async (mergeable: string) => {
    tracking.mergeable = mergeable
    const task = dispatchWatch(p, Date.now(), watch)
    if (!task) return
    p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    await runWatchCheck(p, p.one('select * from tasks where id=?', task), new AbortController().signal, read)
  }
  const alerts = () =>
    p.one("select count(*) n from events where kind='text' and body like '%merge conflicts need resolution%'").n
  const care = () => p.rows('select * from watch_care where watch=?', watch)
  const repairs = () =>
    [...p.rows('select * from tasks'), ...p.rows('select * from events')].filter((row) =>
      /merge conflicts?/i.test(JSON.stringify(row)),
    ).length
  return { p, poll, alerts, care, repairs, tracking }
}

test('unknown mergeability cannot wake a completed repair waiting on the same CI and conflict', async (t) => {
  for (const change of ['cleared', 'new failure', 'new revision']) {
    const f = await fixture(t, { care: true })
    f.tracking.ci = 'FAILURE'
    f.tracking.failed = ['contract']
    await f.poll('CONFLICTING')
    const first = f.care()[0].task
    assert.ok(first)
    f.p.run("update tasks set state='completed' where id=?", first)
    f.p.run("update watch_repair_rounds set missing='access',dependency='staging access' where task=?", first)
    f.p.run("update watch_care set disposition='waiting',next_work=0 where task=?", first)
    for (const state of ['UNKNOWN', 'UNKNOWN', 'CONFLICTING']) {
      await f.poll(state)
      assert.equal(JSON.parse(f.p.one('select snapshot from github_watches').snapshot).mergeable, state)
      assert.equal(f.care()[0].task, first, 'hold through ' + state)
    }
    if (change === 'new failure') f.tracking.failed.push('lint')
    if (change === 'new revision') f.tracking.head = '2'.repeat(40)
    await f.poll(change === 'cleared' ? 'MERGEABLE' : 'UNKNOWN')
    assert.equal(f.p.one('select count(*) n from watch_repair_rounds').n, 2, change)
    assert.deepEqual(
      f.p.rows('select task from watch_conflict_holds').map((row) => row.task),
      [first],
    )
    assert.doesNotMatch(f.p.one('select input from tasks where id=?', f.care()[0].task).input, /merge conflicts/)
  }
})

for (const strategy of ['scope_review', 'verify_dependency'])
  test('unknown mergeability leaves a due ' + strategy + ' follow-up eligible', async (t) => {
    const f = await fixture(t, { care: true })
    f.tracking.ci = 'FAILURE'
    f.tracking.failed = ['contract']
    await f.poll('CONFLICTING')
    const first = f.care()[0].task
    f.p.run("update tasks set state='completed' where id=?", first)
    f.p.run("update watch_repair_rounds set strategy=?,dependency='staging' where task=?", strategy, first)
    f.p.run("update watch_care set disposition='waiting',next_work=0 where task=?", first)
    await f.poll('UNKNOWN')
    assert.notEqual(f.care()[0].task, first)
    assert.equal(f.p.one('select count(*) n from watch_conflict_holds').n, 0)
  })

test('a conflict goes to the watching agent once and posts no owner update', async (t) => {
  const f = await fixture(t)
  await f.poll('MERGEABLE')
  assert.equal(f.repairs(), 0)
  await f.poll('CONFLICTING')
  assert.equal(f.alerts(), 0)
  assert.equal(f.care().length, 1)
  const queued = f.repairs()
  assert.ok(queued > 0, 'the agent was given the conflict')
  for (const state of ['CONFLICTING', 'UNKNOWN', 'CONFLICTING']) await f.poll(state)
  assert.equal(f.alerts(), 0)
  assert.equal(f.repairs(), queued, 'the same conflict adds no duplicate')
})

for (const [name, options] of [
  ['chosen alerts', { policy: 'all' }],
  ['a notify-only watch', { care: false }],
] as const) {
  test(name + ' still alerts once per conflict', async (t) => {
    const f = await fixture(t, options)
    await f.poll('MERGEABLE')
    for (const state of ['CONFLICTING', 'UNKNOWN', 'CONFLICTING']) await f.poll(state)
    assert.equal(f.care().length, 0)
    assert.equal(f.alerts(), 1)
    await f.poll('MERGEABLE')
    await f.poll('CONFLICTING')
    assert.equal(f.alerts(), 2, 'a later, separate conflict is new')
  })
}
