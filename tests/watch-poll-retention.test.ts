import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { migrations } from '../runtime/migrations.ts'
import { tempPack } from './fixtures/pack.ts'
import { ownerPrincipal, type invoke } from '../runtime/toolkit/host.ts'
import { manageWatches, dispatchWatch, runWatchCheck, prunePollTasks, sweepPollTasks } from '../runtime/github-watches.ts'

test('finished GitHub poll checks beyond the latest 20 per watch are pruned with their roots unless something references them', async (t) => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-poll-retention-')))
  const p = new Pack(path, randomUUID(), 'Retention')
  t.after(() => { p.db.close(); rmSync(path, { recursive: true, force: true }) })
  const member = p.one('select owner from threads where id=?',
    p.agent('Tally', 'Watches PRs', 'T', { provider: 'ollama', model: 'fixture' })).owner
  const pr = { number: 7, kind: 'pull_request', url: 'https://github.com/org/repo/pull/7', title: 'PR 7', labels: [], state: 'OPEN', baseBranch: 'main',
    tracking: { ci: 'PENDING', draft: false, head: '7'.repeat(40), linked: [], review: '', reviews: 0, comments: 0, mergeable: 'MERGEABLE',
      failed: [], assignees: [], threads: 0, latestInline: null, checks: [{ name: 'unit', state: 'PENDING' }] } }
  const lookup = async () => ({ issues: [pr], configuredRepository: 'org/repo' })
  const read: typeof invoke = async (_p, principal) => {
    principal.guard()
    return { id: randomUUID(), outcome: 'ok', summary: 'OK', data: await lookup(), provenance: [], artifacts: [], next: null }
  }
  const c = ownerPrincipal(p, member)
  const watch = ((await manageWatches(p, c, { action: 'start', target: '#7' }, lookup, c.guard)).watches[0] as unknown as { watchId: string }).watchId
  const polls: string[] = []
  for (let i = 0; i < 30; i++) {
    const task = dispatchWatch(p, Date.now(), watch)!
    polls.push(task)
    p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    await runWatchCheck(p, p.one('select * from tasks where id=?', task), new AbortController().signal, read)
    if (i === 0) p.run('insert into task_pauses values(?)', task)
  }
  const checks = () => p.one('select count(*) n from github_watch_checks where watch=?', watch).n
  const pollRoots = () => p.one("select count(*) n from roots where objective like 'Check GitHub #%'").n
  assert.ok(checks() < 30, 'dispatch already prunes older finished polls')
  while (prunePollTasks(p)) {}
  assert.equal(checks(), 21)
  assert.equal(pollRoots(), 21)
  assert.ok(p.rows('select 1 from tasks where id=?', polls[0]).length, 'a referenced poll task is kept')
  assert.ok(!p.rows('select 1 from tasks where id=?', polls[1]).length)
  assert.equal(p.one('select count(*) n from segments s left join tasks t on t.id=s.task where s.task is not null and t.id is null').n, 0)
  for (const task of polls.slice(-20)) assert.ok(p.rows('select 1 from github_watch_checks where task=?', task).length)
  assert.ok(dispatchWatch(p, Date.now(), watch), 'the watch keeps polling')

  const newest = p.one('select task from github_watch_checks where watch=? order by rowid desc limit 1 offset 1', watch).task
  const older = p.rows("select x.task,s.id run from github_watch_checks x join segments s on s.task=x.task where x.task not in (?,?) and s.id is not null", polls[0], newest)
  for (const { task, run } of older) {
    p.run("insert into outside_content(task,source,origin,at) values(?,'github','https://github.com/org/repo/issues',1)", task)
    p.run("insert into kit_exposure values(?,?,'github.issues',0)", run, member)
  }
  p.run('insert into subscription_recovery_tasks select task,? from github_watch_checks where task is not null', '{}')
  p.run("update tasks set state='completed' where id in (select task from github_watch_checks)")
  const all = checks()
  p.run("update github_watches set status='paused' where id=?", watch)
  for (let i = 0; i < 40; i++) prunePollTasks(p, 20, 2)
  assert.equal(checks(), all, 'a paused watch can resume, so it keeps the same history as a running one')
  p.run("update github_watches set status='watching' where id=?", watch)
  for (let i = 0; i < 40; i++) prunePollTasks(p, 20, 2)
  assert.equal(checks(), all, 'resuming loses nothing')
  const signalled = older.at(-1)!.task
  p.run("insert into watch_signals(watch,key,reason,subject,head,state,source,at,outcome,task) values(?,'receipt','checks','','h','pass','webhook',1,'observed',?)", watch, signalled)
  p.run("update github_watches set status='finished' where id=?", watch)
  // More kept polls than one batch holds must not stop the sweep.
  for (const { task } of older.slice(0, 5)) p.run('insert into task_pauses values(?)', task)
  for (let i = 0; i < 40; i++) prunePollTasks(p, 20, 2)
  assert.equal(checks(), 7, 'the last poll and the six that something still refers to')
  const kept = new Set([polls[0], ...older.slice(0, 5).map((row) => row.task)])
  for (const { task, run } of older) {
    assert.equal(p.rows('select 1 from kit_exposure where context=?', run).length, kept.has(task) ? 1 : 0)
    assert.equal(p.rows('select 1 from outside_content where task=?', task).length, kept.has(task) ? 1 : 0)
  }
  assert.equal(p.rows('select 1 from tasks where id=?', signalled).length, 0)
  assert.equal(p.one("select task from watch_signals where key='receipt'").task, signalled, 'the signal receipt outlives its check')
  const now = Date.now() + 120000
  p.run('delete from task_pauses')
  sweepPollTasks(p, now)
  const between = checks()
  assert.equal(sweepPollTasks(p, now + 1000), 0)
  assert.equal(checks(), between, 'at most one sweep a minute')
  sweepPollTasks(p, now + 61000)
  assert.equal(checks(), 1)
})

