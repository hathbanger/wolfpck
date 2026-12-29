import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import test, { type TestContext } from 'node:test'
import { trialVersion } from '../runtime/apps/repair-learning.ts'
import { repairRounds } from '../runtime/apps/repair-outcomes.ts'
import { Engine } from '../runtime/engine.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { pauseForUpdate } from '../runtime/restart-recovery.ts'
import { buildPackSnapshot, snapshotMain, snapshotWindow } from '../runtime/snapshot-build.ts'
import { snapshotEvents } from '../runtime/snapshot-events.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { buildContext } from '../runtime/turn/context.ts'
import { selectBinding } from '../runtime/turn/select-binding.ts'
import { runSpecialJob } from '../runtime/turn/special-job.ts'
import { replay } from '../scripts/harness-replay.ts'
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
  assert.doesNotMatch(context.sys, /When the assignment requires a PR, publish it with github\.pull_request/)
})

async function repairReceipts(t: TestContext, request?: string) {
  const d = await desk(t)
  const { p, thread, member } = d
  const task = request ? p.message(thread, request) : (await careRepair(d)).task
  const first = p.claim()!
  assert.equal(first.id, task)
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task, '{}')
  const at = Date.now()
  function record(action?: string) {
    const id = randomUUID()
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
      values(?,'agent',?,'default',?,?,?,'github.pull_request','native',0,?,?,'ok','[]')`,
      id,
      member,
      thread,
      run,
      first.root,
      at,
      at,
    )
    if (action) p.run('insert into watch_work_steps values(?,?)', id, action)
  }
  return { p, task, at, record }
}

test('repair credit follows a published commit, even when an update can succeed without pushing', async (t) => {
  const { p, task, at, record } = await repairReceipts(t)
  p.run("update tasks set state='completed' where id=?", task)
  p.run(
    `insert into model_usage(id,at,task,surface,model,provider,input,cached,outcome)
      values(?,?,?,'task','fixture','fixture',30,20,'ok')`,
    randomUUID(),
    at,
    task,
  )
  const pushed = (to = at + 100) => repairRounds(p.db, 0, to, trialVersion).find((r) => r.task === task)?.pushed
  record('update')
  assert.equal(pushed(), 0, 'format found nothing to change')
  record('update')
  assert.equal(pushed(), 0, 'target branch already included')
  p.run('update watch_repair_evidence set published=?,published_at=? where task=?', 'b'.repeat(40), at + 5, task)
  assert.equal(pushed(at + 5), 0, 'publication outside the window')
  assert.equal(pushed(), 1)
  p.run('delete from watch_repair_evidence where task=?', task)
  assert.equal(pushed(), 1, 'historical rounds only have activity receipts')
})

test('replay recognizes recorded PR actions, skips unknowns and respects disabled tools', async (t) => {
  const { p, at, record } = await repairReceipts(
    t,
    'Use github.pr status to inspect this pull request, test with try and push',
  )
  const offers = async () =>
    (await replay(dirname(p.dir), { from: at, to: at + 1, limit: 3, sample: 0 })).decisions.offer
  for (const action of ['inspect', 'check', 'update']) record(action)
  const covered = await offers()
  assert.equal(covered.compared, 3)
  assert.equal(covered.changed, 0)
  record()
  const all = await offers()
  assert.equal(all.changed, 0)
  assert.equal(all.skipped['missing PR action'], 1)
  p.run("insert into kit_disabled values('github.pull_request')")
  assert.equal((await offers()).changed, 4)
})

test('after an update a watched repair gets its own receipts even when the assignment needs paging', async (t) => {
  const d = await desk(t)
  const { p, thread, member } = d
  const { task } = await careRepair(d)
  const first = p.claim()!
  assert.equal(first.id, task)
  const run = randomUUID()
  const receipt = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task, '{}')
  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence)
      values(?,'agent',?,'default',?,?,?,'github.issue_update','native',0,?,'ok',?)`,
    receipt,
    member,
    thread,
    run,
    first.root,
    Date.now(),
    JSON.stringify([secret]),
  )
  p.run("insert into watch_work_steps values(?,'comment')", receipt)
  // A long investigation after the write must not push its receipt out of the handoff.
  for (let i = 0; i < 41; i++) {
    const read = randomUUID()
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence)
      values(?,'agent',?,'default',?,?,?,'github.pull_request','native',0,?,'ok','[]')`,
      read,
      member,
      thread,
      run,
      first.root,
      Date.now() + i,
    )
    p.run("insert into watch_work_steps values(?,'inspect')", read)
  }
  p.run('update tasks set input=? where id=?', 'Repair. '.repeat(3999), task)
  assert.equal(pauseForUpdate(p, { id: task, root: first.root, owner: member, epoch: first.epoch }), true)
  const context = await d.prepare(task)
  assert.equal(context.last, undefined)
  assert.match(context.prompt, /assignment\.brief starting at offset 4000/)
  assert.match(context.prompt, /do not repeat a completed write/)
  assert.ok(context.prompt.includes(receipt))
  assert.match(context.prompt, /"action":"comment"/)
  assert.match(context.prompt, /Some calls are omitted/)
  assert.equal(context.prompt.match(/"receipt":/g)?.length, 40)
  assert.doesNotMatch(context.prompt, new RegExp(secret))
})

test('watch checkpoints stay on the task without filling chat or hiding reports and personal checkpoints', async (t) => {
  const d = await desk(t)
  const { p, thread } = d
  const { task } = await careRepair(d)
  const personal = p.message(thread, 'Please check the file.')
  const checkpoint = { text: 'Checkpoint', inputBudgetCheckpoint: { checkpoint: 1, input: 1_573_722 } }
  const hidden = p.event(thread, task, 'system', 'status', checkpoint)
  const report = p.event(thread, task, 'system', 'report', { text: 'PR report' })
  const alert = p.event(thread, task, 'system', 'status', { text: 'Review needed' })
  const direct = p.event(thread, personal, 'system', 'status', checkpoint)
  for (let n = 0; n < snapshotWindow * 3 + 1; n++) p.event(thread, task, 'system', 'status', checkpoint)
  const main = snapshotMain(p, undefined, undefined)
  for (const full of [true, false]) {
    const snapshot = buildPackSnapshot(p, full, main, snapshotEvents())
    const ids = snapshot.events.map((event) => event.id)
    assert.ok(!ids.includes(hidden))
    assert.ok(ids.includes(report) && ids.includes(alert) && ids.includes(direct))
    assert.equal(snapshot.eventHistory[thread], undefined)
  }
  assert.equal(
    JSON.parse(p.one('select body from events where id=?', hidden).body).inputBudgetCheckpoint.input,
    1_573_722,
  )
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
  assert.match(context.sys, /When the assignment requires a PR, publish it with github\.pull_request/)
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
