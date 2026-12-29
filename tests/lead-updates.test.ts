import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'
import { tempPack } from './fixtures/pack.ts'

type Codex = NonNullable<ConstructorParameters<typeof Engine>[3]>
type Input = Parameters<Codex['turn']>[0]
const first = 'Check the chart page on a phone.'
const changed = 'Check the chart page on a phone and a tablet.'

function fixture(t: TestContext) {
  const { p, threads } = tempPack(t, {
    agents: ['Lead', 'Probe'],
    binding: { provider: 'codex-account', model: 'fixture' },
  })
  const member = (name: string) => String(p.one('select owner from threads where id=?', threads[name]!).owner)
  const [lead, probe] = [member('Lead'), member('Probe')]
  for (const id of [lead, probe]) p.run('update agents set peer=? where id=?', 'peer-' + id, id)
  const calls = ownerLimit(p)
  p.message(threads.Lead!, 'Get the chart page checked.')
  const task = p.claim()!
  const run = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const principal = agentPrincipal(p, task, run, [{ id: probe, name: 'Probe' }])
  const send = async (note: string, extra: Row = {}) => {
    const args = { member: 'Probe', focus: 'fact', mode: 'assign', topic: 'Check the page.', note, ...extra }
    const sent = await invoke(p, principal, 'team.consult', args)
    assert.equal(sent.outcome, 'ok', sent.summary)
    return { ...(sent.data as Row), summary: sent.summary } as Row
  }
  const receive = (child: string) => {
    const envelope = JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
        child,
      ).body,
    )
    p.receive(probe, 'peer-' + lead, envelope)
  }
  const prompts: string[] = []
  // The real engine. Only the model is a stand-in.
  const work = async (model: (look: (tool?: string, args?: Row) => Promise<Row>) => Promise<void> = async () => {}) => {
    const running = p.tx(() => p.claim())
    assert.ok(running, 'there is work to claim')
    let failure: unknown
    const engine = new Engine(new Set([p]), async () => assert.fail('No broker call is expected.'), undefined, {
      available: () => true,
      turn: (async (input: Input) => {
        input.opened(uuid())
        input.reserve()
        prompts.push(JSON.stringify(input))
        await model(async (tool = 'toolkit.list', args = {}) => (await input.toolkit!.call(tool, args)) as Row).catch(
          (e) => (failure = e),
        )
        return {
          id: uuid(),
          text: 'Checked.',
          draft: undefined,
          usage: undefined,
          context: undefined,
          rateLimits: undefined,
        }
      }) as Codex['turn'],
    })
    await engine.run(p, running, new AbortController())
    if (failure) throw failure
    return String(p.one('select state from tasks where id=?', running.id).state)
  }
  const replies = (child: string) =>
    p.rows("select 1 from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='answer'", child)
      .length
  const children = () => p.rows('select child from background_assignments').length
  return { p, principal, probe, calls, send, receive, work, prompts, children, replies }
}

test('a changed note reaches the teammate while it works, once, and starts no second job', async (t) => {
  const f = fixture(t)
  const { child } = await f.send(first)
  f.receive(child)
  const state = await f.work(async (look) => {
    const before = await look()
    assert.deepEqual([before.outcome, before.leadUpdates], ['ok', undefined])
    const again = await f.send(changed)
    assert.deepEqual([again.child, again.updated], [child, true])
    assert.match(again.summary, /No second assignment/)
    assert.equal((await look()).leadUpdates[0].wording.includes(changed), true)
    assert.equal((await look()).leadUpdates, undefined)
    assert.equal((await f.send(changed)).updated, undefined, 'the same wording again is a retry')
  })
  assert.equal(state, 'completed')
  assert.equal(f.children(), 1)
  assert.ok(f.calls.at(-1)!.request.brief.includes(changed), 'the new wording is checked for sharing limits too')
})

test('a changed note the teammate had no chance to read brings it back before the lead gets an answer', async (t) => {
  const f = fixture(t)
  const { child } = await f.send(first)
  f.receive(child)
  assert.equal(await f.work(async () => void (await f.send(changed))), 'queued')
  assert.equal(f.replies(child), 0)
  assert.equal(await f.work(), 'completed')
  assert.ok(f.prompts[1]!.includes(changed))
  assert.equal(f.replies(child), 1)
})

test('a changed note before the teammate starts is in its first prompt', async (t) => {
  const f = fixture(t)
  const { child } = await f.send(first)
  await f.send(changed)
  f.receive(child)
  assert.equal(await f.work(), 'completed')
  assert.ok(f.prompts[0]!.includes(changed))
  assert.equal(f.children(), 1)
})

test('a changed note after the teammate finished is a new assignment, and later changes follow that one', async (t) => {
  const f = fixture(t)
  const { child } = await f.send(first)
  f.receive(child)
  assert.equal(await f.work(), 'completed')
  assert.equal((await f.send(first)).child, child, 'the same wording is still the same assignment')
  const next = await f.send(changed)
  assert.notEqual(next.child, child)
  assert.equal(next.updated, undefined)
  assert.equal((await f.send(changed)).child, next.child)
  const third = await f.send('Check it on a watch.')
  assert.deepEqual([third.child, third.updated], [next.child, true])
  assert.equal(f.children(), 2)
})

test('a limit added in a changed note stops the run and holds when the work continues', async (t) => {
  const f = fixture(t)
  const { child } = await f.send(first)
  f.receive(child)
  const state = await f.work(async (look) => {
    // The lead has since read something this teammate may not, so the new wording stays behind.
    f.p.run('update segments set manifest=? where id=?', '{"privatePeerReply":1,"heldMessage":1}', f.principal.run)
    assert.match(String((await f.send(changed)).notice), /can only read/)
    const stopped = await look('team.ask_owner', { question: 'Which tablet?' })
    assert.notEqual(stopped.outcome, 'ok')
    assert.match(String(stopped.summary), /Lead just added a limit/)
  })
  assert.equal(f.p.rows('select 1 from cards').length, 0)
  assert.equal(state, 'queued')
  assert.ok(!leadNote(f.p, child).includes(changed))
  const running = f.p.tx(() => f.p.claim())!
  const run = uuid()
  f.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, running.thread, running.id, '{}')
  const principal = agentPrincipal(f.p, running, run)
  assert.deepEqual([principal.readOnlyScope, principal.leadLimit], ['task', 'Lead'])
})
