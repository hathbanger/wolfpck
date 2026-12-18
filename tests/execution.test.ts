import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID as uuid } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { settleWaitingTeams } from '../runtime/parallel-consultations.ts'
import type { PackEnvelope as Envelope } from '../runtime/pack-envelope.ts'
const binding = { provider: 'ollama' as const, model: 'fixture' }

test('a switched model receives the question and answer from a submitted clarification', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-clarification-switch-'))
  const p = new Pack(dir, uuid())
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Keeper', 'Coordinator', 'K', binding)
  const owner = p.one('select owner from threads where id=?', thread).owner
  const original = 'Check envelope ORCHID-157 using the final color.'
  const root = uuid()
  p.run('insert into roots(id,objective) values(?,?)', root, original)
  const task = p.task(root, owner, thread, 'Continue with this clarification: cobalt')
  const otherRoot = uuid()
  p.run('insert into roots(id,objective) values(?,?)', otherRoot, 'Separate work')
  const other = p.task(otherRoot, owner, thread, 'A separate assignment', 'completed')
  const question = 'What is the final envelope color?'
  function submit(id: string, scope: Record<string, unknown>, answer: string) {
    p.run("insert into cards(id,task,kind,scope,state,answer) values(?,?,'input',?,'submitted',?)",
      uuid(), id, JSON.stringify(scope), JSON.stringify({ answer }))
  }
  submit(task, { question }, 'cobalt')
  submit(task, { question: 'Internal watch decision', behaviorDecision: true }, 'Pause the watch')
  submit(other, { question: 'Separate assignment question' }, 'Separate assignment answer')
  p.run('update threads set previous_binding=binding,binding=? where id=?',
    JSON.stringify({ ...binding, model: 'next-model' }), thread)

  const requests: { content?: string | { text?: string }[] }[][] = []
  const engine = new Engine(new Set([p]), async (operation, args) => {
    assert.equal(operation, 'provider')
    const request = JSON.parse(args.body)
    assert.equal(request.model, 'next-model')
    requests.push(request.messages)
    const chunk = { id: 'fixture', object: 'chat.completion.chunk', model: 'next-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Envelope check complete.' }, finish_reason: 'stop' }] }
    return { type: 'text/event-stream', content: 'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n' }
  })
  const resumed = p.claim()!
  assert.equal(resumed.id, task)
  await engine.run(p, resumed, new AbortController())
  assert.equal(requests.length, 1)
  const received = requests[0].flatMap(({ content }) =>
    Array.isArray(content) ? content.map(part => part.text) : [content]).join('\n')
  assert.ok(received.includes(original))
  assert.ok(received.includes(JSON.stringify({ question, context: null, answer: 'cobalt' })))
  assert.doesNotMatch(received, /Internal watch decision|Pause the watch|Separate assignment question|Separate assignment answer/)
  const record = p.one('select state,root,thread from tasks where id=?', task)
  assert.deepEqual({ ...record }, { state: 'completed', root, thread })
})

