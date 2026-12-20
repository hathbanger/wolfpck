import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID as uuid } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { councilContext, createCouncil, openSession, startAssessment } from '../runtime/council.ts'
import { loadSeat, parseSeat, seatProblems } from '../runtime/council-seat.ts'
import { notebook } from '../runtime/private-memory.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-seat-'))
  const p = new Pack(dir, uuid())
  for (const name of ['Gavel', 'Atlas', 'Brief']) p.agent(name, name, name[0], binding)
  const [chair, architecture, legal] = p.rows('select id from agents order by rowid').map((a) => a.id as string)
  const council = createCouncil(p, {
    name: 'Acme CLI',
    chair,
    members: [
      { agent: chair, lens: 'Chair' },
      { agent: architecture, lens: 'Architecture' },
      { agent: legal, lens: 'Legal & regulatory' },
    ],
  })
  return {
    p,
    council,
    close: () => {
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const seatFile = (over: { approved?: boolean; lens?: string; role?: string; notes?: string; never?: string } = {}) => `---
seat: MayBot
represents: May Example, Legal Liaison, Acme Crypto Labs
lens: ${over.lens ?? 'Legal & regulatory (May)'}
relationship: sits-beside Brief
interviewed: 2026-12-10
approved_by_person: ${over.approved === false ? 'false' : 'true'}
---

# MayBot — Council delegate for May

## Brief
Fund flows, consent and authority, third-party terms, and what needs real counsel before a pilot.

## Role
${over.role ?? 'You are MayBot, the Council delegate for May. You never approve on her behalf. Write "Needs May:" when a point needs her judgment.'}

## Teammate profile
- **Description:** Delegate for the Legal Liaison.
- **Ownership:** Legal issue-spotting on Council proposals.
- **Day to day:** Drafts intake questions before May reviews.
- **Specialties:** payments regulation, consent, third-party terms

## Checklist
| # | Question | Where | Passing | Becomes |
| --- | --- | --- | --- | --- |
| 1 | Who holds the funds? | fund-flow diagram | named entity | blocker |

\`\`\`text
## Not a heading inside a fence
\`\`\`

## Never
${over.never ?? '- Never claim approval by May or Legal.'}

## Private notes
${over.notes ?? 'Prefers short memos that lead with the ask.'}

## Open questions
- None.
`

test('a seat file parses into agent, profile, Council and notebook fields', () => {
  const seat = parseSeat(seatFile())
  assert.equal(seat.name, 'MayBot')
  assert.equal(seat.lens, 'Legal & regulatory (May)')
  assert.match(seat.brief, /^Fund flows/)
  assert.match(seat.role, /never approve/)
  assert.equal(seat.profile.ownership, 'Legal issue-spotting on Council proposals.')
  assert.equal(seat.profile.dayToDay, 'Drafts intake questions before May reviews.')
  assert.match(seat.memory, /## Private notes\nPrefers short memos/)
  assert.match(seat.memory, /## Checklist[\s\S]*Not a heading inside a fence/)
  assert.match(seat.memory, /## Never/)
  assert.doesNotMatch(seat.memory, /Open questions/)
  assert.deepEqual(seat.omitted, [])
})

test('a seat file is refused until the person approves it and while a field is over its limit', () => {
  assert.throws(() => parseSeat(seatFile({ approved: false })), /has not approved/)
  const long = seatProblems(seatFile({ lens: 'x'.repeat(61) }))
  assert.equal(long.ok, false)
  assert.match(long.ok ? '' : long.problems.join(' '), /lens is over 60 characters/)
  assert.equal(seatProblems(seatFile({ role: 'r'.repeat(4001) })).ok, false)
})

test('private notes drop whole lower-priority sections instead of truncating', () => {
  const seat = parseSeat(seatFile({ notes: 'n'.repeat(5900), never: '- ' + 'v'.repeat(2000) }))
  assert.match(seat.memory, /## Private notes/)
  assert.match(seat.memory, /## Checklist/)
  assert.ok(seat.memory.length <= 8000)
  assert.deepEqual(seat.omitted, ['Never'])
  assert.throws(() => parseSeat(seatFile({ notes: 'n'.repeat(6001) })), /Private notes section is over 6000/)
})

test('loading a seat creates the agent, seats it with its lens and brief, and reaches later sessions', () => {
  const { p, council, close } = fixture()
  try {
    const loaded = loadSeat(p, { markdown: seatFile(), council })
    assert.equal(loaded.seated, true)
    assert.equal(loaded.updated, false)
    const agent = p.one('select role,binding from agents where id=?', loaded.member)
    assert.match(agent.role, /Council delegate for May/)
    assert.deepEqual(JSON.parse(agent.binding), binding)
    assert.match(notebook(p, loaded.member).body, /Prefers short memos/)
    const member = p.one('select lens,brief,chair from council_members where council=? and id=?', council, loaded.member)
    assert.equal(member.lens, 'Legal & regulatory (May)')
    assert.match(member.brief, /^Fund flows/)
    assert.equal(member.chair, 0)
    assert.ok(JSON.parse(p.one('select members from groups where id=?', council).members).includes(loaded.member))
    assert.match(councilContext(p, council, loaded.member), /Your lens in this Council: "Legal & regulatory \(May\)"/)
    assert.match(
      String(p.rows("select json_extract(body,'$.text') text from events where thread=? and kind='outcome'", council)[0].text),
      /Seated MayBot, the Council delegate for May Example/,
    )

    const next = openSession(p, council, 'Next')
    assert.equal(p.rows('select 1 from council_members where council=? and id=?', next, loaded.member).length, 1)

    const again = loadSeat(p, { markdown: seatFile({ role: 'You are MayBot. Revised instructions for May.' }), council })
    assert.equal(again.member, loaded.member)
    assert.equal(again.updated, true)
    assert.equal(p.one('select role from agents where id=?', loaded.member).role, 'You are MayBot. Revised instructions for May.')
    assert.equal(p.one("select count(*) n from council_members where council=? and kind='agent'", council).n, 4)
  } finally {
    close()
  }
})

test('a seat never takes over an agent it did not create and waits for a running proposal', () => {
  const { p, council, close } = fixture()
  try {
    p.agent('MayBot', 'Someone else', 'M', binding)
    assert.throws(() => loadSeat(p, { markdown: seatFile(), council }), /already uses that name/)
    p.run("update agents set name='Other' where name='MayBot'")
    startAssessment(p, council, 'Assess #15072')
    assert.throws(() => loadSeat(p, { markdown: seatFile(), council }), /working on a proposal/)
  } finally {
    close()
  }
})

test('a seat loads without a council by borrowing the newest teammate’s model', () => {
  const { p, close } = fixture()
  try {
    const loaded = loadSeat(p, { markdown: seatFile() })
    assert.equal(loaded.seated, false)
    assert.equal(JSON.parse(p.one('select binding from agents where id=?', loaded.member).binding).model, 'fixture')
  } finally {
    close()
  }
})
