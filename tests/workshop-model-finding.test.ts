import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { access, agentPrincipal, discover } from '../runtime/toolkit/host.ts'
import { settleWaitingTeams } from '../runtime/parallel-consultations.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { DependencyWatches, aegisThread, type DependencyScan } from '../runtime/workshop/dependency-watches.ts'
import { nativeModelReview, queueModelReview } from '../runtime/workshop/model-finding.ts'

const publisher = 'HuggingFaceSwarms'
const base = `${publisher}/SmolSwarm-9B`
const successor = `${publisher}/SmolSwarm-Next`
const source = 'https://huggingface.co/api/models/'
const pin = (digit: number) => String(digit).repeat(40)
const answer = 'Gauge: shortlist the public successor, but confirm its exact revision before evaluation.'

function fixture(t: TestContext, mixed = false) {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-model-review-'))
  const other = new Pack(dir, randomUUID(), 'Unrelated Pack')
  let workshop = createWorkshop(dir, new Set([other]), developmentCheckout)
  const binding = { provider: 'ollama', model: 'qwen3:8b' } as const
  const decoyThread = workshop.agent('Gauge', 'Unregistered decoy', 'G', binding)
  installSkillTables(workshop)
  installReviews(workshop)
  t.after(() => { workshop.db.close(); other.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const aegis = workshop.one('select owner from threads where id=?', aegisThread(workshop)!).owner
  const gauge = workshop.one('select member from workshop_engineer where id=1').member
  const decoy = workshop.one('select owner from threads where id=?', decoyThread).owner
  assert.notEqual(gauge, decoy)
  for (const member of [aegis, gauge]) {
    workshop.run('update agents set peer=?,binding=? where id=?', 'fixture-' + member, JSON.stringify(binding), member)
    workshop.run('update threads set binding=? where owner=?', JSON.stringify(binding), member)
  }
  let generation = 1
  let paused: Promise<void> | undefined
  const watch = () => new DependencyWatches(async (_packs, checked): Promise<DependencyScan> => {
    await paused
    return { checked, coverage: [], items: [
      { key: `model:hf.co/${base}:Q4_K_M`, title: base, packs: [], state: { revision: pin(generation) }, evidence: source + base },
      { key: `publisher:${publisher}`, title: publisher, packs: [],
        state: [{ repo: base, revision: pin(generation) }, ...(generation > 1 ? [{ repo: successor, revision: null }, { repo: 'Other/OutOfScope', revision: pin(9) }] : [])],
        evidence: `https://huggingface.co/api/models?author=${publisher}&sort=lastModified&direction=-1&limit=50&full=true` },
      { key: 'library:private', title: 'Private package marker', packs: ['Private Pack'], state: { generation: mixed ? generation : 1 }, evidence: 'internal source' },
    ] }
  })
  return {
    get workshop() { return workshop }, other, aegis, gauge, decoy, watch,
    scan(watcher: DependencyWatches, now: number) { return watcher.scan(workshop, new Set([workshop, other]), true, now) },
    hold(value: Promise<void>) { paused = value },
    change() { generation++ },
    restart() { const id = workshop.id; workshop.db.close(); workshop = new Pack(dir, id) },
    packets(kind = 'question') { return workshop.rows("select body from outbox where json_extract(body,'$.kind')=?", kind).map(row => JSON.parse(row.body)) },
    deliver(packet: ReturnType<typeof JSON.parse>) { workshop.receive(packet.to, 'fixture-' + packet.from, packet) },
  }
}

test('native model finding delivers once to registered Gauge across restart and routes its reply to the original Aegis task', async t => {
  const f = fixture(t)
  const first = f.watch(), second = f.watch()
  await f.scan(first, 100)
  await f.scan(first, 200)
  assert.equal(f.workshop.rows('select id from tasks').length, 0)
  assert.equal(f.packets().length, 0)
  f.change()
  const gate = Promise.withResolvers<void>()
  f.hold(gate.promise)
  const scans = [f.scan(first, 300), f.scan(second, 301)]
  gate.resolve()
  await Promise.all(scans)
  assert.equal(f.packets().length, 1)
  const [question] = f.packets()
  const receipt = nativeModelReview(f.workshop, question.task)
  assert.ok(receipt)
  assert.equal(question.parent, receipt.finding)
  assert.deepEqual([question.from, question.to], [f.aegis, f.gauge])
  assert.equal(f.workshop.one('select author from events where id=?', receipt.finding).author, 'system')
  assert.equal(f.workshop.rows("select 1 from events where author='owner' and task in (?,?)", receipt.lead, question.task).length, 0)
  assert.equal(f.workshop.one('select state from tasks where id=?', receipt.lead).state, 'waiting_for_teammate')
  assert.match(question.text, /SmolSwarm-Next/)
  assert.match(question.text, new RegExp(pin(2)))
  assert.doesNotMatch(question.text, /Private package marker|Private Pack|Q4_K_M|OutOfScope/)
  f.restart()
  const p = f.workshop
  await f.scan(f.watch(), 400)
  f.deliver(question)
  f.deliver(question)
  assert.equal(f.packets().length, 1)
  assert.equal(p.rows('select id from tasks where owner=?', f.gauge).length, 1)
  assert.equal(p.rows('select id from tasks where owner=?', f.decoy).length, 0)
  assert.equal(f.other.rows('select id from tasks').length, 0)
  assert.equal(p.rows('select id from inbox where id=?', question.id).length, 1)
  p.event(question.thread, null, f.aegis, 'text', { text: 'Earlier pair context' })
  const received = p.claim()!
  assert.equal(received.id, question.task)
  const segment = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, received.thread, received.id)
  const principal = agentPrincipal(p, received, segment, [{ id: f.decoy, name: 'Gauge' }])
  assert.equal(principal.readOnlyScope, 'task')
  assert.equal(principal.readOnlyRole, true)
  assert.equal(principal.privateAccess, false)
  assert.deepEqual(discover(p, principal).filter(tool => tool.allowed).map(tool => tool.id).sort(), ['toolkit.check', 'toolkit.list'])
  for (const tool of ['workspace.edit','computer.run','computer.terminal','github.issue_update','connections.send','memory.write','team.consult','team.ask_owner'] as const) {
    assert.throws(() => access(p, principal, tool), /unavailable/)
  }
  let calls = 0
  const engine = new Engine(new Set([p]), async (op, args) => {
    assert.equal(op, 'provider')
    if (args.member === f.gauge) {
      assert.match(args.body, /SmolSwarm-Next/)
      assert.doesNotMatch(args.body, /Private package marker|OutOfScope|Earlier pair context/)
    } else {
      assert.equal(args.member, f.aegis)
      assert.match(args.body, /Continue the original system-generated dependency finding/)
      assert.match(args.body, /Aegis dependency watch found/)
      assert.ok(args.body.includes(answer))
    }
    calls++
    const chunk = (delta: object, reason: string | null) => 'data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n'
    return { type: 'text/event-stream', content: chunk({ role: 'assistant', content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n' }
  })
  await engine.run(p, received, new AbortController())
  assert.equal(calls, 1, JSON.stringify(p.rows("select kind,body from events where task=? and kind in ('error','outcome')", received.id)))
  const [reply] = f.packets('answer')
  assert.equal(reply.text, answer)
  assert.equal(reply.to, f.aegis)
  f.deliver(reply)
  f.deliver(reply)
  assert.equal(p.one('select state from tasks where id=?', receipt.lead).state, 'queued')
  assert.ok(p.one('select answer from consultations where child=?', question.task).answer)
  assert.equal(p.rows('select id from tasks where owner=?', f.aegis).length, 1)
  const resumed = p.claim()!
  assert.equal(resumed.id, receipt.lead)
  await engine.run(p, resumed, new AbortController())
  assert.equal(calls, 2)
  assert.equal(p.one('select state from tasks where id=?', receipt.lead).state, 'completed')
})

test('revoked native consultation creates no new receiving work and prevents delivery of an already staged question', async t => {
  const f = fixture(t)
  const watch = f.watch()
  await f.scan(watch, 100)
  f.change()
  await f.scan(watch, 200)
  const [packet] = f.packets()
  assert.ok(packet)
  const p = f.workshop
  p.run("insert or ignore into kit_denials(member,resource) values(?,'team.consult')", f.gauge)
  assert.throws(() => f.deliver(packet), /no longer authorized/)
  assert.equal(p.rows('select id from inbox where id=?', packet.id).length, 0)
  settleWaitingTeams(p)
  assert.equal(p.one('select state from tasks where id=?', packet.task).state, 'cancelled')
  f.change()
  await f.scan(watch, 300)
  assert.equal(f.packets().length, 1)
  assert.equal(p.rows('select id from tasks where owner=?', f.gauge).length, 1)
  assert.equal(p.rows("select id from tasks where owner=? and state='queued'", f.aegis).length, 2)
})

test('a pending model review does not delay a mixed dependency finding or inherit its evidence', async t => {
  const f = fixture(t, true)
  const watch = f.watch()
  await f.scan(watch, 100)
  f.change()
  await f.scan(watch, 200)
  const [packet] = f.packets()
  const lead = f.workshop.claim()!
  assert.equal(lead.owner, f.aegis)
  assert.equal(lead.id, nativeModelReview(f.workshop, packet.task)?.lead)
  assert.match(lead.input, /Private package marker/)
  assert.doesNotMatch(packet.text, /Private package marker|Private Pack/)
  assert.equal(f.workshop.one('select state from tasks where id=?', packet.task).state, 'awaiting_delivery')
  f.workshop.run("insert or ignore into kit_denials(member,resource) values(?,'team.consult')", f.gauge)
  settleWaitingTeams(f.workshop)
  assert.equal(f.workshop.one('select state from tasks where id=?', packet.task).state, 'cancelled')
  assert.equal(f.workshop.one('select state from tasks where id=?', lead.id).state, 'running')
})

test('a normal task in the registered Aegis chat is not a native finding', async t => {
  const f = fixture(t)
  const watch = f.watch()
  await f.scan(watch, 100)
  const p = f.workshop
  const text = 'Review a public model with Gauge.'
  const origin = p.tx(() => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, text)
    return p.task(root, f.aegis, aegisThread(p)!, text)
  })
  p.tx(() => queueModelReview(p, origin, 100,
    [{ key: `model:hf.co/${successor}`, state: { revision: pin(3) }, evidence: source + successor }], [], true))
  assert.equal(f.packets().length, 0)
  assert.equal(p.rows("select id from events where kind='workshop_model_finding'").length, 0)
  assert.equal(p.rows('select id from tasks where owner=?', f.gauge).length, 0)
})

test('mixed model replies queue a dedicated Aegis continuation even while the dependency lead is active', async t => {
  const f = fixture(t, true)
  const watch = f.watch()
  await f.scan(watch, 100)
  f.change()
  await f.scan(watch, 200)
  const [question] = f.packets()
  const lead = f.workshop.claim()!
  assert.equal(lead.owner, f.aegis)
  f.deliver(question)
  const p = f.workshop
  const received = p.claim()!
  assert.equal(received.id, question.task)
  const engine = new Engine(new Set([p]), async (_op, args) => {
    assert.equal(args.member, f.gauge)
    assert.doesNotMatch(args.body, /Private package marker|Private Pack/)
    const chunk = (delta: object, reason: string | null) => 'data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n'
    return { type: 'text/event-stream', content: chunk({ role: 'assistant', content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n' }
  })
  await engine.run(p, received, new AbortController())
  const [reply] = f.packets('answer')
  assert.equal(reply.text, answer)
  f.deliver(reply)
  f.deliver(reply)
  const followup = p.one('select continuation from consultations where child=?', received.id).continuation
  assert.notEqual(followup, lead.id)
  assert.equal(p.one('select state from tasks where id=?', followup).state, 'queued')
  assert.equal(p.one('select state from tasks where id=?', lead.id).state, 'running')
  assert.equal(p.rows('select id from tasks where owner=?', f.aegis).length, 2)
})
