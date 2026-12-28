import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { Engine } from '../runtime/engine.ts'
import { consultationBlock, consultationBrief } from '../runtime/goal-consultation.ts'
import { howlBackground, howlClosing } from '../runtime/howl-background.ts'
import { Pack } from '../runtime/store.ts'
import { toolRefusals } from '../runtime/watering-refusals.ts'
import { agentKeptFromTeam, keptFromTeam } from '../runtime/work-handoffs.ts'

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
  [
    'a request to leave files alone',
    ' Tell Robin to branch from main and open pull requests against main. Leave any uncommitted files alone.',
  ],
  ['a protected folder on disk', ' Leave the folder on disk alone.'],
  ['work kept private to the Pack', ' Fix reproduced bugs privately and rerun them.'],
  ['a mention of private notes', ' Share your private notes and screenshots.'],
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
  [' Keep the findings private.', /Blocked by: wording about private or secret material/],
  [' This is private.', /Blocked by: wording about private or secret material/],
  [' Keep this between us.', /Blocked by: wording about private or secret material/],
  [' I shared the findings privately with Alder only.', /Blocked by: wording about private or secret material/],
  [
    ' I shared the findings privately. They are for your eyes only.',
    /Blocked by: wording about private or secret material/,
  ],
  [' Do not share credentials with Robin.', /Blocked by: an instruction not to contact/],
  [' Handle this yourself.', /Blocked by: wording that asks for solo work/],
  [' Leave any uncommitted files alone. Do this alone.', /Blocked by: wording that asks for solo work/],
  [' Leave any uncommitted files alone. Don’t involve anyone else.', /Blocked by: an instruction not to contact/],
  [' Leave any uncommitted files alone. Keep this private.', /Blocked by: wording about private or secret material/],
  [' Leave the folder on disk alone. Do this alone.', /Blocked by: wording that asks for solo work/],
  [' Leave the folder on disk alone. Keep this private.', /Blocked by: wording about private or secret material/],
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
    [work + ' Leave Robin alone.', 'solo'],
    [work + ' Leave Robin and the files alone.', 'solo'],
    [work + ' Leave it alone.', 'solo'],
    [work + ' Leave me to edit the files alone.', 'solo'],
    [work + ' Leave the files and work alone.', 'solo'],
    [work + ' Edit the files alone.', 'solo'],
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
    'I’m sharing the findings privately with you, not with the team.',
    'I told you privately what the numbers are.',
    'Look at this privately, nobody else should see it.',
    'These numbers are for you, privately.',
    'Private: the numbers slipped.',
    'Handle it privately without the other wolves.',
    'The chart is private.',
    'I shared the findings privately with Alder only.',
    'I shared the findings privately. They are for your eyes only.',
    'I passed these along privately.',
    'I shared the test results privately with Alder.',
    'I sent the build report privately.',
    'Fix it privately. This is just for you.',
    'Handle it privately with Alder only.',
    'Fix it privately and leave the others out.',
    'My private notes are for Alder.',
    'These private notes must stay with Alder.',
    'The private findings belong to Alder.',
    'Keep the findings within this conversation.',
    'Keep this in our chat.',
    'What I found stays between us two.',
    'Don’t repeat this to anyone.',
    'The findings are not for the team.',
    'These findings are exclusively for Alder.',
    'Please do not circulate them.',
    'No further distribution.',
    'The results are not to be shared.',
    'Keep it under wraps.',
    'These are private findings.',
    'Keep the private notes to yourself.',
    'Here is something private about Robin.',
    'Privately, I think the launch slips.',
  ])
    assert.equal(consultationBlock(work + ' ' + text, 'Alder'), 'privacy', text)
  for (const text of [
    work,
    work + ' Fix reproduced bugs privately and rerun affected journeys.',
    work + ' Share your private notes with Robin.',
    work + ' Keep your updates in this chat.',
    work + ' Keep what is already done. Do not repeat it.',
    work + ' Keep the discussion in this thread.',
    work + ' Use the staging key strictly for testing.',
    work + ' No restart is needed solely for this.',
    work + ' Do not distribute the load across regions.',
    work + ' Can you fix this privately before the release?',
    work + ' The repo is private.',
    'Have Robin independently review it.',
    'Check the dates and get @robin to independently review it.',
    'Assign Robin to independently review it.',
    work + ' Leave my other local changes alone.',
    work + ' Leave all of the open pull requests alone.',
  ])
    assert.equal(consultationBlock(text, 'Alder'), undefined, text)
})

// A scheduled run can only hand off an issue it just looked up, so both runs are refused.
// Only the one that asks for solo work may be refused for its wording.
for (const [extra, solo] of [
  [' Leave any uncommitted files alone.', false],
  [' Leave any uncommitted files alone. Do this alone.', true],
] as const) {
  test(`a scheduled run of “${extra.trim()}” is ${solo ? '' : 'not '}refused as solo work`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sharing-routine-'))
    const p = new Pack(dir, randomUUID(), 'Synthetic')
    t.after(() => {
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const lead = p.agent('Alder', 'Lead', 'A', binding)
    const robin = p.one('select owner from threads where id=?', p.agent('Robin', 'Reviewer', 'R', binding)).owner
    const instruction = work + extra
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
    assert.equal(results[1]?.outcome, 'denied')
    assert.equal(/Blocked by: wording that asks for solo work/.test(results[1]!.summary), solo, results[1]!.summary)
    assert.equal(p.rows('select 1 from tasks where owner=?', robin).length, 0)
  })
}

test('a shared room sees only the general refusal', async (t) => {
  const { p } = await ownerTurn(t, work + ' Keep this private.')
  const shown = JSON.stringify(toolRefusals(p, 0))
  assert.match(shown, /cannot be shared with a teammate/)
  assert.doesNotMatch(shown, /Blocked by/)
})

test('Wolfpack’s own wording and ordinary work limits do not stop a handoff', () => {
  const job = 'Fix the failing browser tests in example/demo.'
  for (const text of [
    `${job} ${howlClosing}`,
    `${job} ${howlClosing}\n\n${howlBackground}\n\n- Demo, Robin: "Keep this between us."`,
    `${job} Verify each finding independently.`,
    `${job} Add a test beside it with the independently editable source.`,
    `${job} Do not ask the owner a question. End with one sentence.`,
    `${job} Do not send a duplicate or ask the owner to restate a brief.`,
    `${job} Avoid private material in fixtures.`,
    `${job} Verify repo private before pushing or opening a PR.`,
    `${job} Return the private PR and its verified head.`,
  ])
    assert.equal(consultationBlock(text, 'Robin'), undefined, text)
  for (const [text, block] of [
    ['Look into this independently.', 'solo'],
    ['Verify it independently.', 'solo'],
    ['Do not ask me or the team about this.', 'contact'],
    ["Don't ask anyone about this.", 'contact'],
    ['This is private. Avoid private material in fixtures.', 'privacy'],
    ['Here is private information about my health.', 'privacy'],
    ['The private PR is for you only.', 'privacy'],
    ['Start only if I say so.', 'condition'],
  ] as const)
    assert.equal(consultationBlock(`${job} ${text}`, 'Robin'), block, text)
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
