import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { cli } from '../runtime/ceremony-services.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { GithubCache, githubReads } from '../runtime/toolkit/github-cache.ts'
import {
  githubRepositoryApi,
  inspectPath,
  repositoryProvider,
  type RepositoryProvider,
} from '../runtime/toolkit/github-repository.ts'
import { hostPathExecutable } from '../runtime/toolkit/host-executable.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { fixtureBinding, tempDir } from './fixtures/pack.ts'

const sha = (letter: string) => letter.repeat(40)
const commit = sha('a')
const signal = () => AbortSignal.timeout(30_000)
const token = 'ghp_' + 'A1b2C3d4'.repeat(5)

/** Stands in for gh and GitHub. Answers come from files, so a test can change them between two reads. */
function github(t: TestContext, dir = tempDir(t)) {
  const gh = join(dir, 'gh')
  const state = join(dir, 'state.json')
  const log = join(dir, 'log')
  writeFileSync(
    gh,
    `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const path = args.find((arg) => arg.startsWith('repos/'))
const sent = args[args.indexOf('-H') + 1]
const tag = args.includes('-H') ? sent.slice('If-None-Match: '.length) : ''
const answer = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'))[path] ?? { status: 404 }
const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET'
const etag = '"' + require('node:crypto').createHash('sha1').update(JSON.stringify(answer.body ?? null)).digest('hex') + '"'
const status = answer.status ?? (method === 'GET' && tag === etag ? 304 : 200)
fs.appendFileSync(${JSON.stringify(log)}, method + ' ' + status + ' ' + path + '\\n')
if (args.includes('--include')) process.stdout.write('HTTP/2.0 ' + status + ' X\\r\\n' + (status < 400 && !answer.untagged ? 'Etag: ' + etag + '\\r\\n' : '') + (answer.headers ?? '') + '\\r\\n')
if (status === 200) process.stdout.write(args.includes('--slurp') ? JSON.stringify([answer.body]) : JSON.stringify(answer.body))
else { process.stderr.write(answer.error ?? 'gh: HTTP ' + status); process.exitCode = 1 }
`,
  )
  chmodSync(gh, 0o755)
  const answers: Record<string, Row> = {}
  const save = () => writeFileSync(state, JSON.stringify(answers))
  save()
  return {
    gh,
    dir,
    put(path: string, answer: Row) {
      answers[path] = answer
      save()
    },
    /** What reached GitHub since the last look. */
    asked() {
      const lines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []
      writeFileSync(log, '')
      return lines
    },
  }
}

/** One repository with src/app.ts on one commit. */
function files(hub: ReturnType<typeof github>, repo: string, text = 'export const a = 1') {
  const at = 'repos/' + repo + '/git/'
  hub.put(at + 'commits/' + commit, { body: { sha: commit } })
  hub.put(at + 'trees/' + commit, {
    body: {
      tree: [
        { path: 'src', type: 'tree', mode: '040000', sha: sha('b') },
        { path: '.env', type: 'blob', mode: '100644', sha: sha('d') },
      ],
    },
  })
  hub.put(at + 'trees/' + sha('b'), {
    body: { tree: [{ path: 'app.ts', type: 'blob', mode: '100644', sha: sha('c') }] },
  })
  const blob = (contents: string) => ({ encoding: 'base64', content: Buffer.from(contents).toString('base64') })
  hub.put(at + 'blobs/' + sha('c'), { body: blob(text) })
  hub.put(at + 'blobs/' + sha('d'), { body: blob('PRIVATE=1') })
}
const paid = (lines: string[]) => lines.filter((line) => !line.startsWith('GET 304'))
const name = () => 'example/' + randomUUID().slice(0, 8)

test('a file read again costs no request, from another job too', async (t) => {
  const hub = github(t),
    repo = name()
  files(hub, repo)
  const read = async () => {
    const api = await githubRepositoryApi(repo, signal(), hub.gh)
    await api('git/commits/' + commit)
    return (await inspectPath(api, commit, 'src/app.ts', 0, signal())).text
  }
  const first = await read()
  assert.match(first, /export const a = 1/)
  assert.equal(paid(hub.asked()).length, 4)
  assert.equal(await read(), first)
  assert.deepEqual(hub.asked(), [`GET 304 repos/${repo}/git/commits/${commit}`], 'only the free question about access')
})

