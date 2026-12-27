import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { applyInterview, interviewState, interviewTurn } from '../runtime/agent-interview.ts'
import {
  notebook,
  saveMemory,
  shareMemory,
  readMemory,
} from '../runtime/private-memory.ts'

function studio(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-private-test-')),
    id = randomUUID()
  let p = new Pack(dir, id, 'Studio')
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const a = p.agent('Alice', 'Lead', 'A', binding),
    b = p.agent('Bob', 'Research', 'B', binding)
  const owner = (thread: string) =>
    p.one('select owner from threads where id=?', thread).owner as string
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    get p() {
      return p
    },
    a,
    b,
    alice: owner(a),
    bob: owner(b),
    dir,
    reopen() {
      p.db.close()
      p = new Pack(dir, id)
      return p
    },
  }
}
function fakeEngine(p: Pack, calls: string[], answer: () => string) {
  return new Engine(new Set([p]), async (op, a) => {
    assert.equal(op, 'provider')
    calls.push(a.body)
    const stream = (delta: object, finish: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'fixture',
        model: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        choices: [{ index: 0, delta, finish_reason: finish }],
      }) +
      '\n\n'
    return {
      type: 'text/event-stream',
      content:
        stream({ role: 'assistant', content: answer() }, null) +
        stream({}, 'stop') +
        'data: [DONE]\n\n',
    }
  })
}

test('changing or clearing a private note rotates just its personal session and excludes even a paraphrased old reply', async (t) => {
  const { p, a, b, alice, bob } = studio(t),
    requests: string[] = []
  let answer = 'Old unrelated-looking paraphrase CYAN-WIND'
  const engine = fakeEngine(p, requests, () => answer)
  const turn = async (thread: string) => {
    p.message(thread, 'Check the private notebook. Reply in plain text.')
    const task = p.claim()!
    await engine.run(p, task, new AbortController())
    assert.equal(
      p.one('select state from tasks where id=?', task.id).state,
      'completed',
    )
    return p.one('select * from segments where task=?', task.id)
  }
  const old = saveMemory(
    p,
    alice,
    notebook(p, alice).id,
    'dawn-' + randomUUID(),
  )
  saveMemory(p, bob, notebook(p, bob).id, 'unrelated-Bob-' + randomUUID())
  const s1 = await turn(a),
    first = requests.at(-1)!
  assert(first.includes(old.text))
  assert(!first.includes(notebook(p, bob).body))
  assert(!s1.manifest.includes(old.text))
  assert.equal(JSON.parse(s1.manifest).privateRevision, old.head)
  assert(
    !p
      .consultationContext(
        a,
        p.one('select root from threads where id=?', a).root,
        alice,
        alice,
      )
      .includes('CYAN-WIND'),
  )
  const unchanged = await turn(a)
  assert.equal(unchanged.native, s1.native)
  answer = 'another agent'
  const peerBefore = await turn(b)
  const replacement = saveMemory(p, alice, old.head, 'dusk-' + randomUUID())
  answer = 'New paraphrase SIENNA-MOON'
  const changed = await turn(a)
  assert.notEqual(changed.native, s1.native)
  assert(requests.at(-1)!.includes(replacement.text))
  assert(!requests.at(-1)!.includes(old.text))
  assert(!requests.at(-1)!.includes('CYAN-WIND'))
  saveMemory(p, alice, replacement.head, '')
  answer = 'No private note'
  const cleared = await turn(a)
  assert.notEqual(cleared.native, changed.native)
  for (const s of [old.text, replacement.text, 'CYAN-WIND', 'SIENNA-MOON'])
    assert(!requests.at(-1)!.includes(s))
  assert.equal((await turn(b)).native, peerBefore.native)
  assert(
    p.rows('select * from events where body like ?', '%CYAN-WIND%').length > 0,
  )
  assert.equal(
    p.one(
      'select sum(requests) requests from roots where id in (select distinct root from tasks where thread=?)',
      a,
    ).requests,
    4,
  )
})

test('reading the current notebook is side-effect free and compound instructions keep their tools', async (t) => {
  const { p, a, alice } = studio(t)
  const calls: string[] = []
  const marker = 'Station-' + randomUUID()
  saveMemory(p, alice, notebook(p, alice).id, marker)
  const engine = fakeEngine(p, calls, () => 'inaccurate paraphrase')
  async function turn(message: string) {
    p.message(a, message)
    const task = p.claim()!
    await engine.run(p, task, new AbortController())
    assert.equal(p.one('select state from tasks where id=?', task.id).state, 'completed')
    return { request: JSON.parse(calls.at(-1)!), task }
  }
  const read = await turn('Read the exact identifier from your private notebook.')
  assert.equal(read.request.tools?.length ?? 0, 0)
  assert.equal(p.one("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text'", read.task.id, alice).text, marker)
  assert.equal(JSON.parse(p.one('select manifest from segments where task=?', read.task.id).manifest).workingWrite, false)
  const compound = await turn('Read your private notebook and save a summary in shared memory.')
  assert(compound.request.tools.some((tool: { function: { name: string } }) => tool.function.name === 'pack_memory_write'))
})

