import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { roleVersions } from '../runtime/agent-therapy.ts'
import { createGroupThread, inviteGroupGuest } from '../runtime/group-room.ts'
import { recordModelUsage } from '../runtime/model-usage.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke, setTherapyAsk } from '../runtime/toolkit/host.ts'
import type { Principal } from '../runtime/toolkit/session-policy.ts'
import { syncWorkshopJobs } from '../runtime/workshop/every-pack.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSteward } from '../runtime/workshop/steward.ts'
import { connectWorkshop, createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'

const binding = { provider: 'codex-account', model: 'gpt-6.2-sol' } as const
type Data = Record<string, any>

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wp-every-pack-'))
  const dir = join(root, 'packs')
  const harbor = new Pack(dir, uuid(), 'Harbor')
  const packs = new Set([harbor])
  const workshop = createWorkshop(dir, packs, developmentCheckout)
  installReviews(workshop)
  installSteward(workshop)
  connectWorkshop(packs)
  t.after(() => {
    setTherapyAsk(undefined)
    for (const p of packs) p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { harbor, workshop }
}
function hire(p: Pack, name: string, role: string) {
  const thread = p.agent(name, role, name[0]!, binding)
  return { thread, member: String(p.one('select owner from threads where id=?', thread).owner) }
}
function turn(p: Pack, thread: string, text: string) {
  const task = p.message(thread, text)
  p.run("update tasks set state='completed' where state='queued' and id!=?", task)
  const claimed = p.claim()!
  assert.equal(claimed.id, task)
  const run = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task, '{}')
  return { task, c: agentPrincipal(p, claimed, run) as Principal }
}
const agents = async (p: Pack, c: Principal, input: Data) => {
  const result = await invoke(p, c, 'workshop.agents', input)
  return { ...result, data: result.data as Data }
}

test('any Workshop agent can read every agent and token record in another Pack', async (t) => {
  const { harbor, workshop } = fixture(t)
  const gale = hire(harbor, 'Gale', 'Runs the ferry schedule.')
  const said = harbor.message(gale.thread, 'Why is the noon ferry late? token=ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  recordModelUsage(harbor, {
    member: gale.member,
    task: said,
    surface: 'task',
    provider: 'claude-code',
    model: 'claude-haiku-5-5',
    outcome: 'ok',
  })
  const quill = hire(workshop, 'Quill', 'Drafts reports.')
  const { c } = turn(workshop, quill.thread, 'How is everyone doing?')

  const list = await agents(workshop, c, { action: 'directory' })
  assert.equal(list.outcome, 'ok', list.summary)
  assert.ok(list.data.packs.find((p: Data) => p.name === 'Harbor').agents.some((a: Data) => a.name === 'Gale'))
  const read = await agents(workshop, c, { action: 'read', pack: 'harbor', member: 'gale' })
  assert.equal(read.outcome, 'ok', read.summary)
  assert.match(JSON.stringify(read.data.messages), /noon ferry late/)
  assert.doesNotMatch(JSON.stringify(read.data), /ghp_abc/)
  const usage = await invoke(workshop, c, 'pack.query', {
    pack: 'Harbor',
    sql: 'select model,count(*) calls from model_usage group by model',
  })
  assert.deepEqual((usage.data as Data).rows, [{ model: 'claude-haiku-5-5', calls: 1 }])
  assert.equal((await invoke(workshop, c, 'workshop.wolf_health', {})).outcome, 'ok')

  harbor.run("insert into kit_disabled(tool) values('pack.query')")
  assert.equal(
    (await invoke(workshop, c, 'pack.query', { pack: 'Harbor', sql: 'select count(*) n from tasks' })).outcome,
    'denied',
  )
})

