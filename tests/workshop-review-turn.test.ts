import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { dispatchWatch, manageWatches, runWatchCheck } from '../runtime/github-watches.ts'
import { setRecoveryPolicy } from '../runtime/subscription-recovery.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { buildContext } from '../runtime/turn/context.ts'
import { selectBinding } from '../runtime/turn/select-binding.ts'
import { runSpecialJob } from '../runtime/turn/special-job.ts'
import { dispatchAutonomy, setAutonomy } from '../runtime/workshop/autonomy.ts'
import { installReviews, previewReview, submitReview } from '../runtime/workshop/reviews.ts'
import { installSkillTables, releaseSkill } from '../runtime/workshop/skills.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { workerReply } from './fixtures/fast-conversation.ts'
import { fixtureBinding, tempPack } from './fixtures/pack.ts'

const chatTopic = 'a private topic about violet lanterns'
const pullRequest = 'https://github.com/example/demo/pull/42'
type Claimed = Record<string, any>

// Dexter reviews work from the Product Pack in the Workshop. Dexter has an earlier chat with a live session,
// so anything a review inherits from it is visible.
async function desk(t: TestContext) {
  const { p: product, dir, threads } = tempPack(t, { name: 'Product', agents: ['Rivet'] })
  const packs = new Set([product])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => w.db.close())
  const { dexter, thread } = workshopIdentity(w)! as { dexter: string; thread: string }
  const use = (binding: object) => {
    w.run('update threads set binding=? where id=?', JSON.stringify(binding), thread)
    w.run('update agents set binding=? where id=?', JSON.stringify(binding), dexter)
  }
  use(fixtureBinding)
  installSkillTables(w)
  installReviews(w)
  releaseSkill(w, { scope: 'global', owner: '', name: 'review-execution', version: 1 }, 1, 'active')
  const requests: string[] = []
  const during: { step?: () => void } = {}
  const engine = new Engine(new Set([w]), async (operation, args) => {
    assert.equal(operation, 'provider')
    requests.push(JSON.stringify(args.body))
    during.step?.()
    return workerReply('Fixture result.')
  })
  const start = (task: string): Claimed => {
    w.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    return w.one('select * from tasks where id=?', task)
  }
  const run = (task: string, controller = new AbortController()) => engine.run(w, start(task), controller)
  const prepare = async (task: string) => {
    const turn = { engine, p: w, t: start(task), controller: new AbortController() }
    const selection = selectBinding(turn)
    t.after(() => selection.timeout.clear())
    const job = await runSpecialJob(turn, selection)
    assert.ok(job, 'the turn was answered by a host shortcut')
    const context = await buildContext(turn, { ...selection, ...job })
    assert.ok(context)
    return { ...selection, ...context }
  }
  const finished = (text = 'Verify the sent image') => {
    const task: string = product.message(threads.Rivet, text, true)
    const { owner } = product.one('select owner from threads where id=?', threads.Rivet)
    product.event(threads.Rivet, task, owner, 'text', { text: 'The caption remained visible.' })
    product.run("update tasks set state='completed' where id=?", task)
    return task
  }
  await run(w.message(thread, `Remember ${chatTopic}.`))

  // The owner submits one execution for review. The added wording stands in for a request to revise.
  const review = (wording = '') => {
    const source = finished()
    const submitted = submitReview(product, source, previewReview(product, source).digest)
    w.run('update tasks set input=input||? where id=?', wording, submitted.task)
    w.run(
      "update events set body=json_set(body,'$.text',json_extract(body,'$.text')||?) where task=? and author='owner'",
      wording,
      submitted.task,
    )
    return submitted
  }
  // Workshop reviews finished work by itself for a Pack that turned that on.
  const automatic = () => {
    setAutonomy(w, product, true)
    finished('Verify the next image')
    dispatchAutonomy(w, packs)
    return w.one('select id,task from improvement_reviews') as { id: string; task: string }
  }
  const investigation = (): string => {
    setAutonomy(w, product, true)
    const { owner } = product.one('select owner from threads where id=?', threads.Rivet)
    product.run("insert into app_sources values(?,'github','scope-a','[]',null,10,'fixture error')", owner)
    dispatchAutonomy(w, packs)
    return w.one('select task from dexter_investigations').task
  }
  const decided = (id: string, status: string) =>
    w.run('update improvement_reviews set status=? where id=?', status, id)
  const state = (task: string): string => w.one('select state from tasks where id=?', task).state
  const file = (): string | null => w.one('select file from threads where id=?', thread).file
  const errors = (task: string): string[] =>
    w
      .rows("select body from events where task=? and kind='error'", task)
      .map(({ body }: Claimed) => JSON.parse(body).text)
  const replies = (task: string) =>
    w.rows("select id from events where task=? and author=? and kind='text'", task, dexter)
  return {
    w,
    dexter,
    thread,
    use,
    requests,
    during,
    start,
    run,
    prepare,
    review,
    automatic,
    investigation,
    decided,
    state,
    file,
    errors,
    replies,
  }
}
type Desk = Awaited<ReturnType<typeof desk>>