test('an owner’s plan moves through four handoffs in order across a runtime restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-plan-chain-'))
  const pack = uuid()
  let p = new Pack(dir, pack)
  try {
    const leadThread = p.agent('Keeper', 'Coordinator', 'K', binding)
    p.agent('Bolt', 'Builder', 'B', binding)
    p.agent('Tally', 'Reviewer', 'T', binding)
    const lead = p.message(leadThread,
      'Ask Bolt to draft the Builders row plan, then have Tally review the plan, then check it yourself, then have Bolt revise the plan, then have Tally finalize the plan.')
    const steps = [
      { member: 'Bolt', topic: 'draft the Builders row plan', focus: 'plan', result: 'Plan: display the assignee beneath the issue number.' },
      { member: 'Tally', topic: 'review the plan', focus: 'review', result: 'Review: keep the reviewer visible after requesting changes.' },
      { member: 'Bolt', topic: 'revise the plan', focus: 'plan', result: 'Revised plan: show the assignee and preserve the reviewer.' },
      { member: 'Tally', topic: 'finalize the plan', focus: 'closeout', result: 'Final plan accepted with the reviewer preserved.' },
    ]
    let response: object
    type TestRequest = {tools?: {function:{name:string}}[]; messages: unknown[]}
    let inspect: (request: TestRequest) => void = () => {}
    let requests = 0
    const makeEngine = () => new Engine(new Set([p]), async (op, args) => {
      assert.equal(op, 'provider')
      const request = JSON.parse(args.body)
      assert.equal(++requests,1,JSON.stringify(request.messages.at(-1)))
      inspect(request)
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n'
      return { type: 'text/event-stream', content: chunk(response, null) + chunk({}, 'tool_calls' in response ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n' }
    })
    let engine = makeEngine()
    const run = async (id: string) => {
      requests = 0
      const task = p.claim()!
      assert.equal(task.id, id)
      await engine.run(p, task, new AbortController())
    }
    const deliver = (task: string, kind: string) => {
      const body: Envelope = JSON.parse(p.one(`select body from outbox
        where json_extract(body,'$.task')=? and json_extract(body,'$.kind')=?`,task,kind).body)
      const peer = p.one('select peer from agents where id=?',body.from).peer
      p.receive(body.to,peer,body)
      p.receive(body.to,peer,body)
    }
    let prior: { id: string; text: string } | undefined
    for (const [index, step] of steps.entries()) {
      const {result, ...input} = step
      const review = index===2 ? p.one('select answer from consultations where continuation=? order by rowid asc limit 1',lead).answer : undefined
      const args = {...input, ...(prior && {replyId:prior.id}), ...(review && {contextReplyId:review})}
      response = { role:'assistant', tool_calls:[{ index:0, id:'handoff'+index, type:'function',
        function:{name:'pack_team_consult',arguments:JSON.stringify(args)} }] }
      inspect = request => {
        assert.ok(request.tools?.some(tool=>tool.function.name==='pack_team_consult'), 'Missing handoff tool at step '+(index+1))
        if (prior) assert.ok(JSON.stringify(request.messages).includes(prior.id))
      }
      await run(lead)
      assert.equal(p.one('select state from tasks where id=?',lead).state,'waiting_for_teammate',
        'Step ' + (index+1) + ' ' + JSON.stringify(p.rows("select kind,body from events where task=? and kind='error'",lead)))
      assert.deepEqual(p.rows("select outcome from model_usage where task=? and surface='task' order by at desc, rowid desc limit 1",lead).map(r=>r.outcome),['suspended'])
      const child = p.one('select child from consultations where continuation=? order by rowid desc limit 1',lead).child
      deliver(child,'question')
      if (index===1) {
        assert.equal(p.claim()?.id,child)
        p.db.close()
        p = new Pack(dir,pack)
        engine = makeEngine()
        assert.equal(p.one('select state from tasks where id=?',child).state,'interrupted')
        p.tx(()=>settleWaitingTeams(p))
      }
      response = {role:'assistant',content:result}
      inspect = request => {
        assert.ok(!request.tools?.some(tool=>['pack_workspace_edit','pack_github_pull_request'].includes(tool.function.name)))
        if (prior) assert.ok(JSON.stringify(request.messages).includes(prior.text))
        if (review) assert.ok(JSON.stringify(request.messages).includes(steps[0].result))
      }
      await run(child)
      deliver(child,'answer')
      prior = {id:p.one('select answer from consultations where child=?',child).answer,text:result}
    }
    response = {role:'assistant',content:'The plan was drafted, reviewed, revised and finalized.'}
    inspect = request => assert.ok(JSON.stringify(request.messages).includes(steps[3].result))
    await run(lead)
    assert.equal(p.one('select state from tasks where id=?',lead).state,'completed')
    assert.equal(p.one('select count(*) n from consultations where continuation=? and answer is not null',lead).n,4)
    assert.equal(p.one('select count(*) n from work_outcomes where task=?',lead).n,1)
  } finally {
    if (p.db.isOpen) p.db.close()
    rmSync(dir, {recursive:true,force:true})
  }
})

