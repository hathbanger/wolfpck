import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { giveWorktree } from '../runtime/worktree-jobs.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import { listSides } from '../runtime/side-owner.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { evaluate } from '../scripts/rsi/evaluate.ts'
import { tempDir } from './fixtures/pack.ts'
import { chat } from './fixtures/side-sharing.ts'

const mac = { skip: process.platform !== 'darwin' && 'The homebase sandbox requires macOS.' }
const request = { action: 'check', check: { tests: ['tests/build.test.ts'] } }
async function setup(t: TestContext, body = '') {
  const f = chat(t)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const enable = (checkMember: string | null) =>
    transactionCommands({} as never, f.p, 'sideSessions', { on: true, checkMember })
  await enable(member)
  const root = realpathSync(tempDir(t))
  mkdirSync(join(root, 'tests'))
  writeFileSync(join(root, '.gitignore'), 'starts\nrelease\nlate\n')
  writeFileSync(
    join(root, 'tests/build.test.ts'),
    `
    import fs from 'node:fs'
    fs.appendFileSync('starts','x')
    ${body}
    console.log('fixture finished')
  `,
  )
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
  await mount(f.p, root)
  f.p.run('update pack_workspace set homebase=? where id=1', root)
  const id = await f.fork('Check the build and report whether it passed')
  const starts = () => (existsSync(join(root, 'starts')) ? readFileSync(join(root, 'starts'), 'utf8') : '')
  const row = () => f.p.one('select * from side_checks where side=?', id)
  const run = () =>
    f.run(async (call, prompt) => {
      assert.match(prompt, /work.side action check/)
      const check = await call('work.side', request)
      assert.equal(check.outcome, 'ok', check.summary)
      assert.equal(check.data.state, 'pending')
      assert.equal(starts(), '')
      return ''
    })
  return { f, member, enable, root, id, starts, row, run }
}

test(
  'host resumes the quest once with a real exit and the signed parent chat gets one verified answer',
  mac,
  async (t) => {
    const { f, id, starts, row, run } = await setup(t)
    await run()
    const check = row()
    assert.equal(check.state, 'passed', JSON.stringify(f.p.rows('select tool,outcome,summary from side_calls')))
    assert.equal(check.exit_code, 0)
    assert.equal(starts(), 'x')
    const outcome = 'The build test passed.'
    await f.run(async (call, prompt) => {
      assert.ok(prompt.includes(check.invocation))
      assert.ok(prompt.includes('fixture finished'))
      const report = await call('work.side', { action: 'return', report: { outcome, evidence: [check.invocation] } })
      assert.deepEqual(report.data, { met: true }, report.summary)
      return outcome
    })
    const delivered = () => {
      assert.equal(f.side(id).met, 1)
      assert.equal(listSides(f.p, f.thread, true).sides[0].chatReturn?.text, outcome)
      assert.equal(
        f.p.one(
          "select count(*) n from events where thread=? and json_extract(body,'$.sideReturn') is not null",
          f.thread,
        ).n,
        1,
      )
      assert.equal(starts(), 'x')
      assert.equal(f.p.claim(), undefined)
    }
    delivered()
    const counts = evaluate(f.pack.dir, Date.now() + 1).periods[1].quests[0]
    assert.equal(counts.met, 1)
    assert.equal(counts.cited, 1)
    assert.equal(counts.passed, 1)
    assert.doesNotMatch(JSON.stringify(counts), /build.test|fixture finished/)
    f.pack.reopen()
    delivered()
  },
)

test('the pilot is off for other wolves and cannot accept a path outside tests', async (t) => {
  const { f, enable, starts, member } = await setup(t)
  const other = f.p.agent('Other', 'Other', 'O', { provider: 'ollama', model: 'fixture' })
  await enable(f.p.one('select owner from threads where id=?', other).owner)
  await f.run(async (call) => {
    const denied = await call('work.side', request)
    assert.equal(denied.outcome, 'denied', denied.summary)
    await enable(member)
    assert.notEqual(
      (await call('work.side', { action: 'check', check: { tests: ['tests/../etc.test.ts'] } })).outcome,
      'ok',
    )
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 1 }], missing: 'Time' })
    return 'Waiting.'
  })
  assert.equal(starts(), '')
  assert.deepEqual(f.p.rows('select * from side_checks'), [])
})

