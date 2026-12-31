import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { prListener } from '../server/pr-listener.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'

const pull = (n: number) => `https://github.com/org/repo/pull/${n}`
const review = 'com.github.pull_request.review.submitted.v1'

// Stands in for gh. It keeps its subscriptions in a file and prints whatever is appended to the feed.
const fake = `#!${process.execPath}
const fs = require('node:fs'), { join, dirname } = require('node:path')
const at = (name) => join(dirname(__filename), name)
const read = (name, or) => { try { return fs.readFileSync(at(name), 'utf8') } catch { return or } }
const args = process.argv.slice(2), value = (flag) => args[args.indexOf(flag) + 1]
fs.appendFileSync(at('calls'), args.join(' ') + '\\n')
const fail = read('fail', '')
if (fail) { console.error(fail); process.exit(fail.includes('auth') ? 4 : 1) }
const subs = JSON.parse(read('subs', '[]')), put = (s) => {
  // Another gh may be reading it, so it never sees half a file.
  fs.writeFileSync(at('subs.' + process.pid), JSON.stringify(s))
  fs.renameSync(at('subs.' + process.pid), at('subs'))
}
if (args[2] === 'list') console.log(JSON.stringify(subs))
else if (args[2] === 'create') {
  const id = 'sub_' + value('--resource').split('/').pop()
  put([...subs, { id, resourceUrl: value('--resource'), eventTypes: value('--event').split(',') }])
  console.log(id)
} else if (args[2] === 'delete') put(subs.filter((s) => s.id !== args[3]))
else {
  const id = value('--subscription')
  fs.writeFileSync(at('pid-' + id), String(process.pid))
  console.error('Listening for events.')
  let seen = 0
  setInterval(() => {
    const text = read('feed-' + id, '')
    if (text.length > seen) { const next = text.slice(seen); seen = text.length; if (next.startsWith('exit')) process.exit(1); process.stdout.write(next) }
  }, 10)
}
`

function fixture(t: TestContext, targets: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-listener-'))
  const gh = join(dir, 'gh')
  writeFileSync(gh, fake)
  chmodSync(gh, 0o755)
  const f = {
    dir,
    gh,
    targets,
    asked: 0,
    time: Date.now(),
    checks: [] as { url: string; event: string }[],
    calls: (verb: string) =>
      (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '')
        .split('\n')
        .filter((l) => l.startsWith('event ' + verb)),
    subs: () => JSON.parse(readFileSync(join(dir, 'subs'), 'utf8')) as { id: string }[],
    pid: (id: string) => Number(readFileSync(join(dir, 'pid-' + id), 'utf8')),
    feed: (id: string, text: string) => appendFileSync(join(dir, 'feed-' + id), text),
    open: (found: () => string | undefined = () => gh) => {
      const l = prListener(
        dir,
        async (action, args: any) => {
          if (action === 'pullListenTargets') return (f.asked++, f.targets)
          f.checks.push(args)
        },
        { gh: found, every: 3_600_000, now: () => f.time },
      )
      t.after(() => l.close())
      return l
    },
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return f
}

async function until(met: () => boolean, what: string) {
  for (const end = Date.now() + 10_000; !met(); await new Promise((r) => setTimeout(r, 10)))
    assert.ok(Date.now() < end, 'timed out: ' + what)
}
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

test('it is off until a repository is named, then an event starts one check of its pull request', async (t) => {
  const f = fixture(t, [pull(7)])
  const l = f.open()
  await l.tick()
  assert.equal(l.health(), undefined)
  assert.deepEqual([f.asked, f.calls('')], [0, []], 'nothing runs while it is off')

  await l.choose(['org/repo'])
  await until(() => l.health()!.listening === 1, 'attached')
  assert.deepEqual(l.health(), { listening: 1, wanted: 1 })
  assert.equal(f.checks.length, 1, 'one check for what happened before it listened')
  f.feed(
    'sub_7',
    JSON.stringify({ id: 'e1', type: review, data: { api_url: 'x' } }) +
      '\nnot json\n' +
      JSON.stringify({ id: 'e2', type: 'other' }) +
      '\n',
  )
  await until(() => f.checks.length === 2, 'the event')
  assert.deepEqual(f.checks[1], { url: pull(7), event: 'e1' })

  const pid = f.pid('sub_7')
  await l.choose([])
  await until(() => !alive(pid), 'gh stopped')
  assert.deepEqual(f.subs(), [], 'its subscription is given back')
  assert.equal(l.health(), undefined)
})

test('it listens to at most 20 and leaves room and other subscriptions on the account alone', async (t) => {
  const f = fixture(
    t,
    Array.from({ length: 30 }, (_, i) => pull(i + 1)),
  )
  const others = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: 'other_' + i, resourceUrl: pull(500 + i), eventTypes: [review] }))
  writeFileSync(join(f.dir, 'subs'), JSON.stringify(others(77)))
  const l = f.open()
  await l.choose(['org/repo'])
  assert.equal(f.subs().length, 80)
  await until(() => l.health()!.listening === 3, 'three fit')
  assert.deepEqual(l.health(), { listening: 3, wanted: 20, problem: 'limit' })
  await l.choose([])
  assert.equal(f.subs().length, 77)
})

