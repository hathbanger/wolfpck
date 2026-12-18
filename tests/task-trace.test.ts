import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { accountToolReply } from '../runtime/codex-account.ts'
import { conversationTasks } from '../runtime/conversation-work.ts'
import { latestThought, recordThought, taskTrace, thoughtText } from '../runtime/task-trace.ts'
import { visibleTask } from '../runtime/task-visibility.ts'
import { setGroupArchived } from '../runtime/group-room.ts'
import { createCouncil } from '../runtime/council.ts'
import { setCouncilArchived } from '../runtime/council-settings.ts'

test('thought summaries are scrubbed, bounded and deduplicated', () => {
  assert.equal(thoughtText(['**Checking the drain test**', 'It failed under load.']), 'Checking the drain test\nIt failed under load.')
  assert.equal(thoughtText([]), '')
  assert.equal(thoughtText(42), '')
  assert.equal(thoughtText([{ type: 'summary_text', text: '**Checking current state**' }]), 'Checking current state')
  assert.doesNotMatch(thoughtText('token sk-ant-api03-' + 'a'.repeat(90)), /a{40}/)
  const long = thoughtText('x'.repeat(2000))
  assert.equal(long.length, 600)
  assert.ok(long.endsWith('…'))
})

test('a task trace interleaves thoughts, tool calls and model usage in order', async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-trace-')))
  mkdirSync(join(base, 'packs'))
  const p = new Pack(join(base, 'packs'), randomUUID(), 'North')
  t.after(() => { p.db.close(); rmSync(base, { recursive: true, force: true }) })
  const thread = p.agent('Alice', 'Designer', 'W', { provider: 'ollama', model: 'qwen3:8b' })
  p.tx(() => p.message(thread, 'Look around the Pack'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task.id)

  const start = Date.now() - 10_000
  assert.equal(recordThought(p, task.id, run, ['Listing the toolkit first'], start), true)
  assert.equal(recordThought(p, task.id, run, ['Listing the toolkit first'], start + 1), false)
  assert.equal(recordThought(p, task.id, run, [], start + 2), false)
  const kit = accountToolkit(p, agentPrincipal(p, task, run), new AbortController().signal)
  const allowed = new Map(kit.tools.map(tool => [tool.id, tool]))
  await accountToolReply(kit, allowed, 'pack_toolkit_list', {}, randomUUID())
  recordThought(p, task.id, run, 'Found what I need; answering')
  p.run(`insert into model_usage(id,at,member,task,root,surface,provider,model,input,cached,output,reasoning,total,ms,outcome)
    values(?,?,?,?,?,'task','codex-account','gpt-test',100,20,50,30,150,900,'ok')`, randomUUID(), Date.now(), task.owner, task.id, task.root)

  const trace = taskTrace(p, task.id)
  assert.deepEqual(trace.steps.map(s => s.kind === 'thought' ? s.text : s.tool),
    ['Listing the toolkit first', 'toolkit.list', 'Found what I need; answering'])
  assert.equal(trace.steps[1].kind === 'tool' && trace.steps[1].outcome, 'ok')
  assert.deepEqual(trace.stats, { thoughts: 2, tools: 1, failedTools: 0, unconfirmedTools: 0 })
  assert.equal(trace.usage.total, 150)
  assert.equal(trace.usage.reasoning, 30)
  assert.equal(latestThought(p, task.id), 'Found what I need; answering')
  assert.throws(() => taskTrace(p, randomUUID()), /No such task/)
  assert.ok(Array.isArray(conversationTasks(p)))
})

test('a long trace keeps full counts and separates uncertain input from failed calls', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-bounded-trace-'))
  const p = new Pack(base, randomUUID(), 'Bounded trace')
  t.after(() => { p.db.close(); rmSync(base, { recursive: true, force: true }) })
  const thread = p.agent('Sample', 'Test', 'S', { provider: 'ollama', model: 'fixture' })
  p.tx(() => p.message(thread, 'Read the destination'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task.id)
  for (let at = 1; at <= 310; at++) {
    const outcome = at === 1 ? 'unknown' : at === 2 ? 'failed' : at === 3 ? 'interrupted' : at === 4 ? 'cancelled' : at === 5 ? 'stale' : 'ok'
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'fixture',?,?,?,'computer.window','fixture',0,?,?,?)`,
    randomUUID(), task.owner, thread, run, task.root, at, at + 1, outcome)
  }
  const trace = taskTrace(p, task.id)
  assert.equal(trace.steps.length, 300)
  assert.equal(trace.steps[0].at, 11)
  assert.equal(trace.last, 311)
  assert.equal(trace.truncated, true)
  assert.deepEqual(trace.stats, { thoughts: 0, tools: 310, failedTools: 1, unconfirmedTools: 2 })
})

test('a trace is readable only while its task is visible in the Pack snapshot', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-trace-visible-')))
  const p = new Pack(base, randomUUID(), 'Visibility')
  t.after(() => { p.db.close(); rmSync(base, { recursive: true, force: true }) })
  const model = { provider: 'ollama' as const, model: 'fixture' }
  const members = ['Sample', 'Teammate'].map(name => p.one('select owner from threads where id=?', p.agent(name, 'Test', name[0], model)).owner as string)
  const group = randomUUID()
  p.run('insert into threads(id,owner,peer,binding) values(?,?,null,?)', group, members[0], JSON.stringify(model))
  p.run('insert into groups(id,members) values(?,?)', group, JSON.stringify(members))
  const groupTask = p.tx(() => p.message(group, 'Group record'))
  p.tx(() => p.finish(p.claim()!, 'completed'))
  recordThought(p, groupTask, null, 'Group progress')
  assert.equal(visibleTask(p, groupTask), true)
  setGroupArchived(p, group, true)
  assert.equal(visibleTask(p, groupTask), false)
  setGroupArchived(p, group, false)
  assert.equal(visibleTask(p, groupTask), true)

  const direct = p.one('select id from threads where owner=? and peer is null and id!=?', members[1], group).id as string
  const directTask = p.tx(() => p.message(direct, 'Direct record'))
  assert.equal(visibleTask(p, directTask), true)
  p.run('insert into removed_members(member,removed_at) values(?,?)', members[1], Date.now())
  assert.equal(visibleTask(p, directTask), false)
  assert.equal(visibleTask(p, groupTask), false)
  assert.equal(visibleTask(p, randomUUID()), false)
})

test('an archived Council hides its task traces until it is restored', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-trace-council-')))
  const p = new Pack(base, randomUUID(), 'Council visibility')
  t.after(() => { p.db.close(); rmSync(base, { recursive: true, force: true }) })
  const model = { provider: 'ollama' as const, model: 'fixture' }
  for (const name of ['Gavel', 'Atlas']) p.agent(name, name, name[0], model)
  const [chair, other] = p.rows('select id from agents order by rowid').map(a => a.id as string)
  const council = createCouncil(p, { name: 'Trace', chair, members: [{ agent: chair, lens: 'Chair' }, { agent: other, lens: 'Architecture' }] })
  const task = p.tx(() => p.message(council, 'Council record'))
  for (let next = p.claim(); next; next = p.claim()) p.tx(() => p.finish(next!, 'completed'))
  assert.equal(visibleTask(p, task), true)
  setCouncilArchived(p, council, true)
  assert.equal(visibleTask(p, task), false)
  setCouncilArchived(p, council, false)
  assert.equal(visibleTask(p, task), true)
})
