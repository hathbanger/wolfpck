import { workshopTerminalDenials } from '../runtime/workshop/terminal-denials.ts'
import { agentBackground, orderClosing, withoutAgentBackground } from '../runtime/order-background.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import {
  WorkshopWords,
  type Unwritten,
  habitResult,
  habitResults,
  wordsSchema,
  recoverWorkshop,
  workshopAct,
  workshopAction,
  workshopHome,
} from '../runtime/workshop/home.ts'
import { escalateRepeatBlocks } from '../runtime/workshop/repeat-blocks.ts'
import { installPermissionCases } from '../runtime/workshop/permissions-cases.ts'
import { installOwnerHandoffs } from '../runtime/workshop/owner-handoffs.ts'
import { ownerAct, settleOwnerActions } from '../runtime/owner-actions.ts'
import { commandCenterDeck } from '../runtime/command-center-home.ts'
import { roleFor } from '../server/roles.ts'
import { pendingNotificationItems } from '../runtime/pack-inbox.ts'
import { workshopNews } from '../runtime/snapshot-build.ts'

test('bulk review clears the Workshop badge without touching other updates or decisions', async (t) => {
  const { w, p, center, rivet, rivetThread } = shop(t)
  const thread = workshopIdentity(w)!.thread
  const member = w.one('select owner from threads where id=?', thread).owner
  w.db.exec(`
    drop view if exists workshop_inbox_updates;
    create table fixture_workshop_updates(event text primary key);
    create view workshop_inbox_updates as select event from fixture_workshop_updates;
  `)
  const update = () => {
    const id = w.event(thread, null, member, 'text', { text: 'Workshop update' })
    w.run('insert into fixture_workshop_updates values(?)', id)
    return id
  }
  const ids = Array.from({ length: 103 }, update)
  const hidden = update()
  w.run('insert into hidden_messages(event) values(?)', hidden)
  const reviewed = update()
  w.run('insert into inbox_reviewed(event) values(?)', reviewed)
  const local = w.event(thread, null, member, 'text', { residentWin: 1, text: 'General Pack update' })
  const elsewhere = p.event(rivetThread, null, rivet, 'text', { residentWin: 1, text: 'Other Pack update' })
  const root = randomUUID()
  w.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
  const task = w.task(root, member, thread, 'Approve the rollout', 'waiting_for_approval')
  const operation = randomUUID()
  w.run("insert into operations values(?,?,'coding.edit','{}','pending')", operation, task)
  const approval = w.event(thread, task, member, 'approval', { id: operation })
  const question = w.task(root, member, thread, 'Choose a rollout', 'waiting_for_input')
  w.card(w.one('select * from tasks where id=?', question), 'input', { question: 'Which rollout?' })
  const decision = w.one("select id from events where task=? and kind='card'", question).id
  assert.equal(workshopNews(w), 103)
  const act = workshopAction.parse({ do: 'markUpdatesRead' })
  const key = randomUUID()
  assert.deepEqual(await workshopAct(w, [p], center, act, key, never), { unread: 0 })
  assert.equal(workshopNews(w), 0)
  assert.deepEqual(
    new Set(w.rows('select event from inbox_reviewed').map((row) => row.event)),
    new Set([...ids, reviewed]),
  )
  assert.deepEqual(new Set(pendingNotificationItems(w).map((item) => item.id)), new Set([local, approval, decision]))
  assert.deepEqual(
    pendingNotificationItems(p).map((item) => item.id),
    [elsewhere],
  )
  assert.equal(w.one('select state from operations where id=?', operation).state, 'pending')
  update()
  assert.deepEqual(
    await workshopAct(w, [p], center, act, key, never),
    { unread: 1 },
    'a retry preserves a newer update',
  )
  assert.equal(workshopNews(w), 1)
})

