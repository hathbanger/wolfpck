import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { readJobPath } from '../runtime/turn/job-path.ts'
import { selectBinding } from '../runtime/turn/select-binding.ts'
import { runSpecialJob } from '../runtime/turn/special-job.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import {
  dispatchMemoryReviews,
  installMemoryReviews,
  memoryReviewInstructions,
} from '../runtime/workshop/memory-reviews.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillScout } from '../runtime/workshop/skill-scout.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { workerReply } from './fixtures/fast-conversation.ts'
import { fixtureBinding, tempPack } from './fixtures/pack.ts'

const preference = 'For status reports, always lead with the verified result.'

function desk(t: TestContext) {
  const { p: product, dir, threads } = tempPack(t, { name: 'Product', agents: ['Rivet'] })
  const packs = new Set([product])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => w.db.close())
  const { thread } = workshopIdentity(w)! as { thread: string }
  installSkillTables(w)
  installReviews(w)
  installMemoryReviews(w)
  installSkillScout(w)
  setAutonomy(w, product, true)
  w.run('update threads set binding=?', JSON.stringify(fixtureBinding))
  w.run('update agents set binding=?', JSON.stringify(fixtureBinding))
  const requests: string[] = []
  const model = { answer: () => '[]' }
  const engine = new Engine(new Set([w]), async (operation, args) => {
    assert.equal(operation, 'provider')
    requests.push(JSON.stringify(args.body))
    return workerReply(model.answer())
  })
  const memory = (): string => {
    const task: string = product.message(threads.Rivet, preference, true)
    const { owner } = product.one('select owner from threads where id=?', threads.Rivet)
    product.event(threads.Rivet, task, owner, 'text', { text: 'I will lead with the verified result.' })
    product.run("update tasks set state='completed' where id=?", task)
    dispatchMemoryReviews(w, packs, Date.now() + 3_600_000)
    return w.one('select task from workshop_memory_jobs').task
  }
  const scout = (): string => {
    const task: string = w.message(thread, 'Show the skill on an example.')
    const event = w.one('select id from events where task=? limit 1', task).id
    w.run(
      "insert into dexter_skill_scout_drafts(name,version,task,source,verification) values('review-execution',1,?,'https://example.com','Check it.')",
      task,
    )
    w.run(
      "insert into dexter_skill_scout_news(name,version,event,task,scenario) values('review-execution',1,?,?,'A fictional delivery ran twice.')",
      event,
      task,
    )
    return task
  }
  const start = (task: string): Record<string, any> => {
    w.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    return w.one('select * from tasks where id=?', task)
  }
  const special = async (task: string, provider?: string) => {
    const turn = { engine, p: w, t: start(task), controller: new AbortController() }
    const selection = selectBinding(turn)
    t.after(() => selection.timeout.clear())
    const binding = { ...selection.live.binding, ...(provider && { provider }) } as typeof selection.live.binding
    return runSpecialJob(turn, { ...selection, live: { ...selection.live, binding } })
  }
  const run = (task: string, controller = new AbortController()) => engine.run(w, start(task), controller)
  const state = (task: string) => w.one('select state from tasks where id=?', task).state
  const errors = (task: string) => w.rows("select 1 from events where task=? and kind='error'", task).length
  return { w, product, memory, scout, special, run, state, errors, requests, model }
}

test('a memory review is one reply without tools', async (t) => {
  const d = desk(t)
  const task = d.memory()
  assert.equal(await d.special(task), undefined)
  assert.equal(d.requests.length, 1)
  assert.equal(JSON.parse(d.requests[0]).tools?.length ?? 0, 0)
  assert.ok(d.requests[0].includes(JSON.stringify(memoryReviewInstructions.split('\n')[0]).slice(1, -1)))
  assert.match(d.requests[0], /lead with the verified result/)
  assert.equal(d.state(task), 'completed')
})

test('a skill example is one reply without tools, saved for the owner', async (t) => {
  const d = desk(t)
  const task = d.scout()
  d.model.answer = () => 'One receipt arrived.'
  assert.equal(await d.special(task), undefined)
  assert.equal(d.requests.length, 1)
  assert.equal(JSON.parse(d.requests[0]).tools?.length ?? 0, 0)
  assert.match(d.requests[0], /Demonstrate a draft skill on fictional input/)
  assert.match(d.requests[0], /A fictional delivery ran twice/)
  assert.equal(d.w.one('select result from dexter_skill_scout_news where task=?', task).result, 'One receipt arrived.')
  assert.equal(d.state(task), 'completed')
})

for (const kind of ['memory', 'scout'] as const) {
  test(`a failed ${kind} reply blocks without an error in the chat`, async (t) => {
    const d = desk(t)
    const task = d[kind]()
    d.model.answer = () => {
      throw Error('The model stopped.')
    }
    await d.run(task)
    assert.ok(d.requests.length)
    assert.equal(d.state(task), 'blocked')
    assert.equal(d.errors(task), 0)
  })

  test(`a stopped ${kind} reply is interrupted without an error in the chat`, async (t) => {
    const d = desk(t)
    const task = d[kind]()
    const controller = new AbortController()
    d.model.answer = () => {
      controller.abort()
      throw Error('Stopped.')
    }
    await d.run(task, controller)
    assert.ok(d.requests.length)
    assert.equal(d.state(task), 'interrupted')
    assert.equal(d.errors(task), 0)
  })
}

test('Antigravity is never asked: a memory review ends and a skill example blocks', async (t) => {
  const d = desk(t)
  const memory = d.memory()
  await d.special(memory, 'antigravity')
  assert.equal(d.state(memory), 'completed')
  const scout = d.scout()
  await d.special(scout, 'antigravity')
  assert.equal(d.state(scout), 'blocked')
  assert.equal(d.requests.length, 0)
})

test('a memory review with nothing left to read ends without a model', async (t) => {
  const d = desk(t)
  const task = d.memory()
  d.w.run("update workshop_memory_jobs set evidence='[]' where task=?", task)
  await d.special(task)
  assert.equal(d.state(task), 'completed')
  assert.equal(d.requests.length, 0)
})

test('only a skill example can move to another model when a plan runs out', (t) => {
  const d = desk(t)
  const path = (task: string) => readJobPath(d.w, d.w.one('select * from tasks where id=?', task))
  assert.equal(path(d.memory()).changesModel, false)
  assert.equal(path(d.scout()).changesModel, true)
})
