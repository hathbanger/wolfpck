import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { grantAuthority } from '../runtime/authority/grant.ts'
import { landAuthority, mergeAuthority, recordedMergeAuthority } from '../runtime/authority/merge.ts'
import { ownerRequest } from '../runtime/authority/owner-request.ts'
import { checkedVerdict, readerPrompt } from '../runtime/authority/reader.ts'
import { endSide, ownerToSide, steerSide, wakeSides } from '../runtime/side-work.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { limitsRoot, ownerSinceFork } from '../runtime/side-origin.ts'
import { giveNews, readBefore } from '../runtime/side-news.ts'
import { ownerStartsSide } from '../runtime/side-owner.ts'
import { commandLineLosses, stopSide } from '../runtime/side-sessions.ts'
import { agentPrincipal, toolkitCommand } from '../runtime/toolkit/host.ts'
import { ownerExecution, restrainsChanges } from '../runtime/toolkit/owner-execution.ts'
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

test('the command line works for the owner’s request, and stops at their first limit', async (t) => {
  const f = authority(t)
  await f.fork('Check the importer', (task, c) => {
    assert.equal(c.ownerExecution, true)
    f.say('How is the weather?')
    c.guard()
    f.say('Do not change anything')
    assert.throws(() => c.guard(), /request behind this assignment changed/)
    assert.match(ownerExecution(f.p, task, false)!.answers.join(), /Do not change anything/)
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
    assert.throws(() => c.guard(), /request behind this assignment changed/)
  })
})

test('a /side prefix alone cannot discard an owner limit', async (t) => {
  const f = authority(t)
  await f.fork('Run the existing test suite', (_, c) => {
    f.say('/side Do not change anything')
    assert.throws(() => c.guard(), /request behind this assignment changed/)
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
    assert.match(scope.askedBy, /^Bolt \(side session: PR 42 is merged\)$/)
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

test('the first owner message that takes the command line away is named to the agent and counted once', async (t) => {
  const f = authority(t)
  const { id } = await f.fork('Check the importer', () => {})
  f.p.event(f.thread, null, 'owner', 'text', { text: 'Do not change the logo' })
  f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Go on' }))
  assert.equal(wakeSides(f.p), 1)
  await f.run(() => 'It was stuck, and goes on now.')
  await f.run((_, prompt) => {
    assert.match(prompt, /command line is off[^.]*owner message[^.]*Do not change the logo/)
    assert.match(prompt, /use github\.pr/)
    return 'I use the other tools.'
  })
  assert.deepEqual({ ...commandLineLosses(f.p) }, { sessions: 1, commandLineOff: 1 })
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
