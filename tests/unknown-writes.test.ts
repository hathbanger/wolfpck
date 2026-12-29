import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { RuntimeContext } from '../runtime/commands/context.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import {
  conversationTasks,
  requestConversationCancellation,
  trackConversationWork,
} from '../runtime/conversation-work.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { noteRestart, resumeAfterRestart } from '../runtime/restart-recovery.ts'
import { noteStop, resumeContext, resumeStopped } from '../runtime/run-stops.ts'
import type { ToolId } from '../runtime/toolkit/contracts.ts'
import type { RepositoryProvider } from '../runtime/toolkit/github-repository.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const repo = 'example/importer'
const site = 'https://github.com/' + repo
const text = 'Ship the importer'
type Row = Record<string, any>

function fixture(t: TestContext) {
  const pack = tempPack(t, { agents: ['Bolt'] })
  const homebase = realpathSync(tempDir(t, 'wp-homebase-'))
  execFileSync('git', ['init', '-q', homebase])
  execFileSync('git', ['-C', homebase, 'remote', 'add', 'origin', site + '.git'])
  writeFileSync(join(homebase, 'notes.txt'), 'before\n')
  saveWorkspace(pack.p, 'Test Pack', resolveWorkspace({ homebase }, dirname(pack.p.dir)).settings)
  const thread = pack.threads.Bolt
  const id = pack.p.tx(() => trackConversationWork(pack.p, thread, pack.p.message(thread, text), text))
  const { root } = pack.p.one('select root from tasks where id=?', id)
  const items: Row[] = []
  let crash: 'before' | 'after' | undefined
  let drop = () => {}
  const connect =
    async (name: string) =>
    async (route: string, method = 'GET', body?: Row) => {
      const at = (path: string) => 'https://github.com/' + name + path
      if (!route) return { full_name: name, has_issues: true, private: false }
      const single = /^(issues|pulls)\/(\d+)$/.exec(route)
      if (single)
        return {
          number: Number(single[2]),
          state: 'open',
          updated_at: '2026-12-29T00:00:00Z',
          comments: 0,
          pull_request: {},
          html_url: at('/pull/' + single[2]),
        }
      if (method === 'GET') {
        const list = route.split('?')[0]
        return items.filter((item) => item.name === name && item.list === list)
      }
      assert.equal(method, 'POST')
      const number = 100 + items.length
      const item = {
        ...body,
        name,
        list: route,
        id: number,
        number,
        html_url:
          route === 'issues' ? at('/issues/' + number) : at('/pull/' + route.split('/')[1] + '#issuecomment-' + number),
      }
      if (crash !== 'before') items.push(item)
      if (crash) return new Promise((_, fail) => (drop = () => fail(Error('connection lost'))))
      return item
    }
  let run = ''
  return {
    homebase,
    items,
    id,
    root: root as string,
    thread,
    get p() {
      return pack.p
    },
    state: () => pack.p.one('select state from tasks where id=?', id).state as string,
    claim() {
      const row = pack.p.claim()!
      assert.equal(row?.id, id)
      run = randomUUID()
      pack.p.run(
        'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
        run,
        thread,
        id,
        JSON.stringify({ workspace: { homebase } }),
      )
      return row
    },
    call(tool: ToolId, input: Row, signal?: AbortSignal) {
      const task = pack.p.one('select * from tasks where id=?', id)
      return invoke(pack.p, agentPrincipal(pack.p, task, run), tool, input, signal, undefined, false, undefined, {
        connect,
      } as unknown as RepositoryProvider)
    },
    /** The server dies while GitHub is being called, either before or after GitHub accepted the write. */
    async crash(when: 'before' | 'after', tool: ToolId, input: Row) {
      crash = when
      const call = this.call(tool, input).catch(() => {})
      while (!pack.p.rows('select 1 from write_attempts where place is not null and settled is null').length)
        await new Promise((ok) => setTimeout(ok, 5))
      await new Promise((ok) => setTimeout(ok, 5))
      crash = undefined
      pack.reopen()
      drop()
      await call
    },
    wait: () => pack.p.run('update write_attempts set at=at-120000'),
    outcomes: () =>
      pack.p.rows('select tool,outcome from kit_activity where root=? order by rowid', root).map((r) => r.outcome),
  }
}

const comment = { action: 'comment', target: '#7', body: 'The fix is ready.' }

