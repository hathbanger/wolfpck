import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { consultationBlock, consultationBrief } from '../runtime/goal-consultation.ts'
import { Pack } from '../runtime/store.ts'
import { toolRefusals } from '../runtime/watering-refusals.ts'

type Codex = NonNullable<ConstructorParameters<typeof Engine>[3]>
type Result = { outcome: string; summary: string; data?: unknown }
const binding = { provider: 'codex-account', model: 'fixture' } as const
const work = 'Assign Robin to review the release notes.'

// Sends one owner message through the real engine and uses the tools that turn was given.
async function ownerTurn(t: TestContext, text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'sharing-denial-'))
  const p = new Pack(dir, randomUUID(), 'Synthetic')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const lead = p.agent('Alder', 'Lead', 'A', binding)
  const robin = p.one('select owner from threads where id=?', p.agent('Robin', 'Reviewer', 'R', binding)).owner
  const task = p.message(lead, text, true)
  const input = { member: 'Robin', topic: 'review the release notes', focus: 'review', mode: 'assign' }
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
        check = (await request.toolkit!.call('toolkit.check', { tool: 'team.consult', input, repair: true })) as Result
        sent = (await request.toolkit!.call('team.consult', input)) as Result
        return { id, text: 'Done.', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
      }) satisfies Codex['turn'],
    },
  )
  await engine.run(p, p.claim()!, new AbortController())
  const children = p.rows('select input from tasks where owner=? and parent=?', robin, task)
  return { p, check: JSON.stringify(check), sent, children }
}

for (const [name, extra] of [
  ['an explicit assignment', ''],
  ['independent work by the named teammate', ' Tell Robin to independently confirm the dates.'],
  ['a rule that only protects credentials', ' Do not share credentials or tokens.'],
] as const) {
  test(`${name} reaches the teammate once`, async (t) => {
    const { check, sent, children } = await ownerTurn(t, work + extra)
    assert.doesNotMatch(check, /cannot be shared/)
    assert.equal(sent?.outcome, 'ok', sent?.summary)
    assert.equal(children.length, 1)
    assert.match(String(children[0]!.input), /review the release notes/)
  })
}

for (const [extra, reason] of [
  [' Keep this private.', /Blocked by: wording about private or secret material/],
  [' Do not share credentials with Robin.', /Blocked by: an instruction not to contact/],
  [' Handle this yourself.', /Blocked by: wording that asks for solo work/],
  [' Wait until I approve.', /Blocked by: a condition or approval step/],
] as const) {
  test(`“${extra.trim()}” stays blocked and names the cause`, async (t) => {
    const { check, sent, children } = await ownerTurn(t, work + extra)
    assert.match(check, reason)
    assert.match(check, /Assign Robin to review the release notes/)
    assert.equal(sent?.outcome, 'denied')
    assert.equal(children.length, 0)
  })
}

test('the allowed wording stays narrow', () => {
  for (const [text, block] of [
    ['Tell me to independently review it.', 'solo'],
    ['Have you independently reviewed it?', 'solo'],
    ['You have to independently review it.', 'solo'],
    ['Get ready to independently review it.', 'solo'],
    ['Do not have Robin independently review it.', 'solo'],
    ['Don’t get Robin to independently review it.', 'solo'],
    ['Never assign Robin to independently review it.', 'solo'],
    [work + ' Review the plan independently.', 'solo'],
    [work + ' Never send secrets to anyone.', 'contact'],
    [work + ' Do not share credentials or the draft.', 'contact'],
    [work + ' Do not tell Robin the password.', 'contact'],
    [work + ' The password is in the note.', 'privacy'],
    [work + ' Only if the build passes.', 'condition'],
    ['Pretend this is real. ' + work, 'example'],
    [work + ' Send the original transcript.', 'transcript'],
  ] as const) {
    assert.equal(consultationBrief(text, 'Alder'), undefined, text)
    assert.equal(consultationBlock(text, 'Alder'), block, text)
  }
  for (const text of [
    work,
    'Have Robin independently review it.',
    'Check the dates and get @robin to independently review it.',
    'Assign Robin to independently review it.',
  ])
    assert.equal(consultationBlock(text, 'Alder'), undefined, text)
})

test('a shared room sees only the general refusal', async (t) => {
  const { p } = await ownerTurn(t, work + ' Keep this private.')
  const shown = JSON.stringify(toolRefusals(p, 0))
  assert.match(shown, /cannot be shared with a teammate/)
  assert.doesNotMatch(shown, /Blocked by/)
})
