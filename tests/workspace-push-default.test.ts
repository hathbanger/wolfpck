import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import type { RepositoryProvider } from '../runtime/toolkit/github-repository.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { executable } from '../runtime/toolkit/integrations.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { tempDir } from './fixtures/pack.ts'
import { noTypedWorkspace, typedWorkspace } from './fixtures/typed-workspace.ts'

const gitBin = '/usr/bin/git'
const git = (cwd: string, ...args: string[]) =>
  execFileSync(gitBin, ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim()
const skip = !existsSync(gitBin) || !existsSync('/usr/bin/openssl') || !executable('gh')

// Real git pushes over HTTPS to a repository in a temporary folder. Only github.com's address and API are replaced.
async function homebase(
  t: TestContext,
  defaultBranch: () => Promise<string>,
  publish = 'trunk',
  files: Record<string, string> = {},
) {
  const dir = realpathSync(tempDir(t))
  const home = join(dir, 'home'),
    served = join(dir, 'served'),
    hosted = join(served, 'acme', 'ledger.git')
  mkdirSync(hosted, { recursive: true })
  execFileSync(gitBin, ['init', '-q', '--bare', '-b', 'trunk', hosted])
  git(hosted, 'config', 'http.receivepack', 'true')
  execFileSync(
    '/usr/bin/openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
      '-keyout',
      join(dir, 'server-key'),
      '-out',
      join(dir, 'server.crt'),
    ],
    { stdio: 'ignore' },
  )
  const server = createServer(
    { key: readFileSync(join(dir, 'server-key')), cert: readFileSync(join(dir, 'server.crt')) },
    (req, res) => {
      const url = new URL(req.url!, 'https://localhost')
      const cgi = spawn(gitBin, ['http-backend'], {
        env: {
          PATH: '/usr/bin:/bin',
          GIT_PROJECT_ROOT: served,
          GIT_HTTP_EXPORT_ALL: '1',
          REQUEST_METHOD: req.method!,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          REMOTE_USER: 'agent',
          ...(req.headers['content-encoding'] && { HTTP_CONTENT_ENCODING: String(req.headers['content-encoding']) }),
          ...(req.headers['git-protocol'] && { HTTP_GIT_PROTOCOL: String(req.headers['git-protocol']) }),
        },
      })
      cgi.stdin.on('error', () => {})
      req.pipe(cgi.stdin)
      const out: Buffer[] = []
      cgi.stdout.on('data', (part) => out.push(part))
      cgi.on('close', () => {
        const all = Buffer.concat(out),
          end = all.indexOf('\r\n\r\n')
        const headers = all
          .subarray(0, end)
          .toString()
          .split('\r\n')
          .map((line) => line.split(/:\s*/, 2) as [string, string])
        const status = headers.find(([name]) => name === 'Status')
        res.writeHead(
          Number(status?.[1].slice(0, 3) ?? 200),
          Object.fromEntries(headers.filter((one) => one !== status)),
        )
        res.end(all.subarray(end + 4))
      })
    },
  )
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const data = join(dir, 'profile', 'packs')
  const p = new Pack(data, randomUUID(), 'Pushes')
  t.after(() => (p.db.close(), server.close(), server.closeAllConnections()))
  execFileSync(gitBin, ['init', '-q', '-b', 'trunk', home])
  git(home, 'remote', 'add', 'origin', 'https://github.com/acme/ledger.git')
  git(
    home,
    'config',
    `url.https://localhost:${(server.address() as AddressInfo).port}/.insteadOf`,
    'https://github.com/',
  )
  git(home, 'config', 'http.sslCAInfo', join(dir, 'server.crt'))
  const commit = (branch: string, text: string, files: Record<string, string> = {}) => {
    git(home, 'checkout', '-q', '-B', branch)
    for (const [path, content] of Object.entries({ 'a.txt': text, ...files })) {
      mkdirSync(dirname(join(home, path)), { recursive: true })
      writeFileSync(join(home, path), content)
    }
    git(home, 'add', '-A')
    git(home, 'commit', '-qm', text)
    return git(home, 'rev-parse', 'HEAD')
  }
  const first = commit('trunk', 'first', files)
  // A blocking push over HTTPS would wait for the server in this same process.
  if (publish) git(home, 'push', '-q', hosted, 'trunk:' + publish)
  await mount(p, home)
  p.run('update pack_workspace set homebase=? where id=1', home)
  const thread = p.agent('Gitter', 'Engineering', 'G', { provider: 'ollama', model: 'fixture' })
  const task = p.message(thread, 'I approve it: push this straight to the default branch.')
  p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
  const segment = randomUUID()
  p.run(
    'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
    segment,
    thread,
    task,
    JSON.stringify({ workspace: { homebase: home } }),
  )
  const provider = {
    connect: async () => async (endpoint: string) => {
      assert.equal(endpoint, '')
      return { default_branch: await defaultBranch() }
    },
    resolveRemotes: async () => [{ name: 'origin', github: 'acme/ledger' }],
  } as unknown as RepositoryProvider
  return {
    home,
    commit,
    first,
    push: (input: Record<string, unknown>) =>
      invoke(
        p,
        agentPrincipal(p, p.one('select * from tasks where id=?', task), segment),
        'workspace.push',
        input,
        undefined,
        undefined,
        false,
        undefined,
        provider,
      ),
    hosted: () =>
      Object.fromEntries(
        git(hosted, 'for-each-ref', '--format=%(refname) %(objectname)')
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split(' ')),
      ),
  }
}