const inputOf = ({ w }: Desk, task: string): string => w.one('select input from tasks where id=?', task).input
const toolNames = (body: string): string[] =>
  (JSON.parse(JSON.parse(body)).tools ?? []).map((tool: { function: { name: string } }) => tool.function.name)
const segment = ({ w }: Desk, task: string) => {
  const row = w.one('select file,manifest from segments where task=? order by rowid desc limit 1', task)
  return { file: row.file as string, manifest: JSON.parse(row.manifest) }
}
const aborts = async (d: Desk, task: string) => {
  const controller = new AbortController()
  d.during.step = () => controller.abort()
  await d.run(task, controller)
}
const interruptions = ({ w }: Desk, task: string): string[] =>
  w
    .rows("select detail from improvement_log where kind='review-interrupted' and subject=?", task)
    .map(({ detail }: Claimed) => detail)

test('a Workshop review gets its assignment and the toolkit, without the chat', async (t) => {
  const d = await desk(t)
  const { id, task } = d.review()
  d.w.event(d.thread, task, 'owner', 'text', { text: 'See this.', appContext: { item: 'Selected review' } })
  const context = await d.prepare(task)
  assert.equal(context.prompt, inputOf(d, task))
  assert.equal(context.principal.reviewId, id)
  assert.equal(context.manifest.workshopReview, id)
  assert.equal('prJob' in context.manifest, false)
  assert.equal(context.toolkitAllowed, true)
  assert.equal(context.personal, true)
  assert.equal(context.canPageContext, false)
  assert.equal(context.agentContext(), '')
  assert.equal(context.attachedContext(), '')
  assert.deepEqual(context.availableTeammates, [])
  assert.ok(context.recent.length)
  assert.ok(context.recent.every((event) => event.task === task))
  assert.equal(context.catalogSkills[0].name, 'review-execution')
  assert.doesNotMatch(context.prompt + context.sys, new RegExp(chatTopic))
  // Unlike a PR repair, it still gets the general working guidance, and it is not styled as an owner reply.
  assert.match(context.sys, /When the assignment requires a PR, publish it with github\.pull_request/)
  assert.doesNotMatch(context.sys, /Owner reply policy/)
})

test('a Workshop review is offered the review-execution skill even when its text does not mention it', async (t) => {
  const d = await desk(t)
  const { task } = d.review()
  d.w.run("update tasks set input='Go.' where id=?", task)
  const names = (context: Awaited<ReturnType<Desk['prepare']>>) => context.catalogSkills.map((skill) => skill.name)
  assert.equal(names(await d.prepare(task))[0], 'review-execution')
  d.w.run("update tasks set state='completed' where id=?", task)
  assert.deepEqual(names(await d.prepare(d.w.message(d.thread, 'Go.'))), [])
})

test('a Workshop review still gets the files attached to it', async (t) => {
  const d = await desk(t)
  const { task } = d.review()
  d.w.run('insert or ignore into chat_file_bytes(hash,bytes) values(?,?)', 'f'.repeat(64), Buffer.from('caption notes'))
  d.w.event(d.thread, task, 'owner', 'upload', {
    files: [{ name: 'notes.txt', type: 'text/plain', hash: 'f'.repeat(64), size: 13 }],
  })
  const { prompt } = await d.prepare(task)
  assert.ok(prompt.startsWith(inputOf(d, task)))
  assert.match(prompt.slice(inputOf(d, task).length), /caption notes/)
})

