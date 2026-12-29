import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { dispatchWatch, manageWatches, runWatchCheck } from '../runtime/github-watches.ts'
import { recordReviewVerdict } from '../runtime/review-verdicts.ts'
import type { Pack } from '../runtime/store.ts'
import { agentPrincipal, ownerPrincipal, type invoke } from '../runtime/toolkit/host.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { tempPack } from './fixtures/pack.ts'

const url = 'https://github.com/org/repo/pull/7'
const head = 'a'.repeat(40)
const link = (id: number) => url + '#pullrequestreview-' + id
const far = () => Date.now() + 3_600_000

async function fixture(t: TestContext, care: boolean) {
  const f = tempPack(t, { agents: ['Bolt', 'Iris'] })
  const { p } = f
  const member = (name: 'Bolt' | 'Iris') =>
    p.one('select owner from threads where id=?', f.threads[name]).owner as string
  const tracking = {
    ci: 'SUCCESS',
    draft: false,
    head,
    linked: [],
    review: '',
    reviews: 0,
    comments: 0,
    mergeable: 'MERGEABLE',
    failed: [],
    assignees: [],
    threads: 0,
    latestInline: null,
    checks: [],
  }
  const lookup = async () => ({
    configuredRepository: 'org/repo',
    issues: [
      { number: 7, url, kind: 'pull_request', title: 'PR', labels: [], state: 'OPEN', baseBranch: 'main', tracking },
    ],
  })
  const read: typeof invoke = async () => ({
    id: randomUUID(),
    outcome: 'ok',
    summary: 'OK',
    data: await lookup(),
    provenance: [],
    artifacts: [],
    next: null,
  })
  const c = ownerPrincipal(p, member('Bolt'))
  await manageWatches(p, c, { action: 'start', target: url, care }, lookup, c.guard)
  const watch = p.one('select id from github_watches').id as string
  const poll = async () => {
    const task = dispatchWatch(p, Date.now(), watch)!
    p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    await runWatchCheck(p, p.one('select * from tasks where id=?', task), new AbortController().signal, read)
    p.run('update github_watches set next_at=? where id=?', far(), watch)
  }
  await poll()
  const verdict = (
    id: number,
    value: 'changes' | 'ready' | 'waiting' = 'changes',
    by: 'Bolt' | 'Iris' = 'Iris',
    at = head,
  ) => recordReviewVerdict(p, { review: id, url, link: link(id), head: at, verdict: value, member: member(by) })
  const due = () => p.one('select next_at from github_watches').next_at <= Date.now()
  const jobs = () => p.rows('select t.* from watch_care_jobs j join tasks t on t.id=j.task order by t.rowid')
  const news = () =>
    p.rows(
      "select thread,json_extract(body,'$.text') text from events where json_extract(body,'$.text') like '%asked for changes%'",
    )
  return { ...f, p, member, tracking, watch, poll, verdict, due, jobs, news }
}

