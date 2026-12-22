import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { restoreDeckItem, clearDeckItem, sweepDeck } from '../runtime/deck.ts'
import { Engine } from '../runtime/engine.ts'
import { mergeRecheckContext } from '../runtime/merge-rechecks.ts'
import { Pack } from '../runtime/store.ts'

const pr = (n: number) => `https://github.com/acme/app/pull/${n}`

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wp-recheck-'))
  const p = new Pack(root, randomUUID(), 'Recheck')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Bolt', 'Builder', 'B', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  const states: Record<string, string> = { [pr(1)]: 'Merged', [pr(2)]: 'Open', [pr(3)]: 'Closed' }
  const links = async (_: Pack, urls: string[]) =>
    Object.fromEntries(urls.map((url) => [url, { state: states[url] ?? 'Unavailable' }]))
  const job = (text: string, state = 'interrupted') => {
    const id = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', id, text)
    const task = p.task(id, member, thread, text)
    const event = p.event(thread, task, 'owner', 'text', { text })
    trackConversationWork(p, thread, task, text, event)
    p.run('update tasks set state=? where id=?', state, task)
    return { root: id, task }
  }
  const age = () => p.run('update events set at=at-3600000')
  const state = (task: string) => p.one('select state from tasks where id=?', task).state
  const sweep = async () => (await sweepDeck(p, (task) => p.retry(task), links)).rechecked
  return { p, thread, member, states, job, age, state, sweep }
}

test('a stopped job is rechecked once its pull requests finish, and only once for the same ones', async (t) => {
  const s = fixture(t)
  const landed = s.job(`Land ${pr(1)} and ${pr(3)}.`)
  const waiting = s.job(`Land ${pr(1)} and ${pr(2)}.`)
  const closed = s.job(`Finish ${pr(3)}.`)
  const unknown = s.job(`Finish ${pr(1)} and ${pr(9)}.`)
  const none = s.job('Tidy the readme.')
  assert.equal(await s.sweep(), 0, 'a job that only just stopped is left alone')
  s.age()
  assert.equal(await s.sweep(), 1)
  assert.equal(s.state(landed.task), 'queued')
  for (const job of [waiting, closed, unknown, none]) assert.equal(s.state(job.task), 'interrupted')

  s.p.run("update tasks set state='blocked' where id=?", landed.task)
  s.age()
  assert.equal(await s.sweep(), 0, 'stopping again does not start a loop')

  s.states[pr(2)] = 'Merged'
  assert.equal(await s.sweep(), 1)
  assert.equal(s.state(waiting.task), 'queued')
})

test('unconfirmed actions, open questions, pauses, spent budgets and restored work are left for the owner', async (t) => {
  const s = fixture(t)
  const held = Array.from({ length: 6 }, () => s.job(`Land ${pr(1)}.`))
  const [uncertain, asking, paused, spent, tools, restored] = held
  s.p.run(
    "insert into operations(id,task,kind,args,state) values(?,?,'push','{}','unknown')",
    randomUUID(),
    uncertain.task,
  )
  s.p.run(
    "insert into cards(id,task,kind,scope,state) values(?,?,'input','{\"question\":\"Which one?\"}','pending')",
    randomUUID(),
    asking.task,
  )
  s.p.run('insert into task_pauses(task) values(?)', paused.task)
  s.p.run('update roots set requests=request_limit*budget_windows where id=?', spent.root)
  s.p.run('update kit_settings set budget=1')
  s.p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'p','s','r',?,'source.read','Wolfpack',1,1,2,'ok')`,
    randomUUID(),
    s.member,
    tools.root,
  )
  clearDeckItem(s.p, restored.root, 'Cleared')
  restoreDeckItem(s.p, restored.root)
  s.age()
  assert.equal(await s.sweep(), 0)
  for (const job of held) assert.equal(s.state(job.task), 'interrupted')
})

test('a backlog is worked through a little at a time', async (t) => {
  const s = fixture(t)
  for (let i = 0; i < 5; i++) s.job(`Land ${pr(1)}.`)
  s.age()
  assert.deepEqual([await s.sweep(), await s.sweep(), await s.sweep(), await s.sweep()], [2, 2, 1, 0])
})

test('the agent learns why it resumed, closes the job, and a newer owner message replaces the note', async (t) => {
  const s = fixture(t)
  const { task } = s.job(`Land ${pr(1)} and update the changelog.`)
  s.age()
  assert.equal(await s.sweep(), 1)
  const sent: string[] = []
  const engine = new Engine(new Set([s.p]), async (_operation, args) => {
    sent.push(args.body)
    const chunk = {
      id: 'fixture',
      object: 'chat.completion.chunk',
      model: 'fixture',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'Merged, and the changelog is updated.' },
          finish_reason: 'stop',
        },
      ],
    }
    return { type: 'text/event-stream', content: 'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n' }
  })
  const claimed = s.p.claim()!
  assert.equal(claimed.id, task)
  await engine.run(s.p, claimed, new AbortController())
  assert.match(sent[0], /update the changelog/)
  assert.match(sent[0], /do not prove the rest is done[\s\S]+Do not repeat a merge/)
  assert.equal(s.state(task), 'completed')
  assert.equal(
    s.p.rows("select 1 from events where task=? and author='owner'", task).length,
    1,
    'the note never becomes an owner message',
  )
  s.p.run('update merge_rechecks set at=at-1000')
  s.p.event(s.thread, task, 'owner', 'text', { text: 'Also fix the footer' })
  assert.equal(mergeRecheckContext(s.p, task), '')
})
