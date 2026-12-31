import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import test, { type TestContext } from 'node:test'
import { trialVersion } from '../runtime/apps/repair-learning.ts'
import { repairRounds } from '../runtime/apps/repair-outcomes.ts'
import { Engine } from '../runtime/engine.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { recoverInterruptedWork } from '../runtime/pack-recovery.ts'
import { pauseForUpdate } from '../runtime/restart-recovery.ts'
import { allTasks, buildPackSnapshot, snapshotMain, snapshotWindow } from '../runtime/snapshot-build.ts'
import { snapshotEvents } from '../runtime/snapshot-events.ts'
import { ownerPrincipal, running } from '../runtime/toolkit/host.ts'
import { buildContext } from '../runtime/turn/context.ts'
import { selectBinding } from '../runtime/turn/select-binding.ts'
import { runSpecialJob } from '../runtime/turn/special-job.ts'
import { replay } from '../scripts/harness-replay.ts'
import { workerReply } from './fixtures/fast-conversation.ts'
import { fixtureBinding, tempPack } from './fixtures/pack.ts'
import { currentTask } from '../ui/app/current-task.ts'
import { repairPatience, repairPlaces } from '../runtime/repair-places.ts'
import { githubLimitedUntil, noteGithubLimit } from '../runtime/apps/github-read.ts'
import { limits, type Pack } from '../runtime/store.ts'
import { claimPush, holdForSide } from '../runtime/toolkit/side-tool.ts'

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

const pull = (number: number) => 'https://github.com/example/demo/pull/' + number

// Watched pull requests whose failing check needs a repair, all queued for one agent.
async function repairQueue(t: TestContext, numbers: number[]) {
  const { p, threads } = tempPack(t, { agents: ['Tally', 'Bolt'] })
  const memberOf = (name: string): string => p.one('select owner from threads where id=?', threads[name]).owner
  const owner = ownerPrincipal(p, memberOf('Tally'))
  const repairs: string[] = []
  for (const number of numbers) {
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
    const issue = {
      url: pull(number),
      number,
      kind: 'pull_request',
      title: 'Fix ' + number,
      state: 'OPEN',
      labels: [],
      tracking,
    }
    await manageWatches(
      p,
      owner,
      { action: 'start', target: pull(number), care: true },
      async () => ({ configuredRepository: 'example/demo', issues: [issue] }),
      owner.guard,
    )
    repairs.push(
      p.one('select j.task from watch_care_jobs j join github_watches w on w.id=j.watch where w.number=?', number).task,
    )
  }
  // What a teammate or a routine hands over: nothing in it was typed by the owner.
  const handOff = (text: string, name = 'Tally') => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, text)
    return p.task(root, memberOf(name), threads[name]!, text)
  }
  const draft = (task: string, number: number, edits = '[{"path":"a.ts"}]') =>
    p.run(
      "insert or replace into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,'example/demo',?,'fix',?,'',?)",
      task,
      pull(number),
      head,
      edits,
    )
  return { p, threads, repairs, handOff, draft, claim: () => p.claim()?.id as string | undefined }
}

test('work from the owner or a teammate starts before repairs that were queued earlier, and repairs run beside it', async (t) => {
  const { p, threads, repairs, handOff, claim } = await repairQueue(t, [8, 9])
  const handed = handOff('Review the release notes.')
  assert.equal(claim(), handed)
  const asked = p.message(threads.Bolt!, 'Are you there?')
  assert.equal(claim(), asked)
  assert.deepEqual([claim(), claim()], repairs, 'they do not wait for the agent they belong to')
  assert.equal(claim(), undefined)
})

test('a repair does not keep its agent from starting other work', async (t) => {
  const { p, threads, repairs, claim } = await repairQueue(t, [8])
  assert.equal(claim(), repairs[0])
  const asked = p.message(threads.Tally!, 'Are you there?')
  assert.equal(claim(), asked)
  p.message(threads.Tally!, 'And now?')
  assert.equal(claim(), undefined, 'its own chat still takes one message at a time')
})

test('a repair that has waited long enough goes before newer work', async (t) => {
  const { p, repairs, handOff, claim } = await repairQueue(t, [8, 9])
  handOff('Review the release notes.')
  p.run('update watch_repair_rounds set queued_at=? where task=?', Date.now() - repairPatience - 1_000, repairs[1]!)
  assert.equal(claim(), repairs[1])
  assert.notEqual(claim(), repairs[0], 'one that has not waited long still follows')
})