test('a teammate’s request for changes starts one repair by the agent that has the PR', async (t) => {
  const f = await fixture(t, true)
  assert.equal(f.jobs().length, 0)
  f.verdict(1)
  assert.equal(f.due(), true, 'the watch is checked at once')
  await f.poll()
  const [job] = f.jobs()
  assert.equal(job.owner, f.member('Bolt'))
  assert.match(job.input, /Iris https:\/\/github\.com\/org\/repo\/pull\/7#pullrequestreview-1/)
  assert.equal(f.news().length, 0)
  f.p.run("update tasks set state='completed' where id=?", job.id)
  f.verdict(1)
  f.p.run('update watch_care set next_work=0')
  await f.poll()
  assert.equal(f.jobs().length, 1, 'the same review never starts a second job')
  f.verdict(2)
  await f.poll()
  assert.equal(f.jobs().length, 2, 'another review on the same commit does')
})

test('a repair the server interrupted is started again for the same review', async (t) => {
  const f = await fixture(t, true)
  f.verdict(1)
  await f.poll()
  f.p.run("update tasks set state='interrupted' where id=?", f.jobs()[0].id)
  f.p.run('update watch_care set next_work=0')
  await f.poll()
  assert.equal(f.jobs().length, 2)
})

test('no repair for the reviewer’s own PR, an older commit, a withdrawn request or another verdict', async (t) => {
  const f = await fixture(t, true)
  f.verdict(1, 'changes', 'Bolt')
  f.verdict(2, 'waiting')
  f.verdict(3, 'ready')
  assert.equal(f.due(), false)
  f.verdict(4, 'changes', 'Iris', 'b'.repeat(40))
  f.verdict(5)
  f.verdict(6, 'ready')
  await f.poll()
  assert.equal(f.jobs().length, 0)
})

test('a managed review that already has its repair does not get a second one', async (t) => {
  const f = await fixture(t, true)
  const root = randomUUID()
  f.p.run('insert into roots(id,objective) values(?,?)', root, 'fix')
  f.p.run(
    'insert into issue_batch_repairs values(?,?,?)',
    f.watch,
    head,
    f.p.task(root, f.member('Bolt'), f.threads.Bolt, 'fix'),
  )
  f.verdict(1)
  await f.poll()
  assert.equal(f.jobs().length, 0)
})

test('without repairs the follower hears once, with the link, and the reviewer does not', async (t) => {
  const f = await fixture(t, false)
  f.p.run('insert into watch_subscribers values(?,?)', f.watch, f.threads.Iris)
  f.p.run('update watch_details set assist=1 where watch=?', f.watch)
  const tasks = () => f.p.one('select count(*) n from tasks where id not in (select task from github_watch_checks)').n
  const before = tasks()
  f.verdict(1)
  assert.equal(f.due(), true)
  await f.poll()
  await f.poll()
  assert.equal(f.jobs().length, 0)
  assert.equal(tasks(), before, 'no other work starts either')
  const told = f.news()
  assert.deepEqual(
    told.map((n) => n.thread),
    [f.threads.Bolt],
  )
  assert.match(
    told[0].text,
    /Iris asked for changes · \[View feedback\]\(https:\/\/github\.com\/org\/repo\/pull\/7#pullrequestreview-1\)/,
  )
})

test('an older problem gets no extra job once the job for a review ends', async (t) => {
  const f = await fixture(t, true)
  Object.assign(f.tracking, { ci: 'FAILURE', failed: ['unit'], checks: [{ name: 'unit', state: 'FAILURE' }] })
  const end = () => {
    const job = f.jobs().at(-1)!
    f.p.run("update tasks set state='completed' where id=?", job.id)
    f.p.run("update watch_care set disposition='waiting',next_work=? where watch=?", far(), f.watch)
  }
  await f.poll()
  assert.equal(f.jobs().length, 1, 'the failing check')
  end()
  f.verdict(1)
  await f.poll()
  assert.equal(f.jobs().length, 2, 'the review')
  end()
  await f.poll()
  await f.poll()
  assert.equal(f.jobs().length, 2)
  f.verdict(2)
  await f.poll()
  assert.equal(f.jobs().length, 3, 'another review still starts one')
  end()
  Object.assign(f.tracking, { failed: ['unit', 'lint'] })
  await f.poll()
  assert.equal(f.jobs().length, 4, 'and so does another failing check')
})

test('publishing a review saves its verdict once with the commit GitHub confirmed', async (t) => {
  const f = await fixture(t, true)
  const { p } = f
  const start = (thread: string) => {
    const id = p.message(thread, 'Review ' + url)
    p.run("update tasks set state='running' where id=?", id)
    const task = p.one('select * from tasks where id=?', id),
      run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
    return agentPrincipal(p, task, run)
  }
  const c = start(f.threads.Iris)
  let posts = 0,
    connections = 0
  const connect = async () => {
    connections++
    return async (route: string, method = 'GET', body?: Record<string, any>) => {
      if (method === 'POST') {
        posts++
        assert.equal(body!.event, 'COMMENT', 'a verdict is never sent as a GitHub approval')
        return { id: 70, html_url: link(70), commit_id: body!.commit_id, state: 'COMMENTED', body: body!.body }
      }
      if (route === 'pulls/7') return { html_url: url, head: { sha: head }, state: 'open' }
      return {
        number: 7,
        html_url: url,
        pull_request: {},
        state: 'open',
        updated_at: '2026-01-01T00:00:00Z',
        comments: 0,
        title: 'PR',
      }
    }
  }
  const post = (args: Record<string, unknown>) =>
    updateIssue(
      p,
      c,
      { target: url, body: 'The sort order is lost.', ...args },
      AbortSignal.timeout(5000),
      new Set(),
      () => {},
      connect as never,
    )
  await assert.rejects(post({ action: 'comment', verdict: 'changes' }), /A verdict belongs to a review/)
  connections = 0
  await assert.rejects(
    post({ action: 'review', revision: head }),
    /Nothing was posted.*changes if.*ready if.*waiting if/,
  )
  assert.deepEqual([connections, posts], [0, 0], 'GitHub is not contacted without a verdict')
  assert.equal(p.rows('select 1 from kit_receipts').length, 0)
  await post({ action: 'review', revision: head, verdict: 'changes' })
  await post({ action: 'review', revision: head, verdict: 'changes' })
  assert.equal(posts, 1)
  assert.deepEqual(
    { ...p.one('select review,url,link,head,verdict,member from review_verdicts') },
    { review: 70, url, link: link(70), head, verdict: 'changes', member: f.member('Iris') },
  )
  assert.equal(p.rows("select 1 from watch_signals where reason='verdict'").length, 1)
})