test(
  'a push to the default branch is refused by what GitHub calls the default, and other branches still go',
  { skip },
  async (t) => {
    const f = await homebase(t, async () => 'trunk')
    const before = { 'refs/heads/trunk': f.first }
    f.commit('trunk', 'second')
    for (const input of [
      { branch: 'trunk' },
      { branch: 'trunk', force: true },
      { branch: 'trunk', title: 'Ship it', base: 'other' },
    ]) {
      const refused = await f.push(input)
      assert.equal(refused.outcome, 'denied', refused.summary)
      assert.match(refused.summary, /trunk is the default branch.*new branch.*pull request.*even when the owner asks/s)
      assert.deepEqual(f.hosted(), before)
    }
    // main is an ordinary branch here.
    const main = f.commit('main', 'third')
    const pushed = await f.push({ branch: 'main' })
    assert.equal(pushed.outcome, 'ok', pushed.summary)
    assert.deepEqual(f.hosted(), { ...before, 'refs/heads/main': main })
    const again = f.commit('main', 'fourth')
    assert.equal((await f.push({ branch: 'main' })).outcome, 'ok')
    assert.deepEqual(f.hosted(), { ...before, 'refs/heads/main': again })
  },
)

test('no other spelling reaches the default branch', { skip }, async (t) => {
  const f = await homebase(t, async () => 'trunk')
  f.commit('trunk', 'second')
  const names = [
    'HEAD',
    'refs/heads/trunk',
    'heads/trunk',
    'HEAD:trunk',
    'trunk:trunk',
    '+trunk',
    'HEAD:refs/heads/trunk',
    ':trunk',
    '@',
    'trunk ',
    '--all',
    'trunk^{}',
  ]
  for (const branch of names) {
    const refused = await f.push({ branch, force: true })
    assert(['failed', 'denied'].includes(refused.outcome), branch + ': ' + refused.summary)
    assert.deepEqual(f.hosted(), { 'refs/heads/trunk': f.first }, branch)
  }
  // Local branches that borrow the full name stay separate branches on GitHub.
  for (const name of ['refs/heads/trunk', 'heads/trunk']) {
    git(f.home, 'update-ref', 'refs/heads/' + name, 'HEAD')
    const pushed = await f.push({ branch: name })
    assert.equal(pushed.outcome, 'ok', pushed.summary)
    assert.equal(f.hosted()['refs/heads/trunk'], f.first)
    assert(f.hosted()['refs/heads/' + name])
  }
})

