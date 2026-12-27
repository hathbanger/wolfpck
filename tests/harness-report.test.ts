import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { harnessReport, reportMarkdown } from '../scripts/harness-report.ts'

test('the harness report counts outcomes by cause and leaves private text out', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-harness-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = randomUUID()
  const p = new Pack(join(root, 'packs'), id, 'Fixture')
  mkdirSync(join(root, 'packs', randomUUID()))
  const now = Date.now()
  const call = (
    tool: string,
    outcome: string,
    detail?: string,
    options: { run?: string; scope?: string; at?: number } = {},
  ) => {
    const invocation = randomUUID()
    p.run(
      "insert into kit_activity(id,actor,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent','default','s',?,'r',?,'core',1,?,?)",
      invocation,
      options.run ?? 'run-1',
      tool,
      options.at ?? now - 1000,
      outcome,
    )
    if (detail) p.run("insert into toolkit_failures(invocation,kind,detail) values(?,'runtime',?)", invocation, detail)
    if (options.scope) p.run('insert into dexter_scopes values(?,?)', invocation, options.scope)
  }
  p.run('create table if not exists dexter_scopes(invocation text primary key, scope text not null)')
  call('source.read', 'ok')
  call('source.read', 'cancelled')
  call('source.read', 'ok', undefined, { at: now - 20 * 86_400_000 })
  call('workspace.edit', 'ok')
  call('workspace.edit', 'failed', 'The patch does not match private-file.ts')
  call(
    'github.watch',
    'failed',
    'Correct github.watch input (dependency exceeds the limit of 420 characters (sent 500). task expects UUID)',
  )
  call(
    'github.pull_request',
    'failed',
    'Provider unavailable. Inspect the source, runtime, or provider settings and retry.',
  )
  call(
    'github.pull_request',
    'failed',
    'github.pull_request hit an internal Wolfpack error (TypeError). Continue another way.',
  )
  call(
    'github.pull_request',
    'limited',
    'GitHub is temporarily refusing requests because the connected account reached its request limit. Wait a few minutes.',
  )
  call('github.repository', 'denied', 'GitHub denied this read for example/private-repo.')
  for (const run of ['run-1', 'run-1', 'run-2'])
    call('computer.run', 'failed', 'private command output', { run, scope: 'same' })
  const check = (member: string, at: number, files = 'tree-1') => {
    const invocation = randomUUID()
    p.run(
      "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome) values(?,'agent',?,'default','s','run-3','r2','computer.run','core',1,?,?,'ok')",
      invocation,
      member,
      at,
      at + 1,
    )
    p.run("insert into check_receipts values(?,'npm test','/private-project','passed',?)", invocation, files)
  }
  const [a, b] = ['A', 'B'].map((name) => {
    const thread = p.agent(name, name, name, { provider: 'ollama', model: 'fixture' })
    return p.one('select owner from threads where id=?', thread).owner
  })
  check(a, now - 500)
  check(a, now - 400)
  check(b, now - 300)
  check(b, now - 200, 'tree-2')
  const lead = p.message(p.one('select id from threads where owner=?', a).id, 'Private request')
  const [first, second] = p
    .rows("select id from kit_activity where run='run-3' order by at limit 2")
    .map((row) => row.id)
  p.run("insert into outside_effects values(?,?,'publish','[]',0)", first, lead)
  p.run('insert into outside_effects values(?,?,\'publish\',\'["github","web"]\',1)', second, lead)
  p.run("insert into outside_asks values(?,?,'publish','[]',1,?)", first, lead, now - 300)
  p.run("insert into outside_asks values(?,?,'publish','[]',0,?)", second, lead, now - 200)
  p.db.close()

  const report = harnessReport(root, { now })
  assert.deepEqual(report.asks, { actions: 2, alreadyRequested: 1, jobsAsked: 1 })
  assert.equal(report.packs, 1)
  assert.deepEqual(report.skipped, ['no Pack database'])
  assert.equal(report.calls, 16)
  assert.deepEqual(report.checks, { recorded: 4, passed: 4, rerunByTeammate: 1 })
  assert.equal(report.failed, 9)
  assert.deepEqual(report.rejectedInputs.fields, {
    'github.watch dependency: exceeds the limit of 420 characters': 1,
    'github.watch task: expects UUID': 1,
  })
  assert.equal(report.rejectedInputs.total, 1)
  assert.deepEqual(report.effects, {
    publish: { total: 2, afterOutside: 1, direct: 1, sources: { github: 1, web: 1 } },
  })
  assert.deepEqual(report.unexplained, { total: 2, tools: { 'github.pull_request': 2 } })
  assert.deepEqual(report.edits, { total: 2, ok: 1, notOkPercent: 50 })
  assert.deepEqual(report.repeatedFailures, { fingerprinted: 3, repeated: 1, percent: 33.3 })
  assert.deepEqual(report.github, { limited: 1, accessDenied: 1 })
  assert.equal(harnessReport(root, { now, days: 30 }).calls, 17)
  assert.doesNotMatch(JSON.stringify(report) + reportMarkdown(report), /private/)
})

test('tokens per finished job include the work of teammates and of jobs that did not finish', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-harness-jobs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Fixture')
  const now = Date.now()
  const thread = p.agent('Lead', 'Helper', 'L', { provider: 'ollama', model: 'fixture' })
  const job = (state: string, spent: number[], at = now - 1000) => {
    const id = p.message(thread, 'Private request')
    p.run('update tasks set state=? where id=?', state, id)
    const { root: job } = p.one('select root from tasks where id=?', id)
    for (const total of spent)
      p.run(
        "insert into model_usage(id,at,task,root,surface,provider,model,total,outcome) values(?,?,?,?,'task','ollama','fixture',?,'ok')",
        randomUUID(),
        at,
        id,
        job,
        total,
      )
  }
  job('completed', [100, 50])
  job('completed', [250])
  job('cancelled', [200])
  job('completed', [9000], now - 20 * 86_400_000)
  // Chat that belongs to no job is left out.
  p.run(
    "insert into model_usage(id,at,surface,provider,model,total,outcome) values(?,?,'chat','ollama','fixture',7,'ok')",
    randomUUID(),
    now - 1000,
  )
  p.db.close()
  const report = harnessReport(root, { now })
  assert.deepEqual(report.jobs, {
    measured: 3,
    finished: 2,
    tokens: 600,
    unfinishedTokens: 200,
    tokensPerFinished: 300,
  })
  assert.match(reportMarkdown(report), /Tokens per finished job, counting unfinished work \| 300 \|/)
  assert.equal(harnessReport(root, { now: now + 40 * 86_400_000 }).jobs.tokensPerFinished, null)
})