test('a repair that alone holds up an approved merge goes before other repairs, and after requested work', async (t) => {
  const { p, repairs, handOff, claim } = await repairQueue(t, [8, 9, 10])
  const handed = handOff('Review the release notes.')
  const watch = p.one('select watch from watch_care_jobs where task=?', repairs[2]).watch
  p.run("insert into watch_merge(watch,consent,base,detail) values(?,'yes','main','Waiting')", watch)
  p.run(
    "insert into merge_waits(watch,consent,task,head,at) values(?,'yes',?,?,?)",
    watch,
    repairs[2]!,
    head,
    Date.now(),
  )
  p.run('update watch_repair_rounds set queued_at=? where task=?', Date.now() - repairPatience - 1_000, repairs[1]!)
  assert.equal(claim(), repairs[1], 'the one that has waited too long')
  assert.deepEqual([claim(), claim(), claim()], [handed, repairs[2], repairs[0]])
})

test('repairs leave places in the Pack for other work', async (t) => {
  const { p, threads, claim } = await repairQueue(t, [8, 9, 10, 11, 12, 13, 14, 15])
  let started = 0
  while (claim()) started++
  assert.equal(started, limits.pack - limits.ownerPlaces)
  const asked = p.message(threads.Tally!, 'Are you there?')
  assert.equal(claim(), asked)
})

test('a repair waits while another job is changing its pull request', async (t) => {
  const { p, repairs, handOff, draft, claim } = await repairQueue(t, [8, 9])
  const own = handOff('Fix the importer in #8.')
  assert.equal(claim(), own)
  draft(own, 8)
  assert.equal(claim(), repairs[1], 'the other pull request is free')
  assert.equal(claim(), undefined)
  draft(own, 8, '[]')
  p.run(
    'insert into pr_push_tests(head,url,root,passed,left_to_ci,at) select ?,?,root,1,0,? from tasks where id=?',
    head,
    pull(8),
    Date.now(),
    own,
  )
  assert.equal(claim(), undefined, 'it has pushed there')
  p.finish(p.one('select * from tasks where id=?', own), 'completed')
  assert.equal(claim(), repairs[0])
})

// A push as the host sees it: in the list of running calls until it ends.
function pusher(p: Pack, task: string, number: number, action = 'update') {
  const tool = action === 'rerun_failed' ? 'github.watch' : 'github.pull_request'
  const key = randomUUID()
  const run = randomUUID()
  const row = p.one('select * from tasks where id=?', task)
  p.run('insert into segments(id,thread,task) values(?,?,?)', run, row.thread, task)
  const c = { run, session: row.thread, member: row.owner, root: row.root, actor: 'agent' }
  running.set(key, { p, c, tool, abort: new AbortController() } as never)
  const a = { action, target: pull(number) }
  return {
    begin: () => holdForSide({ p, c, tool, a, key, result: {} } as never),
    end: () => void running.delete(key),
  }
}

test('while a repair works on a pull request only the repair pushes to it', async (t) => {
  const { p, repairs, handOff, claim } = await repairQueue(t, [8])
  const own = handOff('Fix the importer in #8.')
  assert.deepEqual([claim(), claim()], [own, repairs[0]])
  const push = (task: string, number: number, action?: string) => {
    const call = pusher(p, task, number, action)
    try {
      return call.begin()
    } finally {
      call.end()
    }
  }
  assert.throws(() => push(own, 8), /A repair is working on this pull request now/)
  assert.throws(() => push(own, 8, 'rerun_failed'), /A repair is working on this pull request now/)
  assert.equal(push(own, 8, 'inspect'), false)
  assert.equal(push(own, 9), false)
  assert.equal(push(repairs[0]!, 8), false)
  p.finish(p.one('select * from tasks where id=?', repairs[0]), 'completed')
  assert.equal(push(own, 8), false)
})

test('when both start at the same moment only one of them pushes', async (t) => {
  const { p, repairs, handOff, claim } = await repairQueue(t, [8])
  const own = handOff('Fix the importer in #8.')
  assert.equal(claim(), own)
  const first = pusher(p, own, 8)
  assert.equal(first.begin(), false)
  assert.equal(claim(), repairs[0], 'nothing was saved yet that shows what the push is for')
  const second = pusher(p, repairs[0]!, 8)
  assert.throws(() => second.begin(), /Another job is pushing to this pull request now/)
  assert.throws(() => pusher(p, own, 8).begin(), /A repair is working on this pull request now/)
  first.end()
  assert.equal(second.begin(), false)
  second.end()
})

