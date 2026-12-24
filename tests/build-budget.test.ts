import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { roundTick, setGroupFormat } from '../runtime/group-room.ts'
import { NativeSubscriptionQuotaError } from '../runtime/provider-errors.ts'
import { Pack } from '../runtime/store.ts'
import { setRecoveryPolicy } from '../runtime/subscription-recovery.ts'
import { failTurn } from '../runtime/turn/failure.ts'

function building(t: test.TestContext, format = 'build') {
  const dir = mkdtempSync(join(tmpdir(), 'wp-budget-'))
  const p = new Pack(dir, randomUUID(), 'Budget Pack')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.db.exec('pragma foreign_keys=off')
  const ids = ['Bolt', 'Dibs', 'Tally'].map((name) => {
    const id = randomUUID()
    p.run("insert into agents(id,name,role,avatar) values(?,?,'Builds.','B')", id, name)
    return id
  })
  const thread = randomUUID()
  p.run('insert into threads(id,owner,peer) values(?,?,null)', thread, ids[0])
  p.run('insert into groups(id,members) values(?,?)', thread, JSON.stringify(ids))
  setGroupFormat(p, thread, format)
  const first = p.message(thread, 'Build the PRD')
  const left = (task: string) =>
    Number(
      p.one(
        'select r.budget_windows*r.request_limit-r.requests n from roots r join tasks t on t.root=r.id where t.id=?',
        task,
      ).n,
    )
  const run = (task: string) => {
    p.run("update tasks set state='running',started=? where id=?", Date.now(), task)
    return p.one('select * from tasks where id=?', task)
  }
  const next = (task: ReturnType<typeof run>) => {
    p.finish(task, 'completed')
    roundTick(p)
    return p.one("select id from tasks where thread=? and state='queued'", thread).id as string
  }
  const spend = (task: ReturnType<typeof run>, n: number) => {
    for (let i = 0; i < n; i++) p.reserve(task, true)
  }
  return { p, ids, thread, first, left, run, next, spend }
}

test('each Build turn starts with the request allowance planning had, and names the limit when it runs out', (t) => {
  const { first, left, run, next, spend, p } = building(t)
  assert.equal(left(first), 24)
  const planning = run(first)
  spend(planning, 22)
  const cycle = next(planning)
  assert.equal(left(cycle), 24)
  const builder = run(cycle)
  spend(builder, 24)
  assert.throws(() => p.reserve(builder, true), /used 46 of its 46 model requests\. Continue it with a fresh allowance/)
  p.run('update roots set request_limit=999,ms=3600000 where id=?', builder.root)
  assert.throws(() => p.reserve(builder, true), /used its 60 minutes of runtime\. Continue/)
})

test('other group formats still share one request allowance across turns', (t) => {
  const { first, left, run, next, spend } = building(t, 'roundtable')
  const turn = run(first)
  spend(turn, 20)
  assert.equal(left(next(turn)), 4)
})

test('a Build turn moved to another model at a usage limit gets a full allowance', (t) => {
  const { p, ids, thread, first, left, run, spend } = building(t)
  const binding = { provider: 'codex-account', model: 'gpt-6.2-astra' }
  setRecoveryPolicy(p, ids[0], {
    primary: binding,
    chat: [],
    work: [{ provider: 'claude-code', model: 'claude-opus-5-6' }],
  })
  const planning = run(first)
  spend(planning, 23)
  failTurn(
    { engine: {}, controller: new AbortController(), p, t: planning } as any,
    { live: { binding, suspended: false }, ch: { id: thread }, preferred: binding } as any,
    new NativeSubscriptionQuotaError('codex-account'),
  )
  assert.equal(p.one('select state from tasks where id=?', first).state, 'queued')
  assert.equal(left(first), 24)
})
