import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { AccountSignedOut, accountSignInNeeded, IncompleteAccountTurn } from '../runtime/account-errors.ts'
import { finishOwnerGoalTurn, goalForTask, registerOwnerGoal, selfCheckLimit } from '../runtime/durable-goals.ts'
import { Engine } from '../runtime/engine.ts'
import { noteStop, resumeLimits, resumeNow, resumeStopped, type StopCause } from '../runtime/run-stops.ts'
import { rememberSources } from '../runtime/source-context.ts'
import { JobBudgetError } from '../runtime/store.ts'
import { noteSubscriptionQuota, setRecoveryPolicy } from '../runtime/subscription-recovery.ts'
import { tempPack } from './fixtures/pack.ts'

const minute = 60_000
const hour = 60 * minute
const codex = { provider: 'codex-account', model: 'gpt-6.2-sol' } as const
type Turn = (input: any) => Promise<any>

function fixture(
  t: TestContext,
  { binding, text = 'Ship the importer' }: { binding?: typeof codex; text?: string } = {},
) {
  const pack = tempPack(t, { agents: ['Bolt'], ...(binding && { binding }) })
  const thread = pack.threads.Bolt
  const id = pack.p.tx(() => {
    const id = pack.p.message(thread, text)
    registerOwnerGoal(pack.p, id, text)
    return id
  })
  const { root, owner } = pack.p.one('select root,owner from tasks where id=?', id)
  const task = () => pack.p.one('select * from tasks where id=?', id)
  const claim = () => {
    const row = pack.p.claim()!
    assert.equal(row?.id, id)
    return row
  }
  const segment = () => {
    const run = randomUUID()
    pack.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
    return run
  }
  return {
    pack,
    get p() {
      return pack.p
    },
    id,
    root: root as string,
    owner: owner as string,
    thread,
    task,
    state: () => task().state as string,
    claim,
    segment,
    // One attempt through the real engine. The model is the function given.
    run: (turn: Turn) =>
      new Engine(new Set([pack.p]), async () => ({ type: 'application/json', content: '{}' }), turn as never, {
        available: () => false,
        turn: (async () => assert.fail('No live account may be used')) as never,
        plainTurn: turn as never,
      }).run(pack.p, claim(), new AbortController()),
    stop(cause: StopCause, to = 'blocked') {
      const row = claim()
      pack.p.finish(row, to)
      noteStop(pack.p, row, cause)
    },
    activity(tool: string, outcome: string) {
      const invocation = randomUUID()
      pack.p.run(
        `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
          values(?,'agent',?,'default',?,?,?,?,'fixture',0,?,null,?)`,
        invocation,
        owner,
        thread,
        pack.p.rows('select id from segments where task=? order by rowid desc limit 1', id)[0]?.id ?? segment(),
        root,
        tool,
        Date.now(),
        outcome,
      )
      return invocation
    },
    later: (ms = hour) => resumeStopped(pack.p, Date.now() + ms),
    errors: () =>
      pack.p
        .rows("select body from events where task=? and kind='error' order by rowid", id)
        .map((e) => JSON.parse(e.body)),
  }
}

const reply = (text: string) => async (input: any) => {
  const id = randomUUID()
  input.reserve?.()
  input.opened?.(id, id)
  return { id, text, file: null, leaf: null, draft: undefined, usage: undefined }
}

test('a job waits while ChatGPT is signed out and continues by itself after sign-in', async (t) => {
  const f = fixture(t, { binding: codex })
  const signedOut = async () => {
    throw new AccountSignedOut('codex-account', accountSignInNeeded)
  }
  await f.run(signedOut)
  assert.equal(f.state(), 'blocked')
  assert.equal(f.errors()[0].cause, 'signed-out')
  assert.match(f.errors()[0].text, /continues by itself once you sign in/)
  assert.equal(f.later(minute), 0, 'the sign-in was only just lost')
  assert.equal(f.later(6 * minute), 1)
  f.p.run('update subscription_quota_cooldowns set until=0')
  await f.run(signedOut)
  assert.equal(f.state(), 'blocked')
  assert.equal(f.errors().length, 1, 'checking again does not post the same notice again')
  assert.equal(f.later(6 * minute), 0, 'each check waits longer than the last')
  assert.equal(f.later(11 * minute), 1)
  f.p.run('update subscription_quota_cooldowns set until=0')
  await f.run(reply('The importer is live.'))
  assert.equal(f.state(), 'completed')
  assert.equal(f.p.one('select count(*) n from tasks where root=?', f.root).n, 1)
})

