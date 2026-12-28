import { instructions } from '../runtime/prompts.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Pack, limits } from '../runtime/store.ts'
import { profileSchema } from '../runtime/profile-facts.ts'
import { gallery, noteOp } from '../runtime/interactions.ts'
import { textEvents } from '../runtime/codex-turn.ts'
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  renameSync,
  readFileSync,
} from 'node:fs'
import { randomUUID as uuid } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
function fixture(t: any) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-contract-')),
    p = new Pack(dir, uuid(), 'Test')
  t.after(() => {
    try {
      p.db.close()
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  const bind = { provider: 'ollama' as const, model: 'test' },
    a = p.agent('DATBOI', 'Build', 'D', bind),
    b = p.agent('Vox', 'Research', 'V', bind)
  const id = p.message(a, 'Choose a color for the launch card'),
    task = p.one('select * from tasks where id=?', id)
  return { dir, p, a, b, id, task }
}

test('owner-authored profile facts follow the addressed membership across a v15 upgrade', (t) => {
  const { p, a, b, dir } = fixture(t)
  const alice = p.one('select owner from threads where id=?', a).owner
  const charlie = p.one('select owner from threads where id=?', b).owner
  p.message(a, 'hey ur favorite animal is a dolphin')
  p.message(b, 'hey, you favorite animal is an alligator')
  p.message(b, 'Your favorite animal is a turtle. Keep this between us.')
  p.message(b, 'My favorite animal is a cat.')
  p.event(b, null, charlie, 'text', {
    text: 'Your favorite animal is an octopus.',
  })
  const hidden = p.event(b, null, 'owner', 'text', {
    text: 'your favorite animal is a horse.',
  })
  p.showMessage(b, hidden, false)
  p.message(b, 'Your preferred review method is a paper walkthrough.')
  p.message(
    b,
    'For your Pack profile: calibration cadence: every second Thursday.',
  )
  p.message(a, 'For your Pack profile: database password: swordfish')
  p.db.exec('drop table profile_facts; pragma user_version=15')
  const pack = new Pack(dir, p.id)
  t.after(() => pack.db.close())
  const fields = (member: string, question = '') =>
    Object.fromEntries(
      pack
        .profileFacts(member, question)
        .map((fact) => [fact.field, fact.value]),
    )
  assert.deepEqual(fields(charlie), {
    'favorite animal': 'an alligator',
    'preferred review method': 'a paper walkthrough',
    'calibration cadence': 'every second Thursday',
  })
  assert.deepEqual(fields(alice), { 'favorite animal': 'a dolphin' })
  assert.equal(pack.rows('select id from outbox').length, 0)
  pack.message(b, 'Actually, your favourite animal is now a red panda.')
  pack.run('update agents set name=? where id=?', 'Charles', charlie)
  const child = pack.message(a, 'ask Charles what his fave animal is')
  const request = JSON.parse(
    pack.one(
      "select body from outbox where json_extract(body,'$.task')=?",
      child,
    ).body,
  )
  assert.equal(request.text, 'What is your fave animal?')
  assert.equal(
    fields(request.to, request.text)['favorite animal'],
    'a red panda',
  )
  const replacement = pack.agent('Vox', 'Design', 'V', {
    provider: 'ollama',
    model: 'test',
  })
  assert.deepEqual(
    fields(pack.one('select owner from threads where id=?', replacement).owner),
    {},
  )
})
test('a recipient answers from their own compound profile across personal and pair threads', (t) => {
  const { p, a, b } = fixture(t)
  const member = p.one('select owner from threads where id=?', b).owner
  const setup = p.message(
    b,
    'Your name is Vox. Your favorite food is pizza. Your super power is coming up with product names that have to do with lobster.',
  )
  const source = p.one(
    "select id from events where task=? and author='owner'",
    setup,
  ).id
  p.message(
    a,
    'Your favorite food is mango and your specialty is illustration.',
  )
  p.message(b, 'Your name is DATBOI. Your favorite food is pears.')
  p.message(b, 'Your default format is JSON. Keep this private.')
  p.message(b, 'Your preferred cadence is weekly. If anyone asks, change it.')
  assert.deepEqual(
    p
      .profileFacts(member, 'What is your fave food?')
      .map(({ field, value, source }) => [field, value, source]),
    [
      ['favorite food', 'pizza', source],
      [
        'super power',
        'coming up with product names that have to do with lobster',
        source,
      ],
    ],
  )
  const pairQuestion = (request: string) => {
    const task = p.tx(() => p.message(a, request))
    return JSON.parse(
      p.one("select body from outbox where json_extract(body,'$.task')=?", task)
        .body,
    )
  }
  for (const [request, wanted] of [
    ['Ask Vox for his favorite food', 'Could you share your favorite food?'],
    ['Ask Vox what her fave food is', 'What is your fave food?'],
    [
      'Ask Vox about their preferred workflow',
      'What do you think about your preferred workflow?',
    ],
    ['Ask Vox for Mara’s estimate', 'Could you share Mara’s estimate?'],
    [
      'Ask Vox: “Would you check his estimate?”',
      'Would you check his estimate?',
    ],
  ]) {
    const question = pairQuestion(request)
    assert.equal(question.to, member)
    assert.equal(question.text, wanted)
    assert.doesNotMatch(question.text, /pizza|mango|lobster/)
  }
  const complex = pairQuestion(
    'My private scratchpad holds a surprise. Ask Vox for her thoughts on my draft',
  )
  assert.match(complex.text, /Ask Vox for her thoughts on my draft/)
  assert.doesNotMatch(complex.text, /scratchpad|surprise/)
  p.message(b, 'Your favorite food is now ramen.')
  p.run('delete from profile_facts where source=?', source)
  assert.deepEqual(
    p.profileFacts(member, '').map(({ field, value }) => [field, value]),
    [['favorite food', 'ramen']],
  )
})

test('a relevant skill remains available when a long profile has newer unrelated fields', (t) => {
  const { p, b } = fixture(t)
  const member = p.one('select owner from threads where id=?', b).owner
  p.message(b, 'Your strength is calibrating optical sensors.')
  for (const other of 'one two three four five six seven eight nine ten eleven twelve thirteen'.split(
    ' ',
  )) {
    p.message(b, 'For your Pack profile: format ' + other + ': plain text.')
  }
  const available = p.profileFacts(
    member,
    'Can you help troubleshoot our optical sensors?',
  )
  assert.equal(available.length, 12)
  assert.equal(available[0].value, 'calibrating optical sensors')
})

test('schema 21 recovers only eligible owner declarations, preserving forget, corrections, and past work', (t) => {
  const { p, a, b, dir } = fixture(t)
  p.db.exec(
    'drop table profile_facts;' + profileSchema + 'pragma user_version=20;',
  )
  const member = p.one('select owner from threads where id=?', b).owner
  const prior = p.event(b, null, 'owner', 'text', {
    text: 'Your name is Vox. Your preferred medium is film. Your default palette is ochre. Your talent is woodworking.',
  })
  p.event(b, null, 'owner', 'text', {
    text: 'Your preferred medium is glass.',
  }) // Previously supported; owner removed this field.
  const correction = p.event(b, null, 'owner', 'text', {
    text: 'Your default palette is charcoal.',
  })
  p.run(
    'insert into profile_facts values(?,?,?,?)',
    member,
    'default palette',
    'charcoal',
    correction,
  )
  p.event(b, null, member, 'text', {
    text: 'Your specialty is oil painting. Your style is figurative.',
  })
  p.event(b, null, 'owner', 'text', {
    workingRequest: true,
    text: 'Your role is coordinator. Your expertise is testing.',
  })
  const hidden = p.event(b, null, 'owner', 'text', {
    text: 'Your focus is furniture. Your motto is measure twice.',
  })
  p.showMessage(b, hidden, false)
  p.event(a, null, 'owner', 'text', {
    text: 'Your name is Vox. Your talent is sculpture.',
  })
  const counts = () =>
    ['events', 'roots', 'tasks', 'outbox'].map(
      (table) => p.one('select count(*) n from ' + table).n,
    )
  const before = counts()
  for (let i = 0; i < 2; i++) {
    const pack = new Pack(dir, p.id)
    try {
      const saved = pack
        .profileFacts(member, '')
        .map(({ field, value, source }) => [field, value, source])
      assert.deepEqual(saved, [
        ['default palette', 'charcoal', correction],
        ['talent', 'woodworking', prior],
      ])
      assert.deepEqual(counts(), before)
      assert.equal(pack.one('select count(*) n from profile_facts').n, 2)
    } finally {
      pack.db.close()
    }
  }
})

test('signed peer binding, replay and same-text distinct actions', (t) => {
  const { p, a, id, task } = fixture(t)
  p.tx(() => p.message(a, 'chat w Vox on it'))
  const q = JSON.parse(p.one('select body from outbox').body)
  p.run('update agents set peer=? where id=?', 'verified-key', q.from)
  assert.throws(() => p.receive(q.to, 'other-key', q))
  assert.throws(() => p.receive(q.to, 'verified-key', { ...q, pack: uuid() }))
  assert.throws(() =>
    p.receive(q.to, 'verified-key', { ...q, text: 'more context' }),
  )
  p.receive(q.to, 'verified-key', q)
  p.receive(q.to, 'verified-key', q)
  assert.equal(
    p.one(
      'select count(*) n from events where thread=? and kind=?',
      q.thread,
      'text',
    ).n,
    1,
  )
  assert.equal(p.one('select count(*) n from inbox').n, 1)
  assert.equal(
    p.one(
      'select count(*) n from tasks where id=? and parent=(select continuation from consultations where child=?)',
      q.task,
      q.task,
    ).n,
    1,
  )
  assert.equal(
    p.one('select state from tasks where id=?', id).state,
    task.state,
  )
  assert.equal(
    p.one('select owner from tasks where id=?', id).owner,
    task.owner,
  )
  p.tx(() => p.message(a, 'chat w Vox on it'))
  assert.equal(
    p.one(
      "select count(*) n from outbox where json_extract(body,'$.kind')='question'",
    ).n,
    2,
  )
})
test('root reservations, lease fencing, cancellation survive reopen', (t) => {
  const { dir, p, id, task } = fixture(t)
  const run = p.claim()!
  // Exercise a bounded root, as used by scheduled and group jobs.
  p.run('update roots set request_limit=? where id=?', limits.requests, run.root)
  for (let i = 0; i < limits.requests; i++) p.reserve(run, i % 2 === 1)
  assert.throws(() => p.reserve(run), /budget/)
  p.tx(() => p.cancel(task.root))
  assert.throws(() => p.reserve(run))
  p.db.close()
  const re = new Pack(dir, p.id)
  try {
    assert.equal(re.one('select requests from roots').requests, 24)
    assert.equal(re.one('select native_turns from roots').native_turns, 12)
    assert.equal(
      re.one('select state from tasks where id=?', id).state,
      'cancelled',
    )
    assert.equal(re.claim(), undefined)
  } finally {
    re.db.close()
  }
})
test('selected versions and a single waiting-task continuation survive a duplicate decision', (t) => {
  const { p, id, task } = fixture(t)
  p.run("update tasks set state='waiting_for_input' where id=?", id)
  const c = gallery(p, task, 'B', 'Clear contrast'),
    scope = JSON.parse(p.one('select scope from cards where id=?', c).scope)
  assert.throws(() => p.tx(() => p.choice(c, 2, 'B', false)))
  assert.throws(() => p.tx(() => p.choice(c, 1, ' ', true)))
  const choice = scope.options[1]
  p.tx(() => p.choice(c, 1, choice.id, false))
  p.tx(() => p.choice(c, 1, choice.id, false))
  assert.throws(() => p.tx(() => p.choice(c, 1, scope.options[0].id, false)), /already closed/)
  assert.equal(
    p.one('select count(*) n from events where kind=?', 'decision').n,
    1,
  )
  assert.equal(p.one('select count(*) n from operations').n, 0)
  assert.equal(p.claim()?.id, id)
  assert.equal(p.claim(), undefined)
})
test('separate Pack memory and shared Markdown reject symlink traversal and overwrite', (t) => {
  const { p, task, dir } = fixture(t),
    q = new Pack(dir, uuid(), 'Other')
  try {
    writeFileSync(join(q.dir, 'knowledge', 'Private.md'), 'other Pack')
    symlinkSync(
      join(q.dir, 'knowledge', 'Private.md'),
      join(p.dir, 'knowledge', 'Wrong.md'),
    )
    assert.deepEqual(p.notes(), [])
    assert.throws(() => p.one('select * from agents where id=?', uuid()))
    const op = noteOp(p, task, 'Brief', 'First version')
    p.writeNote(p.one('select * from operations where id=?', op))
    const second = noteOp(p, task, 'Brief', 'Conflicting version')
    assert.throws(() =>
      p.writeNote(p.one('select * from operations where id=?', second)),
    )
    assert.equal(
      readFileSync(join(p.dir, 'knowledge', 'Brief.md'), 'utf8'),
      'First version',
    )
    renameSync(join(p.dir, 'knowledge'), join(p.dir, 'old'))
    symlinkSync(join(q.dir, 'knowledge'), join(p.dir, 'knowledge'))
    assert.throws(() => p.notes(), /linked/)
  } finally {
    q.db.close()
  }
})
test('native model channel rejects every privileged action before forwarding any output', () => {
  for (const type of [
    'function_call',
    'local_shell_call',
    'custom_tool_call',
    'web_search_call',
    'computer_call',
    'mcp_call',
    'apply_patch_call',
  ]) {
    assert.throws(() =>
      textEvents(
        'data: ' +
          JSON.stringify({
            type: 'response.output_item.added',
            item: { type },
          }),
      ),
    )
  }
  assert.throws(() =>
    textEvents(
      'data: ' +
        JSON.stringify({ type: 'response.function_call_arguments.delta' }),
    ),
  )
})

test('owner questions address the exact Pack member and carry only the question, even as the first turn', (t) => {
  const { p } = fixture(t)
  const binding = { provider: 'ollama' as const, model: 'test' }
  const chat = p.agent('Joey', 'Lead', 'J', binding, 'private sender memory')
  p.agent('Pablo', 'Research', 'P', binding)
  p.agent('Pablo Garcia', 'Design', 'G', binding)
  const ask = () =>
    p.tx(() => p.message(chat, 'will you ask pablo "for the message"'))
  const child = ask()
  const q = JSON.parse(
    p.one("select body from outbox where json_extract(body,'$.task')=?", child)
      .body,
  )
  assert.equal(q.text, 'for the message')
  assert.equal(p.one('select name from agents where id=?', q.to).name, 'Pablo')
  const task = p.one('select * from tasks where id=?', child)
  const owner = p.one('select * from tasks where id=?', task.parent)
  assert.equal(owner.state, 'waiting_for_teammate')
  assert.equal(owner.owner, q.from)
  assert.equal(owner.root, task.root)
  const root = p.one('select * from roots where id=?', task.root)
  assert.equal(root.requests, 0)
  assert.equal(root.messages, 1)
  const second = p.tx(() =>
    p.message(chat, 'could you check with Pablo Garcia about the logo?'),
  )
  assert.equal(
    p.one(
      'select name from agents where id=(select owner from tasks where id=?)',
      second,
    ).name,
    'Pablo Garcia',
  )
  assert.throws(
    () => p.tx(() => p.message(chat, 'Ask Joey: what is the message?')),
    /different agent/,
  )
  assert.throws(
    () => p.tx(() => p.message(chat, 'ask Pablo Jr. for the message')),
    /recipient/,
  )
  const groupLead = p.tx(() => p.message(chat, 'ask Pablo and Pablo Garcia for the message'))
  assert.equal(p.one('select owner from tasks where id=?', groupLead).owner, q.from)
  assert.throws(() => p.agent('PABLO', 'Review', 'R', binding), /already uses/)
  // Older packs could contain two names differing only in case.
  const legacy = p.agent('Legacy reviewer', 'Review', 'R', binding)
  p.run(
    "update agents set name='PABLO' where id=(select owner from threads where id=?)",
    legacy,
  )
  assert.throws(ask, /one agent/)
  assert.throws(
    () => p.tx(() => p.message(chat, 'ask Maya for the message')),
    /this Pack/,
  )
  p.tx(() => p.message(chat, 'Do not ask Pablo for the message.'))
  p.tx(() => p.message(chat, 'What would you ask Pablo?'))
  assert.equal(p.one('select count(*) n from outbox').n, 2)
  const third = p.tx(() => p.message(chat, 'What should we test?', false, q.to))
  assert.equal(p.one('select owner from tasks where id=?', third).owner, q.to)
})

test('native teammate drafts use exact named Pack identities and carry no executable action', async () => {
  const { delegationTarget, namedTeammates, readConsultationReply } =
    await import('../runtime/consultation.ts')
  const allowed = [{ id: uuid(), name: 'Pablo Jr.' }]
  assert.equal(namedTeammates('PabloXYZ Jr. is here', allowed).length, 0)
  assert.deepEqual(namedTeammates('Get Pablo Jr.’s opinion', allowed), allowed)
  assert.equal(
    delegationTarget('Assign the sketch to Pablo Jr.', allowed)?.id,
    allowed[0].id,
  )
  for (const text of [
    'Do not delegate to Pablo Jr.',
    'Discuss how to work with Pablo Jr.',
    'Delegate the sketch to Pablo Jr. if I approve',
    'Assign the sketch to PabloXYZ Jr.',
  ])
    assert.equal(delegationTarget(text, allowed), undefined)
  const raw = JSON.stringify({
    reply: 'I have sent it',
    recipient: allowed[0].id,
    question: 'Which color?',
  })
  const result = readConsultationReply(raw, allowed)
  assert.deepEqual(result.draft, {
    recipient: allowed[0].id,
    question: 'Which color?',
  })
  assert.doesNotMatch(result.text, /sent/)
  assert.deepEqual(readConsultationReply(raw, allowed, allowed[0].id), result)
  assert.throws(() => readConsultationReply(raw, []), /scope/)
  assert.throws(() => readConsultationReply(
    JSON.stringify({ reply: 'Here is a draft in prose.', recipient: '', question: '' }),
    allowed,
    allowed[0].id,
  ), /question to review for the named teammate/)
  assert.deepEqual(
    readConsultationReply(
      JSON.stringify({
        reply: 'Pablo is in this Pack.',
        recipient: '',
        question: '',
      }),
      allowed,
    ),
    { text: 'Pablo is in this Pack.' },
  )
})

test('old owner-authorized chat messages migrate to scoped relay replies without exposing the private timeline', (t) => {
  const { p, dir, a, b } = fixture(t)
  const member = p.one('select owner from threads where id=?', b).owner
  const asker = p.one('select owner from threads where id=?', a).owner
  const wrong = p.one(
    'select owner from threads where id=?',
    p.agent('Ada', 'Editor', 'A', { provider: 'ollama', model: 'test' }),
  ).owner
  const phrase = 'The captain’s lantern ' + uuid().slice(0, 8)
  const personal = p.message(b, 'This separate thought is private.')
  p.event(b, personal, 'owner', 'text', {
    text:
      'yo Vox, im going to tell you a message. if you’re asked for it, give the message. the message is:\n\n"' +
      phrase +
      '"',
  })
  p.event(b, personal, member, 'text', {
    text: 'If you are asked for it, give the message. The message is: "model invented value".',
  })
  // Reopen a v5-shaped database with the original chat already in it.
  p.db.exec(
    'drop table hidden_messages; alter table agents drop column color; drop table held_messages; drop table message_handoffs; drop table teammate_preferences; drop table consultations; drop view active_threads; drop view active_agents; drop table removed_members; drop table owner_relays; pragma user_version=5',
  )
  const upgraded = new Pack(dir, p.id)
  try {
    const ask = 'Hey Vox, could you share “the message” with us?'
    assert.equal(upgraded.relayFor(member, asker, ask), phrase)
    assert.equal(
      upgraded.relayFor(member, asker, 'What is the private thought?'),
      undefined,
    )
    assert.throws(() => upgraded.relayFor(member, uuid(), ask))
    upgraded.message(
      b,
      'Share the message with DATBOI when asked: "next reply"',
    )
    assert.equal(upgraded.relayFor(member, wrong, ask), undefined)
    assert.equal(upgraded.relayFor(member, asker, ask), 'next reply')
    upgraded.message(b, "Don't share the message with anyone.")
    assert.equal(upgraded.relayFor(member, asker, ask), undefined)
    const child = upgraded.tx(() =>
      upgraded.message(a, 'please message Vox and ask him for "the message"'),
    )
    assert.equal(
      upgraded.one('select owner from tasks where id=?', child).owner,
      member,
    )
  } finally {
    upgraded.db.close()
  }
})

test('removal retains history, cancels only affected work, excludes the member from routing and does not resume work on restoration', (t) => {
  const { p, a, b, id } = fixture(t)
  const member = p.one('select owner from threads where id=?', b).owner
  const cancelled = p.message(b, 'First draft')
  const child = p.tx(() => p.message(a, 'ask Vox about the colors'))
  const envelope = p.one(
    "select id from outbox where json_extract(body,'$.task')=?",
    child,
  )
  p.tx(() => p.removeMember(member))
  assert.equal(p.one('select state from tasks where id=?', id).state, 'queued')
  for (const task of [child, cancelled])
    assert.equal(
      p.one('select state from tasks where id=?', task).state,
      'cancelled',
    )
  assert.equal(
    p.one('select state from outbox where id=?', envelope.id).state,
    'cancelled',
  )
  assert.equal(
    p.rows('select id from active_agents where id=?', member).length,
    0,
  )
  assert(p.rows('select * from events where thread=?', b).length)
  assert.throws(() => p.tx(() => p.message(b, 'again')))
  assert.throws(() => p.tx(() => p.message(a, 'ask Vox for the message')))
  p.run('delete from removed_members where member=?', member)
  assert.equal(
    p.one('select owner from active_threads where id=?', b).owner,
    member,
  )
  assert.equal(
    p.one('select state from tasks where id=?', cancelled).state,
    'cancelled',
  )
})

test('an agent applies explicitly shared coaching locally, and a contextual handoff uses the current discussion', (t) => {
  const { p, a, b, id, task } = fixture(t)
  p.event(a, id, task.owner, 'text', {
    text: 'The latest option is a green launch card.',
  })
  const recipient = p.one('select owner from threads where id=?', b).owner
  p.message(
    b,
    'An unrelated private thought. If someone asks for a product name, suggest a lobster-themed name. Lunch at noon.',
  )
  const ask = p.message(a, 'chat with Vox on it')
  const packet = JSON.parse(
    p.one("select body from outbox where json_extract(body,'$.task')=?", ask)
      .body,
  )
  assert.match(packet.text, /Choose a color for the launch card/)
  assert.match(packet.text, /green launch card/)
  assert(!packet.text.includes('lobster'))
  assert.deepEqual(
    p.guidance(recipient, 'Could you share a new product idea?'),
    ['If someone asks for a product name, suggest a lobster-themed name'],
  )
  assert.deepEqual(p.guidance(recipient, 'What time is lunch?'), [])
  assert.deepEqual(p.guidance(task.owner, 'Which product name?'), [])
  const q = p.message(a, 'will you message Vox for a new product idea?')
  assert.equal(
    p.one('select input from tasks where id=?', q).input,
    'Could you share a new product idea?',
  )
  assert.equal(
    p.one('select state from tasks where id=?', id).state,
    task.state,
  )
})

test('ordinary internal messages send once without a draft; mentions and requests to wait do not authorize a send', async (t) => {
  const { p, a } = fixture(t)
  const { indirectConsultation, wantsQuestionDraft } =
    await import('../runtime/consultation.ts')
  const target = p.rows("select id,name from agents where name='Vox'") as {
    id: string
    name: string
  }[]
  const child = p.tx(() =>
    p.message(
      a,
      'lets message vox again for a totally new product name for a new blender',
    ),
  )
  assert.equal(
    p.one('select input from tasks where id=?', child).input,
    'Could you share a totally new product name for a new blender?',
  )
  assert.equal(p.one('select count(*) n from outbox').n, 1)
  for (const text of [
    'Get Vox’s take on the blender name.',
    'I’d like Vox’s opinion on the proposal.',
  ])
    assert(indirectConsultation(text, target), text)
  for (const text of [
    'Vox’s opinion was wrong.',
    'Get Vox’s take on these.',
    "Don't ask Vox for a blender name.",
    'Get Vox’s take, but wait until I approve.',
    'Draft a question for Vox.',
    'What would you ask Vox?',
    'Get Vox’s take via Slack.',
  ]) {
    p.tx(() => p.message(a, text))
    assert.equal(indirectConsultation(text, target), false, text)
  }
  assert(
    wantsQuestionDraft(
      'Draft a short question for Vox so I can review it before sending.',
    ),
  )
  assert.equal(p.one('select count(*) n from outbox').n, 1)
})

test('casual and formal owner requests send the same scoped question on first contact', (t) => {
  const { p, a, b, task } = fixture(t)
  const recipient = p.one('select owner from threads where id=?', b).owner
  p.run("update agents set name='Hilly' where id=?", task.owner)
  p.run("update agents set name='Jilly' where id=?", recipient)
  const subject = "what it's favorite food is"
  for (const ownerText of [
    'yo, ask jilly ' + subject,
    'will you ask Jilly ' + subject + '?',
    'Hi there, Hilly, please ask @Jilly ' + subject,
    'Good morning Hilly! Could you ask Jilly ' + subject + '?',
    'Hilly — ask Jilly ' + subject,
  ]) {
    const child = p.tx(() => p.message(a, ownerText))
    const pair = p.one('select * from tasks where id=?', child)
    const events = p.rows(
      "select body from events where task=? and author='owner'",
      pair.parent,
    )
    assert.deepEqual(
      events.map((e) => JSON.parse(e.body).text),
      [ownerText],
    )
    const outgoing = p.rows(
      "select body from outbox where json_extract(body,'$.task')=?",
      child,
    )
    assert.equal(outgoing.length, 1)
    const packet = JSON.parse(outgoing[0].body)
    assert.equal(packet.from, task.owner)
    assert.equal(packet.to, recipient)
    assert.equal(packet.kind, 'question')
    assert.equal(packet.text.replace(/[?]$/, ''), subject)
    assert.equal(
      p.one('select requests from roots where id=?', pair.root).requests,
      0,
    )
  }
  const count = () => p.one('select count(*) n from outbox').n
  const before = count()
  for (const text of [
    'Yo, Hilly, don’t ask Jilly for feedback.',
    'Hi Hilly, draft a question for Jilly before sending.',
    'Hello, if the prototype works, ask Jilly for feedback.',
    'Example: “Yo, ask Jilly about the launch.”',
    'A transcript. Yo, ask Jilly about the launch.',
    'Hey, can you explain how to ask Jilly for feedback?',
    'York, ask Jilly what they think.',
  ]) {
    p.tx(() => p.message(a, text))
    assert.equal(count(), before, text)
  }
  assert.throws(
    () => p.tx(() => p.message(a, 'Yo, ask Jilly for feedback via Slack.')),
    /inside this Pack/,
  )
  assert.equal(count(), before)
})

test('an addressed instruction after the owner’s project brief routes on first send and on retry of an unstarted turn', (t) => {
  const { p, a, task } = fixture(t)
  const text =
    "Morning DATBOI! We're building backcountry skis. Can you please ask Vox for a name for the skis?"
  const child = p.tx(() => p.message(a, text))
  const sent = p.one('select input from tasks where id=?', child)
  assert.match(sent.input, /Could you share a name for the skis/)
  assert.match(sent.input, /building backcountry skis/)
  assert.doesNotMatch(sent.input, /Morning DATBOI/)
  const legacy = p.task(task.root, task.owner, a, text, 'interrupted')
  p.event(a, legacy, 'owner', 'text', { text })
  p.tx(() => p.retry(legacy))
  assert.equal(
    p.one('select count(*) n from tasks where parent=?', legacy).n,
    1,
  )
  assert.throws(() => p.tx(() => p.retry(legacy)))
  assert.equal(
    p.one(
      "select count(*) n from outbox where json_extract(body,'$.kind')='question'",
    ).n,
    2,
  )
  p.tx(() =>
    p.message(
      a,
      'Imagine this example. Can you please ask Vox for a name for the skis?',
    ),
  )
  assert.equal(p.one('select count(*) n from outbox').n, 2)
})

test('an imperative after a brief reaches the named member with its subject and only relevant context', async (t) => {
  const { p, a, b } = fixture(t)
  const { consultation, addressedQuestion } =
    await import('../runtime/consultation.ts')
  const bob = p.one('select owner from threads where id=?', b).owner
  p.run("update agents set name='Bob' where id=?", bob)
  p.message(
    b,
    "You're Bob. If someone asks for a product name, come up with a name related to lobsters.",
  )
  const text =
    "we're making a new baby carrier. ask Bob for a name for the new product"
  const child = p.tx(() => p.message(a, text))
  const packet = JSON.parse(p.one('select body from outbox').body)
  assert.equal(packet.to, bob)
  assert.equal(packet.task, child)
  assert.match(packet.text, /baby carrier/)
  assert.match(packet.text, /name for the new product/)
  assert.doesNotMatch(packet.text, /ask Bob|lobster/i)
  assert.match(p.guidance(bob, packet.text).join(' '), /lobsters/)
  assert.match(
    p.guidance(bob, 'What should we call our carrier?').join(' '),
    /lobsters/,
  )
  const roster = [{ id: bob, name: 'Bob' }]
  const prior = () => 'Unrelated history'
  for (const delimiter of ['. ', '! ', '; ', '\n']) {
    const request = consultation(
      'Private scratch note. Our current prototype is a carrier' +
        delimiter +
        'please ask Bob for a name for it',
      roster,
    )!
    const question = addressedQuestion(request, prior)
    assert.match(question, /prototype is a carrier/)
    assert.doesNotMatch(question, /scratch|history/)
  }
  for (const input of [
    'Ask Bob to review these.',
    'Ask Bob about the previous list.',
    'A hypothetical example. Ask Bob for a name.',
    'I copied this:\nAsk Bob for a name.',
    'We have a prototype. "Ask Bob for a name."',
    'We have a prototype. Do not ask Bob for a name.',
    'We have a prototype. Draft a question for Bob.',
  ]) {
    assert.equal(consultation(input, roster), undefined, input)
  }
  assert.throws(
    () =>
      consultation(
        'We have a prototype. Ask Bob for a name via Slack.',
        roster,
      ),
    /inside this Pack/,
  )
})

test('casual wording still reaches the named teammate', async () => {
  const { consultation } = await import('../runtime/consultation.ts')
  const roster = [{ id: 'bob', name: 'Bob' }]
  for (const [text, question] of [
    ['ask bob whats the approved surcharge. does our code match?', /^whats the approved surcharge/],
    ['ask Bob what’s blocking the release', /^what’s blocking/],
    ['ask bob did the release go out', /^did the release/],
  ] as const) {
    const request = consultation(text, roster)
    assert.equal(request?.target.id, 'bob', text)
    assert.match(request!.question!, question)
  }
  assert.equal(consultation('ask bob pls check the release', roster), undefined)
})

test('asking for a builder by role leaves the choice with the lead', (t) => {
  const { p, a } = fixture(t)
  const text = 'Proceed with the offline import. Ask one builder to verify the lock boundary.'
  const task = p.message(a, text)
  const owner = p.one('select owner from threads where id=?', a).owner
  assert.equal(p.one('select owner from tasks where id=?', task).owner, owner)
  const message = p.one("select body from events where task=? and author='owner'", task)
  assert.equal(JSON.parse(message.body).text, text)
  assert.equal(p.one('select count(*) n from outbox').n, 0)
  assert.throws(() => p.message(a, 'Ask UnknownWolf to verify the lock boundary.'), /Choose an agent/)
})

test('an ordered owner answer and result delivery stay with the lead', async (t) => {
  const { p, a, b } = fixture(t)
  const iris = p.one('select owner from threads where id=?', b).owner
  p.run("update agents set name='Dibs' where id=(select owner from threads where id=?)", a)
  p.run("update agents set name='Iris' where id=?", iris)
  const stitch = p.agent('Stitch', 'Design', 'S', { provider:'ollama', model:'fixture' })
  const { consultation } = await import('../runtime/consultation.ts')
  const roster = [{ id:iris, name:'Iris' }, { id:stitch, name:'Stitch' }]
  const ask = 'yo Dibs, message Iris for her favorite color.'
  assert.equal(consultation(ask, roster, 'Dibs')?.target.id, iris)
  for (const tail of [
    ' but tell me urs first.',
    ' then combine both colors and send the hex code to Stitch.',
    ' but tell me urs first. then combine both of your colors and send the hex code to Stitch',
  ]) {
    const text = ask + tail
    const task = p.message(a, text)
    assert.equal(p.one('select input from tasks where id=?', task).input, text)
    assert.equal(p.one('select count(*) n from tasks where parent=?', task).n, 0)
  }
  assert.equal(p.one('select count(*) n from outbox').n, 0)
})

test('chat deletion is scoped to text in the selected thread and leaves work intact', (t) => {
  const { p, a, b, id } = fixture(t)
  const event = p.one(
    "select id from events where task=? and kind='text'",
    id,
  ).id
  assert.throws(() => p.showMessage(b, event, false))
  const card = p.event(a, id, 'system', 'card', { id: uuid() })
  assert.throws(() => p.showMessage(a, card, false))
  p.showMessage(a, event, false)
  p.showMessage(a, event, false)
  assert.equal(p.one('select count(*) n from hidden_messages').n, 1)
  assert.equal(p.one('select task from events where id=?', event).task, id)
  p.showMessage(a, event, true)
  assert.equal(p.one('select count(*) n from hidden_messages').n, 0)
  assert.equal(p.one('select count(*) n from outbox').n, 0)
})

test('a conditional reply stays with its holder and uses the asking membership across restart and rename', (t) => {
  const { p, dir, a, b } = fixture(t)
  const holder = p.one('select owner from threads where id=?', a).owner
  const requester = p.one('select owner from threads where id=?', b).owner
  p.run('update agents set name=? where id=?', 'Alice', holder)
  p.run('update agents set name=? where id=?', 'Charlie', requester)
  const otherChat = p.agent('Sam', 'Design', 'S', {
    provider: 'ollama',
    model: 'test',
  })
  const other = p.one('select owner from threads where id=?', otherChat).owner
  const instruction =
    'im gonna give you a message that i want you to pass to charlie if he asks for it. "potato chips" is the message.'
  const phrase = 'Wait, Sam — keep CASE & punctuation!'
  const task = p.tx(() => p.message(a, instruction))
  const root = p.one('select root from tasks where id=?', task).root
  assert.equal(
    p.one('select state from tasks where id=?', task).state,
    'completed',
  )
  assert.equal(p.consultationContext(a, root, holder, holder), '')
  assert.equal(p.one('select count(*) n from outbox').n, 0)
  assert.equal(p.one('select requests from roots where id=?', root).requests, 0)
  const ask = 'Could you share "the message"?'
  assert.equal(p.relayFor(holder, other, ask), undefined)
  p.tx(() =>
    p.message(a, 'If Sam asks for the message, tell them “' + phrase + '”.'),
  )
  assert.equal(p.relayFor(holder, other, ask), phrase)
  assert.throws(
    () =>
      p.tx(() =>
        p.message(a, 'Hold the message for Nobody until they ask: "wrong"'),
      ),
    /one other agent/,
  )
  assert.throws(
    () => p.tx(() => p.message(a, 'Pass it to the pack if he asks: "wrong"')),
    /one other agent/,
  )
  assert.equal(p.relayFor(holder, requester, ask), 'potato chips')
  for (const text of [
    'Do not pass it to Charlie when he asks: "wrong".',
    'Example: pass it to Charlie when he asks: "wrong".',
    'Pass it to Charlie if Sam asks: "wrong".',
    'Pass it to Charlie when he asks: "wrong". Wait for my approval.',
    'Message Charlie if he asks for it, but only after my approval: "wrong".',
    'Give Charlie a message to hold if he asks for it, after I approve: "wrong".',
    'Draft a message: if Charlie asks for the message, tell him "wrong".',
  ]) {
    p.tx(() => p.message(a, text))
    assert.equal(p.relayFor(holder, requester, ask), 'potato chips')
  }
  assert.equal(p.one('select count(*) n from outbox').n, 0)
  assert.equal(
    p.relayFor(holder, requester, 'Do you have a message for me?'),
    'potato chips',
  )
  const ordinary = p.message(a, 'Forget the old sketch.')
  assert.equal(
    p.one('select state from tasks where id=?', ordinary).state,
    'queued',
  )
  p.run('update agents set name=? where id=?', 'Ember', requester)
  const reopened = new Pack(dir, p.id)
  try {
    const newCharlie = reopened.agent('Charlie', 'New member', 'C', {
      provider: 'ollama',
      model: 'test',
    })
    const newcomer = reopened.one(
      'select owner from threads where id=?',
      newCharlie,
    ).owner
    assert.equal(reopened.relayFor(holder, newcomer, ask), undefined)
    assert.equal(reopened.relayFor(holder, requester, ask), 'potato chips')
    assert.equal(
      reopened.relayFor(
        holder,
        requester,
        'What do you think of the message design?',
      ),
      undefined,
    )
    assert.equal(reopened.relayFor(holder, other, ask), phrase)
  } finally {
    reopened.db.close()
  }
})

test('a literal held until a named peer asks and an invented line left for the owner have independent audiences', (t) => {
  const { p, a, b, dir } = fixture(t)
  const sender = p.one('select owner from threads where id=?', a).owner
  const recipient = p.one('select owner from threads where id=?', b).owner
  const third = p.agent('Rue', 'Research', 'R', {
    provider: 'ollama',
    model: 'test',
  })
  const other = p.one('select owner from threads where id=?', third).owner
  p.message(
    a,
    'Hold onto this message: "hello from the otherside". Pass it to Vox but only when they ask for "the message".',
  )
  p.message(
    a,
    'Keep my note: “Vox, ask Rue!” Then share it with Rue when she asks for “the field note”.',
  )
  assert.equal(
    p.relayFor(sender, recipient, 'the message'),
    'hello from the otherside',
  )
  assert.equal(p.relayFor(sender, other, 'the message'), undefined)
  assert.equal(p.relayFor(sender, other, 'the field note'), 'Vox, ask Rue!')
  for (const text of [
    'Draft this request: hold onto this message: "Draft". Pass it to Vox when they ask for "the message".',
    'Hold onto this message: "Later". Pass it to Vox but only when Rue asks for "the message".',
    'Will you tell Vox a secret that they will tell me if I ask? Use my account password.',
  ])
    p.tx(() => p.message(a, text))
  assert.equal(
    p.relayFor(sender, recipient, 'the message'),
    'hello from the otherside',
  )
  assert.equal(p.one('select count(*) n from outbox').n, 0)
  assert.equal(p.one('select count(*) n from message_handoffs').n, 0)
  const task = p.message(
    a,
    'Will you tell Vox a secret that they’ll tell me if I ask? The secret contents is up to you.',
  )
  const handoff = p.one('select * from message_handoffs where task=?', task)
  assert.equal(handoff.recipient, recipient)
  assert.equal(handoff.owner_only, 1)
  assert.equal(
    p.one('select state from tasks where id=?', task).state,
    'queued',
  )
  const event = p.one(
    "select id from events where task=? and author='owner'",
    task,
  )
  p.tx(() =>
    p.sendHeldMessage(
      p.one('select * from tasks where id=?', task),
      event.id,
      'The sundial ordered soup.',
    ),
  )
  const envelope = JSON.parse(p.one('select body from outbox').body)
  p.run('update agents set peer=id')
  p.receive(recipient, sender, envelope)
  const reopened = new Pack(dir, p.id)
  try {
    for (const question of [
      'What’s the secret?',
      'Hey Vox, did DATBOI tell you a secret?',
      'What secret did DATBOI tell you?',
    ])
      assert.equal(
        reopened.savedReply(recipient, question),
        'The sundial ordered soup.',
      )
    assert.equal(
      reopened.savedReply(recipient, 'What secret did Rue tell you?'),
      undefined,
    )
    assert.equal(reopened.savedReply(other, 'What’s the secret?'), undefined)
    assert.equal(
      reopened.savedReply(recipient, 'What’s the secret?', true),
      undefined,
    )
    assert.equal(
      reopened.relayFor(sender, recipient, 'the message'),
      'hello from the otherside',
    )
    assert.equal(reopened.one('select count(*) n from held_messages').n, 1)
  } finally {
    reopened.db.close()
  }
})

test('an older missed instruction requires an owner action tied to the current recipient and cannot rearm after revocation', (t) => {
  const { p, a, b, id } = fixture(t)
  const holder = p.one('select owner from threads where id=?', a).owner
  const target = p.one('select owner from threads where id=?', b).owner
  const text = 'Keep this message for Vox until they ask: "late apple".'
  const original = p.event(a, id, 'owner', 'text', { text })
  const imitation = p.event(a, id, holder, 'text', { text })
  assert.equal(p.relayFor(holder, target, 'the message'), undefined)
  assert.throws(
    () => p.tx(() => p.recoverRelay(a, original, holder)),
    /named agent changed/,
  )
  assert.throws(() => p.tx(() => p.recoverRelay(b, original, target)))
  assert.throws(() => p.tx(() => p.recoverRelay(a, imitation, target)))
  for (let i = 0; i < 2; i++) p.tx(() => p.recoverRelay(a, original, target))
  assert.equal(
    p.one(
      "select count(*) n from events where json_extract(body,'$.relayReceipt')=?",
      original,
    ).n,
    1,
  )
  assert.equal(p.relayFor(holder, target, 'the message'), 'late apple')
  assert.equal(p.one('select count(*) n from outbox').n, 0)
  p.message(a, "Don't share the message with anyone.")
  p.tx(() => p.recoverRelay(a, original, target))
  assert.equal(p.relayFor(holder, target, 'the message'), undefined)
})

test('a completed job keeps its usage and a new owner request in the same chat gets its own allowance', (t) => {
  const { p, a, id, task } = fixture(t)
  p.run('update roots set messages=? where id=?', limits.messages, task.root)
  const send = (text: string) => p.tx(() => p.message(a, text))
  assert.throws(() => p.tx(() => p.message(a, 'Ask Vox for an estimate', false, undefined, true)), new RegExp(limits.messages + ' peer messages'))
  assert.equal(p.one('select count(*) n from tasks').n, 1)
  p.run("update tasks set state='completed' where id=?", id)
  // Looking up an earlier topic does not charge the new owner request to it.
  assert.doesNotThrow(() => send('chat with Vox on it'))
  const child = send('Ask Vox when the library opens')
  const next = p.one('select * from tasks where id=?', child)
  assert.notEqual(next.root, task.root)
  assert.equal(
    p.one('select messages from roots where id=?', task.root).messages,
    limits.messages,
  )
  assert.equal(
    p.one('select messages from roots where id=?', next.root).messages,
    1,
  )
  assert.equal(
    p.one('select root from tasks where id=?', next.parent).root,
    next.root,
  )
  assert.equal(
    p.one('select thread from events where task=? and author=?', id, 'owner')
      .thread,
    a,
  )
})

test('v16 upgrade recovers addressed profile fields and respects membership and earlier removal', (t) => {
  const { p, a, b, dir } = fixture(t)
  const owner = p.one('select owner from threads where id=?', a).owner
  const add = (thread: string, text: string) =>
    p.event(thread, null, 'owner', 'text', { text })
  add(a, 'ok DATBOI, your favourite food is pumpkin pie')
  add(b, 'ok DATBOI, your preferred fabric is navy wool')
  add(a, 'DATBOI: your preferred finish is matte')
  add(a, 'Your preferred finish is satin')
  p.db.exec('pragma user_version=16')
  const upgraded = new Pack(dir, p.id)
  t.after(() => upgraded.db.close())
  assert.deepEqual(
    upgraded.profileFacts(owner, '').map((f) => [f.field, f.value]),
    [['favorite food', 'pumpkin pie']],
  )
  assert.deepEqual(
    upgraded.profileFacts(
      p.one('select owner from threads where id=?', b).owner,
      '',
    ),
    [],
  )
  assert.equal(upgraded.one('select count(*) n from outbox').n, 0)
})

test('owner requests in one chat get independent allowances and explicit retry recovers an older exhausted job', (t) => {
  const { p, a, id, task } = fixture(t)
  p.run("update tasks set state='completed' where id=?", id)
  p.run('update roots set requests=? where id=?', limits.requests, task.root)
  const next = p.message(a, 'Open a pull request for the other issue')
  const run = p.claim()!
  assert.equal(run.id, next)
  assert.notEqual(run.root, task.root)
  p.reserve(run)
  const overlapping = p.message(a, 'Check another branch')
  assert.notEqual(p.one('select root from tasks where id=?', overlapping).root, run.root)
  p.run('update roots set requests=? where id=?', limits.requests, run.root)
  assert.equal(p.one('select request_limit from roots where id=?',run.root).request_limit,null)
  p.reserve(run)
  // The compute deadline still fences a long owner job; retry extends that allowance.
  p.run('update roots set ms=? where id=?',limits.computeMs,run.root)
  assert.throws(() => p.reserve(run), /allowance/)
  p.finish(run,'blocked')
  p.event(a,run.id,'system','error',{text:'Root job budget exhausted'})
  const overlappingRoot = p.one('select root from tasks where id=?', overlapping).root
  const budget = (root: string) => p.one('select requests, ms, budget_windows from roots where id=?', root)
  const originalBudget = budget(task.root)
  const overlappingBudget = budget(overlappingRoot)
  const exhaustedBudget = budget(run.root)
  assert.throws(() => p.tx(() => p.retry(run.id)), /Only the owner/)
  assert.deepEqual(budget(run.root), exhaustedBudget)
  assert.equal(p.one('select count(*) n from job_budget_renewals').n, 0)

  // The authenticated retry command passes this flag after checking access.
  p.tx(() => p.retry(run.id, true))
  assert.throws(() => p.tx(() => p.retry(run.id, true)))
  const resumed = p.claim()!
  assert.equal(resumed.id, run.id)
  assert.equal(resumed.root, run.root)
  p.reserve(resumed)
  assert.equal(budget(run.root).requests, limits.requests + 2)
  assert.equal(budget(run.root).budget_windows, 2)
  assert.deepEqual(budget(task.root), originalBudget)
  assert.deepEqual(budget(overlappingRoot), overlappingBudget)
})

test('v45 personal chat roots migrate with their usage, while background roots keep their limit', t => {
  const {dir,p,task,id} = fixture(t)
  const background = uuid()
  p.run("insert into roots(id,objective) values(?, 'Background job')", background)
  p.run('update roots set requests=29 where id=?',task.root)
  p.db.exec('alter table roots drop column request_limit; pragma user_version=45')
  p.db.close()
  const migrated = new Pack(dir,p.id)
  try {
    assert.equal(migrated.one('select request_limit from roots where id=?',background).request_limit,24)
    assert.equal(migrated.one('select request_limit from roots where id=?',task.root).request_limit,null)
    const run = migrated.claim()!
    assert.equal(run.id,id)
    migrated.reserve(run)
    assert.equal(migrated.one('select requests from roots where id=?',task.root).requests,30)
  } finally {migrated.db.close()}
})

test('Workshop owner choices apply to every teammate, not peer chats or other Packs', () => {
  const trait = 'pair recommendations with real action buttons'
  for (const agent_name of ['Dexter', 'Workshop Engineer', 'New teammate']) {
    const fields = { agent_name, workshop_owner_choices: 'yes' }
    assert.ok(instructions(fields, 'Role').includes(trait))
    assert.ok(!instructions(fields, 'Role', true).includes(trait))
    assert.ok(!instructions({ agent_name }, 'Role').includes(trait))
  }
})
