import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import type { Pack } from '../runtime/store.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { chiefMessage, chiefStaff } from '../runtime/command-center.ts'
import { binding, fixture } from './fixtures/workshop-permissions.ts'

type Turn = { task: Row; principal: Principal }
const directive = 'Check the installed plugin inventory.'
const inventory = 'workshop.plugin_inventory'
const echo = { command: '/bin/echo', args: ['reached'] }

function signed(p: Pack, thread: string, text: string) {
  return p.message(thread, text, false, undefined, false, undefined, undefined, undefined, {
    requestKey: uuid(),
    connectedOwner: true,
    peopleOwner: true,
  })
}

// A real chain: every link is a team.consult call, a delivered envelope and a claimed task.
function relay(t: TestContext) {
  const f = fixture(t)
  const p = f.w
  const chats = Array.from({ length: 14 }, (_, n) => p.agent('Link' + n, 'Relay worker', 'L', binding))
  const ids = chats.map((chat) => f.member(p, chat))
  ids.forEach((id) => p.run('update agents set peer=? where id=?', 'peer-' + id, id))
  const members = ids.map((id, n) => ({ id, name: 'Link' + n }))
  const start = (text = directive) => f.claim(p, signed(p, chats[0], text)) as Turn
  const send = (from: Turn, to: number, focus = 'fact', text = directive) => {
    const principal = agentPrincipal(
      p,
      from.task as never,
      from.principal.run,
      members.filter((m) => m.id !== from.task.owner),
    )
    return invoke(p, principal, 'team.consult', {
      member: 'Link' + to,
      focus,
      ...(from.task.parent ? { topic: text } : { useOwnerRequest: true }),
    })
  }
  const hop = async (from: Turn, to: number, focus = 'fact', text = directive) => {
    const sent = await send(from, to, focus, text)
    assert.equal(sent.outcome, 'ok', 'link ' + to + ': ' + sent.summary)
    const { child } = sent.data as Row
    const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
    p.receive(ids[to], 'peer-' + from.task.owner, envelope)
    p.finish(from.task as never, 'waiting_for_teammate')
    return f.claim(p, child) as Turn
  }
  const reach = async (links: number, text = directive, focus = 'fact') => {
    let turn = start(text)
    for (let n = 1; n <= links; n++) turn = await hop(turn, n, focus, text)
    return turn
  }
  return { ...f, p, ids, start, send, hop, reach }
}

const ok = (result: Row) => assert.equal(result.outcome, 'ok', result.summary)
const refused = (result: Row) => assert.equal(result.outcome, 'denied', result.summary)

for (const links of [2, 3, 6, 12])
  test('blocked case: the owner’s directive still counts at link ' + links, async (t) => {
    const f = relay(t)
    assert.equal((await f.reach(links)).principal.ownerExecution, true)
  })

test('blocked case: the worker at link 2 can hand the directive to link 3', async (t) => {
  const f = relay(t)
  ok(await f.send(await f.reach(2), 3))
})

test('blocked case: link 1 can hand implementation work to link 2', async (t) => {
  const f = relay(t)
  ok(await f.send(await f.reach(1), 2, 'implement'))
})

for (const links of [2, 12])
  test('blocked case: link ' + links + ' can run the read the owner asked for', async (t) => {
    const f = relay(t)
    ok(await invoke(f.p, (await f.reach(links)).principal, inventory, {}))
  })

for (const links of [1, 12])
  test('blocked case: link ' + links + ' can use the command line for the owner’s directive', async (t) => {
    const f = relay(t)
    const result = await invoke(f.p, (await f.reach(links)).principal, 'computer.terminal', echo)
    ok(result)
    assert.match((result.data as Row).stdout, /reached/)
  })

test('blocked case: a yes given to Chief counts in the chat Chief assigns', async (t) => {
  const f = fixture(t)
  const { center, chief, pack } = f
  center.tx(() =>
    chiefMessage(center, chief.thread, uuid(), 'Yes, have Rook run the settings check.', {
      ownerComposer: true,
      reportAuthorized: true,
    }),
  )
  const lead = f.claim(center) as Turn
  const sent = chiefStaff(center, lead.principal, {
    action: 'dispatch',
    pack: pack.id,
    member: f.member(pack, f.worker),
    request: 'Run the settings check.',
    criteria: 'Return the output.',
  }) as Row
  const worker = f.claim(pack, sent.task) as Turn
  ok(await invoke(pack, worker.principal, 'computer.terminal', echo))
})

