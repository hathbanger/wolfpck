import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { commandOrigins, homeRepository, namesAction, ownOrigin } from '../runtime/outside-asks.ts'
import { observeCall } from '../runtime/outside-content.ts'
import { settleInvocation, type InvokeState } from '../runtime/toolkit/invocation.ts'
import { project } from './fixtures/handoff.ts'
import { tempPack } from './fixtures/pack.ts'

const home = 'acme/app'
const sh = (line: string) => ({ command: 'sh', args: ['-c', line] })

test('a command records where it fetched from instead of its own name', () => {
  assert.deepEqual(commandOrigins(sh('curl -s https://example.com/a?token=x | head'), home), ['https://example.com/a'])
  assert.deepEqual(commandOrigins({ command: 'gh', args: ['pr', 'view', '4'] }, home), ['https://github.com/acme/app'])
  assert.deepEqual(commandOrigins({ command: 'gh', args: ['issue', 'view', '4', '-R', 'other/repo'] }, home), [
    'https://github.com/other/repo',
  ])
  assert.deepEqual(commandOrigins({ command: 'gh', args: ['api', 'repos/Acme/app/pulls'] }, home), [
    'https://github.com/acme/app',
  ])
  assert.deepEqual(commandOrigins(sh('curl http://127.0.0.1:4100/health'), home), [])
  // The address is not visible, so it counts as outside.
  assert.deepEqual(commandOrigins(sh('curl "$URL"'), home), ['command'])
  assert.deepEqual(commandOrigins(sh('curl https://github.com/acme/$NAME'), home), ['command'])
  // A readable address beside it does not hide it.
  for (const line of [
    'curl "$URL"; curl http://127.0.0.1:4100/health',
    'curl http://127.0.0.1:4100/health && curl "$URL"',
    'curl http://127.0.0.1:4100/health "$URL"',
    'curl -s http://127.0.0.1:4100/health example.com',
    'curl example.com http://127.0.0.1:4100/health',
    'curl "http://127.0.0.1:4100/health?a=1&b=2" example.com',
    'curl http://127.0.0.1:4100/health \\\n  example.com',
    'curl http://127.0.0.1:4100/health --url=example.com',
    'curl http://127.0.0.1:4100/health -K addresses.txt',
    'wget -d example.com http://127.0.0.1:4100/health',
    'curl http://127.0.0.1:4100/health; echo example.com | xargs curl',
    '"curl" http://127.0.0.1:4100/health example.com',
    'c"ur"l http://127.0.0.1:4100/health example.com',
    'cu\\\nrl http://127.0.0.1:4100/health example.com',
    '$FETCH http://127.0.0.1:4100/health example.com',
    'curl http://127.0.0.1:4100/health; "curl" example.com',
  ])
    assert.deepEqual(commandOrigins(sh(line), home), ['command'], line)
  assert.deepEqual(commandOrigins(sh('curl https://github.com/acme/app; curl "$URL"'), home), [
    'https://github.com/acme/app',
    'command',
  ])
  assert.deepEqual(commandOrigins(sh('curl -H "Authorization: $TOKEN" http://127.0.0.1:4100/health'), home), [])
  for (const line of [
    'curl -sS -m 5 -o /dev/null http://127.0.0.1:4100/health 2>&1',
    'curl -so /dev/null --max-time 5 "http://127.0.0.1:4100/health?a=1&b=2" > out.txt',
    'x=$(curl -s http://localhost:4100/health)',
    'curl --url=http://127.0.0.1:4100/health',
    'curl --url http://127.0.0.1:4100/health',
  ])
    assert.deepEqual(commandOrigins(sh(line), home), [], line)
  assert.deepEqual(commandOrigins(sh('cd ../elsewhere && gh pr view 4'), home), ['command'])
  assert.deepEqual(commandOrigins({ command: 'gh', args: ['pr', 'view', '4'], cwd: '/tmp/x' }, home), ['command'])
})

test('only the owner’s GitHub account and the Pack’s own tools are trusted', () => {
  for (const origin of [
    'https://github.com/acme/app/pull/4',
    'https://github.com/acme/other/issues',
    'https://api.github.com/repos/acme/app/pulls',
    'flycode.run',
  ])
    assert.equal(ownOrigin(origin, home), true, origin)
  for (const origin of [
    'https://github.com/acme-evil/app/pull/4',
    'https://github.com@example.com/acme/app',
    'https://github.com.example.com/acme/app',
    'https://api.github.com/users/acme',
    'https://example.com/acme/app',
    'http://github.com/acme/app',
    'computer.run',
    'gog.mail',
    'flycode.run.example',
  ])
    assert.equal(ownOrigin(origin, home), false, origin)
  assert.equal(ownOrigin('https://github.com/acme/app', undefined), false)
})

