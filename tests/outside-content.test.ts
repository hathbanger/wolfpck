import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { effectOf, inheritOutside, observeCall, outsideSource } from '../runtime/outside-content.ts'
import { handoff } from './fixtures/handoff.ts'
import { tempPack } from './fixtures/pack.ts'

const mac = { skip: process.platform !== 'darwin' && 'The homebase sandbox requires macOS.' }

test('reads of text from outside the Pack are told apart from actions and local work', () => {
  assert.equal(outsideSource('github.issues', {}), 'github')
  assert.equal(outsideSource('gog.mail', {}), 'mail')
  assert.equal(outsideSource('github.issue_update', { action: 'inspect' }), 'github')
  assert.equal(outsideSource('github.issue_update', { action: 'comment' }), undefined)
  assert.equal(outsideSource('source.read', {}), undefined)
  assert.equal(outsideSource('weather.today', {}, true), 'plugin')
  assert.equal(
    outsideSource('computer.terminal', { command: 'sh', args: ['-c', 'cd /tmp && curl https://example.com'] }),
    'web',
  )
  assert.equal(outsideSource('computer.run', { command: 'gh', args: ['issue', 'view', '1'] }), 'web')
  assert.equal(outsideSource('computer.run', { command: 'ls', args: ['curling'] }), undefined)
  const shell = (line: string) => outsideSource('computer.run', { command: 'bash', args: ['-c', line] })
  assert.equal(shell('"curl" "$URL"'), 'web')
  assert.equal(shell('FETCH=curl; "$FETCH" "$URL"'), 'web')
  assert.equal(shell('$FETCH https://example.com'), 'web')
  assert.equal(shell('"$NODE" --test tests/a.test.ts'), undefined)
  assert.equal(effectOf('github.pull_request', { action: 'open' }), 'publish')
  assert.equal(effectOf('github.pull_request', { action: 'inspect' }), undefined)
  assert.equal(effectOf('workspace.edit', {}), 'edit')
})

test('an action records only what was read before it, and failed calls record nothing', (t) => {
  const f = tempPack(t, { agents: ['Reader'] })
  const { p } = f
  const task = p.message(f.threads.Reader, 'Summarise the issue.'),
    run = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, f.threads.Reader, task, '{}')
  const call = (tool: string, input = {}, outcome = 'ok', refs: string[] = [], options = {}) => {
    const id = uuid()
    p.run(
      "insert into kit_activity(id,actor,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent','default','s',?,'r',?,'core',1,?,?)",
      id,
      run,
      tool,
      Date.now(),
      outcome,
    )
    observeCall(p, run, { id, tool, input, outcome, refs, ...options })
    return p
      .rows('select effect,sources,direct from outside_effects where invocation=?', id)
      .map((row) => ({ ...row }))[0]
  }
  assert.deepEqual(call('pages.publish'), { effect: 'publish', sources: '[]', direct: 0 })
  call('gog.mail', {}, 'denied')
  assert.equal(p.rows('select 1 from outside_content').length, 0)
  call('github.issues', {}, 'ok', ['https://github.com/example/repo/issues/4#issuecomment-1'])
  call('github.issues', {}, 'ok', ['https://github.com/example/repo/issues/4'])
  assert.deepEqual(
    p.rows('select source,origin,via from outside_content').map((row) => ({ ...row })),
    [{ source: 'github', origin: 'https://github.com/example/repo/issues/4', via: null }],
  )
  assert.deepEqual(call('pages.publish'), { effect: 'publish', sources: '["github"]', direct: 1 })
  assert.equal(call('pages.publish', {}, 'failed'), undefined)
  const next = p.message(f.threads.Reader, 'Another request.')
  inheritOutside(p, [task], next)
  inheritOutside(p, [next], task)
  assert.deepEqual(
    p.rows('select via from outside_content where task=?', next).map((row) => row.via),
    [task],
  )
  assert.equal(p.rows('select 1 from outside_content where task=?', task).length, 1)
  const before = p.rows('select origin from outside_content where task=?', task).length
  call('computer.run', { command: 'bash', args: ['-c', 'curl --url=http://127.0.0.1:4100/health'] })
  assert.equal(p.rows('select origin from outside_content where task=?', task).length, before)
  call('computer.run', {
    command: 'bash',
    args: ['-c', 'FETCH=curl; "$FETCH" http://127.0.0.1:4100/health example.com'],
  })
  assert.equal(p.rows("select 1 from outside_content where task=? and origin='computer.run'", task).length, 1)
  assert.deepEqual(call('memory.write', {}, 'ok', [], { guest: true }), {
    effect: 'remember',
    sources: '["github","guest","web"]',
    direct: 1,
  })
})

test('outside content follows a handoff back to the lead without changing any result', mac, async (t) => {
  const f = await handoff(t)
  const patch = '*** Begin Patch\n*** Add File: note.txt\n+from the web\n*** End Patch\n'
  assert.equal((await f.run('sh', ['-c', 'curl --version'])).outcome, 'ok')
  const edited = await f.call('workspace.edit', { patch })
  assert.equal(edited.outcome, 'ok', edited.summary)
  assert.equal(readFileSync(join(f.root, 'note.txt'), 'utf8'), 'from the web\n')
  assert.deepEqual(
    { ...f.p.one("select effect,sources,direct from outside_effects where effect='edit'") },
    { effect: 'edit', sources: '["web"]', direct: 1 },
  )
  assert.equal(f.p.rows('select 1 from outside_content where task=?', f.id).length, 0)
  assert.doesNotMatch(await f.finish(), /outside content/i)
  assert.deepEqual(
    f.p.rows('select source,via from outside_content where task=?', f.id).map((row) => ({ ...row })),
    [{ source: 'web', via: f.child }],
  )
})
