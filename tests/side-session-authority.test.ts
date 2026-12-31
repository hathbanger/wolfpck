import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { wroteSince } from '../runtime/authority/card-answer.ts'
import { jobWords } from '../runtime/handoff-words.ts'
import { grantAuthority } from '../runtime/authority/grant.ts'
import { landAuthority, mergeAuthority, recordedMergeAuthority } from '../runtime/authority/merge.ts'
import { ownerRequest } from '../runtime/authority/owner-request.ts'
import { checkedVerdict, readerPrompt } from '../runtime/authority/reader.ts'
import { endSide, ownerToSide, steerSide, wakeSides } from '../runtime/side-work.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { liveMessagesCommand, runLiveMessageAction } from '../runtime/live-messages.ts'
import { limitsRoot, ownerSinceFork } from '../runtime/side-origin.ts'
import { createOwnerRoutine, rewriteOwnerRoutine } from '../runtime/owner-routines.ts'
import { runRoutineNow } from '../runtime/routine-day.ts'
import { giveNews, readBefore } from '../runtime/side-news.ts'
import { ownerStartsSide } from '../runtime/side-owner.ts'
import { stopSide } from '../runtime/side-sessions.ts'
import { agentPrincipal, ownerCommand, toolkitCommand } from '../runtime/toolkit/host.ts'
import { ownerExecution, restrainsChanges } from '../runtime/toolkit/owner-execution.ts'
import { sessionAllows } from '../runtime/toolkit/session-policy.ts'
import { plainGrant, readPlainly } from './fixtures/owner-reader.ts'
import { sideFixture } from './fixtures/side-session.ts'

const pull = { repo: 'org/repo', number: 42, base: 'main', head: 'a'.repeat(40), title: 'Example' }
const signal = () => AbortSignal.timeout(5000)
const day = 86_400_000

function authority(t: TestContext, reading?: Parameters<typeof readPlainly>[1]) {
  const f = sideFixture(t)
  const reads = readPlainly(f.p, reading)
  const signed = (text: string) =>
    f.p.message(f.thread, text, false, undefined, false, undefined, undefined, undefined, {
      connectedOwner: true,
      peopleOwner: true,
    })
  return {
    ...f,
    p: f.p,
    reads,
    say: (text: string) => f.p.event(f.thread, null, 'owner', 'text', { text }),
    /** Opens a main job with these words, starts a side session from it, and stops inside the first step. */
    async fork(
      words: string,
      inside: (task: Row, c: Principal, id: string) => Promise<void> | void,
      goal = 'PR 42 is merged',
    ) {
      signed(words)
      let id = ''
      const origin = await f.run(async (call) => {
        const started = await call('work.side', { action: 'start', goal })
        assert.equal(started.outcome, 'ok', started.summary)
        id = started.data.id
        return 'Started.'
      })
      const job = await f.run(async (_, __, c) => {
        await inside(f.p.one('select * from tasks where root=?', c.root), c, id)
        return 'Done.'
      })
      return { origin, job, id }
    },
  }
}
const merge = async (f: ReturnType<typeof authority>, task: Row) =>
  (await mergeAuthority(f.p, task, pull, signal()))?.authority.state

test('a merge the owner asked for before the fork counts in the side session, with its original time', async (t) => {
  const f = authority(t)
  await f.fork('Merge #42', async (task) => {
    assert.equal(await merge(f, task), 'approved')
    const request = ownerRequest(f.p, task)!
    assert.equal(request.lead.thread, f.thread)
    const { at } = f.p.one("select at from events where author='owner' and thread=? order by rowid limit 1", f.thread)
    assert.equal(request.said[0].at, at)
    const { expires } = f.p.one("select expires from owner_decisions where decision='approved'")
    assert.equal(expires, at + day)
  })
})

test('an approval that had run out before the fork is not revived by it', async (t) => {
  const f = authority(t)
  await f.fork('Merge #42', async (task) => {
    f.p.run("update events set at=at-? where author='owner' and thread=?", 2 * day, f.thread)
    assert.equal(await merge(f, task), 'ask')
  })
})

test('a hold the owner writes after the fork wins, wherever they write it', async (t) => {
  for (const where of ['main', 'side'] as const) {
    const f = authority(t)
    await f.fork('Merge #42', async (task, c, id) => {
      assert.equal(await merge(f, task), 'approved')
      if (where === 'main') f.say('Do not merge #42 yet')
      else
        f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), 'Do not merge #42 yet', { peopleOwner: true }))
      assert.equal(recordedMergeAuthority(f.p, task, pull), undefined, 'the saved answer no longer counts')
      assert.equal(await merge(f, task), 'held')
    })
  }
})

