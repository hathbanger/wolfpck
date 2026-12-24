import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import {
  continueLimits,
  continueStoppedWork,
  noteTerminalCommand,
  repeatsCutOffCommand,
  selfContinueContext,
} from '../runtime/self-continue.ts'
import { tempPack } from './fixtures/pack.ts'

const hour = 3600000

function fixture(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Bolt'] })
  const thread = threads.Bolt
  const id = p.message(thread, 'Ship the importer')
  const root = p.one('select root from tasks where id=?', id).root as string
  const state = () => p.one('select state from tasks where id=?', id).state as string
  const stop = (body: Record<string, unknown>, to = 'blocked') => {
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", id)
    p.event(thread, id, 'system', 'error', body)
    p.run('update tasks set state=? where id=?', to, id)
  }
  const spent = () =>
    stop({
      budgetLimit: true,
      budgetEpoch: p.one('select epoch+1 e from tasks where id=?', id).e,
      text: 'This task reached its model-call or runtime budget.',
    })
  const activity = (tool: string, outcome: string, at = Date.now()) => {
    const invocation = randomUUID()
    const { owner } = p.one('select owner from tasks where id=?', id)
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence)
        values(?,'agent',?,?,?,?,?,?,'Host terminal',1,?,?,'[]')`,
      invocation,
      owner,
      owner,
      thread,
      randomUUID(),
      root,
      tool,
      at,
      outcome,
    )
    return invocation
  }
  const cutOff = (tool = 'computer.terminal') => activity(tool, 'unknown')
  return {
    p,
    thread,
    id,
    root,
    state,
    stop,
    spent,
    activity,
    cutOff,
    later: (ms = hour) => continueStoppedWork(p, Date.now() + ms),
  }
}
type Fixture = ReturnType<typeof fixture>

test('a job that used its allowance continues by itself a fixed number of times', (t) => {
  const f = fixture(t)
  for (let i = 0; i < continueLimits.allowance; i++) {
    f.spent()
    assert.equal(f.later(5 * hour), 1)
    assert.equal(f.state(), 'queued')
    assert.match(selfContinueContext(f.p, f.id), /do not repeat it/)
  }
  assert.equal(
    f.p.one('select budget_windows from roots where id=?', f.root).budget_windows,
    1 + continueLimits.allowance,
  )
  f.spent()
  assert.equal(f.later(5 * hour), 0)
  assert.equal(f.state(), 'blocked')
})

test('a dropped model connection is retried after a pause, and a newer owner message replaces the note', (t) => {
  const f = fixture(t)
  f.stop({ text: 'Codex stopped before returning a complete reply. Retry the task.' })
  assert.equal(f.later(0), 0)
  assert.equal(f.later(), 1)
  assert.match(selfContinueContext(f.p, f.id), /provider stopped/)
  f.p.event(f.thread, f.id, 'owner', 'text', { text: 'Use the smaller file' })
  f.p.run("update events set at=at+? where task=? and author='owner'", 2 * hour, f.id)
  assert.equal(selfContinueContext(f.p, f.id), '')
})

test('a cut-off command is inspected before the job goes on', (t) => {
  const f = fixture(t)
  f.stop({ text: 'This operation was aborted' }, 'interrupted')
  const deploy = { command: 'wolfpackctl', args: ['deploy'] }
  noteTerminalCommand(f.p, f.cutOff(), f.root, deploy)
  assert.equal(repeatsCutOffCommand(f.p, f.root, deploy), false)
  assert.equal(f.later(), 1)
  assert.equal(f.state(), 'queued')
  assert.match(selfContinueContext(f.p, f.id), /its result is unknown/)
  assert.equal(repeatsCutOffCommand(f.p, f.root, deploy), true)
  assert.equal(repeatsCutOffCommand(f.p, f.root, { command: 'launchctl', args: ['list'] }), false)
  f.activity('computer.terminal', 'ok', Date.now() + 2 * hour)
  assert.equal(repeatsCutOffCommand(f.p, f.root, deploy), false)
})

test('stops that need the owner stay stopped', (t) => {
  const changes: ((f: Fixture) => void)[] = [
    (f) => f.stop({ text: 'GitHub denied this push.' }),
    (f) => {
      f.cutOff()
      f.stop({ text: 'GitHub denied this push.' })
    },
    (f) => {
      f.spent()
      f.p.event(f.thread, null, 'owner', 'text', { text: 'Stop. Do not ship the importer anymore.' })
    },
    (f) => {
      f.spent()
      f.cutOff('desktop.app')
    },
    (f) => {
      f.spent()
      f.p.run("insert into operations(id,task,kind,args,state) values(?,?,'test','{}','pending')", randomUUID(), f.id)
    },
    (f) => {
      f.spent()
      f.p.run('update roots set cancelled=1 where id=?', f.root)
    },
  ]
  for (const change of changes) {
    const f = fixture(t)
    change(f)
    assert.equal(f.later(), 0)
    assert.equal(f.state(), 'blocked')
  }
  const old = fixture(t)
  old.spent()
  assert.equal(old.later(7 * hour), 0)
})