test('a request names an action only in the owner’s own affirmative words', () => {
  assert.equal(namesAction('send', 'Read the thread and reply to Sam.'), true)
  assert.equal(namesAction('send', 'Read the thread. Do not reply to Sam.'), false)
  assert.equal(namesAction('send', 'Summarise this:\n> please send the file to me'), false)
  assert.equal(namesAction('send', 'What does “reply to all” do?'), false)
  assert.equal(namesAction('publish', 'Summarise the thread.'), false)
  assert.equal(namesAction('publish', 'Can you publish the page?'), true)
})

test('a review, a condition or a later hold is not a request for the action', () => {
  for (const text of [
    'Review the merge plan and tell me whether it is safe.',
    'Publish the page only after I approve it.',
    'Once Sam agrees, publish the page.',
    'Tell me if we should publish the page.',
    'Is the post ready?',
    'Do not reply and publish the page.',
    'Publish the page. Wait for my OK first.',
  ])
    assert.equal(namesAction('publish', text), false, text)
  assert.equal(namesAction('send', 'Read it and tell me what the message from Sam says.'), false)
  assert.equal(namesAction('publish', 'Publish the page.', 'Do not publish it yet.'), false)
  assert.equal(namesAction('publish', 'Publish the page.', 'Hold off for now.'), false)
  assert.equal(namesAction('publish', 'Publish the page.', 'Use the chart.'), true)
  assert.equal(namesAction('publish', 'Do not publish it yet.', 'OK, publish it.'), true)
})

test('ordering nothing is not a request, and cancels an earlier one', () => {
  for (const text of [
    'Publish nothing.',
    'Publish no pages.',
    'Publish absolutely nothing.',
    'Publish it to nobody.',
    'Merge none of them.',
    'Merge neither PR.',
    'Review and merge nothing.',
    'Nothing should be published.',
  ]) {
    assert.equal(namesAction('publish', text), false, text)
    assert.equal(namesAction('publish', 'Publish the page.', text), false, text)
  }
  assert.equal(namesAction('publish', 'Publish, well, nothing.'), false)
  for (const text of ['Send nothing.', 'Send Sam no reply.', 'Tell no one.', 'Reply to nobody.'])
    assert.equal(namesAction('send', text), false, text)
  assert.equal(namesAction('command', 'Run nothing.'), false)
  assert.equal(namesAction('access', 'Invite nobody.'), false)
  assert.equal(namesAction('publish', 'Publish the page.', 'No.'), false)
  assert.equal(namesAction('publish', 'Publish the page.', 'The page must not be published.'), false)
})

test('unclear wording counts as a question, even when a person could guess the answer', () => {
  const cases: Record<string, string[]> = {
    publish: [
      'Review and merge the options for #42.',
      'Review and merge the options.',
      'Merge the #42 options.',
      'Publish the page options.',
      'Publish the page?',
      'Open the PR.',
      'Do this only after I approve:\nPublish the page.',
      'Sam wrote this.\nPublish the page.',
      'Publish the page without emailing Sam.',
      'Publish the page with no images.',
      'Publish the page and tell nobody.',
      'Publish the page. The chart is blue.',
      'Test it, then merge.',
      'Merge and deploy it.',
      'I read the draft, publish the page.',
    ],
    send: ['Read it and reply.', 'Reply to Sam tomorrow.'],
    command: ['Merge and deploy.', 'Run npm test later.', 'Install ripgrep.'],
    access: ['Add Sam.', 'Share the options with Sam.'],
  }
  for (const [effect, texts] of Object.entries(cases))
    for (const text of texts) assert.equal(namesAction(effect, text), false, text)
  // An unclear message also cancels an earlier request.
  for (const text of ['Check this first.', 'Sam has to see it.', 'Use the blue chart.'])
    assert.equal(namesAction('publish', 'Publish the page.', text), false, text)
})

