import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal, type invoke } from '../runtime/toolkit/host.ts'
import { manageWatches, dispatchWatch, runWatchCheck, prunePollTasks } from '../runtime/github-watches.ts'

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
})
