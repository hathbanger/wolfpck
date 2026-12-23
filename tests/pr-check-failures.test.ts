import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { packageFetchPolicy, run as runSandbox } from '../runtime/sandbox.ts'
import { gitFailure } from '../runtime/toolkit/pr-git-failure.ts'
import { hostFetchBlocker, installLockedPackages, MissingLockedPackage } from '../runtime/toolkit/pr-package-store.ts'

const exec = promisify(execFile)

async function checkout(t: import('node:test').TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-merge-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    LC_ALL: 'C',
  }
  const git = async (cwd: string, ...args: string[]) =>
    (await exec('/usr/bin/git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, env }))
      .stdout
  const origin = join(dir, 'origin'),
    work = join(dir, 'work')
  await git(dir, 'init', '-qb', 'main', origin)
  const commit = async (file: string, body: string) => {
    await writeFile(join(origin, file), body)
    await git(origin, 'add', file)
    await git(origin, 'commit', '-qm', file)
  }
  await commit('app.txt', 'one\n')
  await git(origin, 'config', 'uploadpack.allowFilter', 'true')
  await git(origin, 'checkout', '-qb', 'pr')
  await commit('pr.txt', 'pr\n')
  await git(origin, 'checkout', '-q', 'main')
  await commit('app.txt', 'two\n')
  await git(dir, 'clone', '-q', '--filter=blob:none', '--no-checkout', 'file://' + origin, work)
  await git(work, 'checkout', '-q', '--detach', 'origin/pr')
  const failure = async () => {
    const error = await git(work, 'merge', '--no-ff', '--no-commit', 'origin/main').then(
      () => assert.fail('merged'),
      (e) => e,
    )
    return gitFailure('merge', error, [work])
  }
  return { git, work, failure }
}

test('a merge stopped by a changed checkout names the file and is not called a conflict', async (t) => {
  const { work, failure } = await checkout(t)
  await writeFile(join(work, 'app.txt'), 'local\n')
  const error = await failure()
  assert.equal(error.outcome, 'failed')
  assert.match(error.message, /not a merge conflict.*\["app\.txt"\]/)
  assert.ok(!error.message.includes(work))
})

test('a merge that cannot download a file object says so', async (t) => {
  const { git, work, failure } = await checkout(t)
  await git(work, 'remote', 'set-url', 'origin', 'file:///nonexistent')
  assert.match((await failure()).message, /not a merge conflict. GitHub did not supply a file object/)
})

test('git timeouts keep their message and unknown failures keep the reason without credentials', () => {
  assert.equal(
    gitFailure('fetch', { killed: true }).message,
    'Isolated git fetch timed out. Re-read the current PR before retrying.',
  )
  const token = 'ghp_' + 'a1B2c3D4e5'.repeat(4)
  const error = gitFailure('push', { code: 1, stderr: 'remote: ' + token + '\nerror: rejected ' + token + '\n' })
  assert.match(error.message, /Isolated git push failed\. error: rejected/)
  assert.ok(!error.message.includes(token))
})

const registry = { resolution: { integrity: 'sha512-x' } }
test('the host downloads only plain registry entries', () => {
  const local = { resolution: { type: 'directory', directory: 'vendor/a' } }
  const archive = { resolution: { integrity: 'sha512-y', tarball: 'file:vendor/b.tgz' } }
  assert.equal(hostFetchBlocker({ packages: { a: registry, b: local, c: archive } }, ''), undefined)
  for (const resolution of [
    { type: 'git', repo: 'https://example.invalid/x.git', commit: 'a' },
    { tarball: 'https://example.invalid/x.tgz' },
    { integrity: 'sha512-z', tarball: 'https://example.invalid/x.tgz' },
  ])
    assert.match(hostFetchBlocker({ packages: { a: registry, x: { resolution } } }, '')!, /non-registry/)
  assert.match(hostFetchBlocker({}, '@acme:registry=https://npm.example.invalid\n')!, /own package registry/)
  assert.equal(hostFetchBlocker({}, '# registry=https://example.invalid\nshamefully-hoist=true\n'), undefined)
  assert.equal(hostFetchBlocker({}, 'min-release-age=7\nregistry=https://registry.npmjs.org/\n'), undefined)
  for (const npmrc of [
    'registry=https://registry.npmjs.org/\n@acme:registry=https://npm.example.invalid/\n',
    'registry = https://registry.npmjs.org.example.invalid/',
    'registry=http://registry.npmjs.org/',
    'registry=${PRIVATE_REGISTRY}',
  ])
    assert.match(hostFetchBlocker({}, npmrc)!, /own package registry/, npmrc)
})

function steps(stored: Record<string, boolean>, blocker?: string, ownerStore: string | null = 'owner') {
  const calls: string[] = []
  const run = () =>
    installLockedPackages({
      ownerStore,
      fetchedStore: 'host',
      blocker,
      reset: async () => {},
      install: async (store) => {
        calls.push('install ' + store)
        if (!stored[store]) throw new MissingLockedPackage('ERR_PNPM_NO_OFFLINE_TARBALL')
      },
      fetch: async () => {
        calls.push('fetch')
        stored.host = true
      },
    })
  return { calls, run }
}

test('a locked package missing from both stores is downloaded once, then installed offline', async () => {
  const warm = steps({ owner: true })
  await warm.run()
  assert.deepEqual(warm.calls, ['install owner'])
  const cold = steps({})
  await cold.run()
  assert.deepEqual(cold.calls, ['install owner', 'install host', 'fetch', 'install host'])
  const none = steps({}, undefined, null)
  await none.run()
  assert.deepEqual(none.calls, ['install host', 'fetch', 'install host'])
})

test('a blocked lockfile is never downloaded, and other install failures are not retried', async () => {
  const blocked = steps({}, 'private registry.')
  await assert.rejects(blocked.run(), /ERR_PNPM_NO_OFFLINE_TARBALL.*will not download it: private registry/)
  assert.ok(!blocked.calls.includes('fetch'))
  let fetched = false
  await assert.rejects(
    installLockedPackages({
      ownerStore: 'owner',
      fetchedStore: 'host',
      blocker: undefined,
      reset: async () => {},
      install: async () => {
        throw new Error('lockfile drift')
      },
      fetch: async () => {
        fetched = true
      },
    }),
    /lockfile drift/,
  )
  assert.equal(fetched, false)
})

// Needs real Seatbelt and a network, so it runs only where the unsandboxed request works.
test(
  'the download sandbox reaches the registry and nothing outside its folders',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const node = await realpath(process.execPath)
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-fetch-')))
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'wp-outside-')))
    t.after(() => Promise.all([dir, outside].map((path) => rm(path, { recursive: true, force: true }))))
    const request =
      "require('dns').lookup('registry.npmjs.org',e=>{if(e){console.error('dns '+e.code);process.exit(2)}" +
      "fetch('https://registry.npmjs.org/').then(r=>process.exit(r.ok?0:3),f=>{console.error('connect '+(f.cause?.code??f.message));process.exit(4)})})"
    const env = { HOME: dir, TMPDIR: dir }
    if (
      !(await exec(node, ['-e', request], { env, timeout: 15000 }).then(
        () => true,
        () => false,
      ))
    )
      return t.skip('No registry access on this host.')
    const policy = packageFetchPolicy(node, [dir, '/System', '/usr/lib', '/usr/share'], [dir])
    const sandboxed = (script: string) =>
      runSandbox(policy, {
        argv: [node, '-e', script],
        launch: (file, args) => exec(file, args, { cwd: dir, env, timeout: 15000 }),
      })
    const failure = await sandboxed(request).then(
      () => undefined,
      (error) => error,
    )
    if (failure?.stderr?.includes('sandbox_apply: Operation not permitted'))
      return t.skip('This host cannot nest a sandbox.')
    if (failure) {
      // CI shows annotations rather than test logs, so name the step that the sandbox stopped.
      const why = String(failure.stderr || failure.signal || failure.code)
        .trim()
        .slice(0, 300)
      console.log('::error title=package download sandbox::exit ' + failure.code + ' ' + why.replaceAll('\n', ' | '))
      assert.fail(why)
    }
    await assert.rejects(
      sandboxed("require('fs').writeFileSync(" + JSON.stringify(join(outside, 'x')) + ",'no')"),
      /EPERM/,
    )
  },
)
