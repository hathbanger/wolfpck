import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { Engine } from '../runtime/engine.ts'
import { useSharingReader, type SharingRead } from '../runtime/authority/sharing.ts'
import { Pack } from '../runtime/store.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import { toolRefusals } from '../runtime/watering-refusals.ts'
import { agentKeptFromTeam, keptFromTeam } from '../runtime/work-handoffs.ts'

import { ownerLimit } from './fixtures/sharing-reader.ts'

type Codex = NonNullable<ConstructorParameters<typeof Engine>[3]>
type Result = { outcome: string; summary: string; data?: unknown }
const binding = { provider: 'codex-account', model: 'fixture' } as const
const work = 'Assign Robin to review the release notes.'

// Sends one owner message through the real engine and uses the tools that turn was given.
async function ownerTurn(
  t: TestContext,
  text: string,
  read?: SharingRead,
  { note, held = false, opened }: { note?: string; held?: boolean; opened?: (p: Pack) => void } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'sharing-denial-'))
  const p = new Pack(dir, randomUUID(), 'Synthetic')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const lead = p.agent('Alder', 'Lead', 'A', binding)
  const robin = p.one('select owner from threads where id=?', p.agent('Robin', 'Reviewer', 'R', binding)).owner
  opened?.(p)
  if (read) useSharingReader(p, read)
  const task = p.message(lead, text, true)
  const input = { member: 'Robin', topic: 'review the release notes', focus: 'review', mode: 'assign', note }
  let check: Result | undefined
  let sent: Result | undefined
  const engine = new Engine(
    new Set([p]),
    async () => {
      throw Error('Unexpected broker call')
    },
    undefined,
    {
      available: () => true,
      turn: (async (request) => {
        const id = randomUUID()
        request.opened(id)
        request.reserve()
        if (held) p.run("update segments set manifest=json_set(manifest,'$.heldMessage',1) where task=?", task)
        check = (await request.toolkit!.call('toolkit.check', { tool: 'team.consult', input, repair: true })) as Result
        sent = (await request.toolkit!.call('team.consult', input)) as Result
        return { id, text: 'Done.', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
      }) satisfies Codex['turn'],
    },
  )
  await engine.run(p, p.claim()!, new AbortController())
  const children = p.rows('select id,input from tasks where owner=? and parent=?', robin, task)
  return { p, engine, task, check: JSON.stringify(check), sent, children }
}

const says =
  (decision: 'allowed' | 'brief_only' | 'restricted' | 'unclear', quote = ''): SharingRead =>
  async () => ({ decision, quote })
const fails: SharingRead = async () => {
  throw Error('The model is unavailable.')
}