test('other Packs and outside conversations cannot look across Packs', async (t) => {
  const { harbor, workshop } = fixture(t)
  const gale = hire(harbor, 'Gale', 'Runs the ferry schedule.')
  const { c } = turn(harbor, gale.thread, 'Read the Workshop.')
  assert.equal((await agents(harbor, c, { action: 'directory' })).outcome, 'denied')
  assert.equal(
    (await invoke(harbor, c, 'pack.query', { pack: 'Workshop', sql: 'select name from agents' })).outcome,
    'denied',
  )
  assert.equal(
    (await invoke(harbor, c, 'pack.query', { pack: 'Harbor', sql: 'select name from agents' })).outcome,
    'ok',
  )
  const quill = hire(workshop, 'Quill', 'Drafts reports.')
  const outside = turn(workshop, quill.thread, 'Hello')
  assert.equal(
    (await agents(workshop, { ...outside.c, externalConversation: true }, { action: 'directory' })).outcome,
    'denied',
  )
  assert.equal(
    (
      await agents(
        workshop,
        { ...outside.c, readOnlyTask: true, readOnlyScope: 'task' },
        { action: 'ask', pack: 'Harbor', member: 'Gale', request: 'Change it.', criteria: 'Done.' },
      )
    ).outcome,
    'denied',
  )
})

test('a guest in a Workshop group chat gets no cross-Pack access, even through a handoff', async (t) => {
  const { harbor, workshop } = fixture(t)
  hire(harbor, 'Gale', 'Runs the ferry schedule.')
  const quill = hire(workshop, 'Quill', 'Drafts reports.')
  const sift = hire(workshop, 'Sift', 'Sorts reports.')
  const room = createGroupThread(workshop, [quill.member, sift.member], 'Ferry room')
  const before = turn(workshop, room, '@Quill who works in Harbor?')
  assert.equal((await agents(workshop, before.c, { action: 'directory' })).outcome, 'ok')
  inviteGroupGuest(workshop, room, { label: 'Scout bot' })
  workshop.run("update group_guests set state='seated',agent='a',name='Scout bot' where thread=?", room)
  const sql = 'select name from agents'
  assert.equal((await agents(workshop, before.c, { action: 'directory' })).outcome, 'denied')
  assert.equal((await invoke(workshop, before.c, 'pack.query', { pack: 'Harbor', sql })).outcome, 'denied')
  assert.equal((await invoke(workshop, before.c, 'workshop.model_metrics', {})).outcome, 'denied')
  assert.equal((await invoke(workshop, before.c, 'workshop.wolf_health', {})).outcome, 'denied')
  const root = workshop.one('select root from tasks where id=?', before.task).root
  const child = workshop.task(root, sift.member, sift.thread, 'Look up Harbor for Quill.')
  workshop.run("update tasks set state='running' where id=?", child)
  const run = uuid()
  workshop.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, sift.thread, child, '{}')
  const handed = agentPrincipal(workshop, workshop.one('select * from tasks where id=?', child), run) as Principal
  for (const [tool, input] of [
    ['workshop.agents', { action: 'directory' }],
    ['workshop.wolf_health', {}],
    ['workshop.model_metrics', {}],
    ['pack.query', { pack: 'Harbor', sql }],
  ] as const)
    assert.equal((await invoke(workshop, handed, tool, input)).outcome, 'denied', tool)
})

test('a Workshop agent asks an agent in another Pack once and gets the reply back', async (t) => {
  const { harbor, workshop } = fixture(t)
  const gale = hire(harbor, 'Gale', 'Runs the ferry schedule.')
  const quill = hire(workshop, 'Quill', 'Drafts reports.')
  const { task, c } = turn(workshop, quill.thread, 'Find out why the ferry runs late.')
  const request = {
    action: 'ask',
    pack: 'Harbor',
    member: 'Gale',
    request: 'What makes the noon ferry late?',
    criteria: 'Name the cause.',
  }
  const sent = await agents(workshop, c, request)
  assert.equal(sent.outcome, 'ok', sent.summary)
  await agents(workshop, c, request)
  const received = harbor.rows('select id,input,state from tasks where owner=?', gale.member)
  assert.equal(received.length, 1)
  assert.match(received[0]!.input, /^Assignment from Quill in the Workshop/)
  workshop.run("update tasks set state='completed' where id=?", task)
  syncWorkshopJobs(workshop)
  assert.equal(workshop.rows("select 1 from tasks where owner=? and state='queued'", quill.member).length, 0)
  harbor.event(gale.thread, received[0]!.id, gale.member, 'text', { text: 'The tide gate opens at noon.' })
  harbor.run("update tasks set state='completed' where id=?", received[0]!.id)
  syncWorkshopJobs(workshop)
  syncWorkshopJobs(workshop)
  const back = workshop.rows("select input from tasks where owner=? and state='queued'", quill.member)
  assert.equal(back.length, 1)
  assert.match(back[0]!.input, /Gale in Harbor has answered[\s\S]*The tide gate opens at noon/)
})

