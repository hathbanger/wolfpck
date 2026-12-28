import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { buildContext } from '../runtime/turn/context.ts'
import { selectBinding } from '../runtime/turn/select-binding.ts'
import { runSpecialJob } from '../runtime/turn/special-job.ts'
import { workerReply } from './fixtures/fast-conversation.ts'
import { fixtureBinding, tempPack } from './fixtures/pack.ts'

const url = 'https://github.com/example/demo/pull/8'
const head = 'a'.repeat(40)
const secret = 'HarborOrchid'
type Reply = (body: string) => unknown

// One earlier chat with a live session, so anything a repair inherits from it is visible.
async function desk(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Tally', 'Bolt'] })
  const thread = threads.Tally
  const member: string = p.one('select owner from threads where id=?', thread).owner
  const requests: string[] = []
  let reply: Reply = () => workerReply('Fixture result.')
  const engine = new Engine(new Set([p]), async (operation, args) => {
    assert.equal(operation, 'provider')
    requests.push(JSON.stringify(args.body))
    return reply(requests.at(-1)!)
  })
  const claim = (task: string) => {
    const claimed = p.tx(() => p.claim())!
    assert.equal(claimed.id, task)
    return claimed
  }
  const run = async (task: string) => engine.run(p, claim(task), new AbortController())
  const prepare = async (task: string) => {
    const turn = { engine, p, t: claim(task), controller: new AbortController() }
    const selection = selectBinding(turn)
    t.after(() => selection.timeout.clear())
    const job = await runSpecialJob(turn, selection)
    assert.ok(job)
    const context = await buildContext(turn, { ...selection, ...job })
    assert.ok(context)
    return context
  }
  const chat = p.message(thread, 'A private topic, ' + secret + '.')
  await run(chat)
  const chatFile: string = p.one('select file from threads where id=?', thread).file
  assert.ok(chatFile)
  return { p, thread, member, requests, run, prepare, chatFile, answer: (next: Reply) => void (reply = next) }
}
type Desk = Awaited<ReturnType<typeof desk>>

async function careRepair({ p, member }: Desk) {
  const owner = ownerPrincipal(p, member)
  const tracking = {
    head,
    ci: 'FAILURE',
    failed: ['unit'],
    threads: 1,
    review: '',
    reviews: 0,
    comments: 0,
    latestComment: null,
    assignees: [],
    linked: [],
    mergeable: 'MERGEABLE',
  }
  const issue = { url, number: 8, kind: 'pull_request', title: 'Fix uploads', state: 'OPEN', labels: [], tracking }
  await manageWatches(
    p,
    owner,
    { action: 'start', target: url, care: true },
    async () => ({ configuredRepository: 'example/demo', issues: [issue] }),
    owner.guard,
  )
  return p.one('select task,watch from watch_care_jobs') as { task: string; watch: string }
}

