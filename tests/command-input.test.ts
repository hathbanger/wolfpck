import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { commandInput } from '../runtime/toolkit/command-input.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import type { RepositoryProvider } from '../runtime/toolkit/github-repository.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { holdUnknownWrites } from '../runtime/unknown-writes.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const mac = { skip: process.platform !== 'darwin' }

async function fixture(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Bolt'] })
  const home = realpathSync(tempDir(t, 'wp-homebase-'))
  execFileSync('git', ['init', '-q', home])
  execFileSync('git', ['-C', home, 'remote', 'add', 'origin', 'https://github.com/example/importer.git'])
  writeFileSync(join(home, 'package.json'), JSON.stringify({ scripts: { test: 'node --test sum.test.mjs' } }))
  writeFileSync(join(home, 'sum.test.mjs'), "import test from 'node:test'\ntest('adds', () => {})\n")
  writeFileSync(join(home, 'program'), '#!/bin/sh\necho ran "$1"\n', { mode: 0o755 })
  await mount(p, home)
  p.run('update pack_workspace set homebase=? where id=1', home)
  const id = p.message(threads.Bolt, 'Run the checks.')
  const task = p.claim()!
  assert.equal(task.id, id)
  const run = randomUUID()
  p.run(
    'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
    run,
    threads.Bolt,
    id,
    JSON.stringify({ workspace: { homebase: home } }),
  )
  const call = (input: Row, tool: 'computer.run' | 'toolkit.check' = 'computer.run') =>
    invoke(p, agentPrincipal(p, task, run), tool, input, undefined, undefined, false, undefined, {
      login: async () => 'octocat',
      connect: async () => async () => ({ login: 'octocat' }),
    } as unknown as RepositoryProvider)
  return { p, home, task, call }
}

test('a command is rewritten only when its meaning is certain', () => {
  const same = (input: unknown) => assert.deepEqual(commandInput(input), input)
  const becomes = (input: Row, expected: Row) => assert.deepEqual(commandInput(input), expected)
  same({ command: 'git', args: ['status'] })
  same({ command: './run', args: ['x'] })
  same({ command: '/tmp/tool' })
  same({ command: 'git status', args: ['--short'] })
  same({ command: 9 })
  same('pwd')
  becomes({ command: '/bin/sh', args: ['-c', 'pwd'] }, { command: 'sh', args: ['-c', 'pwd'] })
  becomes({ command: '/opt/homebrew/bin/rg', args: ['x'] }, { command: 'rg', args: ['x'] })
  becomes({ command: '/usr/bin/git status --short' }, { command: 'git', args: ['status', '--short'] })
  becomes({ command: 'npm run test:unit', args: [] }, { command: 'npm', args: ['run', 'test:unit'] })
  for (const line of [
    'pwd && git status',
    'rg "two words" src',
    'CI=1 npm test',
    './run x',
    'ls *.ts',
    'echo $HOME',
    'pwd\nls',
  ])
    becomes({ command: line }, { command: 'sh', args: ['-c', line] })
  becomes({ command: 'pwd', source: '' }, { command: 'pwd' })
  same({ command: 'pwd', source: '', files: [{ path: 'a', hash: 'b' }] })
})

test('a command sent as one line runs in the same sandbox', mac, async (t) => {
  const { p, home, task, call } = await fixture(t)
  const line = await call({ location: 'workspace', command: 'pwd && cat package.json | wc -l' })
  assert.equal(line.outcome, 'ok', line.summary)
  assert.match((line.data as Row).stdout, new RegExp(home))
  const direct = await call({ location: 'workspace', command: '/bin/cat', args: ['package.json'], source: '' })
  assert.equal(direct.outcome, 'ok', direct.summary)

  const config = join(home, '.git', 'config')
  const outside = join(tempDir(t), 'escaped')
  assert.equal((await call({ location: 'workspace', command: `echo x >> ${config}` })).outcome, 'failed')
  assert.equal((await call({ location: 'workspace', command: `echo x > ${outside}` })).outcome, 'failed')
  assert.equal(existsSync(outside), false)

  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent',?,'default',?,'earlier',?,'computer.terminal','fixture',0,1,'unknown')`,
    randomUUID(),
    task.owner,
    task.thread,
    task.root,
  )
  assert.equal(holdUnknownWrites(p, task.root, { commands: true }), true)
  assert.equal((await call({ location: 'workspace', command: 'echo x > held.txt' })).outcome, 'failed')
  assert.equal(existsSync(join(home, 'held.txt')), false)
})

test('checks and the GitHub sign-in read see the command inside the line', mac, async (t) => {
  const { p, call } = await fixture(t)
  await call({ location: 'workspace', command: 'npm test' })
  assert.deepEqual(
    p.rows('select command from check_receipts').map((row) => row.command),
    ['npm test'],
  )
  await call({ location: 'workspace', command: 'npm test || true' })
  assert.equal(p.rows('select 1 from check_receipts').length, 1)
  const signedIn = await call({ command: '/opt/homebrew/bin/gh auth status' })
  assert.match(signedIn.summary, /GitHub connection/)
})

test('a program named by its path is refused with the call that works', mac, async (t) => {
  const { call } = await fixture(t)
  const input = { location: 'workspace', command: './program', args: ['secret-looking-value'] }
  const refused = await call(input)
  assert.equal(refused.outcome, 'failed')
  assert.match(refused.summary, /"command":"sh","args":\["-c","\.\/path\/to\/program its arguments"\]/)
  assert.doesNotMatch(refused.summary, /secret-looking-value/)
  const preflight = await call({ tool: 'computer.run', input }, 'toolkit.check')
  assert.match(preflight.summary + JSON.stringify(preflight.data), /command takes a program name/)
  const works = await call({ location: 'workspace', command: 'sh', args: ['-c', './program its'] })
  assert.match((works.data as Row).stdout, /ran its/)
})