test('compacting access lineage keeps every row and the checks that read it', (t) => {
  const f = tempPack(t, { agents: ['Ash'] })
  const { p } = f
  const member = p.one('select id from active_agents').id
  p.db.exec('pragma legacy_alter_table=on; alter table kit_exposure rename to current; pragma legacy_alter_table=off')
  p.db.exec('create table kit_exposure(context TEXT,member TEXT,resource TEXT,epoch INTEGER NOT NULL,PRIMARY KEY(context,member,resource,epoch))')
  p.run('insert into kit_epoch values(?,?,2)', member, 'kit')
  const rows = [['old', member, 'kit', 1], ['new', member, 'kit', 2], ['new', member, 'other', 0]]
  for (const row of rows) p.run('insert into kit_exposure values(?,?,?,?)', ...row)
  migrations['compact-access-lineage'].up(p)
  const reopened = f.reopen()
  assert.deepEqual(
    reopened.rows('select context,member,resource,epoch from kit_exposure order by context desc,resource').map((row) => Object.values(row)),
    rows,
  )
  assert.deepEqual(reopened.rows('select context from expired_context').map((row) => row.context), ['old'])
  assert.throws(() => reopened.run('insert into kit_exposure values(?,?,?,?)', ...rows[0]), /UNIQUE/)
})

test('access lineage with an empty value stays as it was and the Pack still opens', (t) => {
  const f = tempPack(t, { agents: ['Ash'] })
  const { p } = f
  p.db.exec('pragma legacy_alter_table=on; alter table kit_exposure rename to current; pragma legacy_alter_table=off')
  p.db.exec('create table kit_exposure(context TEXT,member TEXT,resource TEXT,epoch INTEGER NOT NULL,PRIMARY KEY(context,member,resource,epoch))')
  p.run("insert into kit_exposure values(null,'m','kit',1),('run','m','kit',2)")
  migrations['compact-access-lineage'].up(p)
  assert.deepEqual(
    f.reopen().rows('select context,epoch from kit_exposure order by epoch').map((row) => Object.values(row)),
    [[null, 1], ['run', 2]],
  )
})