test('a subscription somebody else made is shared and never deleted', async (t) => {
  const f = fixture(t, [pull(7)])
  const first = f.open()
  await first.choose(['org/repo'])
  const [made] = f.subs()
  first.close()
  writeFileSync(join(f.dir, 'pr-listener.json'), JSON.stringify({ repositories: ['org/repo'] }))
  const l = f.open()
  await l.tick()
  await until(() => l.health()!.listening === 1, 'attached')
  assert.equal(f.calls('subscription create').length, 1)
  await l.choose([])
  assert.deepEqual(f.subs(), [made])
})

for (const [problem, text] of [
  ['gh_missing', ''],
  ['gh_too_old', 'unknown command "event" for "gh"'],
  ['signed_out', 'To get started with GitHub CLI, please run:  gh auth login'],
  ['not_enabled', 'event subscriptions are in preview and not enabled for this account'],
  ['limit', 'HTTP 422: Subscription limit exceeded'],
])
  test(`it waits longer each time instead of retrying at once: ${problem}`, async (t) => {
    const f = fixture(t, [pull(7)])
    writeFileSync(join(f.dir, 'fail'), text)
    let looked = 0
    const l = f.open(() => (looked++, problem === 'gh_missing' ? undefined : f.gh))
    await l.choose(['org/repo'])
    assert.equal(l.health()!.problem, problem)
    const tries = () => (problem === 'gh_missing' ? looked : f.calls('').length)
    assert.equal(tries(), 1)
    for (let i = 0; i < 20; i++) await l.tick()
    assert.equal(tries(), 1)
    f.time += 5 * 60_000 + 1
    await l.tick()
    assert.equal(tries(), 2)
    f.time += 5 * 60_000 + 1
    await l.tick()
    assert.equal(tries(), 2, 'the second wait is longer')
  })

test('a listener that keeps ending is started again later each time, and recovers', async (t) => {
  const f = fixture(t, [pull(7)])
  const l = f.open()
  await l.choose(['org/repo'])
  const starts = () => f.calls('listen').length
  await until(() => l.health()!.listening === 1, 'attached')
  f.feed('sub_7', 'exit')
  await until(() => l.health()!.listening === 0, 'ended')
  await l.tick()
  assert.equal(starts(), 1)
  f.time += 30_001
  await l.tick()
  await until(() => starts() === 2, 'second start')
  await until(() => l.health()!.listening === 0, 'ended again')
  f.time += 30_001
  await l.tick()
  assert.equal(starts(), 2, 'the second wait is longer')
  rmSync(join(f.dir, 'feed-sub_7'))
  f.time += 60_001
  await l.tick()
  await until(() => l.health()!.listening === 1, 'recovered')
  assert.equal(f.calls('subscription create').length, 1, 'it uses the same subscription')
})

test('gh ends with the server, also when the server is killed', async (t) => {
  const f = fixture(t, [pull(7)])
  writeFileSync(join(f.dir, 'pr-listener.json'), JSON.stringify({ repositories: ['org/repo'] }))
  const script = `
    const { prListener } = await import(${JSON.stringify(join(import.meta.dirname, '../server/pr-listener.ts'))})
    setInterval(() => {}, 1000)
    prListener(${JSON.stringify(f.dir)}, async (a) => a === 'pullListenTargets' ? ['${pull(7)}'] : true, { gh: () => ${JSON.stringify(f.gh)} }).tick()`
  const server = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' })
  t.after(() => server.kill('SIGKILL'))
  await until(() => existsSync(join(f.dir, 'pid-sub_7')) && f.pid('sub_7') > 0, 'gh started')
  const pid = f.pid('sub_7')
  assert.ok(alive(pid))
  server.kill('SIGKILL')
  await until(() => !alive(pid), 'gh stopped')
})

test('only the control credential on this computer can switch it on', async (t) => {
  const { url, token } = await wolfpackd(t)
  const call = (auth?: string, body?: unknown) =>
    fetch(url + '/v1/pr-listener', {
      method: body ? 'PUT' : 'GET',
      headers: { ...(auth && { authorization: 'Bearer ' + auth }), 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  assert.equal((await call()).status, 401)
  assert.equal((await call(undefined, { repositories: ['org/repo'] })).status, 401)
  assert.equal((await call(token, { repositories: ['not a repository'] })).status, 400)
  assert.deepEqual(await (await call(token)).json(), { repositories: [] })
  assert.equal((await (await fetch(url + '/healthz')).json()).prListener, undefined)
  assert.deepEqual(await (await call(token, { repositories: ['Org/Repo'] })).json(), {
    repositories: ['org/repo'],
    listening: 0,
    wanted: 0,
  })
  assert.deepEqual((await (await fetch(url + '/healthz')).json()).prListener, { listening: 0, wanted: 0 })
})