function batchReview({ p, thread, member }: Desk, wording = '') {
  const batch = p.message(thread, 'Verify outstanding pull requests.')
  p.run("update tasks set state='waiting_for_teammate' where id=?", batch)
  p.run("insert into issue_batches values(?,?,?,'closed','main',?,null)", batch, '', 'example/demo', Date.now())
  p.run('insert into serial_issue_batches values(?,?)', batch, member)
  return p.tx(() => {
    const root = randomUUID(),
      watch = randomUUID(),
      consent = randomUUID()
    const input = 'Verify the assigned revision ' + head + wording + '.'
    p.run('insert into roots(id,objective) values(?,?)', root, input)
    const task: string = p.task(root, member, thread, input)
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,8,?,'[]',?,'watching',0,0)`,
      watch,
      member,
      thread,
      'example/demo',
      url,
      JSON.stringify({ head }),
    )
    p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,'main','Checking')", watch, consent)
    p.run('insert into serial_issue_batch_watches values(?,?,?)', batch, watch, consent)
    p.run("insert into issue_batch_reviews(watch,head,phase,task) values(?,?,'triage',?)", watch, head, task)
    p.run('insert into issue_batch_review_scopes values(?,?,null)', task, consent)
    return task
  })
}

const selectInApp = ({ p, thread }: Desk, task: string) =>
  p.event(thread, task, 'owner', 'text', { text: 'See this.', appContext: { item: 'Selected uploader' } })

const toolNames = (body: string): string[] =>
  (JSON.parse(JSON.parse(body)).tools ?? []).map((tool: { function: { name: string } }) => tool.function.name)

test('a PR repair gets only its assignment: no chat history, session, operations or attachments', async (t) => {
  const d = await desk(t)
  const { task } = await careRepair(d)
  const input: string = d.p.one('select input from tasks where id=?', task).input
  d.p.run("insert into operations values(?,?,'note.create','{}','unknown')", randomUUID(), task)
  selectInApp(d, task)
  const context = await d.prepare(task)

  assert.equal(context.prompt, input)
  assert.deepEqual(context.recent, [])
  assert.deepEqual(context.chatHistory(), [])
  assert.deepEqual(context.ops, [])
  assert.deepEqual(context.deliveries, [])
  assert.deepEqual(context.attachments, { context: '', images: [] })
  assert.equal(context.agentContext(), '')
  assert.equal(context.attachedContext(), '')
  assert.equal(context.last, undefined)
  assert.equal(context.compatibleSession, false)
  assert.equal(context.file, undefined)
  assert.equal(context.providerThread, task)
  assert.equal(context.manifest.prJob, true)
  assert.equal(context.personal, false)
  assert.equal(context.canPageContext, false)
  assert.equal(context.toolkitAllowed, true)
  assert.equal(context.principal.care?.task, task)
  assert.deepEqual(context.catalogSkills, [])
  assert.doesNotMatch(context.sys + context.prompt, new RegExp(secret))
  assert.doesNotMatch(context.sys, /For assigned engineering work, publish the requested PR/)
})

test('a PR repair keeps its tools when its text or an answered card would remove them', async (t) => {
  const d = await desk(t)
  const { task } = await careRepair(d)
  d.p.run("update tasks set input=input||' Reply without using tools.' where id=?", task)
  const row = d.p.one('select * from tasks where id=?', task)
  const card = d.p.card(row, 'input', { question: 'Which behavior?' })
  d.p.run("update cards set state='submitted',answer='{}' where id=?", card)
  const context = await d.prepare(task)
  assert.equal(context.noTools, false)
  assert.equal(context.toolkitAllowed, true)
})

test('a PR repair too long for one prompt is cut with directions to read the rest', async (t) => {
  const d = await desk(t)
  const { task } = await careRepair(d)
  d.p.run('update tasks set input=? where id=?', 'Repair. '.repeat(8000), task)
  const { prompt } = await d.prepare(task)
  assert.equal(
    prompt,
    'Repair. '.repeat(500) +
      '\nRead the rest of this repair assignment with assignment.brief starting at offset 4000. Follow each next offset before acting.',
  )
})

test('a PR repair runs with toolkit tools only, is billed as a build and leaves the chat session alone', async (t) => {
  const d = await desk(t)
  const { p } = d
  const { task, watch } = await careRepair(d)
  await d.run(task)

  const chatTools = toolNames(d.requests[0]),
    tools = toolNames(d.requests[1])
  assert.ok(chatTools.includes('request_secret'))
  assert.ok(!tools.includes('request_secret'))
  assert.ok(tools.some((name) => name.startsWith('pack_')))
  assert.ok(
    tools.every((name) => name.startsWith('pack_')),
    tools.join(),
  )
  assert.doesNotMatch(d.requests[1], new RegExp(secret))
  const segment = p.one('select file,manifest from segments where task=?', task)
  assert.ok(segment.file.includes(task))
  assert.equal(JSON.parse(segment.manifest).prJob, true)
  assert.equal(p.one('select file from threads where id=?', d.thread).file, d.chatFile)
  assert.equal(p.one('select surface from model_usage where task=?', task).surface, 'build')

  // The model answered without recording an outcome, so the watch holds the repair and the chat stays quiet.
  assert.equal(p.one('select state from tasks where id=?', task).state, 'blocked')
  const care = p.one('select disposition,note from watch_care where watch=?', watch)
  assert.equal(care.disposition, 'waiting')
  assert.match(care.note, /^The repair ended without recording an outcome\./)
  assert.equal(p.rows("select 1 from events where task=? and author=? and kind='text'", task, d.member).length, 0)
})

test('a PR repair with a recorded outcome completes without a chat reply', async (t) => {
  const d = await desk(t)
  const { p } = d
  const { task, watch } = await careRepair(d)
  d.answer(() => {
    p.run("update watch_care set disposition='waiting',note='Waiting for CI' where watch=?", watch)
    return workerReply('Recorded.')
  })
  await d.run(task)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'completed')
  assert.equal(p.one('select note from watch_care where watch=?', watch).note, 'Waiting for CI')
  assert.equal(p.rows("select 1 from events where task=? and author=? and kind='text'", task, d.member).length, 0)
})

test('a failed PR repair reports to its watch and does not undo a model switch', async (t) => {
  const d = await desk(t)
  const { p } = d
  const { task, watch } = await careRepair(d)
  const previous = JSON.stringify({ ...fixtureBinding, model: 'earlier' })
  p.run('update threads set previous_binding=? where id=?', previous, d.thread)
  d.answer(() => {
    throw Error('Provider offline')
  })
  await d.run(task)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'blocked')
  assert.match(
    p.one('select note from watch_care where watch=?', watch).note,
    /Recheck the PR and completed operations/,
  )
  assert.equal(p.rows("select 1 from events where task=? and kind='error'", task).length, 0)
  assert.equal(p.one('select previous_binding from threads where id=?', d.thread).previous_binding, previous)
})

test('a batch PR job keeps its own session but the ordinary prompt, guidance and wording rules', async (t) => {
  const d = await desk(t)
  const task = batchReview(d)
  selectInApp(d, task)
  const context = await d.prepare(task)
  assert.equal(context.providerThread, task)
  assert.equal(context.manifest.prJob, true)
  assert.equal(context.personal, false)
  assert.equal(context.last, undefined)
  assert.equal(context.toolkitAllowed, true)
  assert.equal(context.principal.care, undefined)
  assert.match(context.attachedContext(), /Selected uploader/)
  assert.match(context.prompt, /Selected uploader/)
  assert.match(context.sys, /For assigned engineering work, publish the requested PR/)
  assert.match(context.prompt, /Quoted history: /)
  assert.match(context.prompt, /Current instruction: /)
  assert.doesNotMatch(context.prompt, new RegExp(secret))
})

test('a batch PR job asked to work without tools gets none', async (t) => {
  const d = await desk(t)
  const context = await d.prepare(batchReview(d, ' without using tools'))
  assert.equal(context.noTools, true)
  assert.equal(context.toolkitAllowed, false)
})

test('an ordinary chat still resumes its own session and history', async (t) => {
  const d = await desk(t)
  const context = await d.prepare(d.p.message(d.thread, 'What was the topic?'))
  assert.equal(context.providerThread, d.thread)
  assert.equal(context.personal, true)
  assert.equal(context.compatibleSession, true)
  assert.equal(context.file, d.chatFile)
  assert.equal('prJob' in context.manifest, false)
  assert.ok(context.recent.some((event) => event.body.includes(secret)))
})
