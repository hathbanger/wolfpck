import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { recordModelUsage } from '../runtime/model-usage.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSteward, steward, wolfHealth } from '../runtime/workshop/steward.ts'
import { connectWorkshop, createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'

const binding = { provider: 'codex-account', model: 'gpt-6.2-sol' } as const
const day = 86_400_000

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wp-steward-'))
  const dir = join(root, 'packs')
  const harbor = new Pack(dir, uuid(), 'Harbor')
  const packs = new Set([harbor])
  const workshop = createWorkshop(dir, packs, developmentCheckout)
  installReviews(workshop)
  const resident = installSteward(workshop)!
  connectWorkshop(packs)
  t.after(() => {
    for (const p of packs) p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { dir, packs, harbor, workshop, resident }
}
function hire(p: Pack, name: string, role: string) {
  const thread = p.agent(name, role, name[0]!, binding)
  return { thread, member: String(p.one('select owner from threads where id=?', thread).owner) }
}
function job(p: Pack, thread: string, text: string, state: string) {
  const id = p.message(thread, text)
  p.run('update tasks set state=? where id=?', state, id)
  return id
}
function call(p: Pack, member: string, task: string, tool: string, outcome: string, at: number, times: number) {
  const row = p.one('select root,thread from tasks where id=?', task)
  for (let i = 0; i < times; i++)
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
        values(?,'agent',?,'','','',?,?,'Wolfpack','',?,?,?,?)`,
      uuid(),
      member,
      row.root,
      tool,
      at,
      at,
      outcome,
      'PRIVATE_EVIDENCE',
    )
}
function principal(p: Pack, thread: string, text: string) {
  p.message(thread, text)
  const task = p.claim()!
  const run = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  return agentPrincipal(p, task, run)
}

test('Steward sees which agents need a look, and why, without any job text', async (t) => {
  const { harbor, workshop, resident } = fixture(t)
  const now = Date.now() + 1000
  const steady = hire(harbor, 'Gale', 'Builds the ferry schedule and keeps its tests green for every dock.')
  const struggling = hire(harbor, 'Cole', 'Reviews dock changes and replies with what must change before they land.')
  const thin = hire(harbor, 'Wren', 'Vox')
  const fine = job(harbor, steady.thread, 'PRIVATE_JOB', 'completed')
  for (let i = 0; i < 3; i++) job(harbor, struggling.thread, 'PRIVATE_JOB', 'blocked')
  const stuck = job(harbor, struggling.thread, 'PRIVATE_JOB', 'completed')
  call(harbor, steady.member, fine, 'workspace.read', 'ok', now - day, 60)
  call(harbor, struggling.member, stuck, 'workspace.read', 'ok', now - day, 40)
  call(harbor, struggling.member, stuck, 'workspace.command', 'denied', now - day, 20)
  call(harbor, struggling.member, stuck, 'workspace.read', 'stale', now - day, 5)
  call(harbor, struggling.member, stuck, 'workspace.read', 'ok', now - 9 * day, 60)
  for (let i = 0; i < 10; i++)
    recordModelUsage(harbor, {
      member: struggling.member,
      task: stuck,
      surface: 'task',
      provider: 'claude-code',
      model: 'claude-haiku-5-5',
      outcome: 'ok',
    })

  const who = principal(workshop, resident.thread, 'How is everyone doing?')
  const result = await invoke(workshop, who, 'workshop.wolf_health', {})
  assert.equal(result.outcome, 'ok', result.summary)
  const data = result.data as Awaited<ReturnType<typeof wolfHealth>>
  const of = (member: string) => data.wolves.find((x) => x.member === member)!
  assert.equal(data.wolves[0]!.member, struggling.member)
  assert.deepEqual(of(struggling.member).signals, [
    'jobs_stopping',
    'tools_failing',
    'getting_worse',
    'not_on_its_model',
  ])
  assert.deepEqual(of(struggling.member).current.tools, {
    calls: 65,
    problems: 20,
    stale: 5,
    top: [{ tool: 'workspace.command', outcome: 'denied', count: 20 }],
  })
  assert.equal(of(struggling.member).current.jobs.stopped, 3)
  assert.deepEqual(of(steady.member).signals, [])
  assert.deepEqual(of(thin.member).signals, ['thin_role', 'idle'])
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_/)
  assert.equal('role' in of(steady.member), false)

  harbor.run("insert into kit_denials(member,resource) values(?,'workspace.command')", struggling.member)
  const blocked = harbor.rows(
    "select id,thread from tasks where owner=? and state='blocked' order by rowid",
    struggling.member,
  )
  const errors = ['Sign in with ChatGPT from the Wolfpack checklist on the host.', 'PRIVATE_ERROR about a customer']
  errors.forEach((text, i) => harbor.event(blocked[i]!.thread, blocked[i]!.id, 'system', 'error', { text }))
  call(harbor, struggling.member, stuck, 'work.brief', 'failed', now - 1000, 2)
  const refused = harbor.rows("select id from kit_activity where tool='work.brief' order by rowid")
  const details = [
    'Correct work.brief input (changes[0].evidence does not match the documented input).',
    'PRIVATE_DETAIL',
  ]
  details.forEach((detail, i) =>
    harbor.run('insert into toolkit_failures values(?,?,?)', refused[i]!.id, 'input', detail),
  )
  const one = (await wolfHealth(workshop, { asOf: now, pack: harbor.id, member: struggling.member }, now)).wolves
  assert.equal(one.length, 1)
  assert.match(one[0]!.role!, /^Reviews dock changes/)
  assert.ok(one[0]!.toolsTurnedOff!.includes('workspace.command'))
  assert.deepEqual(one[0]!.stopReasons, [
    { reason: 'No recorded reason this view can show.', jobs: 2 },
    { reason: 'The model account was signed out.', jobs: 1 },
  ])
  const reasons = one[0]!.refusals!.items.map((x) => [x.tool, x.reason, x.times, x.lastDay])
  assert.deepEqual(reasons[0], ['work.brief', 'The tool input did not match its schema at changes.evidence.', 1, 1])
  assert.doesNotMatch(JSON.stringify(one), /PRIVATE_/)
  await assert.rejects(wolfHealth(workshop, { member: struggling.member }), /Name the Pack/)
  await assert.rejects(wolfHealth(workshop, { pack: uuid() }), /unavailable/)
})

test('Only the registered Steward can read agent health, and only in its own private chat', async (t) => {
  const { harbor, workshop, resident } = fixture(t)
  const who = principal(workshop, resident.thread, 'Check everyone.')
  assert.equal(
    (await invoke(workshop, { ...who, externalConversation: true }, 'workshop.wolf_health', {})).outcome,
    'denied',
  )
  const copy = hire(workshop, 'Steward copy', 'Watches agent health')
  assert.equal(
    (await invoke(workshop, principal(workshop, copy.thread, 'Check'), 'workshop.wolf_health', {})).outcome,
    'denied',
  )
  const local = hire(harbor, 'Steward', 'Watches agent health')
  assert.equal(
    (await invoke(harbor, principal(harbor, local.thread, 'Check'), 'workshop.wolf_health', {})).outcome,
    'denied',
  )
})

test('Steward is added once, keeps owner edits after a restart, and stays removed', (t) => {
  const { dir, packs, workshop, resident } = fixture(t)
  assert.deepEqual(installSteward(workshop), resident)
  workshop.run("update agents set role='Owner wording' where id=?", resident.member)
  const count = workshop.one('select count(*) n from agents').n
  packs.delete(workshop)
  workshop.db.close()
  const reopened = new Pack(dir, workshop.id)
  packs.add(reopened)
  connectWorkshop(packs)
  assert.deepEqual(installSteward(reopened), resident)
  assert.equal(reopened.one('select role from agents where id=?', resident.member).role, 'Owner wording')
  reopened.removeMember(resident.member)
  assert.equal(installSteward(reopened), undefined)
  assert.equal(steward(reopened), undefined)
  assert.equal(reopened.one('select count(*) n from agents').n, count)
})