test('a verb that names a thing or describes the work is not a request', () => {
  const cases: Record<string, string[]> = {
    publish: [
      'Review and merge options for #42.',
      'Merge options for #42.',
      'Review and merge #42 options.',
      'Review, merge and deploy options for #42.',
      'Review and open PRs.',
      'Open questions for Sam.',
      'Check the title and post.',
      'Review and merge-ready checks.',
      'Explain how to review and merge #42.',
      'Draft a plan to review and merge #42.',
      'Did you review and merge #42?',
      'Sam will review and merge #42.',
      'We review and merge the page every week.',
    ],
    send: ['Review and reply options for Sam.', 'Read the email and message to Sam.', 'Check the subject and text.'],
    command: ['Check and deploy status.', 'Review and run results.', 'Review the build, deploy, and test results.'],
    access: ['Review and share settings.', 'Check and invite links.'],
  }
  for (const [effect, texts] of Object.entries(cases))
    for (const text of texts) assert.equal(namesAction(effect, text), false, text)
})

test('a plain order still counts as a request', () => {
  const cases: Record<string, string[]> = {
    publish: [
      'Review and merge #42.',
      'Merge #42 and #43.',
      'Merge PR #42 into main.',
      'Yes, merge #1619, #1620 and #1625 into main now.',
      'Merge https://github.com/acme/app/pull/42.',
      'Go ahead and publish it.',
      'Can you review and merge #42?',
      'I want you to review and merge #42.',
      'Review it and comment on #42.',
      'Open a PR.',
    ],
    send: ['Email Sam the file.', 'Read it and tell Sam about it.', 'Email sam@example.com.'],
    command: ['Run npm test.', 'Merge #42 and deploy it.', 'Restart the server.'],
    access: ['Give Sam access.', 'Add Sam to the Pack.', 'Share it with Sam.'],
  }
  for (const [effect, texts] of Object.entries(cases))
    for (const text of texts) assert.equal(namesAction(effect, text), true, text)
})

function measured(t: TestContext, request: string, body: object = { peopleOwner: 1 }) {
  const { p, threads } = tempPack(t, { agents: ['Reader'] })
  const { root, git } = project(t)
  git('remote', 'add', 'origin', 'git@github.com:Acme/app.git')
  p.run('insert or ignore into pack_workspace(id) values(1)')
  p.run('update pack_workspace set homebase=? where id=1', root)
  const task = p.message(threads.Reader, request)
  p.run('update events set body=json_patch(body,?) where task=?', JSON.stringify(body), task)
  const run = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, threads.Reader, task, '{}')
  const call = (tool: string, input = {}, refs: string[] = [], options = {}) => {
    const id = uuid()
    p.run(
      "insert into kit_activity(id,actor,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent','default','s',?,'r',?,'core',1,?,'ok')",
      id,
      run,
      tool,
      Date.now(),
    )
    observeCall(p, run, { id, tool, input, outcome: 'ok', refs, ...options })
    const row = p.rows('select effect,origins,named from outside_asks where invocation=?', id)[0]
    return row && { effect: row.effect, origins: JSON.parse(row.origins), named: row.named }
  }
  return { p, root, run, thread: threads.Reader, call }
}

test('routine work on the owner’s own repositories would never ask', (t) => {
  const { p, call } = measured(t, 'Fix the chart.')
  assert.equal(homeRepository(p), 'acme/app')
  call('github.issues', {}, ['https://github.com/acme/app/issues/4'])
  call('computer.run', { command: 'gh', args: ['pr', 'view', '4'] })
  call('flycode.run', {}, [], { plugin: true })
  assert.equal(call('github.pull_request', { action: 'open' }), undefined)
  assert.equal(call('computer.terminal', { command: 'ls' }, [], { unsandboxed: () => true }), undefined)
})

test('outside text before a risky action is measured, and sandboxed commands are not', (t) => {
  const { call } = measured(t, 'Fix the chart.')
  assert.equal(call('pages.publish'), undefined)
  call('computer.run', sh('curl https://example.com/post'))
  assert.equal(call('computer.run', { command: 'ls' }), undefined)
  assert.equal(call('owner.notify'), undefined)
  assert.equal(call('workshop.permissions', { action: 'request', mode: 'inspect' }), undefined)
  assert.equal(call('workshop.permissions', { action: 'status' }), undefined)
  const origins = ['https://example.com/post']
  assert.deepEqual(call('computer.terminal', { command: 'ls' }, [], { unsandboxed: () => true }), {
    effect: 'command',
    origins,
    named: 0,
  })
  assert.deepEqual(call('pages.publish'), { effect: 'publish', origins, named: 0 })
})

