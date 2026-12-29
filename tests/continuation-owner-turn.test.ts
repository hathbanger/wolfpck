import { ownerLimit } from './fixtures/sharing-reader.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { invoke, agentPrincipal } from '../runtime/toolkit/host.ts'
import { resumeAfterConsultations } from '../runtime/parallel-consultations.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const ask = 'Find out how to speed up the build, then check the release notes and the test timings.'

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-continue-')))
  const packs = join(base, 'packs')
  mkdirSync(packs, { recursive: true })
  let p = new Pack(packs, randomUUID(), 'North')
  const add = (name: string) => {
    const thread = p.agent(name, 'Designer', 'W', { provider: 'ollama', model: 'qwen3:8b' })
    return p.one('select owner from threads where id=?', thread).owner as string
  }
  const lead = add('Alice')
  const team = ['Bob', 'Casey', 'Drew'].map((name) => ({ id: add(name), name }))
  const thread = p.one('select id from threads where owner=? and peer is null', lead).id as string
  p.message(thread, ask)
  const claim = () => {
    const task = p.claim()!
    const run = randomUUID()
    p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', run, thread, task.id, '{}', run, null, '{}')
    return { task, run }
  }
  const consult = (turn: { task: Row; run: string }, member: string, topic: string, background = true) =>
    invoke(p, agentPrincipal(p, turn.task, turn.run, team), 'team.consult', {
      member,
      topic,
      focus: 'recommendation',
      background,
    })
  // The lead's turn ends, the teammate answers, and the reply wakes a new task.
  const reply = (turn: { task: Row }, child: string) => {
    p.finish(turn.task, 'completed')
    const row = p.one('select thread,owner from tasks where id=?', child)
    const answer = p.event(row.thread, child, row.owner, 'text', { text: 'Cache the install.' })
    p.run('update consultations set answer=? where child=?', answer, child)
    const continuation = p.one('select continuation from consultations where child=?', child).continuation as string
    resumeAfterConsultations(p, continuation)
    const next = claim()
    assert.equal(next.task.id, continuation)
    return next
  }
  const children = () => p.rows('select child from consultations').length
  return {
    get p() {
      return p
    },
    lead,
    thread,
    claim,
    consult,
    reply,
    children,
    reopen() {
      p.db.close()
      p = new Pack(packs, p.id)
    },
    close() {
      p.db.close()
      rmSync(base, { recursive: true, force: true })
    },
  }
}

async function woken(f: ReturnType<typeof fixture>) {
  const first = f.claim()
  const sent = await f.consult(first, 'Bob', 'speed up the build')
  assert.equal(sent.outcome, 'ok', sent.summary)
  return { first, next: f.reply(first, (sent.data as Row).child) }
}

test('a lead woken by a reply keeps the owner request, two hops deep and across a restart', async () => {
  const f = fixture()
  try {
    const { next } = await woken(f)
    f.p.event(f.thread, null, 'owner', 'text', { text: 'My dentist is on Friday.' })
    const second = await f.consult(next, 'Casey', 'check the release notes')
    assert.equal(second.outcome, 'ok', second.summary)
    const child = (second.data as Row).child
    // Unrelated chat text stays put, and nobody who was not chosen gets a task.
    assert.doesNotMatch(String(f.p.one('select input from tasks where id=?', child).input), /dentist/)
    assert.equal(f.p.rows("select 1 from tasks t join agents a on a.id=t.owner where a.name='Drew'").length, 0)
    // A restart interrupts the turn. The same task is claimed again and replays the call.
    f.reopen()
    f.p.retry(next.task.id)
    const resumed = f.claim()
    assert.equal(resumed.task.id, next.task.id)
    const replay = await f.consult(resumed, 'Casey', 'check the release notes')
    assert.equal(replay.outcome, 'ok', replay.summary)
    assert.equal((replay.data as Row).child, child)
    assert.equal(f.children(), 2)
    assert.equal(
      f.p.rows(
        "select 1 from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
        child,
      ).length,
      1,
    )
    const third = f.reply(resumed, child)
    const last = await f.consult(third, 'Drew', 'the test timings')
    assert.equal(last.outcome, 'ok', last.summary)
    assert.equal(f.children(), 3)
  } finally {
    f.close()
  }
})

test('a woken lead cannot ask again for what it already assigned', async () => {
  const f = fixture()
  try {
    const { next } = await woken(f)
    const again = await f.consult(next, 'Bob', 'speed up the build', false)
    assert.equal(again.outcome, 'conflict', again.summary)
    assert.equal(f.children(), 1)
    const other = await f.consult(next, 'Casey', 'check the release notes', false)
    assert.equal(other.outcome, 'ok', other.summary)
    assert.equal(f.children(), 2)
  } finally {
    f.close()
  }
})

test('a woken lead cannot assign what it already asked', async () => {
  const f = fixture()
  try {
    const { next } = await woken(f)
    const asked = await f.consult(next, 'Casey', 'check the release notes', false)
    assert.equal(asked.outcome, 'ok', asked.summary)
    const resumed = f.reply(next, (asked.data as Row).child)
    const again = await f.consult(resumed, 'Casey', 'check the release notes')
    assert.equal(again.outcome, 'conflict', again.summary)
    assert.equal(f.children(), 2)
  } finally {
    f.close()
  }
})

test('a woken lead reuses an assignment already sent for this request', async () => {
  const f = fixture()
  try {
    const { next } = await woken(f)
    const again = await f.consult(next, 'Bob', 'speed up the build')
    assert.equal(again.outcome, 'ok', again.summary)
    assert.equal(f.children(), 1)
  } finally {
    f.close()
  }
})

const ended: Record<string, (f: ReturnType<typeof fixture>, first: Row) => void> = {
  'the owner request is hidden': (f, first) =>
    f.p.run("insert into hidden_messages select id from events where task=? and author='owner'", first.id),
  'the owner steered the original request': (f, first) => {
    const origin = f.p.one("select id from events where task=? and author='owner'", first.id).id
    f.p.run(
      "insert into conversation_work(task,thread,origin,title,request,binding,created) values(?,?,?,'Build',?,'{}',0)",
      first.id,
      f.thread,
      origin,
      ask,
    )
    const added = f.p.event(f.thread, first.id, 'owner', 'text', {
      text: 'Stop asking the team.',
      addedInstruction: true,
    })
    f.p.run('insert into conversation_instructions values(?,?,?,?)', first.id, 2, added, 'Stop asking the team.')
    ownerLimit(f.p, 'Stop asking the team.')
  },
  'the original request was cancelled': (f, first) =>
    f.p.run("update tasks set state='cancelled' where id=?", first.id),
  'team.consult was revoked': (f) => f.p.run("insert into kit_denials values(?,'team.consult')", f.lead),
}

for (const [name, end] of Object.entries(ended))
  test('a woken lead sends nothing when ' + name, async () => {
    const f = fixture()
    try {
      const { first, next } = await woken(f)
      end(f, first.task)
      const refused = await f.consult(next, 'Casey', 'check the release notes')
      assert.notEqual(refused.outcome, 'ok', refused.summary)
      assert.equal(f.children(), 1)
    } finally {
      f.close()
    }
  })
