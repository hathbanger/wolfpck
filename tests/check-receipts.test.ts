import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { settleWaitingTeams } from '../runtime/parallel-consultations.ts'
import { checksPrompt, isCheck, projectFiles } from '../runtime/toolkit/check-receipts.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const mac = { skip: process.platform !== 'darwin' && 'The homebase sandbox requires macOS.' }
const passing = "import test from 'node:test'\ntest('works', () => {})\n"

function project(t: TestContext) {
  const root = join(realpathSync(tempDir(t)), 'project')
  mkdirSync(root)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
    })
  git('init', '-q')
  writeFileSync(join(root, '.gitignore'), 'dist\n')
  writeFileSync(join(root, 'check.test.mjs'), passing)
  git('add', '.')
  git('commit', '-qm', 'start')
  return { root, git }
}

test('only a command whose exit code is the verdict counts as a check', () => {
  for (const line of [
    'node --test tests/a.test.ts',
    'npm test',
    'npm run check',
    'npm run test:unit',
    'npx tsc --noEmit',
    'pnpm exec vitest run',
    'python3 -m pytest -q',
    'cargo test',
    'go vet ./...',
    'eslint src',
  ])
    assert.equal(isCheck(line.split(' ')[0], line.split(' ').slice(1)), true, line)
  for (const line of [
    'npm install',
    'npm run dev',
    'node server.js',
    'git status',
    'cat pytest',
    'eslint --fix src',
    'vitest --watch',
    'npx prettier --write .',
    'npm test --if-present',
    'pytest --collect-only',
    'jest --passWithNoTests',
    'cargo run',
  ])
    assert.equal(isCheck(line.split(' ')[0], line.split(' ').slice(1)), false, line)
  assert.equal(isCheck('sh', ['-c', 'npm test | tail']), false)
})

test('the project fingerprint follows file contents and leaves the repository alone', mac, async (t) => {
  const { root, git } = project(t)
  const read = () => projectFiles({ root, excluded: [] }, new AbortController().signal)
  const first = await read()
  assert.match(first!, /^[0-9a-f]{40}$/)
  mkdirSync(join(root, 'dist'))
  writeFileSync(join(root, 'dist', 'out.js'), 'built')
  assert.equal(await read(), first)
  writeFileSync(join(root, 'new.ts'), 'export {}\n')
  const index = readFileSync(join(root, '.git', 'index')),
    objects = git('count-objects')
  const edited = await read()
  assert.notEqual(edited, first)
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index)
  assert.equal(git('count-objects'), objects)
  git('add', '.')
  git('commit', '-qm', 'same files')
  assert.equal(await read(), edited)
  assert.equal(await projectFiles({ root: tempDir(t), excluded: [] }, new AbortController().signal), undefined)
})