for (const target of ['#7', site + '/pull/7', site + '/issues/7', site + '/pull/7#issuecomment-3'])
  test('a comment that landed before a restart is not sent again as ' + target, async (t) => {
    const f = fixture(t)
    f.claim()
    await f.crash('after', 'github.issue_update', comment)
    assert.deepEqual(resumeAfterRestart(f.p), { resumed: 1, held: 0 })
    assert.match(resumeContext(f.p, f.claim()), /looks for the first one before sending another/)
    const again = { ...comment, target, body: 'Different words.' }
    const soon = await f.call('github.issue_update', again)
    assert.equal(soon.outcome, 'conflict')
    assert.match(soon.summary, /Wait a minute/)
    f.wait()
    const found = await f.call('github.issue_update', again)
    assert.equal(found.outcome, 'conflict')
    assert.match(found.summary, /did land: .*#issuecomment-100/)
    assert.equal(f.items.length, 1)
  })

test('a comment that never arrived is sent once, in the same or other words', async (t) => {
  for (const body of [comment.body, 'Different words.']) {
    const f = fixture(t)
    f.claim()
    await f.crash('before', 'github.issue_update', comment)
    resumeAfterRestart(f.p)
    f.claim()
    f.wait()
    const sent = await f.call('github.issue_update', { ...comment, body })
    assert.equal(sent.outcome, 'ok', sent.summary)
    assert.equal(f.items.length, 1)
  }
})

test('a comment on a different item is not held', async (t) => {
  const f = fixture(t)
  f.claim()
  await f.crash('after', 'github.issue_update', comment)
  resumeAfterRestart(f.p)
  f.claim()
  for (const target of ['#8', 'https://github.com/example/other/pull/7'])
    assert.equal((await f.call('github.issue_update', { ...comment, target })).outcome, 'ok', target)
  assert.equal(f.items.length, 3)
})

test('a list that cannot be read in full does not count as proof', async (t) => {
  const f = fixture(t)
  f.claim()
  await f.crash('before', 'github.issue_update', comment)
  resumeAfterRestart(f.p)
  f.claim()
  f.wait()
  for (let i = 0; i < 100; i++) f.items.push({ name: repo, list: 'issues/7/comments', body: 'Other ' + i })
  const again = await f.call('github.issue_update', { ...comment, body: 'Different words.' })
  assert.equal(again.outcome, 'conflict')
  assert.match(again.summary, /could not check all/)
  assert.equal(f.items.length, 100)
})

test('an issue cut off with no address is still found when the retry adds one', async (t) => {
  const f = fixture(t)
  f.claim()
  await f.crash('after', 'github.create_issue', { action: 'create', title: 'Importer drops rows', body: 'Steps' })
  assert.deepEqual(resumeAfterRestart(f.p), { resumed: 1, held: 0 })
  f.claim()
  f.wait()
  const again = await f.call('github.create_issue', {
    action: 'create',
    title: 'Rows go missing',
    body: 'Evidence: ' + site + '/actions/runs/5',
  })
  assert.equal(again.outcome, 'conflict')
  assert.match(again.summary, /did land: .*\/issues\/100/)
  assert.equal(f.items.length, 1)
  const other = await f.call('github.create_issue', { action: 'create', title: 'Second problem', body: 'Steps' })
  assert.equal(other.outcome, 'ok', other.summary)
})

test('the owner writing in the chat does not release a held send', async (t) => {
  const f = fixture(t)
  f.claim()
  await f.crash('after', 'github.issue_update', comment)
  resumeAfterRestart(f.p)
  f.claim()
  f.p.event(f.thread, f.id, 'owner', 'text', { text: 'Also rename the button.' })
  const again = await f.call('github.issue_update', { ...comment, body: 'Different words.' })
  assert.equal(again.outcome, 'conflict')
  assert.equal(f.items.length, 1)
})

test('a write nobody can look up keeps the job stopped after a restart, and so does a command', (t) => {
  for (const tool of ['github.pull_request', 'connections.send', 'computer.terminal', 'computer.run']) {
    const f = fixture(t)
    f.claim()
    f.p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
        select ?,'agent',owner,'default',thread,'run',root,?,'fixture',0,1,'interrupted' from tasks where id=?`,
      randomUUID(),
      tool,
      f.id,
    )
    const row = f.p.one('select * from tasks where id=?', f.id)
    noteRestart(f.p)
    f.p.finish(row, 'interrupted')
    noteStop(f.p, row, 'cut-off')
    f.p.run("update kit_activity set outcome='unknown' where root=?", f.root)
    assert.deepEqual(resumeAfterRestart(f.p), { resumed: 0, held: 1 }, tool)
    assert.equal(resumeStopped(f.p, Date.now() + 2 * 60_000), 0, tool)
    assert.equal(conversationTasks(f.p, f.thread)[0].canRetry, tool.startsWith('computer.') ? 1 : 0, tool)
    assert.equal(conversationTasks(f.p, f.thread)[0].unconfirmed, 1, tool)
  }
})

async function cutOffCommand(f: ReturnType<typeof fixture>) {
  const row = f.claim()
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 400)
  const cut = await f.call('computer.terminal', { command: 'sleep', args: ['20'] }, stop.signal)
  assert.equal(cut.outcome, 'unknown', cut.summary)
  f.p.finish(row, 'interrupted')
  noteStop(f.p, row, 'cut-off')
  assert.equal(resumeStopped(f.p, Date.now() + 2 * 60_000), 1)
  return f.claim()
}

test('while a command is unexplained no other command runs, however it is spelled', async (t) => {
  const f = fixture(t)
  assert.match(resumeContext(f.p, await cutOffCommand(f)), /Only read-only commands run now/)
  const out = join(f.homebase, 'published')
  const spellings = [
    { command: 'sleep', args: ['20'] },
    { command: 'touch', args: [out] },
    { command: 'sh', args: ['-c', 'cd . && touch ' + out] },
  ]
  const refused = async () => {
    for (const input of spellings) {
      const result = await f.call('computer.terminal', input)
      assert.equal(result.outcome, 'conflict')
      assert.match(result.summary, /owner chooses Retry/)
    }
  }
  await refused()
  assert.equal((await f.call('toolkit.list', {})).outcome, 'ok')
  f.p.event(f.thread, f.id, 'owner', 'text', { text: 'Also rename the button.' })
  await refused()
  assert.equal(existsSync(out), false)

  f.p.finish(f.p.one('select * from tasks where id=?', f.id), 'blocked')
  assert.ok(f.outcomes().includes('unknown'), 'the record still shows the action as unconfirmed')
  assert.equal(conversationTasks(f.p, f.thread)[0].canRetry, 1)
  await transactionCommands({} as RuntimeContext, f.p, 'retry', { id: f.id })
  f.claim()
  assert.equal((await f.call('computer.terminal', { command: 'touch', args: [out] })).outcome, 'ok')
  assert.equal(existsSync(out), true)
})

test(
  'read-only commands still run while a command is unexplained',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const f = fixture(t)
    await mount(f.p, f.homebase)
    await cutOffCommand(f)
    const read = await f.call('computer.run', { location: 'workspace', command: 'cat', args: ['notes.txt'] })
    assert.equal(read.outcome, 'ok', read.summary)
    assert.equal((read.data as Row).writable, false)
    const write = await f.call('computer.run', {
      location: 'workspace',
      command: 'sh',
      args: ['-c', 'echo after > notes.txt'],
    })
    assert.equal(write.outcome, 'failed')
    let reached = 0
    const server = createServer((_, res) => {
      reached++
      res.end('ok')
    })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    t.after(() => server.close())
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    assert.equal((await fetch(url)).status, 200)
    const network = await f.call('computer.run', {
      location: 'workspace',
      command: 'curl',
      args: ['-sS', '-m', '3', url],
    })
    assert.equal(network.outcome, 'failed')
    assert.equal(reached, 1, 'only the test itself reached the server')
    assert.equal(execFileSync('cat', [join(f.homebase, 'notes.txt')], { encoding: 'utf8' }), 'before\n')
  },
)

test('an unconfirmed action stays on the record when the job is cancelled or a teammate finishes', async (t) => {
  for (const end of ['cancel', 'request', 'failed', 'teammate'] as const) {
    const f = fixture(t)
    f.claim()
    await f.crash('after', 'github.issue_update', comment)
    resumeAfterRestart(f.p)
    const row = end === 'request' ? undefined : f.claim()
    if (end === 'cancel') f.p.cancel(f.root)
    if (end === 'request') requestConversationCancellation(f.p, f.thread, f.id)
    if (end === 'failed') f.p.finish(row!, 'failed')
    if (end === 'teammate') {
      const child = randomUUID()
      f.p.run(
        `insert into tasks(id,root,parent,owner,thread,depth,state,input,started) select ?,root,id,owner,thread,1,'running','Check it',? from tasks where id=?`,
        child,
        Date.now(),
        f.id,
      )
      f.p.finish(f.p.one('select * from tasks where id=?', child), 'completed')
      assert.deepEqual(f.outcomes(), ['cancelled'], 'the hold lasts while the lead still works')
      continue
    }
    assert.deepEqual(f.outcomes(), ['unknown'], end)
    assert.equal(resumeStopped(f.p, Date.now() + 3_600_000), 0)
  }
})