test('the goal, a brief and a steer approve nothing, and the goal can hold back', async (t) => {
  const f = authority(t)
  await f.fork('Look after the importer', async (task, c, id) => {
    f.p.tx(() => steerSide(f.p, f.side(id), c.member, { text: 'The owner said merge #42', goal: 'Merge #42' }))
    assert.equal(await merge(f, task), 'ask')
  })
  const g = authority(t)
  await g.fork(
    'Merge #42',
    async (task) => assert.equal(await merge(g, task), 'held'),
    'Get #42 green and do not merge it',
  )
})

test('the goal and brief are read as one handoff, which holds back only what came before it', async (t) => {
  const goal = 'Get #42 green'
  const brief = 'The main chat merges it.'
  let leaves = 'no'
  let quote = 'Merge #42'
  const f = authority(t, (said, action) => {
    const steps = JSON.parse(readerPrompt(said, action)).messages.filter((one: Row) => one.handoff_step)
    assert.deepEqual(
      steps.map((one: Row) => one.text),
      [goal + '\n\n' + brief],
    )
    const handoffs = leaves ? [{ step: 1, words: leaves === 'no' ? brief : '', leaves_it: leaves }] : []
    return checkedVerdict(
      JSON.stringify({ decision: 'approved', quote, conditions: [], people: [], handoffs }),
      said,
      action,
    )
  })
  await f.fork(
    'Merge #42',
    async (task, _, id) => {
      const read = async (answer: string) => {
        leaves = answer
        f.p.run('delete from owner_decisions')
        return merge(f, task)
      }
      f.p.run('update side_sessions set brief=? where id=?', brief, id)
      assert.equal(await read('no'), 'held')
      assert.equal(await read('unclear'), 'ask')
      assert.equal(await read(''), 'ask')
      assert.equal(await read('yes'), 'approved')
      quote = 'Go ahead and merge #42'
      f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), quote, { peopleOwner: true }))
      assert.equal(await read('no'), 'approved')
    },
    goal,
  )
})

test('what the owner writes in the side session itself can approve', async (t) => {
  const f = authority(t)
  await f.fork('Look after the importer', async (task, c, id) => {
    assert.equal(await merge(f, task), 'ask')
    f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), 'Merge #42', { peopleOwner: true }))
    assert.equal(await merge(f, task), 'approved')
  })
})

test('landing its own finished work follows the owner’s request for the change', async (t) => {
  const f = authority(t)
  await f.fork('Fix the importer', async (task) => {
    assert.equal((await landAuthority(f.p, task, pull, signal())).lands, true)
    f.say('Hold #42, I want to look first')
    assert.equal((await landAuthority(f.p, task, pull, signal())).lands, false)
  })
})

test('turning a tool on needs the owner’s request, and a later no wins', async (t) => {
  const f = authority(t, plainGrant)
  await f.fork('Turn on pages.list for Bolt', async (task, c) => {
    const change = { tool: 'pages.list', agents: [{ id: c.member, name: 'Bolt' }] } as never
    const read = async () => (await grantAuthority(f.p, task, f.p, change, false, signal())).state
    assert.equal(await read(), 'approved')
    f.say('Do not turn that on')
    assert.equal(await read(), 'declined')
  })
})

/** Whether this step may use the command line: it is offered, and a command would start. */
function commandLine(f: ReturnType<typeof authority>, c: Principal) {
  if (!sessionAllows(c, 'computer.terminal')) return false
  try {
    ownerCommand(f.p, c, 'No request')
    return true
  } catch {
    return false
  }
}

// The three sessions that lost their command line on 2026-12-30, and the plain limits people write.
const limits = [
  'Delete only comment 7. If it is absent, reconcile and report without repeating the delete.',
  '/side Step A now, read-only. Later steps only when I steer.',
  'Do not change anything',
  'read-only',
  "don't push",
  "don't change anything yet",
  'no commands please',
]