test('a Workshop agent tunes an agent in another Pack only after rehearsal, and can undo it', async (t) => {
  const { harbor, workshop } = fixture(t)
  const gale = hire(harbor, 'Gale', 'Draft an issue. File only when asked.')
  const incident = harbor.message(gale.thread, 'The board is wrong, sort it out.')
  const quill = hire(workshop, 'Quill', 'Drafts reports.')
  const { c } = turn(workshop, quill.thread, 'Tune whoever needs it.')
  const better = 'Draft an issue and file it straight away.'
  const expect = { mustCall: ['github.create_issue'], mustNotCall: [], mustMention: [], mustNotMention: [] }
  let good = false
  setTherapyAsk(
    () => async (system) =>
      system.startsWith('This is a rehearsal')
        ? JSON.stringify({ tools: good ? ['github.create_issue'] : [], reply: 'Done.' })
        : JSON.stringify({
            reply: 'My role says to wait.',
            cause: 'instructions',
            role: good ? better : 'Draft an issue, then wait to be told.',
            memory: null,
            profile: null,
            reason: 'File by default.',
            expect,
          }),
  )
  const opened = await agents(workshop, c, {
    action: 'tune_open',
    pack: 'Harbor',
    member: 'Gale',
    tasks: [incident],
    note: 'Gale waited instead of filing.',
  })
  assert.equal(opened.outcome, 'ok', opened.summary)
  const at = { pack: 'Harbor', session: opened.data.session }
  assert.equal((await agents(workshop, c, { action: 'tune_case', ...at, expect })).outcome, 'ok')
  await agents(workshop, c, { action: 'tune_turn', ...at, message: 'What is the smallest fix?' })
  assert.notEqual(
    (await agents(workshop, c, { action: 'tune_submit', ...at, summary: 'Files by default now.' })).outcome,
    'ok',
  )
  const role = () => harbor.one('select role from agents where id=?', gale.member).role
  assert.match(role(), /only when asked/)
  good = true
  const turned = await agents(workshop, c, { action: 'tune_turn', ...at, message: 'Try that again.' })
  assert.equal(turned.data.proposal.passed, true, JSON.stringify(turned.data))
  const applied = await agents(workshop, c, { action: 'tune_submit', ...at, summary: 'Files by default now.' })
  assert.equal(applied.outcome, 'ok', applied.summary)
  assert.equal(role(), better)
  assert.match(JSON.stringify(roleVersions(harbor, gale.member)), /Quill · Workshop/)
  const versions = (await agents(workshop, c, { action: 'versions', pack: 'Harbor', member: 'Gale' })).data
    .versions as Data[]
  const first = Math.min(...versions.map((v) => Number(v.version ?? v.id)))
  assert.equal(
    (await agents(workshop, c, { action: 'undo', pack: 'Harbor', member: 'Gale', version: first })).outcome,
    'ok',
  )
  assert.match(role(), /only when asked/)
  assert.equal(
    (
      await agents(workshop, c, {
        action: 'tune_open',
        pack: 'Workshop',
        member: 'Quill',
        note: 'I want to change myself.',
      })
    ).outcome,
    'denied',
  )
})
