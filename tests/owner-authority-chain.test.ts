import { approved as approvedMerge, plainGrant, readPlainly, tryMerge } from './fixtures/owner-reader.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'
import { ownerWords } from '../runtime/question-screen.ts'
import { consultationReplies } from '../runtime/work-handoffs.ts'
import { heldBy, leadNote } from '../runtime/turn/request-prompt.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { dirname } from 'node:path'
import { Pack } from '../runtime/store.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { asksTeammateToHandOn, consultation } from '../runtime/consultation.ts'
import { chiefMessage, chiefStaff } from '../runtime/command-center.ts'
import { approvesPlan } from '../runtime/toolkit/owner-chain.ts'
import { agentBackground, orderClosing } from '../runtime/order-background.ts'
import { isWorkshopEngineer } from '../runtime/conversation-profile.ts'
import { binding, fixture, recordFault } from './fixtures/workshop-permissions.ts'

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
  readPlainly(w, plainGrant)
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
  recordFault(pack, source.principal, 'pages.find')
  const opened = await call(pack, source.principal, { action: 'request' })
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
  assert.notEqual(((await f.as({ action: 'repair', ...rookQuery })).data as Row | null)?.result, 'fixed')
  assert.equal(f.denied(f.rook, 'pack.query'), true)
})

test('still refused: changing another agent, a tool the owner did not name, or taking access away', async (t) => {
  const f = await ownerCase(t, 'Restore Rook’s pack.query permission in Widgets.')
  for (const args of [
    { member: 'Piper', resource: 'pack.query' },
    { member: 'Rook', resource: 'pages.list' },
  ])
    assert.notEqual(((await f.as({ action: 'repair', pack: f.pack.id, ...args })).data as Row).result, 'fixed')
  assert.equal(f.denied(f.piper, 'pack.query'), true)
  assert.equal(f.denied(f.rook, 'pages.list'), true)
  ok(await f.as({ action: 'repair', pack: f.pack.id, ...rookQuery }))
  assert.equal(f.denied(f.rook, 'pack.query'), false)
  assert.notEqual((await f.as({ action: 'repair', ...rookQuery, enabled: false })).outcome, 'ok')
  assert.equal(f.denied(f.rook, 'pack.query'), false)
})