const binding = { provider: 'ollama', model: 'fixture' } as const
const day = 86_400_000
function shop(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-home-'))
  const p = new Pack(dir, randomUUID(), 'Storefront')
  const center = new Pack(dir, randomUUID(), 'Command Center')
  const packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => {
    for (const pack of new Set([...packs, w, center])) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  installSkillTables(w)
  installReviews(w)
  const rivetThread = p.agent('Rivet', 'Builder', 'R', binding)
  return {
    p,
    w,
    center,
    rivetThread,
    rivet: p.one('select owner from threads where id=?', rivetThread).owner as string,
  }
}
const home = (w: Pack, packs: Pack[], center = w, all = false) => workshopHome(w, packs, [], center, { all })
function habit(w: Pack, owner: string, name: string, outcomes: string[], scope = 'agent') {
  w.run("insert or ignore into skill_content(ref,body) values('fixture','1. Look at the page.')")
  w.run(
    "insert into skill_versions values(?,?,?,1,'Look first','fixture','Dexter',?)",
    scope,
    owner,
    name,
    Date.now() - 5 * day,
  )
  w.run("insert into skill_heads(scope,owner,name,version,status) values(?,?,?,1,'active')", scope, owner, name)
  outcomes.forEach((outcome, n) =>
    w.run(
      'insert into skill_uses(id,scope,owner,name,version,run,at,outcome) values(?,?,?,?,1,?,?,?)',
      randomUUID(),
      scope,
      owner,
      name,
      String(n),
      Date.now() - 1000,
      outcome,
    ),
  )
}
const never = async () => assert.fail('nothing else should run')

test('viewers may read the Workshop, and only an owner or admin may press its buttons', () => {
  assert.equal(roleFor('workshopHome'), 'viewer')
  assert.equal(roleFor('workshopAct'), 'admin')
  assert.equal(workshopAction.safeParse({ do: 'slip', id: 'x', text: 'do something else' }).success, true)
  assert.equal(workshopAction.safeParse({ do: 'run', text: 'x' }).success, false)
})

test('a habit is judged by what agents reported, and a new one gets time', () => {
  const now = Date.now()
  const base = { status: 'active', created: now - 5 * day, used: 0, worked: 0, failed: 0 }
  const state = (row: Partial<typeof base>) => habitResult({ ...base, ...row }, now).state
  assert.equal(state({}), 'unused')
  assert.equal(state({ created: now - 3600_000 }), 'early')
  assert.equal(state({ used: 4, worked: 2 }), 'early')
  assert.equal(state({ used: 9, worked: 8, failed: 1 }), 'working')
  assert.equal(state({ used: 5, worked: 3, failed: 2 }), 'struggling')
  assert.equal(state({ status: 'disabled', used: 9, worked: 9 }), 'removed')
})

test('a proven lesson is put into one corrected sentence, once', async (t) => {
  const { p, w, rivet } = shop(t)
  habit(w, `${p.id}/${rivet}`, 'check-the-live-page', ['applied', 'applied', 'applied', 'applied', 'failed'])
  habit(w, p.id, 'check-the-live-page', ['applied', 'applied', 'applied'], 'pack')
  habit(w, p.id, 'ask-one-question', ['applied', 'failed', 'failed'], 'pack')
  habit(w, p.id, 'too-new', ['applied'], 'pack')
  assert.deepEqual(habitResults(w).totals, { active: 4, working: 2, struggling: 1, unused: 0, early: 1 })
  assert.equal(home(w, [p]).lead, null, 'no sentence is made up before one is written')
  const asked: Unwritten[] = []
  const words = new WorkshopWords(async (_, wanted) => {
    asked.push(wanted)
    return wordsSchema.parse({
      lessons: [
        ...wanted.lessons.map(({ id }) => ({
          id,
          before: 'Rivet checks',
          was: 'the code',
          now: 'the running page',
          after: 'before saying it’s live.',
          why: 'It said done too early.',
        })),
        { id: 'made-up', before: 'Agents', was: 'a', now: 'b' },
        { id: 'broken' },
      ],
      slips: wanted.slips.map(({ id }) => ({ id, headline: 'Agents ask too many questions' })),
    })
  })
  await words.refresh(w, [p])
  assert.equal(asked[0].lessons.length, 1, 'the same habit taught twice is one lesson')
  assert.equal(asked[0].lessons[0].who, 'Rivet in Storefront')
  const view = home(w, [p])
  assert.deepEqual(view.lead?.change, {
    before: 'Rivet checks',
    was: 'the code',
    now: 'the running page',
    after: 'before saying it’s live.',
  })
  assert.deepEqual([view.lead?.worked, view.lead?.judged], [4, 5])
  assert.deepEqual(view.lessons, [], 'the headline is not repeated below')
  assert.deepEqual(
    view.slips.map((slip) => [slip.headline, slip.count]),
    [['Agents ask too many questions', '2 of 3 tries']],
  )
  assert.equal(w.rows("select 1 from workshop_words where id='made-up'").length, 0)
  assert.equal(view.all, undefined)
  assert.equal(home(w, [p], w, true).all?.length, 4)
  await words.refresh(w, [p], Date.now() + day)
  assert.equal(asked.length, 1, 'nothing new means no model call')
  habit(w, p.id, 'hard-to-explain', ['applied', 'applied', 'applied'], 'pack')
  let calls = 0
  const skips = new WorkshopWords(async () => {
    calls++
    return { lessons: [], slips: [] }
  })
  const now = Date.now()
  await skips.refresh(w, [p], now)
  await skips.refresh(w, [p], now + day)
  assert.equal(calls, 1, 'a lesson the writer skipped is not asked about again the next day')
  assert.equal(home(w, [p]).lessons.length, 0)
  await skips.refresh(w, [p], now + 8 * day)
  assert.equal(calls, 2)
})

test('Fix it starts one real job, and its result comes back to the page', async (t) => {
  const { p, w, center } = shop(t)
  const { dexter, thread } = workshopIdentity(w)!
  const key = randomUUID()
  const act = { do: 'fix', text: 'They say done before checking' } as const
  await workshopAct(w, [p], center, act, key, never)
  await workshopAct(w, [p], center, act, key, never)
  const jobs = w.rows(
    "select id,input from tasks where thread=? and input like '%They say done before checking%'",
    thread,
  )
  assert.equal(jobs.length, 1, 'a repeated press does not start a second job')
  assert.deepEqual(
    home(w, [p], center).fixes.map((fix) => [fix.title, fix.state]),
    [['They say done before checking', 'working']],
  )
  w.run("update tasks set state='completed' where id=?", jobs[0].id)
  w.event(thread, jobs[0].id, dexter, 'text', { text: 'Done: Agents now open the page first.' })
  const notices = settleOwnerActions(center, [w, p])
  assert.equal(notices.length, 1, 'the owner hears about it')
  const [fix] = home(w, [p], center).fixes
  assert.equal(fix.state, 'done')
  assert.equal(fix.result, 'Agents now open the page first.')
})

test('Clear dismisses automatic fixes alone and alongside manual reports without losing their chats', async (t) => {
  const { p, w, center } = shop(t)
  const { dexter, thread } = workshopIdentity(w)!
  const reports = () => home(w, [p], center).fixes
  const clear = (ids: string[]) => ownerAct(center, { do: 'dismiss', ids }, randomUUID(), [], never)
  const finish = () => {
    for (const { task } of center.rows("select task from howl_actions where state='working'")) {
      w.run("update tasks set state='completed' where id=?", task)
      w.event(thread, task, dexter, 'text', { text: 'Done: Checked the change.' })
    }
    settleOwnerActions(center, [w, p])
  }

  for (const name of ['ask-one-question', 'check-the-result'])
    habit(w, p.id, name, ['applied', 'failed', 'failed'], 'pack')
  await recoverWorkshop(w, [p], center, never)
  finish()
  const [single, other] = reports()
  assert.equal(single.state, 'done')
  await clear(single.ids)
  assert.deepEqual(
    reports().map((row) => row.ids),
    [other.ids],
  )

  const manual = randomUUID()
  await workshopAct(w, [p], center, { do: 'fix', text: other.title }, manual, never)
  finish()
  const [group] = reports()
  assert.deepEqual(group.ids, [manual, ...other.ids])
  await assert.rejects(clear([...group.ids, 'auto:invalid']))
  assert.deepEqual(reports()[0].ids, group.ids)
  await clear(group.ids)
  assert.deepEqual(reports(), [])
  for (const row of [single, other, group])
    assert.equal(w.one('select thread from events where id=?', row.event!).thread, thread)
})

test('without a Command Center the Workshop follows its own fixes', async (t) => {
  const { p, w } = shop(t)
  const { dexter, thread } = workshopIdentity(w)!
  await workshopAct(w, [p], w, { do: 'fix', text: 'They skip the tests' }, randomUUID(), never)
  assert.equal(home(w, [p]).fixes[0].state, 'working')
  const task = w.one("select id from tasks where input like '%They skip the tests%'").id
  w.run("update tasks set state='completed' where id=?", task)
  w.event(thread, task, dexter, 'text', { text: 'Not done: I need access first.' })
  settleOwnerActions(w, [w])
  assert.deepEqual([home(w, [p]).fixes[0].state, home(w, [p]).fixes[0].result], ['stuck', 'I need access first.'])
})

test('Fix it on a failing habit names it once and shows it is being worked on', async (t) => {
  const { p, w, center } = shop(t)
  habit(w, p.id, 'ask-one-question', ['applied', 'failed', 'failed'], 'pack')
  const [slip] = home(w, [p], center).slips
  assert.equal(slip.busy, false)
  await workshopAct(w, [p], center, { do: 'slip', id: slip.id }, randomUUID(), never)
  const order = String(w.one("select input from tasks where input like '%helping%'").input)
  assert.ok(!withoutAgentBackground(order).includes(agentBackground))
  assert.match(withoutAgentBackground(order), /Rewrite the habit/)
  const after = home(w, [p], center)
  assert.equal(after.slips[0].busy, true)
  assert.deepEqual(after.fixes, [], 'it is not listed twice')
  await assert.rejects(
    workshopAct(w, [p], center, { do: 'slip', id: 'gone' }, randomUUID(), never),
    /already stopped happening/,
  )
})

test('a question that can be answered yes or no gets both buttons', async (t) => {
  const { p, w } = shop(t)
  const ask = (question: string) => {
    const task = w.message(w.agent('Quill' + question.length, 'Reports', 'Q', binding), question)
    w.run("update tasks set state='waiting_for_input' where id=?", task)
    w.card(w.one('select * from tasks where id=?', task), 'input', { question, assignmentQuestion: true })
  }
  ask('Should I send the weekly report?')
  ask('Should I send the weekly report or the monthly one?')
  const { questions } = workshopHome(w, [p], (await commandCenterDeck([w])).items, w)
  const labels = (start: string) =>
    questions.find((row) => row.headline === start)?.choices.map((choice) => choice.label)
  assert.deepEqual(labels('Should I send the weekly report?'), ['Yes', 'No'])
  assert.deepEqual(labels('Should I send the weekly report or the monthly one?'), [])
})

test('agents that never picked up their answer start again together', async (t) => {
  const { p, w, rivet, rivetThread } = shop(t)
  installOwnerHandoffs(w)
  const source = p.message(rivetThread, 'Publish the release notes')
  p.run("update tasks set state='blocked' where id=?", source)
  const work = w.message(workshopIdentity(w)!.thread, 'Hand-off')
  w.run("update tasks set state='completed' where id=?", work)
  w.run(
    'insert into workshop_owner_handoffs(id,source_pack,source_task,source_thread,source_member,task,returned,created,resumed) values(?,?,?,?,?,?,?,?,0)',
    'handoff',
    p.id,
    source,
    rivetThread,
    rivet,
    work,
    Date.now(),
    Date.now(),
  )
  assert.deepEqual(home(w, [p]).stalled, { count: 1, agents: ['Rivet'] })
  await assert.rejects(
    workshopAct(w, [p], w, { do: 'restart' }, randomUUID(), async () => {
      throw Error('The Pack is paused.')
    }),
    /None of them could start again. The Pack is paused/,
  )
  const calls: unknown[] = []
  await workshopAct(w, [p], w, { do: 'restart' }, randomUUID(), async (action, args) => {
    calls.push([action, args])
    p.run("update tasks set state='queued' where id=?", source)
  })
  assert.deepEqual(calls, [['retry', { pack: p.id, id: source }]])
  assert.equal(home(w, [p]).stalled.count, 0)
})

test('duplicate terminal cases and a case without a receipt do not open engineering work', (t) => {
  const { w, p } = shop(t)
  installPermissionCases(w)
  const now = Date.now() - 1000
  const receipt = () => {
    const id = randomUUID()
    p.run(
      `insert into kit_activity(id,actor,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent','fixture','fixture','fixture','fixture','computer.terminal','fixture',0,?,'denied')`,
      id,
      now,
    )
    return id
  }
  const add = (invocation: string | null) =>
    w.run(
      `insert into workshop_permission_cases
    (id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,created,target_resource,target_pack,target_invocation)
    values(?,?,'sample','sample','sample','sample','owner','repair','sample','sample',?,'computer.terminal',?,?)`,
      randomUUID(),
      w.id,
      now,
      p.id,
      invocation,
    )
  const id = receipt()
  add(id)
  add(id)
  add(null)
  assert.deepEqual(workshopTerminalDenials(w, now, now + 1), { cases: 3, distinct: 1, unconfirmed: 1 })
  installOwnerHandoffs(w)
  const report = execFileSync(process.execPath, ['scripts/workshop-scorecard.ts', dirname(w.dir)], { encoding: 'utf8' })
  assert.match(report, /Terminal repair cases\s+│ 3/)
  assert.match(report, /Distinct confirmed terminal denials\s+│ 1/)
  assert.match(report, /Terminal cases without matching denial in window\s+│ 1/)
  escalateRepeatBlocks(w, now)
  assert.equal(w.rows('select * from workshop_repeat_blocks').length, 0)
  assert.equal(
    home(w, [p]).slips.some((row) => row.headline.includes('computer.terminal')),
    false,
  )
  add(receipt())
  add(receipt())
  escalateRepeatBlocks(w, now)
  assert.equal(w.one('select cases from workshop_repeat_blocks').cases, 5)
  assert.match(
    w.one('select r.objective from workshop_repeat_blocks b join tasks t on t.id=b.task join roots r on r.id=t.root')
      .objective,
    /5 terminal repair cases: 3 distinct confirmed denials; 1 cases? without/,
  )
  assert.match(home(w, [p]).slips.find((row) => row.headline.includes('computer.terminal'))!.count, /3/)
})

test('the third block on one tool becomes a single engineering job for the cause', (t) => {
  const { p, w, rivet, rivetThread } = shop(t)
  installPermissionCases(w)
  const { thread } = workshopIdentity(w)!
  const now = Date.now()
  let n = 0
  const block = (resource: string, created: number, mode = 'repair') => {
    const task = w.message(thread, 'Permission case')
    w.run("update tasks set state='completed' where id=?", task)
    w.run(
      `insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,task,created,target_resource)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(),
      p.id,
      'source-' + n++,
      rivetThread,
      rivet,
      'root',
      'requester',
      mode,
      'x',
      'Rivet was refused.',
      task,
      created,
      resource,
    )
  }
  const jobs = () => w.rows('select resource,cases from workshop_repeat_blocks order by opened')
  block('team.consult', now - 3000)
  block('team.consult', now - 2000)
  block('team.consult', now - 2000, 'inspect')
  block('team.consult', now - 20 * 86_400_000)
  escalateRepeatBlocks(w, now)
  assert.deepEqual(jobs(), [], 'two repairs, an inspection and an old case are not a pattern')
  block('team.consult', now - 1000)
  w.run('update pack set paused=1')
  escalateRepeatBlocks(w, now)
  w.run('update pack set paused=0')
  assert.deepEqual(jobs(), [], 'a paused Workshop starts nothing')
  escalateRepeatBlocks(w, now)
  assert.deepEqual(
    jobs().map((row) => ({ ...row })),
    [{ resource: 'team.consult', cases: 3 }],
  )
  const brief = w.one(
    'select r.objective from workshop_repeat_blocks b join tasks t on t.id=b.task join roots r on r.id=t.root',
  ).objective
  assert.match(brief, /3 repair cases for team.consult.*counts cases, not distinct refusals/)
  assert.equal(home(w, [p]).slips.find((row) => row.headline.includes('team.consult'))?.busy, true)
  for (let i = 0; i < 4; i++) block('computer.run', now + 1000)
  escalateRepeatBlocks(w, now + 2000)
  assert.equal(jobs().length, 1, 'one of these jobs at a time')
  w.run("update tasks set state='completed' where id=(select task from workshop_repeat_blocks)")
  escalateRepeatBlocks(w, now + 3000)
  assert.deepEqual(
    jobs().map((row) => row.resource),
    ['team.consult', 'computer.run'],
  )
  w.run("update tasks set state='completed' where id in (select task from workshop_repeat_blocks)")
  escalateRepeatBlocks(w, now + 4000)
  assert.equal(jobs().length, 2, 'cases already covered by a job do not reopen it')
})

test('approvals quoted from old cases are never read as the owner’s own words', () => {
  const quoted = ['Yes, merge PR #36 into main.', 'Merge #26 into dev once legal is happy.']
  const order = [
    'Fix the cause of these refusals.',
    orderClosing,
    agentBackground,
    quoted.map((text) => '- ' + text).join('\n'),
  ]
  assert.equal(withoutAgentBackground(order.join('\n\n')).trim(), order[0])
  const own = withoutAgentBackground('Merge #41 into main.\n\n' + order.slice(1).join('\n\n'))
  assert.match(own, /Merge #41/)
  assert.doesNotMatch(own, /#36|#26/)
})

test('a problem that was fixed and checked leaves the page until it happens again', async (t) => {
  const { p, w, center, rivet, rivetThread } = shop(t)
  installPermissionCases(w)
  const { thread } = workshopIdentity(w)!
  const now = Date.now()
  let n = 0
  const block = (resource: string, created: number, mode = 'repair') => {
    const task = w.message(thread, 'Permission case')
    w.run("update tasks set state='completed' where id=?", task)
    w.run(
      `insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,task,created,target_resource)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(),
      p.id,
      'source-' + n++,
      rivetThread,
      rivet,
      'root',
      'requester',
      mode,
      'x',
      'Rivet was refused.',
      task,
      created,
      resource,
    )
  }
  for (let i = 0; i < 5; i++) block('team.consult', now - day)
  const [slip] = home(w, [p], center).slips
  assert.equal(slip.count, '5 times this week')
  const key = randomUUID()
  await workshopAct(w, [p], center, { do: 'slip', id: slip.id }, key, never)
  const finish = (state: string) =>
    center.run('update howl_actions set state=?,finished=? where id=?', state, now - 3_600_000, key)
  finish('stuck')
  assert.equal(home(w, [p], center).slips[0].count, '5 times this week', 'an unfinished fix changes nothing')
  finish('done')
  assert.deepEqual(home(w, [p], center).slips, [])
  await assert.rejects(
    workshopAct(w, [p], center, { do: 'slip', id: slip.id }, randomUUID(), never),
    /already stopped happening/,
  )
  for (let i = 0; i < 3; i++) block('team.consult', now - 1000)
  assert.equal(home(w, [p], center).slips[0].count, '3 times since the last fix')
})