test('a deterministic provider receives only permitted membership context and tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-runtime-')),
    p = new Pack(dir, uuid())
  try {
    const thread = p.agent(
      'DATBOI',
      'Build',
      'D',
      binding,
      'first private memory',
    )
    p.agent('Vox', 'Research', 'V', binding, 'other private memory')
    p.message(thread, 'Reply in plain text. Use no tools.')
    const t = p.claim()!,
      calls: any[] = []
    const engine = new Engine(new Set([p]), async (op, a) => {
      assert.equal(op, 'provider')
      const request = JSON.parse(a.body)
      calls.push(request)
      const data = (delta: object, reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta, finish_reason: reason }],
        }) +
        '\n\n'
      return {
        type: 'text/event-stream',
        content:
          data({ role: 'assistant', content: 'Fixture result' }, null) +
          data({}, 'stop') +
          'data: [DONE]\n\n',
      }
    })
    await engine.run(p, t, new AbortController())
    assert.equal(
      p.one('select state from tasks where id=?', t.id).state,
      'completed',
    )
    assert.equal(calls.length, 1)
    assert.equal(calls[0].tools?.length ?? 0, 0)
    const system = calls[0].messages.find((message: { role: string }) => message.role === 'system')
    assert.match(system.content, /own the outcome from the first step through verified delivery/)
    assert.match(system.content, /try a materially different authorized route/)
    assert(JSON.stringify(calls).includes('first private memory'))
    assert(!JSON.stringify(calls).includes('other private memory'))
    assert.equal(
      JSON.parse(
        p.one("select body from events where author=? and kind='text'", t.owner)
          .body,
      ).text,
      'Fixture result',
    )
    assert.equal(engine.active.size, 0)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('lost receipt and duplicate arrival after restart schedule one consultation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-loss-'))
  let p = new Pack(dir, uuid())
  try {
    const a = p.agent('DATBOI', 'Build', 'D', binding)
    p.agent('Vox', 'Research', 'V', binding)
    p.message(a, 'Read the design brief')
    p.tx(() => p.message(a, 'chat with Vox on it'))
    const msg: Envelope = JSON.parse(p.one('select body from outbox').body)
    p.run('update agents set peer=id')
    p.receive(msg.to, msg.from, msg)
    const receipt: Envelope = JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.kind')='receipt'",
      ).body,
    )
    p.db.close()
    p = new Pack(dir, p.id)
    p.receive(msg.to, msg.from, msg)
    p.receive(msg.from, msg.to, receipt)
    p.receive(msg.from, msg.to, receipt)
    assert.equal(
      p.one(
        'select count(*) n from tasks where id=? and state=?',
        msg.task,
        'queued',
      ).n,
      1,
    )
    assert.equal(
      p.one(
        "select count(*) n from events where json_extract(body,'$.message')=?",
        msg.id,
      ).n,
      1,
    )
    assert.equal(
      p.one('select state from outbox where id=?', msg.id).state,
      'persisted',
    )
    assert.equal(p.one('select requests from roots').requests, 0)
    assert.throws(() => p.receive(msg.to, msg.from, { ...msg, expires: 1 }))
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('ambient group updates and receipts require no additional model work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-group-')),
    p = new Pack(dir, uuid())
  try {
    for (const name of ['DATBOI', 'Vox', 'Nova'])
      p.agent(name, name, name[0], binding)
    const [a, b, c] = p.rows('select * from agents order by rowid')
    const group = uuid()
    p.run(
      'insert into threads(id,owner,binding) values(?,?,?)',
      group,
      a.id,
      a.binding,
    )
    p.run(
      'insert into groups values(?,?)',
      group,
      JSON.stringify([a.id, b.id, c.id]),
    )
    const task = p.message(group, '@Vox summarize the decision in plain text'),
      run = p.claim()!
    assert.equal(run.owner, b.id)
    assert.equal(run.id, task)
    p.run('update agents set peer=id')
    for (const recipient of [a, c]) {
      const msg: Envelope = {
        v: 1,
        id: uuid(),
        pack: p.id,
        from: b.id,
        to: recipient.id,
        root: run.root,
        thread: group,
        task,
        kind: 'info',
        parent: uuid(),
        expires: Date.now() + 1000,
        text: 'Decision recorded',
      }
      p.tx(() => p.queue(msg))
      p.receive(recipient.id, b.id, msg)
    }
    assert.equal(p.one('select count(*) n from inbox').n, 2)
    assert.equal(p.one('select count(*) n from tasks').n, 1)
    assert.equal(p.claim(), undefined)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed model switch tells the owner why and keeps the charged attempt', async () => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-rollback-')),
    p = new Pack(base, uuid())
  try {
    const thread = p.agent('Joey', 'Lead', 'J', binding)
    p.applySwitch(
      p.one('select * from threads where id=?', thread),
      JSON.stringify({ provider: 'ollama', model: 'target' }),
    )
    p.message(thread, 'Reply in plain text')
    const t = p.claim()!
    const engine = new Engine(new Set([p]), async () => {
      throw Error(
        'The provider reported insufficient API credits for this project.',
      )
    })
    await engine.run(p, t, new AbortController())
    const ch = p.one(
      'select binding,previous_binding from threads where id=?',
      thread,
    )
    assert.deepEqual(JSON.parse(ch.binding), binding)
    assert.equal(ch.previous_binding, null)
    assert.equal(
      p.one('select requests from roots where id=?', t.root).requests,
      1,
    )
    const [failure] = p.rows(
      "select body from events where kind='error' and thread=?",
      thread,
    )
    assert.match(JSON.parse(failure.body).text, /credits.*Restored fixture/)
    assert.equal(p.claim(), undefined)
  } finally {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  }
})

