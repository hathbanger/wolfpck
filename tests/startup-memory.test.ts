import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { contextExpired } from '../runtime/source-context.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { slackConversation, slackDMReplies } from '../runtime/slack-dm.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { captureHandoff, consultationReplies } from '../runtime/work-handoffs.ts'
import { Engine } from '../runtime/engine.ts'
import { createGroupThread } from '../runtime/group-room.ts'
import { localEmbeddings, type EmbeddingModel } from '../runtime/embeddings.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { maintainStartupMemory, renderStartupMemory, startupMemory } from '../runtime/toolkit/startup-memory.ts'
import { tempPack } from './fixtures/pack.ts'

async function fixture(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Ada', 'Bea'] })
  const ada = p.one('select owner from threads where id=?', threads.Ada).owner
  const bea = p.one('select owner from threads where id=?', threads.Bea).owner
  const queryInputs: string[] = []
  const documentInputs: string[] = []
  let queryOverride: ((signal?: AbortSignal) => Promise<number[][]>) | undefined
  t.mock.method(
    localEmbeddings,
    'embed',
    async (_model: EmbeddingModel, input: string[], mode: 'document' | 'query', signal?: AbortSignal) => {
      if (mode === 'query' && queryOverride) return queryOverride(signal)
      ;(mode === 'query' ? queryInputs : documentInputs).push(...input)
      // The sample prompt and relevant memories have no words in common.
      return input.map((s) =>
        /(?:midnight|PRIVATE-CANARY)/.test(s) ? [0, 0, 1] : /(?:glacier|freeze)/.test(s) ? [1, 0, 0] : [0, 1, 0],
      )
    },
  )
  const generation = randomUUID()
  p.run(
    'insert into search_generations values(?,?,?,?,?,?,?)',
    generation,
    'ollama',
    'fixture',
    'f'.repeat(64),
    3,
    'nomic-bert',
    'fixture',
  )
  p.run('update search_settings set target=?', generation)
  p.message(threads.Ada, 'Seed saved memories for the test.')
  const seed = p.claim()!
  const seedSegment = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", seedSegment, seed.thread, seed.id)
  const principal = agentPrincipal(p, seed, seedSegment)
  const write = async (body: string, visibility: 'shared' | 'private' = 'shared') => {
    const result = await invoke(p, principal, 'memory.write', { title: 'Runbook', body, kind: 'decision', visibility })
    assert.equal(result.outcome, 'ok', result.summary)
    return (result.data as { id: string }).id
  }
  const first = await write('freeze before collection: FIRST')
  const second = await write('freeze beyond the ridge: SECOND')
  const third = await write('freeze the shiny blocks: THIRD')
  const privateId = await write('freeze with PRIVATE-CANARY', 'private')
  const unrelated = await write('Baking tips: UNRELATED-CANARY')
  const manual = await invoke(p, principal, 'memory.search', { query: 'glacier' })
  assert.deepEqual(manual.data, [], 'baseline: no lexical match for the sample prompt')
  p.finish(seed, 'completed')
  // No shared-memory source is mounted. Automatic indexing uses the same local
  // model as document search but does not publish a new document source.
  assert.equal(p.rows("select 1 from kit_sources where kind='memory'").length, 0)
  await maintainStartupMemory(p)

  const calls: string[] = []
  const files: (string | undefined)[] = []
  let echo = false
  let duringProvider: (() => Promise<unknown> | unknown) | undefined
  const chunk = (delta: object, finish: string | null) =>
    'data: ' +
    JSON.stringify({
      id: 'fixture',
      model: 'fixture',
      object: 'chat.completion.chunk',
      created: 1,
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    '\n\n'
  const engine = new Engine(new Set([p]), async (op, args) => {
    assert.equal(op, 'provider')
    calls.push(args.body)
    const callback = duringProvider
    duringProvider = undefined
    await callback?.()
    const reply =
      args.body.includes('OWNER-SAYS-THAW') && args.body.includes('freeze before collection')
        ? args.body.includes('current message takes precedence')
          ? 'Thaw first.'
          : 'Freeze first.'
        : echo && args.body.includes('freeze before collection: FIRST')
          ? 'RECALL-CANARY'
          : 'Use the checklist [memory:1].'
    return {
      type: 'text/event-stream',
      content: chunk({ role: 'assistant', content: reply }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
    }
  })
  const runModel = engine.runModel.bind(engine)
  t.mock.method(engine, 'runModel', (args: Parameters<Engine['runModel']>[0]) => {
    files.push(args.file)
    return runModel(args)
  })
  const start = (thread: string = threads.Ada, input = 'glacier') => {
    p.message(thread, input)
    return p.claim()!
  }
  const run = async (task: ReturnType<typeof start>) => {
    await engine.run(p, task, new AbortController())
    assert.equal(p.one('select state from tasks where id=?', task.id).state, 'completed')
    const s = p.one('select id,manifest from segments where task=?', task.id)
    const answer = p.rows(
      "select json_extract(body,'$.text') text from events where task=? and author=? and kind='text' order by rowid desc limit 1",
      task.id,
      task.owner,
    )[0]?.text as string | undefined
    return { segment: s.id, manifest: JSON.parse(s.manifest), body: calls.at(-1)!, file: files.at(-1), answer }
  }
  const setQuery = (override: typeof queryOverride) => {
    queryOverride = override
  }
  return {
    engine,
    setQuery,
    onProvider: (callback: typeof duringProvider) => {
      duringProvider = callback
    },
    enableEcho: () => {
      echo = true
    },
    p,
    ada,
    bea,
    threads,
    first,
    second,
    third,
    privateId,
    unrelated,
    start,
    run,
    queryInputs,
    documentInputs,
  }
}

test('Engine adds two semantically relevant shared notes, tracks exposure and measures explicit citations', async (t) => {
  const f = await fixture(t)
  const { body, segment, manifest } = await f.run(f.start())
  assert.match(body, /Relevant saved memories/)
  const admitted = [
    ['FIRST', f.first],
    ['SECOND', f.second],
    ['THIRD', f.third],
  ].filter(([label]) => body.includes(label))
  assert.equal(admitted.length, 2)
  assert.doesNotMatch(body, /PRIVATE-CANARY|UNRELATED-CANARY/)
  assert(!f.documentInputs.some((input) => input.includes('PRIVATE-CANARY')), 'private notes are not indexed')
  assert.deepEqual(f.queryInputs, ['glacier'])
  assert.deepEqual({ added: manifest.memoryRecall.added, cited: manifest.memoryRecall.cited }, { added: 2, cited: 1 })
  assert(Number.isInteger(manifest.memoryRecall.lookupMs))
  assert.deepEqual(
    new Set(f.p.rows('select resource from kit_exposure where context=?', segment).map((r) => r.resource)),
    new Set(['memory.search', ...admitted.map(([, id]) => 'memory/' + id)]),
  )
  const limited = renderStartupMemory({
    ms: 1,
    notes: [f.first, f.second].map((id) => ({ id, version: 1, hash: '', text: '\\🐺'.repeat(180) })),
  })
  assert(Buffer.byteLength(limited) <= 1200)
  assert.equal(JSON.parse(limited.slice(limited.indexOf('[{'))).length, 2)
})

test('group recall honors every participant’s grants and never falls back to private or stale notes', async (t) => {
  const f = await fixture(t)
  const thread = createGroupThread(f.p, [f.ada, f.bea], 'Shared room')
  f.p.run('insert into kit_denials values(?,?)', f.bea, 'memory/' + f.third)
  // Simulate an edit that the background index has not seen yet.
  f.p.run("update kit_versions set body='a new revision not in the index' where memory=?", f.second)
  const { body, segment } = await f.run(f.start(thread))
  assert.match(body, /FIRST/)
  assert.doesNotMatch(body, /SECOND|THIRD|PRIVATE-CANARY/)
  assert.deepEqual(
    new Set(
      f.p
        .rows('select member from kit_exposure where context=? and resource=?', segment, 'memory/' + f.first)
        .map((r) => r.member),
    ),
    new Set([f.ada, f.bea]),
  )
  assert.doesNotMatch((await f.run(f.start(thread, 'midnight'))).body, /PRIVATE-CANARY/)
  await toolkitCommand(f.p, 'toolkitAccess', { member: f.bea, resource: 'memory.search', enabled: false })
  const denied = await f.run(f.start(thread))
  assert.doesNotMatch(denied.body, /Relevant saved memories/)
  assert.equal(denied.manifest.memoryRecall, undefined)
})

test('no relevance, semantic search off, revocation during lookup and a stalled embedder never add memory', async (t) => {
  const f = await fixture(t)
  const none = await f.run(f.start(undefined, 'opposite direction'))
  assert.match(none.body, /Baking tips/)
  f.setQuery(async () => [[-1, 0, 0]])
  const miss = await f.run(f.start())
  assert.equal(miss.manifest.memoryRecall, undefined)
  assert.doesNotMatch(miss.body, /FIRST|SECOND|THIRD/)

  f.setQuery(async () => {
    await toolkitCommand(f.p, 'toolkitAccess', { member: f.ada, resource: 'memory.search', enabled: false })
    return [[1, 0, 0]]
  })
  assert.doesNotMatch((await f.run(f.start())).body, /Relevant saved memories/)
  await toolkitCommand(f.p, 'toolkitAccess', { member: f.ada, resource: 'memory.search', enabled: true })

  let forwardedSignal: AbortSignal | undefined
  f.setQuery(async (signal) => {
    forwardedSignal = signal
    await new Promise((resolve) => setTimeout(resolve, 200))
    return [[1, 0, 0]]
  })
  const task = f.start()
  assert.equal(
    await startupMemory(f.p, agentPrincipal(f.p, task, randomUUID()), 'glacier', new AbortController().signal),
    undefined,
  )
  assert(forwardedSignal?.aborted)
  f.p.finish(task, 'completed')

  f.p.run('update search_settings set target=null')
  forwardedSignal = undefined
  assert.doesNotMatch((await f.run(f.start())).body, /Relevant saved memories/)
  assert.equal(forwardedSignal, undefined)
})

test('consultation child only recalls notes available to the sender and recipient', async (t) => {
  const f = await fixture(t)
  const child = f.p.tx(() => f.p.message(f.threads.Ada, 'Ask Bea for advice on the glacier.'))
  const envelope = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
  f.p.run('update agents set peer=id where id=?', f.ada)
  f.p.receive(f.bea, f.ada, envelope)
  f.p.run('insert into kit_denials values(?,?),(?,?)', f.ada, 'memory/' + f.second, f.bea, 'memory/' + f.third)
  const worker = f.p.claim()!
  assert.equal(worker.id, child)
  const { body, segment } = await f.run(worker)
  assert.match(body, /FIRST/)
  assert.doesNotMatch(body, /SECOND|THIRD|PRIVATE-CANARY/)
  assert.deepEqual(
    new Set(
      f.p
        .rows('select member from kit_exposure where context=? and resource=?', segment, 'memory/' + f.first)
        .map((r) => r.member),
    ),
    new Set([f.ada, f.bea]),
  )
})

test('even the author does not recall a private saved note', async (t) => {
  const f = await fixture(t)
  const own = await f.run(f.start(f.threads.Ada, 'midnight'))
  assert.doesNotMatch(own.body, /PRIVATE-CANARY/)
  assert.equal(own.manifest.memoryRecall, undefined)
})

test('automatic shared recall does not bypass an explicit shared-source denial', async (t) => {
  const f = await fixture(t)
  const source = (await toolkitCommand(f.p, 'toolkitInclude', { kind: 'memory' })) as string
  await toolkitCommand(f.p, 'toolkitAccess', { member: f.ada, resource: source, enabled: false })
  assert.equal((await f.run(f.start())).manifest.memoryRecall, undefined)
  assert.doesNotMatch((await f.run(f.start(f.threads.Ada, 'midnight'))).body, /PRIVATE-CANARY/)
})

async function recalledPersonalNote(t: TestContext) {
  const f = await fixture(t)
  for (const id of [f.second, f.third]) f.p.run('insert into kit_denials values(?,?)', f.ada, 'memory/' + id)
  f.enableEcho()
  const recall = await f.run(f.start())
  assert.match(recall.body, /freeze before collection: FIRST/)
  assert.equal(recall.answer, 'RECALL-CANARY')
  assert.equal(contextExpired(f.p, recall.segment), false)
  return { ...f, recall }
}

for (const change of ['unchanged', 'edit', 'delete', 'restrict'] as const) {
  test(`saved sessions and replay respect a recalled note: ${change}`, async (t) => {
    const f = await recalledPersonalNote(t)
    if (change === 'edit' || change === 'delete') {
      const task = f.start(f.threads.Ada, 'Maintain the sample note.')
      const segment = randomUUID()
      f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, task.thread, task.id)
      const result = await invoke(f.p, agentPrincipal(f.p, task, segment), 'memory.update', {
        id: f.first,
        version: 1,
        action: change === 'delete' ? 'archive' : 'correct',
        ...(change === 'edit' && { body: 'Corrected procedure' }),
      })
      assert.equal(result.outcome, 'ok', result.summary)
      f.p.finish(task, 'completed')
    } else if (change === 'restrict') {
      await toolkitCommand(f.p, 'toolkitAccess', { member: f.ada, resource: 'memory.search', enabled: false })
    }
    assert.equal(contextExpired(f.p, f.recall.segment), change !== 'unchanged')
    f.setQuery(async () => [[-1, 0, 0]])
    const next = await f.run(f.start(f.threads.Ada, 'Continue with fresh instructions.'))
    if (change === 'unchanged') {
      assert.ok(next.file, 'an unchanged note does not force a new session')
      assert.match(next.body, /RECALL-CANARY/)
    } else {
      assert.equal(next.file, undefined)
      assert.doesNotMatch(next.body, /RECALL-CANARY|freeze before collection: FIRST/)
    }
  })
}

for (const revoked of [false, true]) {
  test(`a resumed Codex session with recalled notes ${revoked ? 'stops when access is revoked' : 'keeps working'}`, async (t) => {
    const f = await fixture(t)
    f.p.applySwitch(
      f.p.one('select * from threads where id=?', f.threads.Ada),
      JSON.stringify({ provider: 'codex-account', model: 'fixture' }),
    )
    const resumed: (string | undefined)[] = []
    let beforeReserve: (() => Promise<unknown>) | undefined
    const engine = new Engine(
      new Set([f.p]),
      async () => {
        throw Error('Unexpected broker call')
      },
      undefined,
      {
        available: () => true,
        turn: async (input) => {
          resumed.push(input.prior)
          const id = input.prior ?? randomUUID()
          await beforeReserve?.()
          input.reserve()
          input.opened(id)
          return { id, text: 'Done.', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
        },
      },
    )
    const run = async (input: string) => {
      const task = f.start(f.threads.Ada, input)
      await engine.run(f.p, task, new AbortController())
      const segment = f.p.rows('select id from segments where task=?', task.id)[0]?.id
      return { state: f.p.one('select state from tasks where id=?', task.id).state, segment }
    }
    const first = await run('glacier')
    assert.equal(first.state, 'completed')
    assert.ok(f.p.rows("select 1 from source_context where context=? and doc like 'memory/%'", first.segment).length)
    if (revoked)
      beforeReserve = () =>
        toolkitCommand(f.p, 'toolkitAccess', { member: f.ada, resource: 'memory.search', enabled: false })
    const next = await run('glacier again')
    assert.ok(resumed[1], 'the second turn resumes the first session')
    assert.equal(next.state === 'completed', !revoked)
  })
}

test('a Codex chat that saw a teammate’s document in the list goes on until the document gets another name', async (t) => {
  const f = await fixture(t)
  f.p.applySwitch(
    f.p.one('select * from threads where id=?', f.threads.Ada),
    JSON.stringify({ provider: 'codex-account', model: 'fixture' }),
  )
  const made = f.start(f.threads.Bea, 'Write the plan.')
  const operation = randomUUID()
  const file = (name: string) => join(f.p.knowledgeDir(), name)
  writeFileSync(file('Plan.md'), 'First text')
  f.p.run("insert into operations values(?,?,'create','{}','completed')", operation, made.id)
  f.p.knowledge.recordCreation('Plan.md', 'First text', operation, file('Plan.md'))
  f.p.finish(made, 'completed')
  let midTurn: (() => void) | undefined
  const engine = new Engine(
    new Set([f.p]),
    async () => {
      throw Error('Unexpected broker call')
    },
    undefined,
    {
      available: () => true,
      turn: async (input) => {
        const id = input.prior ?? randomUUID()
        midTurn?.()
        input.reserve()
        input.opened(id)
        return { id, text: 'Done.', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
      },
    },
  )
  const run = async (input: string) => {
    const task = f.start(f.threads.Ada, input)
    await engine.run(f.p, task, new AbortController())
    return f.p.one('select state from tasks where id=?', task.id).state
  }
  assert.equal(await run('First question'), 'completed')
  assert.ok(f.p.rows("select 1 from source_context where doc like 'listed/%'").length, 'the list showed the document')
  assert.equal(await run('Second question'), 'completed')
  midTurn = () => writeFileSync(file('Plan.md'), 'Edited text')
  assert.equal(await run('Third question'), 'completed', 'its text was never shown')
  midTurn = () => {
    if (existsSync(file('Plan.md'))) renameSync(file('Plan.md'), file('Outline.md'))
  }
  assert.equal(await run('Fourth question'), 'queued', 'its name was shown')
  midTurn = undefined
  const again = f.p.claim()!
  assert.equal(again.input, 'Fourth question')
  await engine.run(f.p, again, new AbortController())
  assert.equal(f.p.one('select state from tasks where id=?', again.id).state, 'completed', 'and it goes on by itself')
  assert.equal(await run('Fifth question'), 'completed')
})

for (const change of ['self edit', 'teammate edit', 'operator note', 'permission revoked'] as const) {
  test(`in-flight recall after ${change}: permissions still apply and stale history is not reused`, async (t) => {
    const f = await fixture(t)
    for (const id of [f.second, f.third]) f.p.run('insert into kit_denials values(?,?)', f.ada, 'memory/' + id)
    f.enableEcho()
    const task = f.start()
    let exposed: string | undefined
    f.onProvider(async () => {
      exposed = f.p.one('select id from segments where task=?', task.id).id
      if (change === 'operator note') {
        f.p.event(task.thread, task.id, 'owner', 'text', { text: 'Operator inventory update', lane: 'operator' })
      } else if (change === 'permission revoked') {
        await toolkitCommand(f.p, 'toolkitAccess', { member: f.ada, resource: 'memory.search', enabled: false })
      } else {
        const editor = change === 'self edit' ? task : f.start(f.threads.Bea, 'Correct the shared checklist.')
        const segment = editor.id === task.id ? exposed! : randomUUID()
        if (editor.id !== task.id)
          f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, editor.thread, editor.id)
        const result = await invoke(f.p, agentPrincipal(f.p, editor, segment), 'memory.update', {
          id: f.first,
          version: 1,
          action: 'correct',
          body: 'Corrected procedure',
        })
        assert.equal(result.outcome, 'ok', result.summary)
        if (editor.id !== task.id) f.p.finish(editor, 'completed')
      }
    })
    if (change === 'permission revoked') {
      await assert.rejects(() => f.run(task), /completed/)
      assert.equal(
        f.p.rows("select 1 from events where task=? and json_extract(body,'$.text')='RECALL-CANARY'", task.id).length,
        0,
      )
    } else {
      const finished = await f.run(task)
      assert.match(finished.body, /freeze before collection: FIRST/)
      assert.equal(finished.answer, 'RECALL-CANARY')
    }
    assert.ok(exposed)
    assert.equal(contextExpired(f.p, exposed), true)
    f.setQuery(async () => [[-1, 0, 0]])
    const next = await f.run(f.start(f.threads.Ada, 'Continue with fresh instructions.'))
    assert.equal(next.file, undefined)
    assert.doesNotMatch(next.body, /RECALL-CANARY|freeze before collection: FIRST/)
  })
}

test('current owner instruction takes precedence over a conflicting saved note', async (t) => {
  const f = await fixture(t)
  for (const id of [f.second, f.third]) f.p.run('insert into kit_denials values(?,?)', f.ada, 'memory/' + id)
  const result = await f.run(
    f.start(f.threads.Ada, 'For the glacier today, OWNER-SAYS-THAW before collection, not freeze.'),
  )
  assert.match(result.body, /current message takes precedence over any recalled note/)
  assert.match(result.body, /freeze before collection: FIRST/)
  assert.match(result.body, /OWNER-SAYS-THAW/)
  assert.equal(result.answer, 'Thaw first.')
})

test('linked Slack receives a reply without personal recalled memory or its derived answer', async (t) => {
  const f = await recalledPersonalNote(t)
  const team = 'T123'
  const thread = f.p.tx(() => slackConversation(f.p, team, f.threads.Ada))
  const text = 'What should I do about the glacier today?'
  const task = f.start(thread, text)
  const origin = f.p.one("select id from events where task=? and author='owner' and kind='text'", task.id).id
  trackConversationWork(f.p, thread, task.id, text, origin)
  const receive = await f.run(task)
  assert.match(receive.body, /What should I do about the glacier today/)
  assert.doesNotMatch(receive.body, /Relevant saved memories|RECALL-CANARY|freeze before collection/)
  const replies = slackDMReplies(f.p, f.threads.Ada, [origin], team)
  assert.deepEqual(
    replies.map((r) => r.text),
    ['Use the checklist [memory:1].'],
  )
})

test('Watering Hole operator on the same thread receives no personal recall or derived answer', async (t) => {
  const f = await recalledPersonalNote(t)
  setPackAlpha(f.p, f.ada)
  const device = randomUUID()
  const open = wateringHoleCommand(f.p, { action: 'open' }, device)
  assert.equal(open.thread, f.threads.Ada)
  const sent = wateringHoleCommand(
    f.p,
    { action: 'send', key: randomUUID(), as: 'Operator', text: 'Write a short glacier inventory status.' },
    device,
  )
  const task = f.p.claim()!
  assert.equal(task.id, sent.task)
  const receive = await f.run(task)
  assert.match(receive.body, /Write a short glacier inventory status/)
  assert.doesNotMatch(receive.body, /Relevant saved memories|RECALL-CANARY|freeze before collection/)
  const delivered = wateringHoleCommand(f.p, { action: 'read', task: task.id }, device)
  assert.ok('reply' in delivered)
  assert.equal(delivered.reply, 'Use the checklist [memory:1].')
})

for (const denied of [false, true]) {
  test(`teammate brief ${denied ? 'excludes' : 'includes'} a shared recalled reply according to the reader grant`, async (t) => {
    const f = await recalledPersonalNote(t)
    // The denial arrives after the reply, so the receiving check (not the
    // producing segment's privacy flag) must decide who may see it.
    assert.equal(f.recall.manifest.privatePeerReply, undefined)
    if (denied) f.p.run('insert into kit_denials values(?,?)', f.bea, 'memory/' + f.first)
    f.setQuery(async () => [[-1, 0, 0]])
    const recalledEvent = f.p.one(
      "select id from events where json_extract(body,'$.text')='RECALL-CANARY' and json_extract(body,'$.segment')=?",
      f.recall.segment,
    ).id
    const child = f.p.tx(() => f.p.message(f.threads.Ada, 'Ask Bea for advice on the glacier.'))
    const lead = f.p.one('select parent from tasks where id=?', child).parent
    assert.deepEqual(
      consultationReplies(f.p, lead, [recalledEvent], [f.ada, f.bea]).map((reply) => reply.text),
      denied ? [] : ['RECALL-CANARY'],
    )
    captureHandoff(f.p, child, f.p.one('select * from tasks where id=?', lead), f.bea, recalledEvent)
    f.p.run(
      'insert into consultation_attachments(child,reply_event,context_event) values(?,?,?)',
      child,
      recalledEvent,
      null,
    )
    const envelope = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
    f.p.run('update agents set peer=id where id=?', f.ada)
    f.p.receive(f.bea, f.ada, envelope)
    const task = f.p.claim()!
    assert.equal(task.id, child)
    const received = await f.run(task)
    assert.match(received.body, /advice on the glacier/)
    assert.doesNotMatch(received.body, /freeze before collection/)
    if (denied) assert.doesNotMatch(received.body, /RECALL-CANARY/)
    else assert.match(received.body, /RECALL-CANARY/)
  })
}

test('a denial for one teammate does not hide a recalled reply from another, before or after it is written', async (t) => {
  const f = await fixture(t)
  for (const id of [f.second, f.third]) f.p.run('insert into kit_denials values(?,?)', f.ada, 'memory/' + id)
  f.p.agent('Cam', 'Reviews', 'C', JSON.parse(f.p.one('select binding from threads where id=?', f.threads.Ada).binding))
  const cam = f.p.one("select id from agents where name='Cam'").id
  f.p.run('insert into kit_denials values(?,?)', cam, 'memory/' + f.first)
  f.enableEcho()
  const recall = await f.run(f.start())
  assert.equal(recall.answer, 'RECALL-CANARY')
  f.p.run('insert into kit_denials values(?,?)', cam, 'memory.search')
  const answer = f.p.one("select id from events where json_extract(body,'$.text')='RECALL-CANARY'").id
  const child = f.p.tx(() => f.p.message(f.threads.Ada, 'Ask Bea for advice on the glacier.'))
  const lead = f.p.one('select parent from tasks where id=?', child).parent
  const attached = (reader: string) => consultationReplies(f.p, lead, [answer], [f.ada, reader]).length
  assert.equal(attached(f.bea), 1)
  assert.equal(attached(cam), 0)
  const root = f.p.one('select t.root from segments s join tasks t on t.id=s.task where s.id=?', recall.segment).root
  const relayed = (reader: string) => f.p.consultationContext(f.threads.Ada, root, f.ada, reader)
  assert.match(relayed(f.bea), /RECALL-CANARY/)
  assert.doesNotMatch(relayed(cam), /RECALL-CANARY/)
})

test('a saved message cannot be built on a quoted agent reply, so a recalled one never reaches its holder', async (t) => {
  const f = await recalledPersonalNote(t)
  const reply = f.p.one(
    "select id from events where json_extract(body,'$.text')='RECALL-CANARY' and json_extract(body,'$.segment')=?",
    f.recall.segment,
  ).id
  const ask = 'Send Bea a message to save for me. You choose the words.'
  f.p.message(f.threads.Ada, ask, false, undefined, false, undefined, reply)
  const task = f.p.claim()!
  await f.engine.run(f.p, task, new AbortController())
  assert.equal(f.p.one('select child from message_handoffs where task=?', task.id).child, null)
  assert.equal(f.p.rows("select 1 from outbox where body like '%RECALL-CANARY%'").length, 0)
})

for (const blocked of ['nobody', 'an unrelated teammate', 'the holder'] as const) {
  test(`a saved message checks its sources for the teammate who holds it: ${blocked} is blocked`, async (t) => {
    const f = await fixture(t)
    f.p.agent(
      'Cam',
      'Reviews',
      'C',
      JSON.parse(f.p.one('select binding from threads where id=?', f.threads.Ada).binding),
    )
    const cam = f.p.one("select id from agents where name='Cam'").id
    const task = f.start(f.threads.Ada, 'Send Bea a message to save for me. You choose the words.')
    f.onProvider(() => {
      const segment = f.p.one('select id from segments where task=?', task.id).id
      f.p.run('insert into kit_exposure values(?,?,?,0)', segment, f.ada, 'memory/' + f.first)
      const member = { nobody: undefined, 'an unrelated teammate': cam, 'the holder': f.bea }[blocked]
      if (member) f.p.run('insert into kit_denials values(?,?)', member, 'memory/' + f.first)
    })
    await f.engine.run(f.p, task, new AbortController())
    const sent = f.p.one('select child from message_handoffs where task=?', task.id).child !== null
    assert.equal(sent, blocked !== 'the holder')
    assert.equal(f.p.rows("select 1 from outbox where body like '%keep this for our owner%'").length, sent ? 1 : 0)
  })
}