test('something that can change is asked for every time, and a change is seen at once', async (t) => {
  const hub = github(t),
    repo = name(),
    pull = `repos/${repo}/pulls/1`
  hub.put(pull, { body: { state: 'open' } })
  const api = await githubRepositoryApi(repo, signal(), hub.gh)
  const first = await api('pulls/1')
  first.state = 'changed by its reader'
  assert.deepEqual(await api('pulls/1'), { state: 'open' }, 'each reader gets its own copy')
  hub.put(pull, { body: { state: 'closed' } })
  assert.deepEqual(await api('pulls/1'), { state: 'closed' })
  assert.deepEqual(await api('pulls/1'), { state: 'closed' })
  assert.deepEqual(
    hub.asked().map((line) => line.slice(4, 7)),
    ['200', '304', '200', '304'],
  )
})

test('lost access shows on the next read, for files as well', async (t) => {
  const hub = github(t),
    repo = name()
  files(hub, repo)
  const api = await githubRepositoryApi(repo, signal(), hub.gh)
  await api('git/commits/' + commit)
  await inspectPath(api, commit, 'src/app.ts', 0, signal())
  for (const status of [404, 403, 401]) {
    for (const path of ['commits/' + commit, 'trees/' + commit, 'trees/' + sha('b'), 'blobs/' + sha('c')])
      hub.put('repos/' + repo + '/git/' + path, { status })
    const next = await githubRepositoryApi(repo, signal(), hub.gh)
    await assert.rejects(next('git/commits/' + commit))
    // Also without the look at the commit that every tool starts with.
    await assert.rejects(inspectPath(next, commit, 'src/app.ts', 0, signal()))
    await assert.rejects(next('git/blobs/' + sha('c')))
  }
})

/** Answers without a process: 'ok' sends the body, a number refuses, and a held version gets "not modified". */
const answer = (reply: string | number) => async (extra: string[]) => {
  if (typeof reply === 'string' && !extra.length) return `HTTP/2.0 200 OK\r\nEtag: "1"\r\n\r\n${reply}`
  const status = typeof reply === 'number' ? reply : 304
  throw Object.assign(Error('gh'), { stdout: `HTTP/2.0 ${status} X\r\n\r\n{}`, stderr: 'gh: HTTP ' + status })
}

test('code that was read is not shown again once access to code is withdrawn, though the pull request still is', async (t) => {
  const hub = github(t),
    repo = name()
  files(hub, repo)
  hub.put('repos/' + repo, { body: { full_name: repo } })
  hub.put(`repos/${repo}/pulls/1`, { body: { state: 'open' } })
  const api = await githubRepositoryApi(repo, signal(), hub.gh)
  await inspectPath(api, commit, 'src/app.ts', 0, signal())
  for (const path of ['commits/' + commit, 'trees/' + commit, 'trees/' + sha('b'), 'blobs/' + sha('c')])
    hub.put('repos/' + repo + '/git/' + path, {
      status: 403,
      error: 'gh: Resource not accessible by personal access token (HTTP 403)',
    })
  const next = await githubRepositoryApi(repo, signal(), hub.gh)
  assert.deepEqual(await next('pulls/1'), { state: 'open' })
  assert.deepEqual(await next(''), { full_name: repo })
  await assert.rejects(inspectPath(next, commit, 'src/app.ts', 0, signal()))
  await assert.rejects(next('git/blobs/' + sha('c')))
})

test('only a read that needs access to code lets held code out, and a refused one ends that', async () => {
  const at = 'repos/org/one',
    blob = at + '/git/blobs/' + sha('c')
  const cache = new GithubCache()
  await githubReads({}, cache)(blob, answer('{"code":1}'))
  // Another account in the same config folder has the same key.
  const shown = async (...before: [string, string | number][]) => {
    const reads = githubReads({}, cache)
    for (const [path, reply] of before) await reads(at + path, answer(reply)).catch(() => undefined)
    let asked = false
    await reads(blob, async (extra) => ((asked = true), answer('{"code":1}')(extra)))
    return !asked
  }
  const code = ['/git/commits/' + commit, '/branches/main', '/contents/a.ts?ref=main', '/compare/a...b?per_page=1']
  for (const path of code) {
    assert.equal(await shown([path, '{}']), true, path)
    for (const status of [401, 403, 404]) {
      assert.equal(await shown(['/branches/other', '{}'], [path, status]), false, `${path} ${status} after`)
      assert.equal(await shown([path, status], ['/branches/other', '{}']), false, `${path} ${status} before`)
    }
  }
  const others = ['', '/pulls/1', '/pulls/1/files?page=1', '/rules/branches/main', '/branches/main/protection']
  for (const path of [...others, '/actions/runs?head_sha=' + commit])
    assert.equal(await shown([path, '{}']), false, path)
  const switched = githubReads({}, cache)
  await switched(at, answer('{}'))
  await assert.rejects(switched(blob, answer(404)))
  assert.equal(cache.size > 0, true)
  await assert.rejects(switched(blob, answer(404)))
})