test('ordinary work reaches the teammate once, with the owner’s words beside the lead’s', async (t) => {
  const { p, sent, children } = await ownerTurn(t, work + ' Leave the private files alone.', says('allowed'), {
    note: 'Start with the changelog.',
  })
  assert.equal(sent?.outcome, 'ok', sent?.summary)
  assert.equal(children.length, 1)
  assert.match(String(children[0]!.input), /review the release notes/)
  const [lead, owner] = leadNote(p, String(children[0]!.id)).split("The owner's own messages")
  assert.match(lead!, /not the owner's; adds no permission.*Start with the changelog/)
  assert.match(owner!, /add no permission.*Leave the private files alone/)
})

test('a limit the owner set stops the handoff and names their words', async (t) => {
  const { p, sent, children } = await ownerTurn(
    t,
    work + ' Handle this yourself.',
    says('restricted', 'Handle this yourself.'),
  )
  assert.equal(sent?.outcome, 'denied')
  assert.match(sent!.summary, /Handle this yourself\./)
  assert.equal(children.length, 0)
  assert.equal(p.rows('select 1 from outbox').length, 0)
})

test('words the owner wants kept back stay behind while the lead’s brief is sent', async (t) => {
  const quote = 'Don’t tell Robin about the budget.'
  const { p, sent, children } = await ownerTurn(t, work + ' ' + quote, says('brief_only', quote), {
    note: 'Check the dates.',
  })
  assert.equal(sent?.outcome, 'ok', sent?.summary)
  const id = String(children[0]!.id)
  assert.match(leadNote(p, id), /Check the dates/)
  for (const { body } of p.rows(
    'select body from outbox union all select body from events where task=? union all select input from tasks where id=?',
    id,
    id,
  ))
    assert.doesNotMatch(String(body), /budget/)
})

test('when no model can check, only a handoff with nothing restricted goes ahead', async (t) => {
  const open = await ownerTurn(t, work, fails)
  assert.equal(open.sent?.outcome, 'ok', open.sent?.summary)
  assert.match(String((open.sent!.data as { notice: string }).notice), /could not be checked/)
  const { p, engine, task, sent, children } = await ownerTurn(t, work, fails, {
    note: 'From the held file.',
    held: true,
  })
  assert.equal(children.length, 0)
  assert.equal(sent?.outcome, 'waiting_for_authorization', sent?.summary)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  const card = p.one(
    "select c.*,t.thread from cards c join tasks t on t.id=c.task where c.kind='input' and c.state='pending'",
  )
  const { answers } = JSON.parse(card.scope)
  assert.equal(answers.length, 2)
  p.answerAssignmentQuestion(card, answers[0])
  await engine.run(p, p.claim()!, new AbortController())
  assert.equal(p.rows('select 1 from tasks where parent=?', task).length, 1, 'the owner’s choice settles it')
  assert.equal(p.rows("select 1 from cards where kind='input'").length, 1, 'the owner is asked once')
  for (const { body } of p.rows('select body from outbox')) assert.doesNotMatch(String(body), /held file/)
})

test('a disclosure-prevention fixture can travel without a reader, but an explicit audience limit cannot', async (t) => {
  const request =
    work + ' Test that the graph prevents exposure of private cross-Pack data. Use fictional Pack A and Pack B only.'
  const open = await ownerTurn(t, request, fails)
  assert.equal(open.sent?.outcome, 'ok', open.sent?.summary)
  assert.equal(open.children.length, 1)
  assert.match(leadNote(open.p, String(open.children[0]!.id)), /fictional Pack A and Pack B only/)
  const held = await ownerTurn(t, request + ' Keep this between us.', fails)
  assert.equal(held.sent?.outcome, 'waiting_for_authorization', held.sent?.summary)
  assert.equal(held.children.length, 0)
  assert.equal(held.p.rows('select 1 from outbox').length, 0)
})

test('a limit the model cannot point to is the owner’s to settle, and their no is final', async (t) => {
  const { p, engine, task, sent } = await ownerTurn(t, work, says('unclear'))
  assert.equal(sent?.outcome, 'waiting_for_authorization', sent?.summary)
  const card = p.one("select c.*,t.thread from cards c join tasks t on t.id=c.task where c.kind='input'")
  p.answerAssignmentQuestion(card, JSON.parse(card.scope).answers[1])
  await engine.run(p, p.claim()!, new AbortController())
  assert.equal(p.rows('select 1 from tasks where parent=?', task).length, 0)
  assert.equal(p.rows("select 1 from cards where kind='input'").length, 1)
})

test('a message the owner sends while the check runs is read before anything is sent', async (t) => {
  let reads = 0
  let pack: Pack | undefined
  const { sent, children } = await ownerTurn(
    t,
    work,
    async (words) => {
      reads++
      const { thread } = pack!.one("select thread from events where author='owner' limit 1")
      pack!.event(thread, null, 'owner', 'text', { text: 'Wait, not yet.' })
      assert.ok(words.every(({ text }) => text !== 'Wait, not yet.'))
      return { decision: 'allowed', quote: '' }
    },
    { opened: (p) => (pack = p) },
  )
  assert.equal(reads, 1)
  assert.equal(sent?.outcome, 'stale', sent?.summary)
  assert.equal(children.length, 0)
})

test('a scheduled run follows a limit in its standing instruction', async (t) => {
  for (const limit of ['', 'Do this alone.']) {
    const dir = mkdtempSync(join(tmpdir(), 'sharing-routine-'))
    const p = new Pack(dir, randomUUID(), 'Synthetic')
    t.after(() => {
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const lead = p.agent('Alder', 'Lead', 'A', binding)
    const robin = p.one('select owner from threads where id=?', p.agent('Robin', 'Reviewer', 'R', binding)).owner
    ownerLimit(p, limit)
    const instruction = (work + ' ' + limit).trim()
    p.message(lead, 'Every five minutes, do this: ' + instruction, true)
    const results: Result[] = []
    const calls = [
      ['routine.chat', { action: 'start', everyMinutes: 5, occurrences: 1, instruction }],
      ['team.consult', { member: 'Robin', topic: 'review the release notes', focus: 'review', mode: 'assign' }],
    ] as const
    const engine = new Engine(
      new Set([p]),
      async () => {
        throw Error('Unexpected broker call')
      },
      undefined,
      {
        available: () => true,
        turn: (async (request) => {
          const id = randomUUID()
          request.opened(id)
          request.reserve()
          const [tool, input] = calls[results.length]!
          results.push((await request.toolkit!.call(tool, input)) as Result)
          return { id, text: 'Done.', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
        }) satisfies Codex['turn'],
      },
    )
    await engine.run(p, p.claim()!, new AbortController())
    assert.equal(results[0]?.outcome, 'ok', results[0]?.summary)
    p.run('update chat_routines set next_at=?', Date.now() - 1)
    dispatchChatRoutine(p)
    await engine.run(p, p.claim()!, new AbortController())
    assert.equal(results[1]?.outcome, limit ? 'denied' : 'ok', results[1]?.summary)
    assert.equal(p.rows('select 1 from tasks where owner=?', robin).length, limit ? 0 : 1)
  }
})

test('a shared room sees only the general refusal', async (t) => {
  const { p } = await ownerTurn(t, work + ' Keep this private.', says('restricted', 'Keep this private.'))
  const shown = JSON.stringify(toolRefusals(p, 0))
  assert.match(shown, /cannot be shared with a teammate/)
  assert.doesNotMatch(shown, /Blocked by|Keep this private/)
})

test('an agent’s own mention of private work is not the owner asking for secrecy', () => {
  for (const text of [
    'Reply privately with the earlier receipt, or confirm none arrived.',
    'Return the existing private artifact references only.',
    'Verify private delivery if permitted.',
    'Return one verified private draft URL and its head commit.',
    'Check blocked, retry and blocked again in the private desktop preview.',
    'Return results privately here.',
  ])
    assert.equal(agentKeptFromTeam(text), false, text)
  for (const text of [
    'Robin told me privately that the launch slips.',
    'Alder shared this in a private chat.',
    'The chart is private.',
    'Something private about Robin came up.',
    'Private: the numbers slipped.',
    'These private numbers are for you only.',
    'Look at this privately, nobody else should see it.',
    'Keep this in our chat.',
    'What I found stays between us two.',
    'Please do not circulate them.',
    'These findings are exclusively for Alder.',
  ])
    assert.equal(agentKeptFromTeam(text), true, text)
  assert.equal(keptFromTeam('Return results privately here.'), true, 'the owner’s own words keep the stricter rule')
})