test('revoking the command before the provider yields cancels the queued check', mac, async (t) => {
  const { f, member, starts, row } = await setup(t)
  await f.run(async (call) => {
    const check = await call('work.side', request)
    assert.equal(check.outcome, 'ok', check.summary)
    await toolkitCommand(f.p, 'toolkitAccess', { resource: 'computer.run', member, enabled: false })
    return 'Checking.'
  })
  assert.equal(row().state, 'skipped')
  assert.equal(starts(), '')
})

const waiting = `const start=Date.now()
    while(!fs.existsSync('release') && Date.now()-start<9000) await new Promise(resolve=>setTimeout(resolve,30))
    if(!fs.existsSync('release')) throw Error('Timed out waiting for release')`
test(
  'the DM answers and steers while the tool is running, and the quest reads both events together',
  mac,
  async (t) => {
    const { f, id, root, starts, row, run } = await setup(t, waiting)
    const step = run()
    try {
      for (let i = 0; i < 200 && !starts(); i++) await sleep(20)
      assert.equal(starts(), 'x')
      assert.equal(row().state, 'running')
      const answer = await f.steer(id, { text: 'Include the test count.' })
      assert.equal(answer.outcome, 'ok', answer.summary)
      assert.equal(row().state, 'running')
      assert.ok(
        f.p.rows("select 1 from events where thread=? and json_extract(body,'$.text')='Steered.'", f.thread).length,
      )
    } finally {
      writeFileSync(join(root, 'release'), '')
      await step
    }
    assert.equal(row().state, 'passed')
    const counts = evaluate(f.pack.dir, Date.now() + 1).periods[1].quests[0]
    assert.equal(counts.overlapping, 1)
    assert.equal(counts.answered, 1)
    assert.equal(counts.met, 0)
    assert.equal(counts.cited, 0)
    await f.run(async (call, prompt) => {
      assert.match(prompt, /Include the test count/)
      assert.ok(prompt.includes(row().invocation))
      await call('work.side', {
        action: 'return',
        report: { outcome: 'One test passed.', evidence: [row().invocation] },
      })
      return 'One test passed.'
    })
    assert.equal(f.p.claim(), undefined)
    assert.equal(starts(), 'x')
  },
)

test('Stop aborts the held command, with no second launch after reopening the Pack', mac, async (t) => {
  const { f, id, starts, row, run, root } = await setup(t, waiting + "\nfs.writeFileSync('late','yes')")
  const step = run()
  try {
    for (let i = 0; i < 200 && !starts(); i++) await sleep(20)
    assert.equal(starts(), 'x')
    await transactionCommands({} as never, f.p, 'sideEnd', { id, how: 'stop' })
  } finally {
    await step
  }
  assert.equal(f.side(id).stage, 'stopped')
  assert.notEqual(row().state, 'passed')
  assert.ok(row().invocation)
  writeFileSync(join(root, 'release'), '')
  f.pack.reopen()
  assert.equal(f.p.claim(), undefined)
  assert.equal(starts(), 'x')
  assert.equal(existsSync(join(root, 'late')), false)
})

test('a failed check and its launch receipt are never accepted as passing evidence', mac, async (t) => {
  const { f, id, starts, row, run } = await setup(t, "throw new Error('red fixture')")
  await run()
  const check = row()
  assert.equal(check.state, 'failed')
  assert.notEqual(check.exit_code, 0)
  assert.equal(starts(), 'x')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /red fixture/)
    for (const id of [check.request, check.invocation]) {
      const reported = await call('work.side', { action: 'return', report: { outcome: 'Passed', evidence: [id] } })
      assert.equal(reported.outcome, 'failed', reported.summary)
    }
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 1 }], missing: 'A fix' })
    return 'The test failed.'
  })
  assert.equal(f.side(id).met, null)
})