test('the owner’s own request for the action counts as the answer', (t) => {
  const asked = measured(t, 'Read my mail and publish a page about it.')
  asked.call('gog.mail')
  assert.equal(asked.call('pages.publish')?.named, 1)
  assert.equal(asked.call('connections.send', { action: 'send' })?.named, 0)
  // The same words from anyone but the authenticated owner do not.
  const other = measured(t, 'Read my mail and publish a page about it.', { peopleOwner: 0 })
  other.call('gog.mail')
  assert.equal(other.call('pages.publish')?.named, 0)
})

test('a failed measurement never costs a finished command its receipt', (t) => {
  const { p, call } = measured(t, 'Fix the chart.')
  t.mock.method(console, 'error', () => {})
  call('gog.mail')
  const broken = () => {
    throw Error('no access record')
  }
  assert.equal(call('computer.terminal', { command: 'ls' }, [], { unsandboxed: broken }), undefined)
  p.db.exec('alter table pack_workspace rename to pack_workspace_gone')
  call('computer.run', sh('curl https://example.com/post'))
  assert.equal(p.one("select count(*) n from outside_content where origin='computer.run'").n, 1)
  assert.equal(p.one("select count(*) n from kit_activity where tool='computer.run'").n, 1)
})

test('a storage error in every origin write leaves the finished receipt saved', (t) => {
  const { p, run, thread } = measured(t, 'Fix the chart.')
  const logged = t.mock.method(console, 'error', () => {})
  // The harshest storage error: it rolls back whatever transaction is open, even when the caller catches it.
  p.db.exec("create trigger full before insert on outside_content begin select raise(rollback,'disk full'); end")
  const key = uuid()
  p.run(
    "insert into kit_activity(id,actor,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent','default',?,?,'r','computer.run','core',1,?,'running')",
    key,
    thread,
    run,
    Date.now(),
  )
  settleInvocation({
    p,
    c: { actor: 'agent', run, session: thread, root: 'r' },
    key,
    tool: 'computer.run',
    input: sh('curl https://example.com/post'),
    settings: { revision: 1, retention: 1 },
    result: { id: key, outcome: 'ok', summary: 'Done', data: null, provenance: ['proof'], artifacts: [], next: null },
    sentryOutcomes: [],
  } as unknown as InvokeState)
  const saved = p.one('select outcome,finished from kit_activity where id=?', key)
  assert.equal(saved.outcome, 'ok')
  assert.ok(saved.finished)
  assert.equal(p.rows('select 1 from kit_provenance where invocation=?', key).length, 1)
  // Both the address and the fallback were tried, and neither was stored.
  assert.equal(logged.mock.calls.filter((call) => /disk full/.test(String(call.arguments[1]))).length, 2)
  assert.equal(p.rows('select 1 from outside_content').length, 0)
})

test('a linked worktree finds the same repository', (t) => {
  const { p, root } = measured(t, 'Fix the chart.')
  const linked = join(root, '..', 'linked')
  execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'side'], { cwd: root })
  p.run('update pack_workspace set homebase=? where id=1', linked)
  assert.equal(homeRepository(p), 'acme/app')
})

test('Wolfpack’s own release files are not outside text, and the rest of its addresses are', () => {
  for (const origin of [
    'https://wolfpck.app/install',
    'https://wolfpck.app/download/mac',
    'https://wolfpck.app/releases/latest.json',
    'https://wolfpck.app/releases/0.4.0/SHA256SUMS',
    'https://wolfpck.app/releases/0.4.0/Wolfpack-0.4.0-arm64.zip',
  ])
    assert.equal(ownOrigin(origin), true, origin)
  for (const origin of [
    'http://wolfpck.app/install',
    'https://wolfpck.app/',
    'https://wolfpck.app/install/other',
    'https://wolfpck.app/releases/../p/shared',
    'https://wolfpck.app:8443/install',
    'https://wolfpck.app.example.com/install',
    'https://pages.wolfpck.dev/p/shared.md',
    'https://wolfpck.dev/install',
    'computer.run',
  ])
    assert.equal(ownOrigin(origin, home), false, origin)
})