test('still refused: an Alpha’s case looking at another Pack', async (t) => {
  const f = await ownerCase(t)
  const { pack, alpha, w, claim, call } = f
  const source = claim(pack, pack.message(alpha, 'Something is wrong with the project search. Look into it.'))
  recordFault(pack, source.principal, 'pages.find')
  const opened = await call(pack, source.principal, { action: 'request' })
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

for (const text of [
  'Ask Link1 to have Link2 run date in the terminal and send me what it printed.',
  'Have Link1 get Link2 to run date in the terminal and send me what it printed.',
])
  test('blocked case: “' + text.slice(0, 26) + '…” reaches the second teammate as work', async (t) => {
    const f = relay(t)
    const thread = f.p.one('select id from threads where owner=? and peer is null', f.ids[0]).id
    const accepted = acceptConversationMessage(f.p, thread, uuid(), text, { connectedOwner: true, peopleOwner: true })
    assert.equal(accepted.worker, true)
    assert.equal(f.p.one('select count(*) n from outbox').n, 0, 'the host must not send it as a question')
    const lead = f.claim(f.p) as Turn
    assert.equal(lead.task.owner, f.ids[0])
    const last = await f.hop(await f.hop(lead, 1, 'implement', text), 2, 'implement', text)
    assert.equal(last.task.owner, f.ids[2])
    ok(await invoke(f.p, last.principal, 'computer.terminal', echo))
  })

test('only a request to pass work to another teammate is kept for the lead', () => {
  const roster = ['Gauge', 'Meter', 'Mason'].map((name) => ({ id: name, name }))
  for (const text of [
    'Ask Gauge to have Meter run date.',
    'hey Mason, ask @Gauge to please get @Meter to run date',
    'Have Gauge tell Meter to run date.',
  ])
    assert.equal(asksTeammateToHandOn(text, roster, 'Mason'), true, text)
  for (const text of [
    'Ask Gauge about Meter.',
    'Ask Gauge what Meter should run.',
    'Ask Gauge to have lunch.',
    'Ask Gauge to have Metering checked.',
    'Ask Gauge to tell Mason the date.',
    'Do not ask Gauge to have Meter run date.',
    'For example: "Ask Gauge to have Meter run date."',
  ])
    assert.equal(asksTeammateToHandOn(text, roster, 'Mason'), false, text)
  assert.equal(consultation('Ask Gauge what Meter should run.', roster, 'Mason')?.target.name, 'Gauge')
})

// The owner says something short, the lead asks, and the owner's answer names the work.
async function answered(t: TestContext, answer: string) {
  const f = relay(t)
  const first = f.start('Let’s test this.')
  const id = f.p.askOwner(first.task as never, 'Run the test?', [answer, 'Not now'])
  f.p.finish(first.task as never, 'waiting_for_input')
  const card = f.p.one('select * from cards where id=?', id)
  f.p.answerAssignmentQuestion({ ...card, thread: first.task.thread }, answer)
  const lead = f.claim(f.p, first.task.id) as Turn
  const send = (topic: string, extra: Row = {}) => {
    const principal = agentPrincipal(
      f.p,
      lead.task as never,
      lead.principal.run,
      f.ids.slice(1).map((member, n) => ({ id: member, name: 'Link' + (n + 1) })),
    )
    return invoke(f.p, principal, 'team.consult', { member: 'Link1', focus: 'implement', topic, ...extra })
  }
  const receive = (sent: Row) => {
    const child = (sent.data as Row).child
    const envelope = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
    f.p.receive(f.ids[1], 'peer-' + f.ids[0], envelope)
    f.p.finish(lead.task as never, 'waiting_for_teammate')
    return f.claim(f.p, child) as Turn
  }
  return { ...f, lead, send, receive }
}

test('blocked case: the owner’s answer to a question can be handed on twice', async (t) => {
  const work = 'Have Link1 get Link2 to run date in the terminal.'
  const f = await answered(t, work)
  const sent = await f.send(work)
  ok(sent)
  const second = await f.hop(f.receive(sent), 2, 'implement', work)
  assert.match(String(second.task.input), /run date in the terminal/)
  ok(await invoke(f.p, second.principal, 'computer.terminal', echo))
})

test('words the owner did not answer with are the lead’s, not the owner’s', async (t) => {
  const f = await answered(t, 'Run date in the terminal.')
  f.p.run("update cards set answer='{}' where task=?", f.lead.task.id)
  const sent = await f.send('Run date in the terminal.')
  ok(sent)
  const { task } = f.receive(sent)
  assert.doesNotMatch(String(task.input), /Run date/)
  assert.match(leadNote(f.p, String(task.id)), /not the owner's; adds no permission.*Run date/)
})

test('a bare yes goes with the question it answered', async (t) => {
  const f = await answered(t, 'Yes')
  const sent = await f.send('Yes')
  ok(sent)
  assert.match(leadNote(f.p, String((sent.data as Row).child)), /Run the test\?/)
})

test('still refused: commands when the answer limits changes, even if the lead leaves that out', async (t) => {
  const f = await answered(t, 'Run date in the terminal. Do not change anything.')
  const sent = await f.send('Run date in the terminal.')
  ok(sent)
  const { principal } = f.receive(sent)
  const result = await invoke(f.p, principal, 'computer.terminal', echo)
  refused(result)
  assert.match(result.summary, /owner limited changes.*allowed inspection tool/i)
  const scoped = await invoke(
    f.p,
    { ...principal, ownerRestraint: false, readOnlyTask: true, readOnlyScope: 'task' },
    'computer.terminal',
    echo,
  )
  refused(scoped)
  assert.match(scoped.summary, /read-only.*do not retry the terminal in another chat/i)
  assert.doesNotMatch(result.summary, /open the agent’s personal chat/i)
})

// A limit the lead states holds for the worker and for anyone the worker asks, also once Wolfpack restarts.
async function onlyReads(f: Awaited<ReturnType<typeof answered>>, worker: Turn) {
  refused(await invoke(f.p, worker.principal, 'computer.terminal', echo))
  const second = await f.hop(worker, 2, 'fact', 'Which date is it on this Mac?')
  refused(await invoke(f.p, second.principal, 'computer.terminal', echo))
  const restarted = new Pack(dirname(f.p.dir), f.p.id)
  for (const turn of [worker, second]) {
    const again = agentPrincipal(restarted, turn.task as never, turn.principal.run)
    assert.ok(again.ownerExecution, 'only the limit stops the command line')
    assert.ok(again.readOnlyTask || again.ownerRestraint)
  }
  restarted.db.close()
}
const limit = 'Look only. Do not change anything. Report the date.'

for (const wording of ['Do not write the file yourself. Only the next person may.', limit])
  test(
    'still allowed: a lead’s wording reaches the worker and switches nothing off: ' + wording.slice(0, 24),
    async (t) => {
      const f = await answered(t, 'Run date in the terminal.')
      const sent = await f.send('Run date in the terminal.', { note: wording })
      ok(sent)
      const worker = f.receive(sent)
      assert.ok(leadNote(f.p, String(worker.task.id)).includes(wording))
      ok(await invoke(f.p, worker.principal, 'computer.terminal', echo))
      const second = await f.hop(worker, 2, 'implement', 'Run date in the terminal.')
      ok(await invoke(f.p, second.principal, 'computer.terminal', echo))
    },
  )

test('blocked case: someone told not to write the file themselves can still pass the job on', async (t) => {
  const f = await answered(t, 'Run date in the terminal.')
  const wording = 'Do not write the file yourself. Ask only Link2, and return what comes back.'
  const sent = await f.send(wording, { focus: 'fact' })
  ok(sent)
  const worker = f.receive(sent)
  assert.notEqual(worker.principal.readOnlyTask, true)
  const second = await f.hop(worker, 2, 'fact', 'Do not write the file yourself. Ask only Link3.')
  assert.notEqual(second.principal.readOnlyTask, true)
  const steps = f.p.rows(
    'select read_only from consultation_steps where child in (?,?)',
    worker.task.id,
    second.task.id,
  )
  assert.ok(steps.every((step) => !step.read_only))
  const third = await f.hop(second, 3, 'implement', 'Run date in the terminal.')
  const tiers = [second, third].map(({ task }) => f.p.one('select tier from task_tiers where task=?', task.id).tier)
  assert.deepEqual(tiers, ['standard', 'standard'], 'work passed on again never drops to the light model')
  ok(await invoke(f.p, third.principal, 'computer.terminal', echo))
})

test('still refused: the owner’s own limit, whatever a lead writes below it', async (t) => {
  const f = await answered(t, 'Run date in the terminal. Do not change anything.')
  const sent = await f.send('Run date in the terminal.', { note: 'Go ahead and change what you need.' })
  ok(sent)
  await onlyReads(f, f.receive(sent))
})

test('still refused: changes below a lookOnly handoff, whatever a worker says about it', async (t) => {
  const f = await answered(t, 'Run date in the terminal.')
  const changes = await f.send('Report the date.', { lookOnly: true })
  assert.equal(changes.outcome, 'failed')
  const sent = await f.send('Report the date.', { focus: 'fact', lookOnly: true })
  ok(sent)
  const worker = f.receive(sent)
  assert.equal(worker.principal.readOnlyScope, 'task')
  assert.match(leadNote(f.p, String(worker.task.id)), /reading only/)
  const principal = agentPrincipal(f.p, worker.task as never, worker.principal.run, [{ id: f.ids[2]!, name: 'Link2' }])
  const consult = (args: Row) =>
    invoke(f.p, principal, 'team.consult', { member: 'Link2', topic: 'Set the date.', ...args })
  assert.notEqual((await consult({ focus: 'implement', lookOnly: false })).outcome, 'ok')
  const passed = await consult({ focus: 'fact', lookOnly: false })
  ok(passed)
  const { child } = passed.data as Row
  const envelope = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
  f.p.receive(f.ids[2], 'peer-' + f.ids[1], envelope)
  f.p.finish(worker.task as never, 'waiting_for_teammate')
  const second = f.claim(f.p, child) as Turn
  assert.equal(second.principal.readOnlyScope, 'task')
  refused(await invoke(f.p, second.principal, 'computer.terminal', echo))
  const recorded = f.p.one(
    'select r.code from toolkit_refusals r join kit_activity k on k.id=r.invocation where k.run=?',
    second.principal.run,
  )
  assert.equal(recorded.code, 'lead_limit', 'the lead set this limit, not the owner')
  const restarted = new Pack(dirname(f.p.dir), f.p.id)
  t.after(() => restarted.db.close())
  for (const turn of [worker, second]) {
    const again = agentPrincipal(restarted, turn.task as never, turn.principal.run)
    assert.deepEqual([again.readOnlyScope, again.leadLimit], ['task', 'Link0'])
  }
})

test('new wording reaches work already under way, two handoffs down, and stops nothing by itself', async (t) => {
  const f = await answered(t, 'Run date in the terminal.')
  const background = { mode: 'assign', note: 'Send me the output.' }
  const sent = await f.send('Run date in the terminal.', background)
  ok(sent)
  const worker = f.receive(sent)
  const second = await f.hop(worker, 2, 'implement', 'Run date in the terminal.')
  f.p.run("update tasks set state='running' where id in (?,?)", worker.task.id, f.lead.task.id)
  const again = await f.send('Run date in the terminal.', { ...background, note: limit })
  ok(again)
  assert.equal((again.data as Row).updated, true)
  assert.ok(leadNote(f.p, String(worker.task.id)).includes(limit))
  for (const { principal } of [worker, second]) ok(await invoke(f.p, principal, 'computer.terminal', echo))
})

test('a refusal under a lead’s limit names that lead and the way forward, never the owner', async (t) => {
  {
    const f = await answered(t, 'Run date in the terminal.')
    const sent = await f.send('Report the date.', { focus: 'fact', lookOnly: true })
    ok(sent)
    const worker = f.receive(sent)
    const second = await f.hop(worker, 2, 'fact', 'Which date is it?')
    for (const { task, principal } of [worker, second]) {
      f.p.run("update tasks set state='running' where id=?", task.id)
      const { summary } = await invoke(f.p, principal, 'computer.terminal', echo)
      assert.match(String(summary), /^Link0 limited this job.*ask Link0/)
      assert.doesNotMatch(String(summary), /owner/i)
    }
  }
  const owner = await answered(t, 'Run date in the terminal. Do not change anything.')
  const { principal } = owner.receive(await owner.send('Run date in the terminal.'))
  assert.doesNotMatch(String((await invoke(owner.p, principal, 'computer.terminal', echo)).summary), /Link0/)
})

test('an answer the lead asked to keep confidential is not passed on, at either of two handoffs', async (t) => {
  for (const [extra, shared] of [
    [{}, 1],
    [{ confidential: true }, 0],
    [{ note: 'This is confidential.' }, 0],
  ] as [Row, number][]) {
    const f = await answered(t, 'Report the date.')
    const sent = await f.send('Report the date.', { focus: 'fact', ...extra })
    ok(sent)
    const worker = f.receive(sent)
    const second = await f.hop(worker, 2, 'fact', 'Which date is it?')
    // Each asks someone, reads the answer, and may then want to hand it to a third teammate.
    for (const [from, to] of [
      [second, worker],
      [worker, f.lead],
    ] as [Turn, Turn][]) {
      f.p.run(
        "insert or ignore into segments(id,thread,task,manifest) values(?,?,?,'{}')",
        uuid(),
        from.task.thread,
        from.task.id,
      )
      const answer = f.p.event(from.task.thread as string, from.task.id as string, from.task.owner as string, 'text', {
        text: 'Tuesday.',
      })
      f.p.run('update work_handoffs set answer=? where child=?', answer, from.task.id)
      f.p.run('update consultations set answer=?,continuation=? where child=?', answer, to.task.id, from.task.id)
      f.p.run("update tasks set state='completed' where id=?", from.task.id)
      const offered = consultationReplies(f.p, to.task.id as string, [answer], [to.task.owner as string, f.ids[5]!])
      assert.equal(offered.length, shared, JSON.stringify(extra))
    }
  }
})

test('still allowed: a worker briefed in the lead’s words, and one it briefs in turn, can do the work', async (t) => {
  const f = await answered(t, 'Run date in the terminal.')
  const sent = await f.send('Print today’s date with a shell command and send me the output.')
  ok(sent)
  const worker = f.receive(sent)
  ok(await invoke(f.p, worker.principal, 'computer.terminal', echo))
  const second = await f.hop(worker, 2, 'implement', 'Print the date with a shell command.')
  ok(await invoke(f.p, second.principal, 'computer.terminal', echo))
})

test('a question from a teammate is settled only by owner messages that teammate received', async (t) => {
  for (const kept of [false, true]) {
    const f = relay(t)
    const lead = f.start('Check the plugin list. Keep the reason, a client audit, to yourself.')
    ownerLimit(f.p, kept ? 'Keep the reason, a client audit, to yourself' : undefined, 'brief_only')
    const principal = agentPrincipal(f.p, lead.task as never, lead.principal.run, [{ id: f.ids[1]!, name: 'Link1' }])
    const sent = await invoke(f.p, principal, 'team.consult', {
      member: 'Link1',
      focus: 'fact',
      topic: 'List the plugins.',
    })
    ok(sent)
    const said = JSON.stringify(ownerWords(f.p, f.p.one('select * from tasks where id=?', (sent.data as Row).child)))
    assert.equal(said.includes('client audit'), !kept)
  }
})

const pull = 'https://github.com/org/repo/pull/42'
const openPull = (async () => ({
  configuredRepository: 'org/repo',
  issues: [
    {
      number: 42,
      url: pull,
      state: 'OPEN',
      kind: 'pull_request',
      baseBranch: 'main',
      title: 'Example',
      labels: [],
      tracking: {
        providerId: 'pr42',
        repositoryId: 'repo',
        head: 'a'.repeat(40),
        draft: false,
        comments: 0,
        reviews: 0,
        linked: [],
        failed: [],
        assignees: [],
      },
    },
  ],
})) as unknown as Parameters<typeof tryMerge>[3]
const mergeAsk = 'Merge ' + pull + ' into main'
const armed = (p: Pack) => p.one('select count(*) n from watch_merge').n

for (const [where, topic, extra, merges] of [
  ['nowhere', 'Look after ' + pull, {}, true],
  ['in the brief', 'Look after ' + pull + '. Do not merge it.', {}, false],
  ['in the note', 'Look after ' + pull, { note: 'Do not merge #42.' }, false],
  ['with lookOnly', 'Look after ' + pull, { focus: 'fact', lookOnly: true }, false],
] as [string, string, Row, boolean][])
  test('a real handoff, limited ' + where + ', decides a merge two teammates below the lead', async (t) => {
    const f = await answered(t, mergeAsk)
    readPlainly(f.p)
    const sent = await f.send(topic, extra)
    ok(sent)
    const worker = f.receive(sent)
    const second = await f.hop(worker, 2, 'fact', 'Look after ' + pull)
    for (const turn of [second, worker]) {
      f.p.run("update tasks set state='running' where id=?", turn.task.id)
      assert.equal(!!(await tryMerge(f.p, turn.principal, pull, openPull)), merges)
    }
    assert.equal(armed(f.p) > 0, merges)
  })

test('wording held back from a teammate holds the merge there and below', async (t) => {
  const plan = 'Have Link1 merge ' + pull + ' into main.'
  const f = approved(t, plan)
  readPlainly(f.p, (said) => approvedMerge(said.findLast((one) => !one.limitsOnly)!.text))
  const sent = await f.send(plan, { note: 'Do not merge #42 before the client call.' })
  ok(sent)
  const worker = f.receive(sent)
  assert.doesNotMatch(leadNote(f.p, String(worker.task.id)), /client call/)
  const second = await f.hop(worker, 2, 'fact', 'Look after ' + pull)
  for (const turn of [second, worker]) {
    f.p.run("update tasks set state='running' where id=?", turn.task.id)
    assert.equal(await tryMerge(f.p, turn.principal, pull, openPull), undefined)
  }
  assert.equal(armed(f.p), 0)
})

test('blocked case: a worker can hand on work with its own finish line', async (t) => {
  const f = relay(t)
  const turn = await f.reach(1)
  const principal = agentPrincipal(f.p, turn.task as never, turn.principal.run, [{ id: f.ids[2], name: 'Link2' }])
  ok(
    await invoke(f.p, principal, 'team.consult', {
      member: 'Link2',
      focus: 'recommendation',
      topic: directive,
      success: 'Return the list.',
    }),
  )
})

// The lead proposes a plan, the owner says yes, and the run also holds private chat material.
const deepPlan =
  'Have ' + Array.from({ length: 12 }, (_, n) => 'Link' + (n + 1)).join(' get ') + ' run date in the terminal.'
type Reply = { yes?: string; card?: boolean; between?: string }
function approved(t: TestContext, plan: string, { yes = 'Yes let’s do it', card = false, between }: Reply = {}) {
  const f = relay(t)
  const { p } = f
  ownerLimit(p)
  let lead = f.start('What do you suggest?')
  const proposal = lead.task.id as string
  const run = lead.principal.run
  if (card) {
    const id = p.askOwner(lead.task as never, 'Run this plan?', ['Yes', 'No'], undefined, plan)
    p.finish(lead.task as never, 'waiting_for_input')
    p.answerAssignmentQuestion({ ...p.one('select * from cards where id=?', id), thread: lead.task.thread }, yes)
    lead = f.claim(p, proposal) as Turn
  } else {
    p.event(lead.task.thread, proposal, lead.task.owner, 'text', { text: plan })
    p.finish(lead.task as never, 'completed')
    if (between) p.finish(f.start(between).task as never, 'completed')
    lead = f.start(yes)
  }
  p.run(
    "update segments set manifest=json_set(coalesce(manifest,'{}'),'$.heldMessage',1) where id=?",
    lead.principal.run,
  )
  const send = (topic: string, extra: Row = {}) =>
    invoke(
      p,
      agentPrincipal(p, lead.task as never, lead.principal.run, [{ id: f.ids[1], name: 'Link1' }]),
      'team.consult',
      { member: 'Link1', focus: 'implement', topic, ...extra },
    )
  const receive = (sent: Row) => {
    const child = (sent.data as Row).child
    const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
    p.receive(f.ids[1], 'peer-' + f.ids[0], envelope)
    p.finish(lead.task as never, 'waiting_for_teammate')
    return f.claim(p, child) as Turn
  }
  return { ...f, relaySend: f.send, send, receive, proposal, run }
}

for (const card of [true, false])
  test(
    'blocked case: a yes to ' + (card ? 'a question card' : 'a chat message') + ' carries its plan 12 deep',
    async (t) => {
      const f = approved(t, deepPlan, { card, yes: card ? 'Yes' : undefined })
      const sent = await f.send(deepPlan)
      ok(sent)
      let turn = f.receive(sent)
      for (let n = 2; n <= 12; n++) turn = await f.hop(turn, n, 'implement', deepPlan)
      assert.equal(turn.task.depth, 12)
      assert.ok(String(turn.task.input).includes(deepPlan))
      ok(await invoke(f.p, turn.principal, 'computer.terminal', echo))
      refused(await f.relaySend(turn, 13, 'implement', deepPlan))
    },
  )

const shortPlan = 'Have Link1 run date in the terminal.'
test('a direct yes carries only the selected passage of a plan that protects a folder on disk', async (t) => {
  const topic = 'Have Link1 review the release notes.'
  const limit = 'Leave the `./local-fixture` folder alone.'
  const f = approved(t, topic + ' ' + limit, { yes: 'Yes.' })
  const sent = await f.send(topic, { note: 'Extra detail from our chat.' })
  ok(sent)
  const { task } = f.receive(sent)
  assert.ok(String(task.input).includes(topic))
  assert.ok(!String(task.input).includes(limit))
  assert.ok(!(task.input + leadNote(f.p, String(task.id))).includes('Extra detail from our chat.'))
})

test('a worker who may not see part of the brief only reads, and so does anyone it asks', async (t) => {
  const f = approved(t, shortPlan)
  const sent = await f.send(shortPlan, { note: 'Extra detail from our chat.' })
  ok(sent)
  assert.match(String((sent.data as Row).notice), /can only read/)
  const worker = f.receive(sent)
  const told = leadNote(f.p, String(worker.task.id))
  assert.match(told, /reading only/)
  assert.doesNotMatch(told, /Extra detail/)
  await onlyReads(f as never, worker)
})

function keptBack(f: ReturnType<typeof approved>, sent: Row, topic: string) {
  ok(sent)
  const { task } = f.receive(sent)
  assert.ok(!(task.input + leadNote(f.p, String(task.id))).includes(topic))
}

for (const [reason, plan, reply, topic] of [
  ['the owner said no', shortPlan, { yes: 'No', card: true }, shortPlan],
  ['the yes has a condition', shortPlan, { yes: 'Yes, but wait for me' }, shortPlan],
  ['a lone ok under a message', shortPlan, { yes: 'ok' }, shortPlan],
  ['the owner wrote something in between', shortPlan, { between: 'What time is it?' }, shortPlan],
  ['the plan does not name the teammate', 'Run date in the terminal.', {}, 'Run date in the terminal.'],
  ['the wording was changed', shortPlan, {}, 'Have Link1 delete the terminal history.'],
] as [string, string, Reply, string][])
  test('a plan is not passed on as approved, or out of a private chat, when ' + reason, async (t) => {
    const f = approved(t, plan, reply)
    keptBack(f, await f.send(topic), topic)
  })

test('a plan written from a source the teammate is blocked from stays behind', async (t) => {
  const f = approved(t, shortPlan)
  f.p.run('insert into kit_exposure(context,member,resource,epoch) values(?,?,?,0)', f.run, f.ids[0], 'pages.list')
  await toolkitCommand(f.p, 'toolkitAccess', { member: f.ids[1], resource: 'pages.list', enabled: false })
  keptBack(f, await f.send(shortPlan), shortPlan)
})

test('a plan the owner has since hidden stays behind', async (t) => {
  const f = approved(t, shortPlan)
  const event = f.p.one("select id from events where task=? and author!='owner' and kind='text'", f.proposal).id
  f.p.run('insert into hidden_messages(event) values(?)', event)
  keptBack(f, await f.send(shortPlan), shortPlan)
})

test('still refused: commands when the approved plan limits changes, even if the lead leaves that out', async (t) => {
  const f = approved(t, shortPlan + ' Do not change anything.')
  const sent = await f.send(shortPlan)
  ok(sent)
  const worker = f.receive(sent)
  refused(await invoke(f.p, worker.principal, 'computer.terminal', echo))
  const event = f.p.one("select id from events where task=? and author!='owner' and kind='text'", f.proposal).id
  f.p.run('insert into hidden_messages(event) values(?)', event)
  refused(await invoke(f.p, worker.principal, 'computer.terminal', { ...echo, args: ['again'] }))
})

test('only a clear yes approves a plan', () => {
  for (const text of ['Yes', 'Go*', 'Yes let’s do it. Make the fix.', 'ok, run it', 'Approved!'])
    assert.ok(approvesPlan(text), text)
  for (const text of [
    'Nah',
    'Yes?',
    'Yes, but only the first',
    'Go away',
    'Yesterday',
    'Sure, later',
    'Yes. Don’t send it.',
  ])
    assert.ok(!approvesPlan(text), text)
})

async function chiefJob(t: TestContext, asked: string, request: string) {
  const f = fixture(t)
  const { center, chief, pack } = f
  center.tx(() => chiefMessage(center, chief.thread, uuid(), asked, { ownerComposer: true, reportAuthorized: true }))
  const lead = f.claim(center) as Turn
  const sent = chiefStaff(center, lead.principal, {
    action: 'dispatch',
    pack: pack.id,
    member: f.member(pack, f.worker),
    request,
    criteria: 'Return the output.',
  }) as Row
  const worker = f.claim(pack, sent.task) as Turn
  return invoke(pack, worker.principal, 'computer.terminal', echo)
}

for (const request of [
  'Fix the settings check. Avoid duplicate repairs and don’t replay uncertain writes.',
  'Find the cause from authorized read-only evidence, then fix it. No shared settings changes, spending or publication.',
])
  test('blocked case: Chief’s wording does not turn a repair into a look: ' + request.slice(0, 40), async (t) => {
    ok(await chiefJob(t, 'Have Rook fix the settings check.', request))
  })

test('blocked case: agents’ notes in a button’s order are not the owner’s limits', async (t) => {
  const notes =
    '\n\n' + agentBackground + '\n\n- Widgets, Rook: "Read-only check. Nothing was changed; do not edit the lab."'
  ok(await chiefJob(t, 'Have Rook fix the settings check.' + notes, 'Fix the settings check.'))
  refused(
    await chiefJob(
      t,
      'Have Rook explain the settings check. Do not change anything.' + notes,
      'Run the settings check.',
    ),
  )
})

test('a button’s order keeps its command line despite its closing line and a described state', async (t) => {
  const order = (ask: string) => ask + '\n\n' + orderClosing
  ok(await chiefJob(t, order('Have Rook fix the settings check.'), 'Fix the settings check.'))
  ok(
    await chiefJob(
      t,
      order('Have Rook fix the settings check. It may be skipped only when its relay is not installed.'),
      'Fix the settings check.',
    ),
  )
  refused(await chiefJob(t, order('Have Rook run the settings check. Make no changes.'), 'Run the settings check.'))
  refused(
    await chiefJob(
      t,
      order('Have Rook run the settings check. If you do not edit files, it is not fixed.'),
      'Run the settings check.',
    ),
  )
})

test('still allowed: Chief’s wording of a job limits nothing the owner did not limit', async (t) => {
  ok(
    await chiefJob(t, 'Have Rook run the settings check.', 'Run the settings check. Do not write the report yourself.'),
  )
})

test('blocked case: the Workshop’s engineer can ask a teammate about a job the Workshop gave it', async (t) => {
  const { w, latch, claim, call, pack } = fixture(t)
  const direct = claim(w, w.message(latch.thread, 'Find and fix Rook’s access friction in Widgets.'))
  const opened = await call(w, direct.principal, {
    action: 'repair',
    pack: pack.id,
    member: 'Rook',
    resource: 'pack.query',
  })
  ok(opened)
  const escalated = await call(w, direct.principal, { action: 'escalate', request: 'Reproduced a context denial.' })
  ok(escalated)
  const job = claim(w, (escalated.data as Row).escalation.task) as Turn
  assert.ok(isWorkshopEngineer(w, job.task.owner))
  const consult = (turn: Turn) => {
    const mates = w.rows('select id,name from active_agents where id!=?', turn.task.owner) as {
      id: string
      name: string
    }[]
    return invoke(w, agentPrincipal(w, turn.task as never, turn.principal.run, mates), 'team.consult', {
      member: 'Latch',
      focus: 'fact',
      mode: 'ask',
      topic: 'Verify the original entry point.',
    })
  }
  ok(await consult(job))
  const thread = w.agent('Bystander', 'Worker', 'B', binding)
  const owner = w.one('select owner from threads where id=?', thread).owner
  const text = 'Verify the original entry point.'
  w.run("insert into roots(id,objective) values('bystander',?)", text)
  const task = w.task('bystander', owner, thread, text)
  w.event(thread, task, 'system', 'text', { text })
  refused(await consult(claim(w, task) as Turn))
})

test('each teammate is told who already had the request, from the stored handoffs', async (t) => {
  const f = relay(t)
  assert.equal(heldBy(f.p, String((await f.reach(1)).task.id)), '')
  const g = relay(t)
  const worker = await g.reach(4)
  assert.match(heldBy(g.p, String(worker.task.id)), /\["Link0","Link1","Link2","Link3"\], and now you, Link4\./)
})
