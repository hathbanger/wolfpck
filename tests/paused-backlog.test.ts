import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { setImmediate as turn } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { checkWatchMerge } from '../runtime/apps/watch-merge.ts'
import { Engine } from '../runtime/engine.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { mergeFor, readPlainly } from './fixtures/owner-reader.ts'
import { tempPack } from './fixtures/pack.ts'

const repo = 'example/demo'

function backlog(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Tally'] })
  const thread = threads.Tally
  const batch = p.message(thread, 'Close all open issues one at a time and merge into main.')
  p.run("update tasks set state='waiting_for_teammate' where id=?", batch)
  p.run("insert into issue_batches values(?,'/moved',?,'closed','main',1,null)", batch, repo)
  const { owner } = p.one('select owner from tasks where id=?', batch)
  p.run('insert into serial_issue_batches values(?,?)', batch, owner)
  return { p, thread, batch, owner, pause: (paused: boolean) => p.tx(() => p.setTaskPaused(batch, paused)) }
}

test('a paused backlog is not worked on until it resumes', async (t) => {
  const f = backlog(t)
  const engine = new Engine(new Set([f.p]), async () => assert.fail('No provider call is needed'))
  const checked = async () => {
    engine.tick()
    while (engine.inFlight) await turn()
    return f.p.one('select next_check from issue_batches where task=?', f.batch).next_check > 1
  }
  f.pause(true)
  assert.equal(await checked(), false)
  f.pause(false)
  assert.equal(await checked(), true)
})

function backlogPull(t: TestContext) {
  const f = backlog(t)
  f.p.run('update pack_workspace set repository=? where id=1', repo)
  readPlainly(f.p)
  const watch = uuid()
  const state = { kind: 'pull_request', state: 'OPEN', head: 'a'.repeat(40), baseBranch: 'main', draft: false }
  f.p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,17,?,'[]',?,'watching',0,0)`,
    watch,
    f.owner,
    f.thread,
    repo,
    `https://github.com/${repo}/pull/17`,
    JSON.stringify(state),
  )
  f.p.run('insert into watch_care(watch) values(?)', watch)
  f.p.run("insert into watch_merge(watch,consent,base,detail) values(?,'consent','main','Fixture')", watch)
  f.p.run("insert into serial_issue_batch_watches values(?,?,'consent')", f.batch, watch)
  let looks = 0
  const poll = async () => {
    const row = f.p.one('select * from github_watches where id=?', watch)
    const merged = await checkWatchMerge(
      f.p,
      ownerPrincipal(f.p, f.owner),
      row,
      state,
      AbortSignal.timeout(5000),
      async () => {
        looks++
        throw Error('GitHub is not read any further here')
      },
      async () => async () => assert.fail('Nothing may be changed'),
      async () => repo,
    ).catch(() => false)
    assert.equal(merged, false)
    return f.p.one('select detail from watch_merge where watch=?', watch).detail
  }
  return { ...f, poll, looks: () => looks }
}

test('a pull request of a paused backlog is not merged', async (t) => {
  const f = backlogPull(t)
  f.pause(true)
  assert.match(await f.poll(), /paused/)
  assert.equal(f.looks(), 0)
  f.pause(false)
  assert.doesNotMatch(await f.poll(), /paused/)
  assert.equal(f.looks(), 1, 'it goes on after the pause')
})

for (const [number, merges] of [
  [17, true],
  [18, false],
] as const)
  test(`ordering the merge of #${number} during the pause ${merges ? 'releases' : 'does not release'} #17`, async (t) => {
    const f = backlogPull(t)
    f.pause(true)
    const text = `Merge https://github.com/${repo}/pull/${number} into main when ready.`
    const order = f.p.one('select * from tasks where id=?', f.p.message(f.thread, text))
    if (merges) assert.match((await mergeFor(f.p, order, '#17'))!.text, /Merge when ready is on/)
    else assert.equal(await mergeFor(f.p, order, '#17'), undefined)
    const detail = await f.poll()
    if (merges) assert.doesNotMatch(detail, /paused/)
    else assert.match(detail, /paused/)
    assert.equal(f.looks(), merges ? 1 : 0)
    assert.equal(f.p.rows('select 1 from task_pauses where task=?', f.batch).length, 1, 'the backlog stays paused')
  })