test('a fix with an open PR waits for merge instead of escalating to the owner, and resets from merge time', async (t) => {
  const { p, w, center, rivet, rivetThread } = shop(t)
  installPermissionCases(w)
  const { thread } = workshopIdentity(w)!
  const now = Date.now()
  const finishedAt = now - 2 * day
  const mergedAt = now - day
  let n = 0
  const block = (resource: string, created: number) => {
    const task = w.message(thread, 'Permission case')
    w.run("update tasks set state='completed' where id=?", task)
    w.run(
      `insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,task,created,target_resource)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(),
      p.id,
      'source-' + n++,
      rivetThread,
      rivet,
      'root',
      'requester',
      'repair',
      'x',
      'Rivet was refused.',
      task,
      created,
      resource,
    )
  }
  for (let i = 0; i < 4; i++) block('team.consult', now - 3 * day)
  const [slip] = home(w, [p], center).slips
  const key = randomUUID()
  await workshopAct(w, [p], center, { do: 'slip', id: slip.id }, key, never, now - 3 * day)
  center.run(
    'update howl_actions set state=?,finished=?,result=? where id=?',
    'done',
    finishedAt,
    'Reproduced and verified [the existing fix](https://github.com/acme/shops/pull/1603); still unmerged.',
    key,
  )

  const [waiting] = home(w, [p], center).slips
  assert.equal(waiting.stage, 'waiting')
  assert.deepEqual(waiting.waitingOn, ['acme/shops#1603'])
  assert.equal(waiting.count, '4 times this week', 'an unmerged PR does not reset the slip counter')
  assert.deepEqual(await recoverWorkshop(w, [p], center, never, now), [], 'waiting on a PR does not notify the owner')
  assert.equal(
    w.rows('select 1 from workshop_repeat_blocks').length,
    1,
    'waiting on a PR does not open a duplicate fix',
  )

  // Failures between PR creation and merge are covered once the PR merges.
  for (let i = 0; i < 2; i++) block('team.consult', finishedAt + 3_600_000)
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values('w1',?,?,'acme/shops',1603,'https://github.com/acme/shops/pull/1603','[]',?,'finished',?,?)`,
    rivet,
    rivetThread,
    JSON.stringify({ state: 'MERGED' }),
    mergedAt,
    mergedAt,
  )
  const setWatch = (status: string, state: string) =>
    p.run(
      "update github_watches set status=?,snapshot=? where id='w1'",
      status,
      JSON.stringify({ kind: 'pull_request', state }),
    )
  setWatch('finished', 'CLOSED')
  const [closed] = home(w, [p], center).slips
  assert.equal(closed.stage, 'you', 'a closed, unmerged PR no longer holds the recovery ladder')
  assert.equal(closed.count, '6 times this week', 'closure without a merge does not count as a fix')
  w.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
     values('w2',(select owner from threads where id=?),?,'Acme/Shops',1603,'https://github.com/acme/shops/pull/1603','[]',?,'watching',?,?)`,
    thread,
    thread,
    JSON.stringify({ kind: 'pull_request', state: 'OPEN' }),
    mergedAt + 1,
    mergedAt + 1,
  )
  assert.equal(home(w, [p], center).slips[0].stage, 'waiting', 'a newer watch saw this PR reopen')
  w.run("update github_watches set checked=? where id='w2'", mergedAt - 1)
  assert.equal(home(w, [p], center).slips[0].stage, 'you', 'an older open observation cannot undo closure')
  w.run("insert into watch_care(watch) values('w2')")
  w.run("insert into watch_live select id,generation,?,snapshot from github_watches where id='w2'", mergedAt + 2)
  assert.equal(home(w, [p], center).slips[0].stage, 'waiting', 'a live observation saw the PR reopen')
  w.run("update watch_live set generation=generation+1 where watch='w2'")
  assert.equal(home(w, [p], center).slips[0].stage, 'you', 'a poll from a different generation is ignored')
  setWatch('finished', 'MERGED')
  assert.deepEqual(home(w, [p], center).slips, [], 'merging the PR clears pre-merge occurrences')

  for (let i = 0; i < 3; i++) block('team.consult', mergedAt + 1000)
  assert.equal(home(w, [p], center).slips[0].count, '3 times since the last fix')
})

test('a failing habit is fixed without a press, goes to the engineer if it fails again, and only then reaches the owner', async (t) => {
  const { p, w, center } = shop(t)
  habit(w, p.id, 'ask-one-question', ['applied', 'failed', 'failed'], 'pack')
  const { dexter, thread } = workshopIdentity(w)!
  const jobs = (words: string) => w.rows('select id,thread from tasks where input like ?', `%${words}%`)
  const finish = (task: string, where: string, who: string, text: string) => {
    w.run("update tasks set state='completed' where id=?", task)
    w.event(where, task, who, 'text', { text })
    settleOwnerActions(center, [w, p])
  }

  assert.deepEqual(await recoverWorkshop(w, [p], center, never), [])
  assert.deepEqual(await recoverWorkshop(w, [p], center, never), [])
  const first = jobs('isn’t helping')
  assert.equal(first.length, 1, 'one job starts by itself, once')
  assert.equal(first[0].thread, thread)
  assert.deepEqual(
    home(w, [p], center).slips.map((slip) => [slip.busy, slip.stage, slip.tried]),
    [[true, 'workshop', 0]],
  )

  finish(first[0].id, thread, dexter, 'Done: I kept the habit. Both failures were a permission limit.')
  assert.deepEqual(home(w, [p], center).slips, [], 'failures a finished fix looked at do not bring it back')
  await recoverWorkshop(w, [p], center, never)
  assert.equal(jobs('isn’t helping').length, 1)

  for (let n = 0; n < 2; n++)
    w.run(
      "insert into skill_uses(id,scope,owner,name,version,run,at,outcome) values(?,'pack',?,'ask-one-question',1,?,?,'failed')",
      randomUUID(),
      p.id,
      'again-' + n,
      Date.now() + 1000,
    )
  const [again] = home(w, [p], center).slips
  assert.deepEqual([again.count, again.stage, again.tried], ['2 times since the last fix', 'engineer', 1])
  assert.deepEqual(await recoverWorkshop(w, [p], center, never), [])
  const [second] = jobs('still going wrong after the Workshop looked at it')
  assert.notEqual(second.thread, thread, 'the second try goes to the engineer')
  w.run("update tasks set state='running' where id=?", second.id)
  w.event(second.thread, second.id, w.one('select owner from tasks where id=?', second.id).owner, 'text', {
    text: 'Tracing the permission check.',
  })
  assert.deepEqual(
    home(w, [p], center).slips[0].trail.map((step) => [step.role, step.state, step.text]),
    [
      ['workshop', 'done', 'I kept the habit. Both failures were a permission limit.'],
      ['engineer', 'working', 'Tracing the permission check.'],
    ],
    'a running step shows what its agent last said',
  )
  const order = String(w.one('select input from tasks where id=?', second.id).input)
  assert.match(order, /The last fix reported: I kept the habit\. Both failures were a permission limit\./)

  const engineer = w.one('select owner from threads where id=?', second.thread).owner
  finish(second.id, second.thread, engineer, 'Not done: the watch needs a permission only the owner can grant.')
  const [stuck] = home(w, [p], center).slips
  assert.deepEqual([stuck.busy, stuck.stage, stuck.tried], [false, 'you', 2])
  assert.equal(stuck.last?.result, 'The watch needs a permission only the owner can grant.')
  assert.deepEqual(
    stuck.trail.map((step) => [step.role, step.state, step.text]),
    [
      ['workshop', 'done', 'I kept the habit. Both failures were a permission limit.'],
      ['engineer', 'stuck', 'The watch needs a permission only the owner can grant.'],
    ],
    'the owner can read each step it took to get here',
  )
  const notices = await recoverWorkshop(w, [p], center, never)
  assert.deepEqual(
    notices.map((notice) => notice.title),
    ['Needs you: Ask one question keeps going wrong'],
  )
  assert.match(notices[0].body, /^2 fixes tried and it is still going wrong\. The last one reported: The watch needs/)
  assert.deepEqual(await recoverWorkshop(w, [p], center, never), [], 'the owner hears once')
  assert.equal(w.rows("select 1 from tasks where input like '%going wrong%' or input like '%helping%'").length, 2)
})

test('agents that got their answer start again without a press, and a failed start waits before the next try', async (t) => {
  const { p, w, rivet, rivetThread } = shop(t)
  installOwnerHandoffs(w)
  const source = p.message(rivetThread, 'Publish the release notes')
  p.run("update tasks set state='blocked' where id=?", source)
  const work = w.message(workshopIdentity(w)!.thread, 'Hand-off')
  w.run("update tasks set state='completed' where id=?", work)
  w.run(
    'insert into workshop_owner_handoffs(id,source_pack,source_task,source_thread,source_member,task,returned,created,resumed) values(?,?,?,?,?,?,?,?,0)',
    'handoff',
    p.id,
    source,
    rivetThread,
    rivet,
    work,
    Date.now(),
    Date.now(),
  )
  const calls: [string, Record<string, unknown>][] = []
  const refuse = async (action: string, args: Record<string, unknown>) => {
    calls.push([action, args])
    throw Error('The Pack is paused.')
  }
  const now = Date.now()
  await recoverWorkshop(w, [p], w, refuse, now)
  await recoverWorkshop(w, [p], w, refuse, now + 60_000)
  assert.deepEqual(calls, [['retry', { pack: p.id, id: source }]])
  await recoverWorkshop(
    w,
    [p],
    w,
    async (action, args) => {
      calls.push([action, args])
      p.run("update tasks set state='queued' where id=?", source)
    },
    now + 11 * 60_000,
  )
  assert.equal(calls.length, 2)
  assert.equal(home(w, [p]).stalled.count, 0)
})