async function handoff(t: TestContext) {
  const { root } = project(t)
  const { p, threads } = tempPack(t, { agents: ['Lead', 'Worker'] })
  await mount(p, root)
  p.run('update pack_workspace set homebase=? where id=1', root)
  const agent = (name: string) =>
    p.one('select a.id,a.peer from agents a join threads h on h.owner=a.id where h.id=?', threads[name])
  const lead = agent('Lead'),
    worker = agent('Worker')
  const request = 'Fix the failing chart test.'
  const id = p.tx(() => trackConversationWork(p, threads.Lead, p.message(threads.Lead, request), request))
  const start = (task: Row, teammates: { id: string; name: string }[] = []) => {
    const run = uuid()
    p.run(
      'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
      run,
      task.thread,
      task.id,
      JSON.stringify({ workspace: { homebase: root } }),
    )
    return agentPrincipal(p, task, run, teammates)
  }
  const claim = () => p.tx(() => p.claim())!
  const asked = await invoke(p, start(claim(), [{ id: worker.id, name: 'Worker' }]), 'team.consult', {
    member: 'Worker',
    topic: request,
    focus: 'review',
    success: 'The chart test passes.',
  })
  assert.equal(asked.outcome, 'ok', asked.summary)
  const { child } = p.one('select child from consultations where continuation=?', id)
  const question = JSON.parse(
    p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      child,
    ).body,
  )
  p.receive(worker.id, lead.peer, question)
  p.run("update outbox set state='persisted' where id=?", question.id)
  const running = claim()
  assert.equal(running.id, child)
  const principal = start(running)
  const run = (command: string, args: string[]) =>
    invoke(p, principal, 'computer.run', { command, args, location: 'workspace' })
  const finish = async () => {
    const reply = {
      ...question,
      id: uuid(),
      kind: 'answer',
      from: question.to,
      to: question.from,
      parent: question.id,
      text: 'The chart test passes.',
    }
    p.tx(() => {
      p.finish(running, 'completed')
      p.queue(reply)
    })
    p.receive(lead.id, worker.peer, reply)
    p.run("update outbox set state='persisted' where id=?", reply.id)
    p.tx(() => settleWaitingTeams(p))
    let prompt = ''
    const engine = new Engine(new Set([p]), async (_operation, args) => {
      prompt = JSON.stringify(JSON.parse(args.body).messages)
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n'
      return {
        type: 'text/event-stream',
        content:
          chunk({ role: 'assistant', content: 'The chart test is fixed.' }, null) +
          chunk({}, 'stop') +
          'data: [DONE]\n\n',
      }
    })
    const resumed = claim()
    assert.equal(resumed.id, id)
    await engine.run(p, resumed, new AbortController())
    assert.ok(prompt, JSON.stringify(p.rows("select body from events where task=? and kind='error'", id)))
    return prompt.replaceAll('\\"', '"')
  }
  return { p, root, lead, run, finish }
}

test('a teammate’s passing check reaches the lead with the state of the files', mac, async (t) => {
  const f = await handoff(t)
  assert.equal((await f.run('node', ['--test', 'check.test.mjs'])).outcome, 'ok')
  await f.run('node', ['--test', 'missing.test.mjs'])
  await f.run('ls', [])
  assert.deepEqual(
    f.p.rows('select command,result from check_receipts order by rowid').map((row) => ({ ...row })),
    [
      { command: 'node --test check.test.mjs', result: 'passed' },
      { command: 'node --test missing.test.mjs', result: 'failed' },
    ],
  )
  const prompt = await f.finish()
  assert.match(
    prompt,
    /"command":"node --test check\.test\.mjs","result":"passed","by":"Worker","at":"[^"]+","files":"unchanged"/,
  )
  assert.match(prompt, /"command":"node --test missing\.test\.mjs","result":"failed"/)
  assert.match(prompt, /rely on it instead of running it again/)
})

test('a check goes stale when files change, and proves nothing when it edits or skips them', mac, async (t) => {
  const f = await handoff(t)
  await f.run('node', ['--test', 'check.test.mjs'])
  writeFileSync(
    join(f.root, 'edits.test.mjs'),
    "import { writeFileSync } from 'node:fs'\nwriteFileSync('made-by-test.txt', String(Date.now()))\n" + passing,
  )
  await f.run('node', ['--test', 'edits.test.mjs'])
  assert.equal(f.p.one("select result from check_receipts where command like '%edits%'").result, 'unverified')
  const prompt = await f.finish()
  assert.match(prompt, /check\.test\.mjs","result":"passed","by":"Worker","at":"[^"]+","files":"changed since"/)
})

test('a lead without command access is not shown a teammate’s checks', mac, async (t) => {
  const f = await handoff(t)
  await f.run('node', ['--test', 'check.test.mjs'])
  f.p.run("insert into kit_denials(member,resource) values(?,'computer.run')", f.lead.id)
  assert.doesNotMatch(await f.finish(), /Checks Wolfpack recorded/)
  assert.equal(checksPrompt([]), '')
})