async function ownerCase(
  t: TestContext,
  text = 'Rook is blocked in Widgets. Restore access and fix the permission problem.',
) {
  const f = fixture(t)
  const { pack, worker, other, w, latch, claim, call } = f
  const rook = f.member(pack, worker)
  const piper = f.member(pack, other)
  for (const member of [rook, piper])
    for (const resource of ['pack.query', 'pages.list'])
      await toolkitCommand(pack, 'toolkitAccess', { member, resource, enabled: false })
  const source = claim(pack, pack.message(worker, 'Count the fixture records.'))
  const denials: string[] = []
  for (const [tool, input] of [
    ['pack.query', { sql: 'select 1' }],
    ['pack.query', { sql: 'select 2' }],
    ['pages.list', {}],
  ] as const) {
    const denied = await invoke(pack, source.principal, tool, input)
    assert.equal(denied.outcome, 'denied')
    denials.push(denied.id)
  }
  pack.finish(source.task, 'blocked')
  const owner = claim(w, w.message(latch.thread, text))
  const as = (args: Row) => call(w, owner.principal, args)
  const denied = (member: string, resource: string) =>
    pack.rows('select 1 from kit_denials where member=? and resource=?', member, resource).length === 1
  return { ...f, rook, piper, denials, as, denied }
}
const rookQuery = { member: 'Rook', resource: 'pack.query' }

test('blocked case: Latch can look at a second tool for the same agent', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery }))
  const seen = await f.as({ action: 'inspect', member: 'Rook', resource: 'pages.list' })
  ok(seen)
  assert.equal((seen.data as Row).grant.memberDenied, true)
})

test('blocked case: Latch can look at the same tool for another agent', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery }))
  ok(await f.as({ action: 'inspect', member: 'Piper', resource: 'pack.query' }))
})

test('blocked case: Latch can look at a different tool for another agent', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery }))
  ok(await f.as({ action: 'inspect', member: 'Piper', resource: 'pages.list' }))
})

test('blocked case: Latch can look at a different blocked call', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery, invocation: f.denials[0] }))
  ok(await f.as({ action: 'inspect', ...rookQuery, invocation: f.denials[1] }))
})

test('blocked case: Latch can look at another Pack for the owner', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery }))
  ok(await f.as({ action: 'inspect', pack: f.outside.id, member: 'Quartz', resource: 'pack.query' }))
})

test('blocked case: Latch can look at a second tool on a case an agent opened', async (t) => {
  const f = await ownerCase(t)
  const { pack, worker, w, claim, call } = f
  const source = claim(pack, signed(pack, worker, 'Count the fixture records again.'))
  const opened = await call(pack, source.principal, { action: 'request', resource: 'pack.query' })
  ok(opened)
  f.w.finish(w.one("select * from tasks where state='running'") as never, 'completed')
  const latch = claim(w, (opened.data as Row).task)
  ok(await call(w, latch.principal, { action: 'inspect', resource: 'pages.list' }))
})

test('blocked case: Latch can fix a second tool the same agent was really refused', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery }))
  ok(await f.as({ action: 'repair' }))
  ok(await f.as({ action: 'repair', member: 'Rook', resource: 'pages.list' }))
  assert.equal(f.denied(f.rook, 'pages.list'), false)
})

test('blocked case: Latch can fix the tool using a different blocked call as evidence', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery, invocation: f.denials[0] }))
  ok(await f.as({ action: 'repair', ...rookQuery, invocation: f.denials[1] }))
  assert.equal(f.denied(f.rook, 'pack.query'), false)
})

test('blocked case: looking at one agent first does not stop the fix for the agent the owner named', async (t) => {
  const f = await ownerCase(t)
  ok(await f.as({ action: 'inspect', pack: f.pack.id, member: 'Piper', resource: 'pack.query' }))
  ok(await f.as({ action: 'repair', ...rookQuery }))
  assert.equal(f.denied(f.rook, 'pack.query'), false)
})

// These must be refused before and after the change.
test('still refused: link 13', async (t) => {
  const f = relay(t)
  const last = await f.reach(12)
  const sent = await f.send(last, 13)
  assert.notEqual(sent.outcome, 'ok')
  assert.equal(f.p.rows('select 1 from tasks where parent=?', last.task.id).length, 0)
})

test('still refused: a chain whose stored handoff was altered, or whose middle worker lost handoffs', async (t) => {
  const f = relay(t)
  const last = await f.reach(3)
  const middle = f.p.one('select parent from tasks where id=?', last.task.id).parent
  await toolkitCommand(f.p, 'toolkitAccess', { member: f.ids[2], resource: 'team.consult', enabled: false })
  refused(await invoke(f.p, last.principal, 'computer.terminal', echo))
  await toolkitCommand(f.p, 'toolkitAccess', { member: f.ids[2], resource: 'team.consult', enabled: true })
  f.p.run("update work_handoffs set question=question||' and more' where child=?", middle)
  refused(await invoke(f.p, last.principal, 'computer.terminal', echo))
  assert.equal(agentPrincipal(f.p, last.task as never, last.principal.run).ownerExecution, false)
})

test('still refused: commands for a read-only directive, at every link', async (t) => {
  const f = relay(t)
  const text = 'Check the installed plugin inventory without changing anything.'
  const last = await f.reach(3, text)
  refused(await invoke(f.p, last.principal, 'computer.terminal', echo))
  refused(await f.send(last, 4, 'implement', text))
})