test('wording in a Workshop review never removes its tools or starts a shortcut', async (t) => {
  const d = await desk(t)
  // Each sentence would act on an ordinary chat: hand over, start a batch, or drop the tools.
  const { task } = d.review(
    ' Ask Mason to check it. Close all open GitHub issues one at a time with Mason. Reply without using tools.',
  )
  const context = await d.prepare(task)
  assert.equal(context.noTools, false)
  assert.equal(context.toolkitAllowed, true)
  assert.equal(context.delegation, false)
  assert.deepEqual(context.availableTeammates, [])
  assert.equal(d.w.rows('select 1 from issue_batches').length, 0)
})

test('an answered card removes the tools of a Workshop review, as it does in a chat', async (t) => {
  const d = await desk(t)
  const { task } = d.review()
  const card = d.w.card(d.w.one('select * from tasks where id=?', task), 'input', { question: 'Which one?' })
  d.w.run("update cards set state='submitted',answer='{}' where id=?", card)
  assert.equal((await d.prepare(task)).toolkitAllowed, false)
})

test('a Workshop review on a Codex account is offered no teammates, and a chat there is', async (t) => {
  const d = await desk(t)
  d.use({ provider: 'codex-account', model: 'fixture' })
  const { id, task } = d.review()
  const context = await d.prepare(task)
  assert.equal(context.nativeMode, true)
  assert.deepEqual(context.directory, [])
  assert.equal(context.providerThread, d.thread)
  assert.ok(context.memoryContext.includes(`"selected-review","${id}"`))
  d.w.run("update tasks set state='completed' where id=?", task)
  const chat = await d.prepare(d.w.message(d.thread, 'Back to our topic.'))
  assert.ok(chat.directory.length)
  assert.doesNotMatch(chat.memoryContext, /selected-review/)
  assert.equal('workshopReview' in chat.manifest, false)
  assert.match(chat.sys, /Owner reply policy/)
})

test('a Workshop review is not told about GitHub watches, and a chat about that PR is', async (t) => {
  const d = await desk(t)
  const { w } = d
  const tracking = {
    head: 'a'.repeat(40),
    ci: 'PENDING',
    draft: false,
    failed: [],
    assignees: [],
    linked: [],
    review: '',
    reviews: 0,
    comments: 0,
  }
  const issue = {
    url: pullRequest,
    number: 42,
    kind: 'pull_request',
    state: 'OPEN',
    title: 'Retry',
    labels: [],
    tracking,
  }
  const lookup = async () => ({ issues: [issue], configuredRepository: 'example/demo' })
  const owner = ownerPrincipal(w, d.dexter)
  await manageWatches(w, owner, { action: 'start', target: pullRequest, care: true }, lookup, owner.guard)
  const { task } = d.review(' Compare it with ' + pullRequest + '.')
  const watch = w.one('select id from github_watches').id
  for (const head of ['a', 'b']) {
    tracking.head = head.repeat(40)
    const check = dispatchWatch(w, Date.now(), watch)
    assert.ok(check)
    await runWatchCheck(
      w,
      d.start(check) as Parameters<typeof runWatchCheck>[1],
      new AbortController().signal,
      async () => ({
        id: 'fixture',
        outcome: 'ok',
        summary: 'Fixture',
        data: await lookup(),
        next: null,
        artifacts: [],
        provenance: [],
      }),
    )
  }
  const context = await d.prepare(task)
  assert.deepEqual(context.taskUpdates, [])
  assert.equal(context.prompt, inputOf(d, task))
  w.run("update tasks set state='completed' where id=?", task)
  const chat = await d.prepare(w.message(d.thread, 'Review ' + pullRequest))
  assert.equal(chat.taskUpdates.length, 1)
})

test('an undecided review blocks, says why, and leaves the chat session alone', async (t) => {
  const d = await desk(t)
  const chatFile = d.file()
  assert.ok(chatFile)
  const { id, task } = d.review()
  await d.run(task)
  assert.equal(d.state(task), 'blocked')
  assert.deepEqual(d.errors(task), [
    'Dexter ended this turn before recording a review decision. Retry the review to continue with the same evidence.',
  ])
  assert.equal(d.replies(task).length, 0)
  assert.equal(d.file(), chatFile)
  const names = toolNames(d.requests.at(-1)!)
  assert.ok(names.length)
  assert.ok(
    names.every((name) => name.startsWith('pack_')),
    names.join(),
  )
  const saved = segment(d, task)
  assert.equal(saved.manifest.workshopReview, id)
  assert.equal(saved.manifest.privatePeerReply, true)
  d.decided(id, 'changes-requested')
  await d.run(task)
  assert.equal(d.state(task), 'blocked')
})