test('one call can push twice, and to two pull requests, and holds both until it ends', async (t) => {
  const { p, handOff, claim } = await repairQueue(t, [])
  const tasks = [handOff('Update both branches.'), handOff('Fix the importer.', 'Bolt')]
  assert.deepEqual([claim(), claim()], tasks)
  const calls = tasks.map((task) => {
    const run = randomUUID()
    const key = randomUUID()
    p.run('insert into segments(id,thread,task) values(?,(select thread from tasks where id=?),?)', run, task, task)
    running.set(key, { p, tool: 'computer.run' } as never)
    return { p, c: { run }, key } as unknown as Parameters<typeof claimPush>[0]
  })
  const [both, other] = calls as [(typeof calls)[0], (typeof calls)[0]]
  for (const number of [8, 9, 8]) claimPush(both, pull(number))
  for (const number of [8, 9]) assert.throws(() => claimPush(other, pull(number)), /Another job is pushing/)
  running.delete(both.key)
  for (const number of [8, 9]) claimPush(other, pull(number))
  running.delete(other.key)
})

for (const crashes of ['repair', 'own'] as const)
  test(`a crash lets go of the pull request: ${crashes === 'own' ? "the agent's own job" : 'the repair'}`, async (t) => {
    const { p, repairs, handOff, draft, claim } = await repairQueue(t, [8])
    const own = handOff('Fix the importer in #8.')
    assert.equal(claim(), own)
    if (crashes === 'own') draft(own, 8)
    assert.equal(claim(), crashes === 'own' ? undefined : repairs[0])
    // The process ends here, in the middle of both.
    running.clear()
    recoverInterruptedWork(p)
    const state = (task: string) => p.one('select state from tasks where id=?', task).state
    assert.notEqual(state(own), 'running')
    if (crashes === 'own') {
      assert.equal(claim(), repairs[0])
      return
    }
    assert.notEqual(state(repairs[0]!), 'running')
    assert.equal(pusher(p, own, 8).begin(), false)
    running.clear()
  })

test('one Mac runs a limited number of repairs at once, over all its Packs', async (t) => {
  const packs = [await repairQueue(t, [8, 9, 10]), await repairQueue(t, [11, 12, 13])]
  const started: string[] = []
  const engine = new Engine(new Set(packs.map(({ p }) => p)), async () => assert.fail('no model call'))
  Object.assign(engine, { run: async (_: unknown, task: { id: string }) => void started.push(task.id) })
  engine.tick()
  assert.equal(started.length, repairPlaces)
  const asked = packs[1]!.p.message(packs[1]!.threads.Tally!, 'Are you there?')
  engine.tick()
  assert.deepEqual(started.slice(repairPlaces), [asked])
})

test('a repair the owner asked for starts when automatic ones have taken every place', async (t) => {
  const { p, repairs } = await repairQueue(t, [8, 9, 10, 11, 12, 13])
  const started: string[] = []
  const engine = new Engine(new Set([p]), async () => assert.fail('no model call'))
  Object.assign(engine, { run: async (_: unknown, task: { id: string }) => void started.push(task.id) })
  engine.tick()
  assert.deepEqual(started, repairs.slice(0, repairPlaces))
  const asked = repairs[5]!
  p.run(
    "insert into app_requests(app,version,thread,id,operation,task,at) select 'babysitting','1',thread,?,'{}',id,? from tasks where id=?",
    randomUUID(),
    Date.now(),
    asked,
  )
  engine.tick()
  assert.deepEqual(started.slice(repairPlaces), [asked], 'a fifth automatic one waits')
})

test('while GitHub refuses requests no new repair starts, and other work, a running repair and one the owner asked for do', async (t) => {
  const { p, repairs, handOff } = await repairQueue(t, [8, 9, 10, 11])
  const started: string[] = []
  const engine = new Engine(new Set([p]), async () => assert.fail('no model call'))
  Object.assign(engine, { run: async (_: unknown, task: { id: string }) => void started.push(task.id) })
  p.run('update tasks set epoch=1 where id=?', repairs[1]!)
  p.run('update watch_repair_rounds set asked=1 where task=?', repairs[2]!)
  const other = handOff('Read the release notes')
  noteGithubLimit(Date.now() + 1500)
  engine.tick()
  assert.deepEqual(new Set(started), new Set([other, repairs[1], repairs[2]]))
  await new Promise((resolve) => setTimeout(resolve, githubLimitedUntil()! - Date.now() + 10))
  engine.tick()
  assert.deepEqual(new Set(started.slice(3)), new Set([repairs[0], repairs[3]]), 'they start after the reset')
})

test("a chat's status line is about the owner's request while a repair runs beside it", async (t) => {
  const { p, threads, repairs, claim } = await repairQueue(t, [8])
  const shown = () => currentTask(allTasks(p, false).tasks.filter(({ thread }) => thread === threads.Tally))?.id
  assert.equal(claim(), repairs[0])
  assert.equal(shown(), repairs[0])
  const asked = p.message(threads.Tally!, 'Are you there?')
  assert.equal(shown(), asked)
  assert.equal(claim(), asked)
  assert.equal(shown(), asked)
})