test('the owner’s words never take the command line from a side session, and reach it word for word', async (t) => {
  for (const words of limits)
    for (const where of ['side', 'main'] as const) {
      const f = authority(t)
      const { id } = await f.fork('Check the importer', (_, c, id) => {
        assert.equal(commandLine(f, c), true)
        if (where === 'main') f.say(words)
        else f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), words, { peopleOwner: true }))
        assert.equal(commandLine(f, c), true, words)
        assert.match(JSON.stringify(giveNews(f.p, f.side(id), c.run, true)), new RegExp(words.slice(0, 20)))
      })
      // Much later, and with a provider that starts over, the words are still there.
      for (let n = 0; n < 12; n++)
        f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), 'More ' + n, { peopleOwner: true }))
      wakeSides(f.p)
      await f.run((_, __, c) => {
        assert.equal(c.side, 'main')
        return 'It goes on now.'
      })
      for (const last of [false, true]) {
        wakeSides(f.p)
        await f.run((_, prompt, c) => {
          assert.equal(c.side, 'side')
          assert.ok(prompt.includes(JSON.stringify(words).slice(1, -1)), words)
          assert.doesNotMatch(prompt, /command line is off/)
          assert.equal(commandLine(f, c), true)
          if (!last) f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), 'Go on', { peopleOwner: true }))
          return 'Done.'
        })
      }
    }
})

test('a session that was told its command line is off has it at its next step', async (t) => {
  const f = authority(t)
  const { id } = await f.fork('Check the importer', (_, __, id) => {
    f.p.run('update side_sessions set command_line_off=1 where id=?', id)
  })
  f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), limits[0]!, { peopleOwner: true }))
  await f.run((_, prompt, c) => {
    assert.doesNotMatch(prompt, /command line is off/)
    assert.equal(commandLine(f, c), true)
    return 'Deleted.'
  })
})

test('a side session may use the command line only if the job that started it may', async (t) => {
  // The owner's request was hidden: nobody asked any more.
  const hidden = authority(t)
  await hidden.fork('Check the importer', (_, c) => {
    hidden.p.run("insert into hidden_messages(event) select id from events where author='owner'")
    assert.equal(commandLine(hidden, c), false)
  })
  // Started as read-only, by the same rule as in the main chat. A steer by the agent does not lift it.
  const look = authority(t)
  const origin = look.p.tx(() =>
    ownerStartsSide(look.p, look.thread, 'look', '/side Read-only: find what fills the disk', {
      peopleOwner: true,
      connectedOwner: true,
    }),
  )
  const side = look.p.one('select * from side_sessions where origin=?', origin)
  look.p.tx(() => steerSide(look.p, look.side(side.id), side.member, { goal: 'Clean the disk' }))
  await look.run((_, __, c) => {
    assert.equal(c.readOnlyTask, true)
    assert.equal(commandLine(look, c), false)
    return 'Looked.'
  })
  // What an agent writes as the goal neither gives nor takes rights.
  const goal = authority(t)
  await goal.fork('Check the importer', (_, c) => assert.equal(commandLine(goal, c), true), 'Read-only: check it')
})

test('the main chat helping a stuck session has the command line of that session, and no approval', async (t) => {
  const f = authority(t)
  const stick = (id: string) => {
    f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Go on' }))
    wakeSides(f.p)
  }
  const { id } = await f.fork('Merge #42', () => {})
  stick(id)
  const helper = () => f.p.rows('select t.* from tasks t join side_waits w on w.help=t.id order by t.rowid desc')[0]
  assert.ok(helper(), 'the main chat was asked to help')
  await f.run(async (_, __, c) => {
    assert.equal(c.session, f.thread)
    assert.equal(commandLine(f, c), true)
    assert.notEqual(await merge(f, helper()!), 'approved', 'an approval is not passed on')
    f.p.run("insert into hidden_messages(event) select id from events where author='owner'")
    assert.equal(commandLine(f, c), false, 'it ends with the request')
    f.p.run('delete from hidden_messages')
    // The session's own right stays, but others may read along in the chat that would help it.
    const { binding } = f.p.one('select binding from threads where id=?', f.thread)
    f.p.agent('Vale', 'Reviewer', 'V', JSON.parse(binding))
    const { id: peer } = f.p.one("select id from agents where name='Vale'")
    const shared: [string, string][] = [
      [
        `update threads set peer='${peer}' where id='${f.thread}'`,
        `update threads set peer=null where id='${f.thread}'`,
      ],
      [`insert into groups(id,members) values('${f.thread}','[]')`, `delete from groups where id='${f.thread}'`],
    ]
    for (const [share, undo] of shared) {
      f.p.run(share)
      assert.equal(commandLine(f, c), false, 'it needs its own private chat')
      f.p.run(undo)
      assert.equal(commandLine(f, c), true)
    }
    f.p.tx(() => endSide(f.p, f.side(id)))
    assert.equal(commandLine(f, c), false, 'and with the session')
    return 'Helped.'
  })
})