test('only a persisted answer wakes the initiating member, on the original budget, exactly once after restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-followup-'))
  let p = new Pack(dir, uuid())
  try {
    const tim = p.agent('Tim', 'Lead', 'T', binding)
    p.agent('Jim', 'Design', 'J', binding)
    const child = p.tx(() =>
      p.message(tim, 'Message Jim for a new product idea?'),
    )
    const q: Envelope = JSON.parse(p.one('select body from outbox').body)
    const source = p.one(
      'select continuation from consultations where child=?',
      child,
    ).continuation
    p.run('update agents set peer=id')
    p.receive(q.to, q.from, q)
    const receipt: Envelope = JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.kind')='receipt'",
      ).body,
    )
    p.receive(receipt.to, receipt.from, receipt)
    assert.equal(
      p.one('select state from tasks where id=?', source).state,
      'waiting_for_teammate',
    )
    const worker = p.claim()!
    assert.equal(worker.id, child)
    p.reserve(worker)
    const engine = new Engine(new Set([p]), async () => {
      throw Error('unexpected request')
    })
    p.tx(() => {
      engine.contribute(p, worker, 'A scheduler for boats named Claw Clock.')
      p.finish(worker, 'completed')
    })
    const answer: Envelope = JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.kind')='answer'",
      ).body,
    )
    assert.equal(p.claim(), undefined)
    assert.equal(answer.artifact, undefined)
    assert.throws(() => p.receive(answer.to, 'wrong signer', answer))
    p.receive(answer.to, answer.from, answer)
    const before = p.one('select count(*) n from tasks').n
    p.db.close()
    p = new Pack(dir, p.id)
    p.receive(answer.to, answer.from, answer)
    assert.equal(p.followUp(child, tim), source)
    assert.equal(p.one('select count(*) n from tasks').n, before)
    const turn = p.claim()!
    assert.equal(turn.id, source)
    assert.equal(turn.owner, q.from)
    assert.equal(turn.root, q.root)
    assert.equal(turn.thread, tim)
    p.reserve(turn)
    p.finish(turn, 'completed')
    p.receive(answer.to, answer.from, answer)
    assert.equal(p.claim(), undefined)
    assert.equal(p.one('select requests from roots').requests, 2)
    assert.equal(
      p.one("select count(*) n from events where kind='report'").n,
      0,
    )
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy casual answers remain available without replay; an explicitly assigned deliverable keeps versioned review', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-legacy-consult-'))
  let p = new Pack(dir, uuid())
  try {
    const tim = p.agent('Tim', 'Lead', 'T', binding),
      jim = p.agent('Jim', 'Design', 'J', binding)
    const peer = p.one(
      'select a.* from agents a join threads h on h.owner=a.id where h.id=?',
      jim,
    )
    p.run('update agents set peer=id')
    function delivered(text: string, criteria: string) {
      const id = p.task(
        p.one('select root from threads where id=?', tim).root,
        p.one('select owner from threads where id=?', tim).owner,
        tim,
        text,
        'completed',
      )
      const origin = p.one('select * from tasks where id=?', id)
      const request = p.event(tim, id, 'owner', 'text', { text })
      const child = p.assign(
        origin,
        peer,
        request,
        'Please recommend a name.',
        criteria,
      )
      const question = JSON.parse(
        p.one(
          "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
          child,
        ).body,
      )
      p.receive(question.to, question.from, question)
      const engine = new Engine(new Set([p]), async () => {
        throw Error('unexpected request')
      })
      engine.contribute(
        p,
        p.one('select * from tasks where id=?', child),
        'Claw Clock',
      )
      p.run("update tasks set state='review_pending' where id=?", child)
      const answer = JSON.parse(
        p.one(
          "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='answer'",
          child,
        ).body,
      )
      p.receive(answer.to, answer.from, answer)
      return child
    }
    const start = p.message(tim, 'Start work')
    p.run("update tasks set state='completed' where id=?", start)
    const casual = delivered(
      'ask Jim for a name',
      'Answer the question using what you know. If you need context, say what is missing.',
    )
    const assigned = delivered(
      'Delegate a naming brief to Jim',
      'Deliver a naming brief with two options.',
    )
    p.db.exec(
      'drop table hidden_messages; alter table agents drop column color; drop table held_messages; drop table message_handoffs; drop table consultations; drop table teammate_preferences; pragma user_version=6',
    )
    const total = p.one('select count(*) n from outbox').n
    p.db.close()
    p = new Pack(dir, p.id)
    assert.equal(p.claim(), undefined)
    assert.equal(
      p.one('select state from tasks where id=?', casual).state,
      'completed',
    )
    assert.equal(
      p.one('select state from tasks where id=?', assigned).state,
      'review_pending',
    )
    assert.equal(p.one('select count(*) n from consultations').n, 1)
    const id = p.tx(() => p.followUp(casual, tim))
    assert.throws(() => p.tx(() => p.followUp(casual, jim)))
    assert.equal(
      p.tx(() => p.followUp(casual, tim)),
      id,
    )
    assert.equal(p.claim()?.id, id)
    assert.equal(p.one('select count(*) n from outbox').n, total)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a held message reaches only its recipient, survives restart, and acknowledges durable storage once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-held-'))
  let p = new Pack(dir, uuid())
  try {
    const tim = p.agent('Tim', 'Lead', 'T', binding),
      jim = p.agent('Jim', 'Design', 'J', binding),
      third = p.agent('Vox', 'Research', 'V', binding)
    const parent = p.tx(() =>
      p.message(
        tim,
        'Can you tell Jim a message and have him hold onto it until I ask for it in another chat',
      ),
    )
    assert.equal(p.claim(), undefined)
    assert.equal(p.one('select count(*) n from outbox').n, 0)
    p.tx(() =>
      p.message(
        tim,
        'The lobster has been promoted to Chief Blending Officer.',
      ),
    )
    const q = JSON.parse(p.one('select body from outbox').body)
    p.run('update agents set peer=id')
    assert.equal(p.savedReply(q.to, 'what was the message?'), undefined)
    assert.throws(() => p.receive(q.to, 'unbound', q))
    p.receive(q.to, q.from, q)
    const receipt = JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.kind')='receipt'",
      ).body,
    )
    assert.equal(receipt.hold, undefined)
    assert.equal(
      p.one('select state from tasks where id=?', parent).state,
      'waiting_for_teammate',
    )
    p.db.close()
    p = new Pack(dir, p.id)
    p.receive(q.to, q.from, q)
    p.receive(q.from, q.to, receipt)
    p.receive(q.from, q.to, receipt)
    assert.equal(
      p.one(
        "select count(*) n from events where json_extract(body,'$.heldReceipt')=?",
        q.id,
      ).n,
      1,
    )
    assert.equal(p.one('select count(*) n from held_messages').n, 1)
    assert.equal(
      p.savedReply(q.to, 'Do you have a message from Tim?'),
      q.hold.payload,
    )
    assert.equal(
      p.savedReply(q.to, 'What was the message Vox left for me?'),
      undefined,
    )
    assert.equal(
      p.savedReply(q.to, 'Did Tim leave me a message?'),
      q.hold.payload,
    )
    assert.equal(
      p.savedReply(q.to, 'Did Vox leave anything for me?'),
      undefined,
    )
    const read = p.tx(() =>
      p.message(jim, 'What was the message Tim left for me?', true),
    )
    assert.equal(
      JSON.parse(
        p.one('select body from events where task=? and author=?', read, q.to)
          .body,
      ).text,
      q.hold.payload,
    )
    assert.equal(
      p.savedReply(
        p.one('select owner from threads where id=?', third).owner,
        'what was the message?',
      ),
      undefined,
    )
    const ask = p.tx(() => p.message(third, 'Ask Jim for the message'))
    // An already-addressed request keeps its intended recipient across renames.
    p.run("update agents set name='Ember' where id=?", q.to)
    p.agent('Jim', 'Another agent', 'J', binding)
    assert.equal(p.ownerRequestedHeldReply(ask, q.to), q.hold.payload)
    assert.equal(p.ownerRequestedHeldReply(ask, q.from), undefined)
    assert.equal(p.ownerRequestedHeldReply(q.task, q.to), undefined)
    assert.equal(p.claim(), undefined)
    assert.equal(p.one('select sum(requests) n from roots').n, 0)
    assert.equal(
      p.one('select state from tasks where id=?', parent).state,
      'completed',
    )
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
