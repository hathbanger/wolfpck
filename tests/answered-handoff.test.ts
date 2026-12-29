import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { tempPack } from './fixtures/pack.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'

type Codex = NonNullable<ConstructorParameters<typeof Engine>[3]>
type Result = { outcome: string; summary: string }
const binding = { provider: 'codex-account', model: 'fixture' } as const
const opening =
  'Anvil in Harbor has answered your request.\n\nYou asked: Privately review only the synthetic binding test.\nReply: The test supports the diagnosis.'
const answer = 'Send Robin only the synthetic test findings and the link to PR #15.'

// Opens a job, lets the owner answer its question, then runs the next turn through the real engine.
async function answeredJob(
  t: TestContext,
  { reply = answer, by = 'system', text = opening, later = '', limit = '' },
  inputs: Record<string, unknown>[],
) {
  const { p } = tempPack(t)
  ownerLimit(p, limit)
  const thread = p.agent('Gauge', 'Engineer', 'G', binding)
  const lead = p.one('select owner from threads where id=?', thread).owner
  p.agent('Robin', 'Reviewer', 'R', binding)
  p.agent('Wren', 'Reviewer', 'W', binding)
  let id: string
  if (by === 'owner') id = p.message(thread, text, true)
  else {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, text)
    id = p.task(root, lead, thread, text)
    p.event(thread, id, 'system', 'text', { text })
  }
  if (reply) {
    p.run("update tasks set state='running' where id=?", id)
    const card = p.askOwner(p.one('select * from tasks where id=?', id), 'What should I do with the findings?', [])
    p.run("update tasks set state='waiting_for_input' where id=?", id)
    p.answerAssignmentQuestion(p.one('select *, ? as thread from cards where id=?', thread, card), reply)
  }
  if (later) p.event(thread, null, 'owner', 'text', { text: later })
  const results: Result[] = []
  const engine = new Engine(
    new Set([p]),
    async () => {
      throw Error('Unexpected broker call')
    },
    undefined,
    {
      available: () => true,
      turn: (async (request) => {
        const session = randomUUID()
        request.opened(session)
        request.reserve()
        for (const input of inputs)
          results.push(
            (await request.toolkit!.call('team.consult', { focus: 'fact', mode: 'assign', ...input })) as Result,
          )
        return {
          id: session,
          text: 'Done.',
          draft: undefined,
          usage: undefined,
          context: undefined,
          rateLimits: undefined,
        }
      }) satisfies Codex['turn'],
    },
  )
  await engine.run(p, p.claim()!, new AbortController())
  const sent = p.rows('select a.name,t.input from tasks t join agents a on a.id=t.owner where t.parent=?', id)
  return { results, sent }
}

test('the owner’s answer opens the teammate it names on a job Wolfpack started', async (t) => {
  const { results, sent } = await answeredJob(t, {}, [{ member: 'Robin', topic: answer }])
  assert.equal(results[0]!.outcome, 'ok', results[0]!.summary)
  assert.deepEqual(
    sent.map(({ name }) => name),
    ['Robin'],
  )
  assert.ok(sent[0]!.input.includes(answer))
  assert.ok(!sent[0]!.input.includes('Privately review'), 'the opening text stays behind')
})

test('it opens nobody else, and never the opening text', async (t) => {
  const { results, sent } = await answeredJob(t, {}, [
    { member: 'Wren', topic: answer },
    { member: 'Robin', topic: 'Privately review only the synthetic binding test.' },
  ])
  assert.equal(results[0]!.outcome, 'denied')
  assert.ok(
    sent.every(({ name, input }) => name === 'Robin' && !input.includes('Privately review')),
    JSON.stringify(sent),
  )
})

for (const [name, options] of [
  ['no answer', { reply: '' }],
  ['a bare yes', { reply: 'Yes.' }],
  ['a refusal', { reply: 'No, do not send Robin anything.', limit: 'do not send Robin anything' }],
  ['a private answer', { reply: answer + ' Keep this between us.', limit: 'Keep this between us.' }],
  ['an answer naming nobody', { reply: 'Send the synthetic test findings.' }],
  ['an answer taken back later', { later: 'Stop. Do not send that.', limit: 'Do not send that.' }],
  [
    'an opening the owner wrote and kept private',
    { by: 'owner', text: 'Review the binding test. Keep this private.', limit: 'Keep this private.' },
  ],
] as const)
  test(`${name} opens no handoff`, async (t) => {
    const { results, sent } = await answeredJob(t, options, [{ member: 'Robin', topic: answer }])
    assert.equal(results[0]?.outcome, 'denied', JSON.stringify(results))
    assert.equal(sent.length, 0)
  })