test('still refused: a chain that did not start with the signed-in owner', async (t) => {
  const f = relay(t)
  f.p.operatorSend = 'Owner'
  const lead = f.start()
  f.p.operatorSend = undefined
  const worker = await f.hop(lead, 1)
  assert.equal(worker.principal.ownerExecution, false)
  refused(await invoke(f.p, worker.principal, 'computer.terminal', echo))
})

test('still refused: changes on a look-only case', async (t) => {
  const f = await ownerCase(t, 'Inspect Rook’s access in Widgets. Do not change permissions.')
  ok(await f.as({ action: 'inspect', pack: f.pack.id, ...rookQuery }))
  refused(await f.as({ action: 'repair', ...rookQuery }))
  assert.equal(f.denied(f.rook, 'pack.query'), true)
})

test('still refused: changing another agent, a tool the owner did not name, or a tool nobody was refused', async (t) => {
  const f = await ownerCase(t, 'Restore Rook’s pack.query permission in Widgets.')
  ok(await f.as({ action: 'request', pack: f.pack.id, ...rookQuery }))
  refused(await f.as({ action: 'repair', member: 'Piper', resource: 'pack.query' }))
  refused(await f.as({ action: 'repair', member: 'Rook', resource: 'pages.list' }))
  assert.equal(f.denied(f.piper, 'pack.query'), true)
  assert.equal(f.denied(f.rook, 'pages.list'), true)
  const g = await ownerCase(t)
  await toolkitCommand(g.pack, 'toolkitAccess', { member: g.rook, resource: 'workspace.edit', enabled: false })
  ok(await g.as({ action: 'request', pack: g.pack.id, ...rookQuery }))
  ok(await g.as({ action: 'repair' }))
  refused(await g.as({ action: 'repair', member: 'Rook', resource: 'workspace.edit' }))
  refused(await g.as({ action: 'repair', member: 'Rook', resource: 'pages.list', enabled: false }))
  assert.equal(g.denied(g.rook, 'workspace.edit'), true)
})

test('still refused: an Alpha’s case looking at another Pack', async (t) => {
  const f = await ownerCase(t)
  const { pack, alpha, w, claim, call } = f
  const source = claim(pack, pack.message(alpha, 'Rook is blocked. Restore Rook’s pack.query access.'))
  const opened = await call(pack, source.principal, { action: 'request', member: 'Rook', resource: 'pack.query' })
  ok(opened)
  w.finish(w.one("select * from tasks where state='running'") as never, 'completed')
  const latch = claim(w, (opened.data as Row).task)
  refused(
    await call(w, latch.principal, { action: 'inspect', pack: f.outside.id, member: 'Quartz', resource: 'pack.query' }),
  )
})

for (const text of [
  'Check the installed plugin inventory. Do not change anything.',
  'Check the installed plugin inventory, but don’t touch the settings.',
  'Just look at the installed plugin inventory.',
  'Check the installed plugin inventory and make no changes.',
])
  test('still refused: commands after “' + text + '”', async (t) => {
    const f = relay(t)
    const last = await f.reach(2, text)
    refused(await invoke(f.p, last.principal, 'computer.terminal', echo))
  })

test('still allowed: a change the owner asked for, limited to that change', async (t) => {
  const f = relay(t)
  const text = 'Repair the installed plugin inventory without changing anything else.'
  ok(await invoke(f.p, (await f.reach(3, text)).principal, 'computer.terminal', echo))
})

test('still refused: commands once the owner adds a limit while the work is running', async (t) => {
  const f = relay(t)
  const last = await f.reach(2)
  ok(await invoke(f.p, last.principal, 'computer.terminal', echo))
  const lead = f.p.one('select id from tasks where root=? and parent is null', last.task.root).id
  const event = f.p.one("select id from events where task=? and author='owner' limit 1", lead).id
  f.p.run(
    "insert or ignore into conversation_work(task,thread,origin,title,request,binding,created) select id,thread,?,'Check',?,'{}',0 from tasks where id=?",
    event,
    directive,
    lead,
  )
  f.p.run(
    'insert into conversation_instructions(task,revision,event,text) values(?,?,?,?)',
    lead,
    2,
    event,
    'Stop there. Do not change anything.',
  )
  refused(await invoke(f.p, last.principal, 'computer.terminal', { ...echo, args: ['again'] }))
})

test('still refused: commands when the yes given to Chief limits changes', async (t) => {
  const f = fixture(t)
  const { center, chief, pack } = f
  center.tx(() =>
    chiefMessage(center, chief.thread, uuid(), 'Yes, have Rook run the settings check without changing anything.', {
      ownerComposer: true,
      reportAuthorized: true,
    }),
  )
  const lead = f.claim(center) as Turn
  const sent = chiefStaff(center, lead.principal, {
    action: 'dispatch',
    pack: pack.id,
    member: f.member(pack, f.worker),
    request: 'Run the settings check.',
    criteria: 'Return the output.',
  }) as Row
  const worker = f.claim(pack, sent.task) as Turn
  refused(await invoke(pack, worker.principal, 'computer.terminal', echo))
})