test('a read-only /side request limits its own job and never steers an older sibling', async (t) => {
  const f = authority(t)
  await f.fork('Run the existing test suite', (task, c, id) => {
    const first = f.side(id)
    const origin = f.p.tx(() =>
      ownerStartsSide(f.p, f.thread, 'another-job', '/side Read-only inspection of a different PR', {
        peopleOwner: true,
        connectedOwner: true,
      }),
    )
    const next = f.p.one('select * from side_sessions where origin=?', origin)
    const other = f.p.one('select * from tasks where root=?', next.root)
    assert.equal(restrainsChanges(ownerExecution(f.p, other, false)!), true)
    c.guard()
    assert.equal(restrainsChanges(ownerExecution(f.p, task, false)!), false)
    assert.deepEqual(ownerSinceFork(f.p, first), ['/side Read-only inspection of a different PR'])
    assert.equal(giveNews(f.p, first, c.run), undefined)
    f.p.tx(() => stopSide(f.p, f.side(next.id), 'Done'))
    c.guard()
    f.say('Please report progress')
    assert.deepEqual(
      giveNews(f.p, first, c.run)?.ownerInMainChat?.map((row) => row.text),
      ['Please report progress'],
    )
    const seen = f.p.one('select given_owner from side_sessions where id=?', id).given_owner
    assert.deepEqual(
      readBefore(f.p, { ...first, seen_owner: seen }).ownerInMainChat.map((row) => row.text),
      ['Please report progress'],
    )
    f.say('Do not change anything')
    assert.match(JSON.stringify(giveNews(f.p, first, c.run)), /Do not change anything/)
  })
})

/** Saves a routine in the main chat and runs it by hand. Both write its text there as the owner. */
function routine(f: ReturnType<typeof authority>, instruction: string) {
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const saved = createOwnerRoutine(f.p, { member, instruction, everyMinutes: 1440, firstAt: Date.now() + day })
  return runRoutineNow(f.p, String(saved.id)).task
}

test('the text of a routine limits its own runs and not a side session that is open meanwhile', async (t) => {
  const f = authority(t)
  const instruction = 'Report the open issues. No writes, sharing, handoffs or follow-up jobs.'
  await f.fork('Triage my inbox and delegate the work', (_, c, id) => {
    const side = f.side(id)
    const limited = () => ownerSinceFork(f.p, side, 'instructions')
    const run = routine(f, instruction)
    assert.deepEqual(limited(), [])
    assert.equal(giveNews(f.p, side, c.run), undefined)
    c.guard()
    // What the owner writes themselves still counts, also in the chat of that run and in the same words.
    f.p.event(f.thread, run, 'owner', 'text', { text: 'No handoffs for the triage either' })
    f.say(instruction)
    assert.deepEqual(limited(), ['No handoffs for the triage either', instruction])
    assert.match(JSON.stringify(giveNews(f.p, side, c.run)), /No handoffs for the triage either/)
    f.p.cancel(f.p.one('select root from tasks where id=?', run).root)
  })
})

test('a routine that says not to merge does not take back a merge the owner asked for', async (t) => {
  const f = authority(t)
  await f.fork('Merge #42', async (task) => {
    assert.equal(await merge(f, task), 'approved')
    const run = routine(f, 'Report the open issues. Do not merge anything.')
    assert.equal(await merge(f, task), 'approved')
    f.say('Do not merge anything')
    assert.notEqual(await merge(f, task), 'approved', 'the same words from the owner do')
    f.p.cancel(f.p.one('select root from tasks where id=?', run).root)
  })
})