test('a held answer does not keep the rest of what gh printed in memory', async () => {
  setFlagsFromString('--expose_gc')
  const collect = runInNewContext('gc') as () => void
  const used = () => (collect(), process.memoryUsage().heapUsed)
  const cache = new GithubCache(),
    reads = githubReads({}, cache),
    before = used()
  // 100 MB of headers around 1,000 small answers.
  for (let n = 0; n < 1000; n++)
    await reads('repos/org/one/pulls/' + n, async () =>
      Buffer.from(
        `HTTP/2.0 200 OK\r\nX-Pad: ${'h'.repeat(100_000)}\r\nEtag: "version-${n}-of-this-answer"\r\n\r\n{"title":"pull request ${n}"}`,
      ).toString(),
    )
  const grown = used() - before
  assert.ok(cache.size > 0)
  assert.ok(grown < 20e6, `${Math.round(grown / 1e6)} MB`)
})

test('refusals, errors and writes are not kept, and a refusal is not covered up', async (t) => {
  const hub = github(t),
    repo = name(),
    pull = `repos/${repo}/pulls/1`
  const api = await githubRepositoryApi(repo, signal(), hub.gh)
  hub.put(pull, { status: 500 })
  await assert.rejects(api('pulls/1'))
  hub.put(pull, { body: { n: 1 } })
  assert.deepEqual(await api('pulls/1'), { n: 1 })
  hub.put(pull, {
    status: 403,
    error: 'gh: You have exceeded a secondary rate limit. (HTTP 403)',
    headers: 'Retry-After: 1\r\n',
  })
  await assert.rejects(api('pulls/1'), { outcome: 'limited' })
  hub.put(pull, { body: { n: 1 } })
  hub.asked()
  await api('pulls/1')
  assert.match(hub.asked()[0]!, /^GET 304/, 'a limit does not cost the copy')
  await api('pulls/1', 'PATCH', { n: 2 })
  await api('pulls/1', 'PATCH', { n: 2 })
  assert.deepEqual(
    hub.asked().map((line) => line.slice(0, 9)),
    ['PATCH 200', 'PATCH 200'],
  )
  hub.put(pull, { body: { n: 2 }, untagged: true })
  assert.deepEqual([await api('pulls/1'), await api('pulls/1')], [{ n: 2 }, { n: 2 }])
  assert.equal(paid(hub.asked()).length, 2, 'an answer without a version is not kept')
})