test('a recipient’s private profile and the sender’s private reply stay out of a consultation', async (t) => {
  const { p, a, alice, bob } = studio(t),
    calls: string[] = []
  const sender = 'SENDER-' + randomUUID(),
    recipient = 'RECEIVER-' + randomUUID()
  saveMemory(p, alice, notebook(p, alice).id, sender)
  saveMemory(p, bob, notebook(p, bob).id, recipient)
  const engine = fakeEngine(p, calls, () => sender)
  p.message(a, 'Suggest a color for a notebook cover. Plain text please.')
  await engine.run(p, p.claim()!, new AbortController())
  const child = p.tx(() => p.message(a, 'chat with Bob on it'))
  const envelope = JSON.parse(
    p.one("select body from outbox where json_extract(body,'$.task')=?", child)
      .body,
  )
  assert(!JSON.stringify(envelope).includes(sender))
  assert(!JSON.stringify(envelope).includes(recipient))
  p.run('update agents set peer=id')
  p.receive(bob, alice, envelope)
  const worker = p.claim()!
  assert.equal(worker.owner, bob)
  await fakeEngine(p, calls, () => 'Try linen.').run(
    p,
    worker,
    new AbortController(),
  )
  const peerCall = calls.at(-1)!
  assert(peerCall.includes('notebook cover'))
  assert(!peerCall.includes(sender))
  assert(!peerCall.includes(recipient))
})

test('a shared copy pins an owner-reviewed private revision, survives restart and does not track later edits', (t) => {
  const w = studio(t),
    { alice, bob } = w
  const first = saveMemory(
    w.p,
    alice,
    notebook(w.p, alice).id,
    '# Dispatch\n\nMoonstone.',
  )
  assert.throws(() => readMemory(w.p, bob, first.head))
  assert.deepEqual(w.p.knowledge.search('Moonstone'), [])
  const key = randomUUID()
  const shared = shareMemory(w.p, alice, first.version, 'Brief.md', key)
  const doc = w.p.knowledge.search('Moonstone')[0]
  assert.equal(doc.version, shared)
  assert.equal(w.p.knowledge.detail(doc.id).sharedFrom.version, first.head)
  const p = w.reopen()
  saveMemory(p, alice, first.head, '')
  assert.throws(
    () => saveMemory(p, alice, first.head, 'lost update'),
    /changed/,
  )
  assert.throws(
    () => shareMemory(p, alice, first.head, 'Other.md', randomUUID()),
    /current saved/,
  )
  assert.throws(() => shareMemory(p, bob, first.head, 'Other.md', randomUUID()))
  assert.equal(shareMemory(p, alice, first.head, 'Brief.md', key), shared)
  assert.equal(
    readFileSync(join(p.knowledgeDir(), 'Brief.md'), 'utf8'),
    first.text,
  )
  assert.equal(p.knowledge.detail(doc.id).history.length, 1)
  assert.equal(readMemory(p, alice, first.head).text, first.text)
  assert.equal(p.rows('select * from tasks').length, 0)
})

test('v10 private profiles migrate once without rewriting conversations or fanning out work', (t) => {
  const w = studio(t),
    { p, alice, bob } = w
  p.event(w.a, null, 'owner', 'text', { text: 'Earlier conversation' })
  p.db.exec(
    'drop trigger private_created;drop trigger private_edited;drop table memory_publications;drop table private_revisions;pragma user_version=10',
  )
  p.run('update agents set memory=? where id=?', 'Existing owner note', alice)
  const first = readMemory(w.reopen(), alice)
  assert.equal(first.text, 'Existing owner note')
  assert.equal(first.author, 'Existing profile')
  assert.equal(readMemory(w.p, bob).text, '')
  assert.equal(readMemory(w.reopen(), alice).history.length, 1)
  assert.equal(w.p.rows('select * from events').length, 1)
  assert.equal(w.p.rows('select * from tasks').length, 0)
})

test('an already-running turn may finish, but its late reply and session stay outside the next private context', async (t) => {
  const { p, a, alice } = studio(t),
    calls: string[] = []
  const first = saveMemory(
    p,
    alice,
    notebook(p, alice).id,
    'early-' + randomUUID(),
  )
  let started!: () => void, release!: () => void
  const inFlight = new Promise<void>((r) => {
      started = r
    }),
    ready = new Promise<void>((r) => {
      release = r
    })
  const recorder = fakeEngine(
    p,
    calls,
    () => 'late echo with a different phrase',
  )
  const running = new Engine(new Set([p]), async (op, args) => {
    started()
    await ready
    return recorder.broker(op, args)
  })
  p.message(a, 'Read my profile in plain text.')
  const t1 = p.claim()!
  const firstTurn = running.run(p, t1, new AbortController())
  await inFlight
  saveMemory(p, alice, first.head, '')
  release()
  await firstTurn
  assert(
    p.rows(
      "select id from events where json_extract(body,'$.privateRevision')=?",
      first.head,
    ).length,
  )
  p.message(a, 'What do you remember? Reply in plain text.')
  const t2 = p.claim()!
  await recorder.run(p, t2, new AbortController())
  assert(!calls.at(-1)!.includes(first.text))
  assert(!calls.at(-1)!.includes('late echo with a different phrase'))
  assert.equal(p.one('select count(distinct native) n from segments').n, 2)
})