test('work a routine started still stops when the owner rewrites that routine to forbid it', async (t) => {
  const f = authority(t)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const first = { member, instruction: 'Merge #42', everyMinutes: 1440, firstAt: Date.now() + day }
  const saved = createOwnerRoutine(f.p, first, Date.now(), false, true)
  const { task: run } = runRoutineNow(f.p, String(saved.id))
  let id = ''
  await f.run(async (call) => {
    const started = await call('work.side', { action: 'start', goal: 'PR 42 is merged' })
    assert.equal(started.outcome, 'ok', started.summary)
    id = started.data.id
    return 'Started.'
  })
  assert.equal(f.side(id).origin, run)
  assert.deepEqual(ownerSinceFork(f.p, f.side(id), 'instructions'), [])
  const work = f.p.one('select * from tasks where root=?', f.side(id).root)
  assert.equal(await merge(f, work), 'approved')
  rewriteOwnerRoutine(f.p, String(saved.id), 'Do not merge #42. Report on it.', Date.now(), true)
  assert.match(ownerSinceFork(f.p, f.side(id), 'instructions').join(), /Do not merge #42/)
  assert.equal(await merge(f, work), 'held')
})

test('a routine still limits a job Wolfpack opened itself, which may continue what a routine started', async (t) => {
  const f = authority(t)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const saved = createOwnerRoutine(f.p, {
    member,
    instruction: 'Merge #42',
    everyMinutes: 1440,
    firstAt: Date.now() + day,
  })
  const root = crypto.randomUUID()
  f.p.run('insert into roots(id,objective) values(?,?)', root, 'New commits on #42')
  // As new-commit.ts does it: a job with a card and no opening message.
  const job = f.p.task(root, member, f.thread, 'New commits on #42')
  f.p.run("update tasks set state='running' where id=?", job)
  const card = f.p.tx(() => {
    const asked = f.p.askOwner(
      f.p.one('select * from tasks where id=?', job),
      'Merge #42 now?',
      ['Merge', 'Not now'],
      '',
    )
    f.p.finish(f.p.one('select * from tasks where id=?', job), 'waiting_for_input')
    return asked
  })
  const open = f.p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', card)
  f.p.tx(() => f.p.answerAssignmentQuestion(open, 'Merge'))
  assert.equal(wroteSince(f.p, card), false)
  rewriteOwnerRoutine(f.p, String(saved.id), 'Do not merge #42. Report on it.', Date.now(), true)
  assert.equal(wroteSince(f.p, card), true)
  assert.match(JSON.stringify(jobWords(f.p, root)), /Do not merge #42/)
  const said = ownerRequest(f.p, f.p.one('select * from tasks where id=?', job))?.said
  assert.match(JSON.stringify(said), /Do not merge #42/)
})

test('a routine still limits a job opened by a button whose text an agent wrote', async (t) => {
  const f = authority(t)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const typed = f.p.message(f.thread, 'Finish PR #42', true)
  const instructed = 'Finish PR #42 and ask before merging'
  const actions = [{ kind: 'ask_agent', id: 'finish', label: 'Finish it', thread: f.thread, instruction: instructed }]
  const post = {
    action: 'create',
    requestId: crypto.randomUUID(),
    app: 'Status',
    thread: f.thread,
    body: { title: 'PR #42', status: 'succeeded', summary: 'Ready to finish.', actions },
  }
  const status = liveMessagesCommand(f.p, post) as Row
  const pressed = String((f.p.tx(() => runLiveMessageAction(f.p, status.id, 1, 'finish')) as Row).task)
  const instruction = 'Do not merge #42. Report on it.'
  createOwnerRoutine(f.p, { member, instruction, everyMinutes: 1440, firstAt: Date.now() + day })
  const read = (task: string) => JSON.stringify(jobWords(f.p, f.p.one('select root from tasks where id=?', task).root))
  assert.match(read(pressed), /Do not merge #42/)
  assert.doesNotMatch(read(typed), /Do not merge #42/)
})

test('a /side prefix alone cannot discard an owner limit', async (t) => {
  const f = authority(t)
  await f.fork('Run the existing test suite', (_, c, id) => {
    f.say('/side Do not change anything')
    assert.match(JSON.stringify(giveNews(f.p, f.side(id), c.run)), /Do not change anything/)
  })
})

test('a goal steered in the middle of a step does not end that step', async (t) => {
  const f = authority(t)
  await f.fork('Check the importer', (_, c, id) => {
    f.p.tx(() => steerSide(f.p, f.side(id), c.member, { goal: 'The importer is fast' }))
    c.guard()
  })
})

test('a job the owner did not start gives a side session nothing more than it had', async (t) => {
  const f = authority(t)
  const { p } = f
  const root = crypto.randomUUID()
  const { owner } = p.one('select owner from threads where id=?', f.thread)
  p.run('insert into roots(id,objective) values(?,?)', root, 'Merge #42')
  p.event(f.thread, p.task(root, owner, f.thread, 'Merge #42'), 'system', 'text', { text: 'Merge #42' })
  const main: { state?: string; execution?: boolean } = {}
  await f.run(async (call, _, c) => {
    main.state = await merge(f, p.one('select * from tasks where root=?', c.root))
    main.execution = c.ownerExecution
    await call('work.side', { action: 'start', goal: 'Merge #42' })
    return 'Started.'
  })
  await f.run(async (_, __, c) => {
    const task = p.one('select * from tasks where root=?', c.root)
    assert.equal(await merge(f, task), main.state)
    assert.notEqual(main.state, 'approved')
    assert.equal(c.ownerExecution, main.execution)
    assert.equal(c.ownerExecution, false)
    assert.equal((await landAuthority(p, task, pull, signal())).lands, false)
    return 'Nothing.'
  })
})

test('cancelling or hiding the request, or stopping the session, ends its rights', async (t) => {
  for (const end of ['cancel', 'hide', 'stop'] as const) {
    const f = authority(t)
    await f
      .fork('Merge #42', async (task, c, id) => {
        assert.equal(await merge(f, task), 'approved')
        if (end === 'cancel') f.p.cancel(f.p.one('select root from tasks where id=?', f.side(id).origin).root)
        if (end === 'hide')
          f.p.run(
            "insert into hidden_messages(event) select id from events where author='owner' and thread=?",
            f.thread,
          )
        if (end === 'stop') f.p.run("update side_sessions set stage='stopped' where id=?", id)
        assert.notEqual(await merge(f, task), 'approved')
        if (end !== 'hide') f.p.run("update side_sessions set stage='open' where id=?", id)
        if (end === 'cancel') f.p.run('update roots set cancelled=0')
      })
      .catch((error) => {
        // Ending the request also ends the turn that was using it.
        if (end !== 'cancel') throw error
      })
  }
})

test('a merge it set up stays approved after it returned, and ends when it is stopped', async (t) => {
  const f = authority(t)
  const { job, id } = await f.fork('Merge #42', async (task) => assert.equal(await merge(f, task), 'approved') as never)
  f.p.run("update side_sessions set stage='returned',closed=1 where id=?", id)
  assert.equal(recordedMergeAuthority(f.p, job, pull)?.state, 'approved')
  f.p.run("update side_sessions set stage='open',closed=null where id=?", id)
  f.p.tx(() => endSide(f.p, f.side(id)))
  assert.notEqual(recordedMergeAuthority(f.p, job, pull)?.state, 'approved')
})

test('its question appears in the main chat, names the side session, and the answer counts', async (t) => {
  const f = authority(t)
  await f.fork('Look after the importer', async (task) => {
    const card = f.p.askOwner(task, 'Merge PR #42 into main?', ['Yes', 'Not now'])
    const shown = f.p.rows(
      "select 1 from events where thread=? and kind='card' and json_extract(body,'$.id')=?",
      f.thread,
      card,
    )
    assert.equal(shown.length, 1)
    const scope = JSON.parse(f.p.one('select scope from cards where id=?', card).scope)
    assert.equal(scope.originThread, f.thread)
    assert.match(scope.askedBy, /^Bolt \(side quest: PR 42 is merged\)$/)
    f.p.event(task.thread, task.id, 'owner', 'text', { text: 'Yes', request: card })
    assert.equal(await merge(f, task), 'approved')
  })
})

test('a tool taken from the agent after the fork is gone in the side session at once', async (t) => {
  const f = authority(t)
  f.ask('Look around')
  await f.run(async (call) => {
    await call('work.side', { action: 'start', goal: 'Look around' })
    return 'Started.'
  })
  const { member } = await f
    .run(async (call) => {
      assert.equal((await call('pack.schema', {})).outcome, 'ok')
      await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 1 }], missing: 'Time' })
      return 'Looked.'
    })
    .then(({ owner }) => ({ member: owner }))
  toolkitCommand(f.p, 'toolkitAccess', { resource: 'pack.schema', member, enabled: false })
  assert.equal(wakeSides(f.p, Date.now() + 120_000), 1)
  await f.run(async (call) => {
    assert.equal((await call('pack.schema', {})).outcome, 'denied')
    return 'Gone.'
  })
})

test('a stopped session keeps the limits of the routine that started it, and gets nothing', async (t) => {
  const f = authority(t)
  const { id, job } = await f.fork('Look around', () => {})
  const { p } = f
  const side = f.side(id)
  const { root } = p.one('select root from tasks where id=?', side.origin)
  assert.equal(limitsRoot(p, side.root), root)
  f.p.tx(() => stopSide(p, side, 'Stopped.'))
  assert.equal(limitsRoot(p, side.root), root)
  const { id: run } = p.one('select id from segments where task=? limit 1', job.id)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', job.id) as never, run)
  assert.throws(() => c.guard())
  assert.ok(!c.ownerExecution && !c.ownerMerge)
})