test('a job signed out part way moves to an allowed backup with what it already did', async (t) => {
  const f = fixture(t, { binding: codex })
  const backup = { provider: 'ollama', model: 'fixture' } as const
  setRecoveryPolicy(f.p, f.owner, { primary: codex, chat: [backup], work: [backup] })
  await f.run(async (input: any) => {
    input.reserve()
    input.opened(randomUUID())
    f.activity('github.issue_update', 'ok')
    throw new AccountSignedOut('codex-account', accountSignInNeeded)
  })
  assert.equal(f.state(), 'queued')
  assert.deepEqual(f.errors(), [])
  let prompt = ''
  await f.run(async (input: any) => {
    prompt = input.prompt
    return reply('Done.')(input)
  })
  assert.match(prompt, /github\.issue_update/)
  assert.match(prompt, /do not repeat a completed write/)
  assert.equal(f.state(), 'completed')
})

test('a job over its plan limit waits for the reset, not for a person', (t) => {
  const f = fixture(t, { binding: codex })
  f.stop('usage-limit')
  f.p.run('insert into subscription_quota_cooldowns values(?,?,?)', f.owner, codex.provider, Date.now() + 72 * hour)
  assert.equal(f.later(71 * hour), 0)
  assert.equal(f.later(73 * hour), 1)
  assert.equal(f.state(), 'queued')
})

test('a shared chat job that never started is retried, but one that had started is left alone', (t) => {
  const f = fixture(t)
  f.p.run('insert into groups(id) values(?)', f.thread)
  f.stop('provider')
  assert.equal(f.later(), 1)
  f.segment()
  f.stop('provider')
  assert.equal(f.later(5 * hour), 0)
})

test('waiting for sign-in ends after two days', (t) => {
  const f = fixture(t, { binding: codex })
  f.stop('signed-out')
  assert.equal(f.later(49 * hour), 0)
  assert.equal(f.state(), 'blocked')
})

test('a used allowance is renewed only while the job keeps finishing steps', (t) => {
  const f = fixture(t)
  for (let i = 0; i < resumeLimits.allowance; i++) {
    f.activity('source.read', 'ok')
    f.stop('allowance')
    assert.equal(f.later(5 * hour), 1)
    assert.equal(f.state(), 'queued')
  }
  f.activity('source.read', 'ok')
  f.stop('allowance')
  assert.equal(f.later(5 * hour), 0, 'the number of renewals is capped')

  const idle = fixture(t)
  idle.stop('allowance')
  assert.equal(idle.later(), 1)
  idle.stop('allowance')
  assert.equal(idle.later(5 * hour), 0, 'an allowance that finished nothing is not followed by another')
  assert.equal(idle.state(), 'blocked')
})

test('the engine says why a job that got nowhere will not continue', async (t) => {
  const f = fixture(t)
  const spent = async () => {
    throw new JobBudgetError()
  }
  await f.run(spent)
  assert.match(f.errors()[0].text, /Wolfpack will continue it shortly/)
  assert.doesNotMatch(f.errors()[0].text, /Continue it with a fresh allowance/)
  assert.equal(f.later(), 1)
  await f.run(spent)
  assert.match(f.errors()[1].text, /finished no further step\. It now waits for you/)
  assert.match(f.errors()[1].text, /Continue it with a fresh allowance/)
  assert.equal(f.later(5 * hour), 0)
})

test('a dropped model connection is retried with growing pauses, then stops', async (t) => {
  const f = fixture(t)
  for (let i = 0; i < resumeLimits.provider; i++) {
    await f.run(async () => {
      throw new IncompleteAccountTurn('Any wording at all.')
    })
    assert.equal(f.later(minute * 4 ** i - 5000), 0)
    assert.equal(f.later(minute * 4 ** i + 5000), 1)
  }
  await f.run(async () => {
    throw new IncompleteAccountTurn('Any wording at all.')
  })
  assert.equal(f.later(5 * hour), 0)
})

test('an error is not retried because its words look like a dropped connection', async (t) => {
  const f = fixture(t)
  await f.run(async () => {
    throw Error('Codex stopped before returning a complete reply. Retry the task.')
  })
  assert.equal(f.later(), 0)
  assert.equal(f.state(), 'blocked')
})

test('a cancelled, paused or answered job is never resumed', (t) => {
  const changes: [string, (f: ReturnType<typeof fixture>) => void][] = [
    ['cancelled', (f) => f.p.cancel(f.root)],
    ['paused Pack', (f) => f.p.run('update pack set paused=1')],
    ['paused task', (f) => f.p.tx(() => f.p.setTaskPaused(f.id, true))],
    ['owner wrote', (f) => f.p.event(f.thread, null, 'owner', 'text', { text: 'Stop.' })],
    [
      'open approval',
      (f) =>
        f.p.run(
          "insert into operations(id,task,kind,args,state) values(?,?,'test','{}','pending')",
          randomUUID(),
          f.id,
        ),
    ],
    ['uncheckable write', (f) => f.activity('desktop.app', 'unknown')],
  ]
  for (const cause of ['provider', 'allowance', 'signed-out', 'usage-limit'] as const)
    for (const [name, change] of changes) {
      const f = fixture(t)
      f.stop(cause)
      change(f)
      assert.equal(f.later(), 0, name + ' after ' + cause)
      assert.notEqual(f.state(), 'queued', name)
    }
  const f = fixture(t)
  f.p.run('update pack set paused=0')
  const row = f.claim()
  f.p.run('update pack set paused=1')
  f.p.finish(row, 'interrupted')
  noteStop(f.p, row, 'provider')
  f.p.run('update pack set paused=0')
  assert.equal(f.later(), 0, 'a run the owner paused stays stopped after the Pack starts again')
})