test('a decided review replies in the chat, which moves to its session', async (t) => {
  const d = await desk(t)
  const { id, task } = d.review()
  d.during.step = () => d.decided(id, 'no-change')
  await d.run(task)
  assert.equal(d.state(task), 'completed')
  assert.equal(d.replies(task).length, 1)
  assert.deepEqual(d.errors(task), [])
  assert.equal(d.file(), segment(d, task).file)
  assert.equal(d.w.one('select surface from model_usage where task=?', task).surface, 'task')
})

test('a review the owner submitted fails like any chat', async (t) => {
  const d = await desk(t)
  const { task } = d.review()
  await aborts(d, task)
  assert.equal(d.state(task), 'interrupted')
  assert.equal(d.errors(task).length, 1)
  assert.deepEqual(interruptions(d, task), [])
})

test('an automatic review ends quietly whether or not it was decided', async (t) => {
  const d = await desk(t)
  const chatFile = d.file()
  const { id, task } = d.automatic()
  const context = await d.prepare(task)
  assert.equal(context.prompt, inputOf(d, task))
  assert.equal(context.manifest.workshopReview, id)
  await d.run(task)
  assert.equal(d.state(task), 'blocked')
  d.during.step = () => d.decided(id, 'published')
  await d.run(task)
  assert.equal(d.state(task), 'completed')
  assert.deepEqual(d.errors(task), [])
  assert.equal(d.replies(task).length, 0)
  assert.equal(d.file(), chatFile)
})

test('a stopped automatic review is logged unless it was already decided', async (t) => {
  const d = await desk(t)
  const { id, task } = d.automatic()
  await aborts(d, task)
  assert.equal(d.state(task), 'interrupted')
  assert.deepEqual(interruptions(d, task), ['Review interrupted before Dexter recorded a decision.'])
  d.during.step = () => {
    throw Error('Fixture provider failure')
  }
  await d.run(task)
  assert.equal(d.state(task), 'blocked')
  assert.equal(interruptions(d, task).length, 2)
  for (const status of ['published', 'no-change', 'engineering']) {
    d.decided(id, status)
    await d.run(task)
    assert.equal(d.state(task), 'completed', status)
  }
  assert.equal(interruptions(d, task).length, 2)
  assert.deepEqual(d.errors(task), [])
})

test('automatic Workshop work stays on its model when the plan runs out, and a submitted review moves', async (t) => {
  const d = await desk(t)
  const plan = { provider: 'vercel-token-pass', model: 'moonshotai/kimi-k3.1-pro' } as const
  d.use(plan)
  d.w.run('insert into grants values(?,?,?,1)', randomUUID(), d.dexter, plan.provider)
  setRecoveryPolicy(d.w, d.dexter, { primary: plan, chat: [fixtureBinding], work: [fixtureBinding] })
  d.during.step = () => {
    throw Error('Vercel Token Pass subscription allowance is exhausted.')
  }
  const attempt = async (task: string) => {
    d.w.run('delete from subscription_quota_cooldowns')
    await d.run(task)
    return d.state(task)
  }
  const submitted = d.review()
  assert.equal(await attempt(submitted.task), 'queued')
  d.w.run("update tasks set state='completed' where id=?", submitted.task)
  d.w.run('delete from improvement_reviews')
  const investigation = d.investigation()
  assert.equal(await attempt(investigation), 'blocked')
  const { task } = d.automatic()
  assert.equal(await attempt(task), 'blocked')
})

test('a Workshop investigation is an ordinary turn that saves its answer as the diagnosis', async (t) => {
  const d = await desk(t)
  const chatFile = d.file()
  const task = d.investigation()
  const context = await d.prepare(task)
  assert.equal(context.principal.reviewId, undefined)
  assert.equal('workshopReview' in context.manifest, false)
  assert.notEqual(context.prompt, inputOf(d, task))
  await d.run(task)
  assert.equal(d.state(task), 'completed')
  assert.equal(d.w.one('select diagnosis from dexter_investigations where task=?', task).diagnosis, 'Fixture result.')
  assert.equal(d.replies(task).length, 0)
  assert.equal(d.file(), chatFile)
  await aborts(d, task)
  assert.equal(d.state(task), 'interrupted')
  assert.deepEqual(d.errors(task), [])
})