test('only one request per step and steering before launch skips it', mac, async (t) => {
  const { f, id, row, starts } = await setup(t)
  await f.run(async (call) => {
    const first = await call('work.side', request)
    assert.equal(first.outcome, 'ok', first.summary)
    assert.equal((await call('work.side', request)).outcome, 'conflict')
    const duplicate = await call('computer.run', {
      command: 'node',
      args: ['--test', 'tests/build.test.ts'],
      location: 'workspace',
    })
    assert.equal(duplicate.outcome, 'conflict', duplicate.summary)
    await f.steer(id, { text: 'Do not run the test.' })
    return 'Checking.'
  })
  assert.equal(row().state, 'skipped')
  assert.equal(starts(), '')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Do not run the test/)
    await call('work.side', { action: 'return', report: { outcome: 'No test ran.' } })
    return 'No test ran.'
  })
  assert.equal(starts(), '')
})

test('exit zero on a changing checkout is unverified and cannot earn credit', mac, async (t) => {
  const { f, row, run } = await setup(t, "fs.writeFileSync('tracked-change.txt','edited during the check')")
  await run()
  assert.equal(row().exit_code, 0)
  assert.equal(row().state, 'unverified')
  assert.equal(f.p.one('select outcome from side_calls where invocation=?', row().invocation).outcome, 'partial')
})

test('interrupted launches remain uncertain on restart, pending ones are skipped', async (t) => {
  const f = chat(t)
  const id = await f.fork()
  for (const state of ['running', 'pending'])
    f.p.run(
      'insert into side_checks(request,side,run,source,revision,requested,state) values(?,?,?,?,1,?,?)',
      crypto.randomUUID(),
      id,
      crypto.randomUUID(),
      'project',
      Date.now(),
      state,
    )
  f.pack.reopen()
  assert.deepEqual(
    f.p.rows('select state from side_checks order by rowid').map((r) => r.state),
    ['unknown', 'skipped'],
  )
  await f.run(async (call, prompt) => {
    assert.match(prompt, /did not start/)
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 1 }], missing: 'Inspection' })
    return 'Inspecting.'
  })
  assert.equal(f.p.one("select count(*) n from kit_activity where tool='computer.run'").n, 0)
})

test('repeating an unnamed independent goal in one pilot request creates only one quest', async (t) => {
  const f = chat(t)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  await transactionCommands({} as never, f.p, 'sideSessions', { on: true, checkMember: member })
  f.say('Independently verify the build.')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Keep short and interactive commands here/)
    const start = { action: 'start', goal: 'Independently verify the build.' }
    const first = await call('work.side', start)
    const repeated = await call('work.side', start)
    assert.equal(first.data.id, repeated.data.id)
    assert.equal(repeated.data.existing, true)
    return 'Started.'
  })
  assert.equal(listSides(f.p, f.thread).sides.length, 1)
})

for (const valid of [true, false]) {
  test(
    valid
      ? 'the host compiler checks actual TypeScript files'
      : 'a workspace stub printing compiler diagnostics cannot pass broken TypeScript',
    mac,
    async (t) => {
      const { f, row, root } = await setup(t)
      const ts = join(root, 'node_modules/typescript/bin')
      mkdirSync(ts, { recursive: true })
      writeFileSync(join(ts, 'tsc'), "console.log('Files: 1\\nCheck time: 0.00s')")
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { lib: ['es5'] }, files: ['fixture.ts'] }),
      )
      writeFileSync(join(root, 'fixture.ts'), valid ? 'const n:number=5' : "const n:number='broken'")
      await f.run(async (call) => {
        const ack = await call('work.side', { action: 'check', check: 'typecheck' })
        assert.equal(ack.outcome, 'ok', ack.summary)
        return ''
      })
      const log = f.p.one('select summary,result from side_calls where invocation=?', row().invocation)
      assert.equal(row().state, valid ? 'passed' : 'failed', JSON.stringify(log))
      assert.equal(row().exit_code === 0, valid)
      if (!valid) assert.match(log.result, /TS2322/)
      assert.equal(
        f.p.one('select result from check_receipts where invocation=?', row().invocation).result,
        row().state,
      )
    },
  )
}