test('a pause or cancel asked for during a run also stops an immediate restart', (t) => {
  for (const change of ['pause', 'cancel']) {
    const f = fixture(t)
    const row = f.claim()
    if (change === 'pause') f.p.run('insert into task_pauses(task) values(?)', f.id)
    else f.p.run('update roots set cancelled=1 where id=?', f.root)
    assert.equal(resumeNow(f.p, row, 'sources-changed'), false, change)
  }
})

test('a source that changes mid-run starts the job again, unless the request itself is out of date', async (t) => {
  const setup = () => {
    const f = fixture(t)
    f.p.run("insert into knowledge_docs(id,name,head,inode,stamp,active) values('doc','Plan.md','v2','1','1',1)")
    return f
  }
  const { SourcesChanged } = await import('../runtime/source-context.ts')
  const changed = async () => {
    throw new SourcesChanged('Any wording.')
  }
  const f = setup()
  await f.run(changed)
  assert.equal(f.state(), 'queued')
  assert.deepEqual(f.errors(), [])
  await f.run(changed)
  await f.run(changed)
  assert.equal(f.state(), 'blocked', 'two restarts are the limit')

  const old = setup()
  rememberSources(old.p, old.id, [{ id: 'doc', version: 'v1', name: 'Plan.md' }])
  await old.run(changed)
  assert.equal(old.state(), 'blocked')
  assert.match(old.errors()[0].text, /earlier version of “Plan\.md”/)
})

test('a goal goes back for exactly the proof that is missing, then ends with a plain statement', async (t) => {
  const f = fixture(t, { text: '/goal Confirm the importer is live.' })
  const prompts: string[] = []
  const turn = async (input: any) => {
    if (input.instructions?.includes('independent completion assessor')) {
      await input.request('{}')
      return {
        id: 'assessor',
        text: JSON.stringify({
          verdict: 'waiting',
          evidence: [],
          missing: 'Nothing shows the importer answering in production',
          check: 'Open the live health page',
        }),
        file: null,
        leaf: null,
      }
    }
    prompts.push(input.prompt)
    return reply('I believe it is live.')(input)
  }
  for (let i = 0; i <= selfCheckLimit; i++) await f.run(turn)
  assert.equal(f.state(), 'blocked')
  assert.match(prompts[1], /Nothing shows the importer answering in production/)
  const [stop] = f.errors()
  assert.match(
    stop.text,
    /Unproven: Nothing shows the importer answering in production\. Next step: Open the live health page\./,
  )
  assert.doesNotMatch(stop.text, /\/goal/)
  assert.equal(goalForTask(f.p, f.id)?.state, 'waiting')
  assert.equal(f.later(5 * hour), 0, 'an unproven goal is not retried in a loop')
})

test('a goal whose proof is fetched on the second look completes', async (t) => {
  const f = fixture(t, { text: '/goal Confirm the importer is live.' })
  let reviews = 0
  const turn = async (input: any) => {
    if (input.instructions?.includes('independent completion assessor')) {
      await input.request('{}')
      const text =
        ++reviews === 1 ? { verdict: 'waiting', evidence: [], missing: 'No reading' } : { verdict: 'met', evidence: [] }
      return { id: 'assessor', text: JSON.stringify(text), file: null, leaf: null }
    }
    return reply('The health page reads ok.')(input)
  }
  await f.run(turn)
  assert.equal(f.state(), 'queued')
  await f.run(turn)
  assert.equal(f.state(), 'completed')
  assert.deepEqual(f.errors(), [])
  assert.equal(finishOwnerGoalTurn(f.p, f.id), 'completed')
})

test('only a sign-out of the plan in use cools that plan down', (t) => {
  const f = fixture(t)
  const claude = { provider: 'claude-code', model: 'claude-opus-5-6' } as const
  const lost = new AccountSignedOut('claude-code', 'Sign in to Claude Code on the Wolfpack host, then try again.')
  assert.equal(noteSubscriptionQuota(f.p, f.owner, codex, lost), false)
  assert.equal(noteSubscriptionQuota(f.p, f.owner, claude, lost), true)
})