test('nothing is pushed while GitHub cannot say which branch is the default', { skip }, async (t) => {
  let answer = async () => {
    throw Error('HTTP 502')
  }
  const f = await homebase(t, () => answer())
  f.commit('feature', 'second')
  for (const next of [answer, async () => '' as never]) {
    answer = next
    const refused = await f.push({ branch: 'feature' })
    assert.equal(refused.outcome, 'failed')
    assert.match(refused.summary, /did not say which branch is the default/)
    assert.deepEqual(f.hosted(), { 'refs/heads/trunk': f.first })
  }
})

test(
  'the first branch of an empty repository can be pushed, and the next push to it is refused',
  { skip },
  async (t) => {
    const f = await homebase(t, async () => 'trunk', '')
    assert.deepEqual(f.hosted(), {})
    const pushed = await f.push({ branch: 'trunk' })
    assert.equal(pushed.outcome, 'ok', pushed.summary)
    assert.deepEqual(f.hosted(), { 'refs/heads/trunk': f.first })
    assert.equal((await f.push({ branch: 'trunk' })).outcome, 'ok', 'nothing left to push')
    f.commit('trunk', 'second')
    assert.equal((await f.push({ branch: 'trunk' })).outcome, 'denied')
    assert.deepEqual(f.hosted(), { 'refs/heads/trunk': f.first })
  },
)

test(
  'new type errors come back before anything is pushed, and the same version then goes through',
  { skip: skip || noTypedWorkspace },
  async (t) => {
    const f = await homebase(t, async () => 'trunk', 'trunk', typedWorkspace)
    const bad = f.commit('feature', 'second', { 'packages/app/src/index.ts': 'BAD already\nBAD fresh\n' })
    // The version pushed is the commit, whatever the checkout holds by then.
    writeFileSync(join(f.home, 'packages/app/src/index.ts'), 'unfinished\n')
    const held = await f.push({ branch: 'feature' })
    assert.equal(held.outcome, 'failed')
    assert.match(held.summary, /Nothing was pushed: 1 type error\. packages\/app\/src\/index\.ts:2 TS2304/)
    assert.deepEqual(f.hosted(), { 'refs/heads/trunk': f.first })
    assert.equal(git(f.home, 'status', '--short'), 'M packages/app/src/index.ts')
    const pushed = await f.push({ branch: 'feature' })
    assert.equal(pushed.outcome, 'ok', pushed.summary)
    assert.match(pushed.summary, /1 type error you were shown/)
    assert.equal(f.hosted()['refs/heads/feature'], bad)
    f.commit('feature', 'third', {
      'packages/app/src/index.ts': 'BAD already\n',
      'packages/core/src/index.ts': 'export const three = 3\n',
    })
    assert.equal((await f.push({ branch: 'feature' })).outcome, 'ok')
    f.commit('feature', 'fourth', { 'packages/core/src/index.ts': 'export const four = 4\n' })
    assert.match((await f.push({ branch: 'feature' })).summary, /Types passed/)
  },
)

test(
  'a filter that a repository only names is never run while its version is checked and pushed',
  { skip: skip || noTypedWorkspace },
  async (t) => {
    const f = await homebase(t, async () => 'trunk', 'trunk', {
      ...typedWorkspace,
      '.gitattributes': '* filter=stamp\n',
      stamp: 'touch "$(dirname "$0")/../stamped"\ncat\n',
    })
    const stamped = join(f.home, '../stamped')
    // Configured, the same filter does run, so the missing stamp below means something.
    const smudge = 'filter.stamp.smudge=sh ' + join(f.home, 'stamp')
    git(f.home, '-c', smudge, 'checkout-index', '--all', '--prefix=' + join(f.home, '../control') + '/')
    assert(existsSync(stamped))
    rmSync(stamped)

    const sha = f.commit('feature', 'second', { 'packages/app/src/index.ts': 'BAD already\nBAD fresh\n' })
    // The error makes it write out the base branch as well.
    const held = await f.push({ branch: 'feature' })
    assert.match(held.summary, /Nothing was pushed: 1 type error/)
    const pushed = await f.push({ branch: 'feature' })
    assert.equal(pushed.outcome, 'ok', pushed.summary)
    assert.equal(f.hosted()['refs/heads/feature'], sha)
    assert.equal(existsSync(stamped), false)
  },
)