test('revoking access during a check terminates it and prevents credit', mac, async (t) => {
  const { f, member, row, starts, root, run } = await setup(t, waiting + "\nfs.writeFileSync('late','yes')")
  const step = run()
  try {
    for (let i = 0; i < 300 && !starts(); i++) await sleep(20)
    assert.equal(starts(), 'x')
    await toolkitCommand(f.p, 'toolkitAccess', { resource: 'computer.run', member, enabled: false })
  } finally {
    await step
  }
  assert.equal(row().state, 'cancelled')
  writeFileSync(join(root, 'release'), '')
  assert.equal(starts(), 'x')
  assert.equal(existsSync(join(root, 'late')), false)
})

test('a provider lost before yielding cannot leave the check pending forever', mac, async (t) => {
  const { f, row, starts } = await setup(t)
  await assert.rejects(
    f.run(async (call) => {
      const ack = await call('work.side', request)
      assert.equal(ack.outcome, 'ok', ack.summary)
      throw Error('The model went away')
    }),
  )
  assert.equal(row().state, 'skipped')
  assert.equal(starts(), '')
})

test('a resumed quest cannot launch the same command after an uncertain exit', mac, async (t) => {
  const { f, run, starts, row } = await setup(t)
  await run()
  assert.equal(starts(), 'x')
  // Simulate process loss after launch, before the receipt transaction.
  f.p.run('delete from side_calls where invocation=?', row().invocation)
  f.p.run("update side_checks set state='running',finished=null,exit_code=null")
  f.pack.reopen()
  assert.equal(row().state, 'unknown')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /no confirmed result/)
    const repeat = await call('work.side', request)
    assert.equal(repeat.outcome, 'conflict', repeat.summary)
    await call('work.side', { action: 'wait', conditions: [], missing: 'Inspect the interrupted check' })
    return 'Interrupted.'
  })
  assert.equal(starts(), 'x')
  assert.equal(f.p.one("select count(*) n from kit_activity where tool='computer.run'").n, 1)
})

test('a quest with a separate worktree never runs a check on the shared homebase', mac, async (t) => {
  const { f, root, starts } = await setup(t)
  execFileSync('git', ['add', '.'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial'], {
    cwd: root,
  })
  await f.run(async (call) => {
    const edit = await call('workspace.edit', { worktree: 'add' })
    assert.equal(edit.outcome, 'ok', edit.summary)
    const ack = await call('work.side', request)
    assert.equal(ack.outcome, 'conflict', ack.summary)
    assert.match(ack.summary, /separate worktree/)
    await call('work.side', { action: 'wait', conditions: [], missing: 'Check the intended worktree' })
    return 'No check started.'
  })
  assert.equal(starts(), '')
  assert.equal(f.p.one("select count(*) n from kit_activity where tool='computer.run'").n, 0)
})

test('a checkout assigned during command setup prevents launch on the homebase', mac, async (t) => {
  const { f, id, row, run, root, starts, member } = await setup(t)
  const original = fs.mkdtemp
  let calls = 0
  t.mock.method(fs, 'mkdtemp', async function (prefix: string, ...options: unknown[]) {
    const created = await Reflect.apply(original, fs, [prefix, ...options])
    if (String(prefix).endsWith('wolfpack-command-') && ++calls === 2) {
      // The tree fingerprint has run, and the actual command is preparing its sandbox.
      const { thread: session, root: job } = f.side(id)
      giveWorktree(f.p, { member, root: job, session, homebase: root }, row().request)
    }
    return created
  })
  await run()
  assert.equal(calls, 2)
  assert.equal(row().state, 'skipped')
  assert.equal(starts(), '')
})