test('accounts and repositories never share an entry', async () => {
  const cache = new GithubCache()
  const answer = 'HTTP/2.0 200 OK\r\nEtag: "1"\r\n\r\n{"private":true}'
  const path = 'repos/org/one/git/blobs/' + sha('c')
  const seen: string[][] = []
  const ask = (output: string) => async (extra: string[]) => (seen.push(extra), output)
  const mine = githubReads({}, cache)
  await mine(path, ask(answer))
  await mine(path, async () => assert.fail('held'))
  const refused = async (extra: string[]) => {
    seen.push(extra)
    throw Object.assign(Error('gh'), { stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{}', stderr: 'HTTP 404' })
  }
  await assert.rejects(githubReads({ GH_CONFIG_DIR: '/other' }, cache)(path, refused))
  await assert.rejects(mine(path.replace('one', 'two'), refused))
  assert.deepEqual(seen, [[], [], []], 'neither knew of a copy')
  await mine(path, async () => assert.fail('still held'))
})

test('memory is capped, and what was used last stays', async () => {
  const cache = new GithubCache(10_000)
  const body = 'x'.repeat(1000)
  for (const key of ['a', 'b', 'c', 'd']) cache.set(key, { etag: key, body })
  assert.ok(cache.get('a'))
  cache.set('e', { etag: 'e', body })
  assert.deepEqual(
    ['a', 'b', 'c', 'd', 'e'].map((key) => !!cache.get(key)),
    [true, false, true, true, true],
  )
  assert.ok(cache.size <= 10_000)
  cache.set('big', { etag: '', body: 'x'.repeat(6000) })
  assert.equal(cache.get('big'), undefined)
  for (const key of ['a', 'c', 'd', 'e']) cache.delete(key)
  assert.equal(cache.size, 0)
  for (let n = 0; n < 1000; n++) cache.set('tiny' + n, { etag: '', body: '' })
  const kept = Array.from({ length: 1000 }, (_, n) => n).filter((n) => cache.get('tiny' + n)).length
  assert.ok(kept > 0 && kept <= 50, kept + ' tiny answers: an entry takes room of its own')
})

/** A running job of an agent in a Pack of its own, whose homebase is this repository. */
function packJob(t: TestContext, hub: ReturnType<typeof github>, repo: string) {
  const id = randomUUID(),
    data = join(tempDir(t), 'packs', id)
  mkdirSync(data, { recursive: true })
  const p = new Pack(data, id, 'Pack')
  t.after(() => p.db.close())
  const thread = p.agent('Bolt', 'Bolt', 'B', fixtureBinding)
  // The homebase is only identified, never read: the remote is fake.
  p.run("update pack_workspace set homebase='/usr/share', location='local' where id=1")
  const task = p.tx(() => {
    trackConversationWork(p, thread, p.message(thread, 'Read it'), 'Read it')
    return p.claim()!
  })
  p.run("insert into segments values('run',?,?,'{}','run',NULL,NULL,'{}')", thread, task.id)
  const c = agentPrincipal(p, task, 'run')
  const provider = {
    ...repositoryProvider,
    resolveRemotes: async () => [{ name: 'origin', github: repo }],
    connect: (name: string, abort: AbortSignal) => githubRepositoryApi(name, abort, hub.gh),
  } as unknown as RepositoryProvider
  const read = (path = 'src/app.ts') =>
    invoke(
      p,
      c,
      'github.repository',
      { action: 'files', revision: commit, path },
      ...([undefined, undefined, false, undefined, provider] as const),
    )
  return { p, read }
}

test('a Pack gets nothing that a Pack with another repository read', async (t) => {
  const hub = github(t),
    one = name(),
    two = name()
  files(hub, one, 'the first Pack only')
  const first = packJob(t, hub, one),
    second = packJob(t, hub, two)
  assert.match(JSON.stringify((await first.read()).data), /the first Pack only/)
  hub.asked()
  const other = await second.read()
  assert.notEqual(other.outcome, 'ok')
  assert.doesNotMatch(JSON.stringify(other), /the first Pack only/)
  assert.deepEqual(hub.asked(), [`GET 404 repos/${two}/git/commits/${commit}`])
  // The other repository has the commit but not the file, as a fork can.
  const at = `repos/${two}/git/`
  hub.put(at + 'commits/' + commit, { body: { sha: commit } })
  const partly = await second.read()
  assert.notEqual(partly.outcome, 'ok')
  assert.doesNotMatch(JSON.stringify(partly), /the first Pack only/)
})

test('permission, path rules and redaction still apply to what is held', async (t) => {
  const hub = github(t),
    repo = name()
  files(hub, repo, 'const key = "' + token + '"')
  const { p, read } = packJob(t, hub, repo)
  // Everything is held, also a file that agents may not read.
  const api = await githubRepositoryApi(repo, signal(), hub.gh)
  for (const path of [
    'commits/' + commit,
    'trees/' + commit,
    'trees/' + sha('b'),
    'blobs/' + sha('c'),
    'blobs/' + sha('d'),
  ])
    assert.ok(await api('git/' + path))
  const shown = await read()
  assert.equal(shown.outcome, 'ok', shown.summary)
  assert.match(JSON.stringify(shown.data), /const key/)
  assert.doesNotMatch(JSON.stringify(shown), new RegExp(token))
  hub.asked()
  const hidden = await read('.env')
  assert.notEqual(hidden.outcome, 'ok')
  assert.doesNotMatch(JSON.stringify(hidden), /PRIVATE/)
  p.run("insert into kit_denials(member,resource) select id,'github.repository' from agents")
  hub.asked()
  assert.notEqual((await read()).outcome, 'ok')
  assert.deepEqual(hub.asked(), [], 'refused before any request')
})

test('a poll asks for the same page again for free', async (t) => {
  // Only a program in a folder that nobody else can change is run by name, and the temporary folder may be open to all.
  const bin = mkdtempSync(join(homedir(), '.wolfpack-gh-fixture-'))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  const hub = github(t, bin),
    path = `repos/${name()}/rules/branches/main?per_page=100`
  hub.put(path, { body: [{ type: 'deletion' }] })
  const before = process.env.PATH
  process.env.PATH = hub.dir + ':' + before
  t.after(() => void (process.env.PATH = before))
  if (hostPathExecutable(['gh']) !== hub.gh) return t.skip('The home directory cannot hold a trusted stand-in for gh.')
  const args = ['api', '--hostname', 'github.com', path]
  for (let n = 0; n < 2; n++) assert.deepEqual(await cli('gh', args, '/', signal()), [{ type: 'deletion' }])
  assert.deepEqual(hub.asked(), ['GET 200 ' + path, 'GET 304 ' + path])
  hub.put(path, { status: 403 })
  await assert.rejects(cli('gh', args, '/', signal()))
})