test('sharing cannot substitute another Pack or revision, overwrite an existing Markdown file, or publish from an inactive member', (t) => {
  const w = studio(t),
    p = w.p,
    q = new Pack(w.dir, randomUUID(), 'Other')
  t.after(() => q.db.close())
  const head = saveMemory(
    p,
    w.alice,
    notebook(p, w.alice).id,
    'a private excerpt',
  )
  p.knowledge.save({
    name: 'Claimed.md',
    base: null,
    key: randomUUID(),
    text: 'keep this shared version',
  })
  assert.throws(
    () => shareMemory(p, w.alice, head.version, 'Claimed.md', randomUUID()),
    /already/,
  )
  assert.throws(() =>
    shareMemory(q, w.alice, head.version, 'Test.md', randomUUID()),
  )
  assert.equal(q.knowledge.list().documents.length, 0)
  assert.equal(p.knowledge.search(head.text).length, 0)
  assert.equal(p.knowledge.list().conflicts.length, 0)
  p.tx(() => p.removeMember(w.alice))
  assert.throws(() => readMemory(p, w.alice, head.version))
  assert.throws(() =>
    shareMemory(p, w.alice, head.version, 'Test.md', randomUUID()),
  )
})


test('an agent interview uses its personal binding, previews edits and invalidates its old role on apply', async t => {
  const { p, a, alice, bob } = studio(t)
  const calls: string[] = []
  const engine = fakeEngine(p, calls, () => 'Checked.')
  const run = async () => {
    p.message(a, 'What are your duties?')
    const task = p.claim()!
    await engine.run(p, task, new AbortController())
    return p.one('select native from segments where task=?', task.id).native
  }
  const original = await run()
  const privateFact = 'bob-only-' + randomUUID()
  saveMemory(p, bob, notebook(p, bob).id, privateFact)
  p.run("insert into kit_denials(member,resource) values(?,'workspace.edit')", alice)
  const state = interviewState(p, alice)
  const newRole = 'Investigate UI issues and start authorized checks.'
  const request = { revision: state.revision, draft: state.draft, messages: [{ role: 'owner', text: 'Why do you stop?' }] }
  const proposal = await interviewTurn(p, alice, request, async (op, args) => {
    assert.equal(op, 'provider')
    assert.equal(args.member, alice)
    assert.deepEqual(args.binding, state.binding)
    const wire = JSON.parse(String(args.body))
    assert(!String(args.body).includes(privateFact))
    const message = wire.messages.find((m: any) => m.role === 'user').content
    const context = JSON.parse(typeof message === 'string' ? message : message.find((part: any) => part.type === 'text').text)
    assert.equal(context.profile.name, 'Alice')
    assert(context.personalChatTools.some((x: any) => x.id === 'workspace.edit' && !x.enabled))
    const text = JSON.stringify({ reply: 'I can start checks. Workspace edits are excluded.', role: newRole, memory: null })
    const stream = [{delta: { role:'assistant', content:text }, finish_reason:null}, {delta:{}, finish_reason:'stop'}]
    return { type:'text/event-stream', content:stream.map(choice => 'data: ' + JSON.stringify({
      id:'fixture', model:'fixture', object:'chat.completion.chunk', choices:[{index:0,...choice}],
    }) + '\n\n').join('') + 'data: [DONE]\n\n' }
  })
  assert.deepEqual(interviewState(p, alice), state)
  assert.equal(proposal.draft.role, newRole)
  applyInterview(p, alice, state.revision, proposal.draft)
  assert.equal(applyInterview(p, alice, state.revision, proposal.draft), true)
  assert.notEqual(await run(), original)
  assert(calls.at(-1)!.includes(newRole))
  assert.equal(notebook(p, bob).body, privateFact)
  assert(p.one("select 1 from kit_denials where member=? and resource='workspace.edit'", alice))
})

test('stale interviews cannot replace newer profile or notebook edits, and failed saves are atomic', t => {
  const { p, alice, bob } = studio(t)
  const first = interviewState(p, alice)
  const proposed = { role: 'Take initiative on assigned work.', memory: 'Local demos use Cedar.' }
  assert.throws(() => applyInterview(p, bob, first.revision, proposed), /changed/)
  assert.throws(() => applyInterview(p, alice, first.revision, { ...proposed, memory:'\0' }))
  assert.deepEqual(interviewState(p, alice), first)
  saveMemory(p, alice, notebook(p, alice).id, 'Owner edit made during interview.')
  assert.throws(() => applyInterview(p, alice, first.revision, proposed), /changed/)
  const newer = interviewState(p, alice)
  p.run('update agents set role=? where id=?','Owner changed the role.',alice)
  assert.throws(() => applyInterview(p, alice, newer.revision, proposed), /changed/)
  assert.equal(notebook(p, alice).body, 'Owner edit made during interview.')
})
