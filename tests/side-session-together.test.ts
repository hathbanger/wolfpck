import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { setSideSessions, startSide } from '../runtime/side-sessions.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { sessionAllows } from '../runtime/toolkit/session-policy.ts'
import { agentWorking } from '../runtime/working-note.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

type Binding = NonNullable<Parameters<typeof tempPack>[1]>['binding']

/** The main session and two side sessions, claimed together. */
function three(t: TestContext, binding?: Binding) {
  const { p, threads, dir } = tempPack(t, { agents: ['Bolt'], binding })
  setSideSessions(p, true)
  p.message(threads.Bolt, 'Keep an eye on things')
  const main = p.claim()!
  for (const goal of ['Watch the build', 'Watch the review']) startSide(p, main as never, { goal })
  const jobs = [main, p.claim()!, p.claim()!]
  assert.equal(new Set(jobs.map(({ thread }) => thread)).size, 3)
  return { p, jobs, dir }
}

/** Nobody goes on until all three are working. */
function meeting(size = 3) {
  const all = Promise.withResolvers<void>()
  let here = 0
  return () => {
    if (++here === size) all.resolve()
    return all.promise
  }
}

function settled(p: ReturnType<typeof three>['p'], jobs: ReturnType<typeof three>['jobs']) {
  assert.deepEqual(p.rows("select body from events where kind='error'"), [])
  assert.deepEqual(
    jobs.map(({ id }) => p.one('select state from tasks where id=?', id).state),
    ['completed', 'waiting_for_event', 'waiting_for_event'],
  )
  assert.equal(p.rows('select distinct run from kit_activity where tool=?', 'toolkit.list').length, 3)
}

const broker = async () => assert.fail('No provider may be called')

test('on the managed adapter the main session and two side sessions work at once, each in its own folder', async (t) => {
  const { p, jobs } = three(t)
  const meet = meeting()
  const dirs: string[] = []
  const model = async (input: any) => {
    dirs.push(input.dir)
    const id = randomUUID()
    input.reserve?.()
    input.opened?.(id, id)
    await meet()
    const call = input.tools.find((tool: any) => tool.name === 'pack_tools_call')
    await call.execute(randomUUID(), { tool: 'toolkit.list', input: {} })
    return { id, text: 'Looked.', file: null, leaf: null, draft: undefined, usage: undefined }
  }
  const engine = new Engine(new Set([p]), broker, model as never)
  await Promise.all(jobs.map((job) => engine.run(p, job, new AbortController())))
  settled(p, jobs)
  assert.equal(new Set(dirs).size, 3)
})

test('on the ChatGPT account adapter each has its own folder, lock and provider session', async (t) => {
  const { p, jobs } = three(t, { provider: 'codex-account', model: 'fixture' })
  const meet = meeting()
  const seen: { dir: string; lock: string; prior?: string }[] = []
  const turn = async (input: any) => {
    seen.push({ dir: input.dir, lock: input.isolatedBuild ? input.thread : 'agent', prior: input.prior })
    const id = randomUUID()
    input.opened(id)
    input.reserve()
    await meet()
    await input.toolkit.call('toolkit.list', {})
    return { id, text: 'Looked.', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
  }
  const engine = new Engine(new Set([p]), broker, undefined, { available: () => true, turn: turn as never })
  await Promise.all(jobs.map((job) => engine.run(p, job, new AbortController())))
  settled(p, jobs)
  assert.equal(new Set(seen.map(({ dir }) => dir)).size, 3)
  assert.equal(new Set(seen.map(({ lock }) => lock)).size, 3)
  assert.equal(seen.filter(({ lock }) => lock === 'agent').length, 1, 'only the main session uses the agent’s own')
  assert.ok(seen.every(({ prior }) => prior === undefined))
})

test(
  'on the Claude Code adapter all three processes run at once in folders of their own',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const home = tempDir(t)
    const saved = {
      HOME: process.env.HOME,
      WOLFPACK_EXPERIMENT_NATIVE_CLAUDE: process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE,
    }
    t.after(() => {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    })
    const bin = join(home, '.local', 'bin')
    const here = join(home, 'here')
    mkdirSync(bin, { recursive: true })
    mkdirSync(here)
    writeFileSync(
      join(bin, 'fake.mjs'),
      `import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
      const prompt = readFileSync(0, 'utf8')
      const packet = { reply: 'Looked.', tool: '', arguments: '' }
      if (!prompt.includes('Wolfpack tool exchange')) {
        writeFileSync(${JSON.stringify(here)} + '/' + process.pid, process.cwd())
        for (let n = 0; n < 200 && readdirSync(${JSON.stringify(here)}).length < 3; n++)
          await new Promise((done) => setTimeout(done, 50))
        if (readdirSync(${JSON.stringify(here)}).length < 3) process.exit(1)
        Object.assign(packet, { reply: '', tool: 'toolkit.list', arguments: '{}' })
      }
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: packet }))`,
    )
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'fake.mjs')}' "$@"\n`, {
      mode: 0o700,
    })
    process.env.HOME = home
    process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE = '0'
    const { p, jobs } = three(t, { provider: 'claude-code', model: 'sonnet' })
    const engine = new Engine(new Set([p]), broker)
    await Promise.all(jobs.map((job) => engine.run(p, job, new AbortController())))
    settled(p, jobs)
    assert.equal(new Set(readdirSync(here).map((pid) => readFileSync(join(here, pid), 'utf8'))).size, 3)
  },
)

test('what only one session can use at a time stays with the main session', (t) => {
  const { p, jobs } = three(t)
  const [main, side] = jobs.map((job) => {
    const run = randomUUID()
    p.run(
      'insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',
      run,
      job.thread,
      job.id,
      '{}',
      '{"workingWrite":true,"workingBase":"x"}',
    )
    return { job, run, c: agentPrincipal(p, job as never, run) }
  })
  const refused = ['desktop.app', 'computer.chrome', 'workspace.edit', 'workspace.push', 'work.watch'] as const
  for (const tool of refused) {
    assert.equal(sessionAllows({ ...main!.c, privateAccess: true }, tool), true, tool)
    assert.equal(sessionAllows({ ...side!.c, privateAccess: true }, tool), false, tool)
  }
  const write = ({ job, run }: typeof side) => agentWorking(p, job, run, 'Next: look again')
  assert.throws(() => write(side), /unavailable in the selected Pack/)
  assert.throws(
    () => write(main),
    (error) => !/unavailable in the selected Pack/.test(String(error)),
  )
})
