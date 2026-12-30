import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { nodeTestCommand, registeredSuite, startsContainer } from '../runtime/toolkit/pr-test-command.ts'
import { needsDatabase, leftToCi, suiteFailure, testFailure } from '../runtime/toolkit/pr-test-output.ts'
import { runSelectedTests } from '../runtime/toolkit/pull-request.ts'
import { testPolicy } from '../runtime/sandbox/seatbelt.ts'

const mac = { skip: process.platform !== 'darwin' }
const manifest = (name: string, scripts: Record<string, string>) => JSON.stringify({ name, scripts })
async function checkout(t: TestContext, files: Record<string, string>) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-own-tests-')))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const root = join(parent, 'checkout')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}
const run = (root: string, path: string) => runSelectedTests(root, [path], AbortSignal.timeout(30_000))
const workspace = {
  'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
  'package.json': manifest('root', {
    test: 'node scripts/turbo.mjs run test --concurrency=3',
    'test:query': 'node --import tsx --test scripts/query.test.mjs',
    'test:sign-in': 'pnpm --filter @demo/web exec vitest run test/sign-in.test.ts && tsc -p tsconfig.json',
  }),
  'apps/web/package.json': manifest('@demo/web', { test: 'vitest run' }),
  'apps/ledger/package.json': manifest('@demo/ledger', {
    test: 'node scripts/unit.cjs',
    'test:pg': 'tsx --test test/*.pg.test.ts',
  }),
  'packages/core/package.json': manifest('@demo/core', { test: 'node --test test/*.test.cjs' }),
}

test('a test runs the way the repository’s own scripts run it', async (t) => {
  const root = await checkout(t, workspace)
  const how = async (path: string) => {
    const command = await nodeTestCommand(root, path)
    return command && [command.dir.slice(root.length), command.loader, command.named]
  }
  assert.deepEqual(await how('packages/core/test/a.test.cjs'), ['/packages/core', false, true])
  assert.deepEqual(await how('scripts/query.test.mjs'), ['', true, true])
  assert.deepEqual(await how('apps/ledger/test/unit.test.ts'), ['/apps/ledger', true, false])
  assert.equal(await how('scripts/other.test.mjs'), undefined)
})

test('a suite counts as registered when CI runs it for that package, directly or through a matrix', async (t) => {
  const root = await checkout(t, workspace)
  const suite = async (line: string, script: string, paths: string[], job = {}) => {
    const found = await registeredSuite(root, [{ line, job }], script, paths)
    return found?.commands.map((one) => [one.dir.slice(root.length), one.program, one.files])
  }
  const web = ['/apps/web', 'vitest', ['test/a.test.ts']]
  const path = ['apps/web/test/a.test.ts']
  assert.deepEqual(await suite('pnpm --filter @demo/web run test --shard=1/6', 'test', path), [web])
  assert.deepEqual(await suite('node scripts/turbo.mjs run test --concurrency=3', 'test', path), [web])
  const matrix = { strategy: { matrix: { pkg: ['@demo/web', '@demo/core'] } } }
  assert.deepEqual(await suite('pnpm --filter ${{ matrix.pkg }} run test', 'test', path, matrix), [web])
  assert.equal(await suite('pnpm --filter ${{ matrix.pkg }} run test', 'test', path, { strategy: {} }), undefined)
  const chosen = { strategy: { matrix: { include: '${{ fromJSON(needs.changes.outputs.lanes) }}' } } }
  const turbo = 'node scripts/turbo.mjs run test --only ${{ matrix.filter }}'
  assert.deepEqual(await suite(turbo, 'test', path, chosen), [web])
  assert.equal(await suite(turbo, 'build', path, chosen), undefined)
  const unsure = async (steps: { line: string; job: object }[]) =>
    (await registeredSuite(root, steps, 'test', path))?.unconfirmed
  assert.equal(await unsure([{ line: turbo, job: chosen }]), '@demo/web')
  assert.equal(
    await unsure([
      { line: turbo, job: chosen },
      { line: 'pnpm --filter @demo/web run test', job: {} },
    ]),
    undefined,
  )
  assert.equal(await suite('pnpm --filter @demo/web-tools run test', 'test', path), undefined)
  assert.equal(await suite('echo pnpm --filter @demo/web run test', 'test', path), undefined)
  assert.deepEqual(await suite('pnpm test:sign-in', 'test:sign-in', []), [
    ['/apps/web', 'vitest', ['test/sign-in.test.ts']],
  ])
  assert.deepEqual(await suite('pnpm --filter @demo/ledger run test', 'test', ['apps/ledger/test/unit.test.ts']), [
    ['/apps/ledger', 'node', ['test/unit.test.ts']],
  ])
})

test('a test that starts a container is left to CI without running', async (t) => {
  const root = await checkout(t, {
    'test/harness.mjs':
      "import { execFileSync } from 'node:child_process'\nexport const start = () => execFileSync('docker', ['run'])",
    'test/money.test.mjs': "import { start } from './harness.mjs'\nstart()",
    'test/plain.test.mjs': "import test from 'node:test'\ntest('docker is only a word here', () => {})",
  })
  assert.equal(await startsContainer(root, 'test/plain.test.mjs'), false)
  assert.equal(await startsContainer(root, 'test/money.test.mjs'), true)
  if (process.platform !== 'darwin') return
  assert.deepEqual(await run(root, 'test/money.test.mjs'), [leftToCi('test/money.test.mjs', needsDatabase)])
})

test('a failure says what the test reported', mac, async (t) => {
  const root = await checkout(t, {
    'throws.test.mjs': "import test from 'node:test'\ntest('totals', () => { throw new Error('the total was 3') })",
    'setup.test.mjs':
      "import test from 'node:test'\ntest('group', async (t) => {\n  t.before(() => { throw new Error('no fixture') })\n  await t.test('one', () => {})\n})",
    'loads.test.mjs': "throw new TypeError('the module did not load')",
    'syntax.test.ts': 'class A { constructor(readonly b: string) {} }\nnew A("x")',
  })
  await assert.rejects(run(root, 'throws.test.mjs'), /totals: the total was 3/)
  await assert.rejects(run(root, 'throws.test.mjs'), { code: 'test-failed' })
  await assert.rejects(run(root, 'gone.test.mjs'), { code: 'test-file-absent' })
  await assert.rejects(run(root, 'setup.test.mjs'), /no fixture/)
  await assert.rejects(run(root, 'loads.test.mjs'), /TypeError: the module did not load/)
  await assert.rejects(run(root, 'syntax.test.ts'), /parameter property is not supported/)
  assert.equal(testFailure('', root), undefined)
})

test('a denied read or local port still says so in the words that reopen blocked work', mac, async (t) => {
  const root = await checkout(t, {
    'read.test.mjs':
      "import test from 'node:test'\nimport { readFileSync } from 'node:fs'\ntest('reads', () => { readFileSync('/etc/hosts') })",
    'port.test.mjs':
      "import test from 'node:test'\nimport { createServer } from 'node:net'\ntest('listens', async () => {\n  await new Promise((done, fail) => createServer().on('error', fail).listen(0, '127.0.0.1', done))\n})",
  })
  const said = (path: string) => run(root, path).then(String, (error: Error) => error.message)
  const denied = (path: string) =>
    `Isolated test failed: ${path}. The test requested an operation outside its sandbox. Compare with the same test on the unmodified revision.`
  await assert.rejects(run(root, 'read.test.mjs'), { code: 'test-denied' })
  const read = await said('read.test.mjs')
  assert.ok(read.startsWith(denied('read.test.mjs')), read)
  assert.match(read, /It reported: reads: .*EPERM/)
  await assert.rejects(run(root, 'port.test.mjs'), { code: 'test-port-blocked' })
  const port = await said('port.test.mjs')
  assert.ok(port.startsWith(denied('port.test.mjs')), port)
  assert.match(port, /It opens a local port.*loopback listen \(EPERM\)/)
})

test('a denied socket file is not a blocked port', mac, async (t) => {
  const root = await checkout(t, {
    'file.test.mjs':
      "import test from 'node:test'\nimport { createServer } from 'node:net'\ntest('listens', async () => {\n  await new Promise((done, fail) => createServer().on('error', fail).listen('/tmp/denied.sock', done))\n})",
  })
  await assert.rejects(run(root, 'file.test.mjs'), { code: 'test-denied' })
})

test('a package suite names a blocked port only when its report shows one', () => {
  // What Jest 29 and Vitest 3 wrote for a setup step that waits for its server, and for one that is only slow.
  const timeout = 'Error: thrown: "Exceeded timeout of 5000 ms for a hook.'
  const jest = (message: string) => ({
    testResults: [
      {
        status: 'failed',
        message,
        assertionResults: [{ status: 'failed', title: 'uses it', failureMessages: [timeout] }],
      },
    ],
  })
  const read = (report: Parameters<typeof suiteFailure>[0]) => suiteFailure(report, 'a.test.ts', '/checkout')!
  const waited = read(
    jest(`● uses it\n\n${timeout}\n\n● uses it\n\n    listen EPERM: operation not permitted 127.0.0.1\n`),
  )
  assert.equal(waited.code, 'test-port-blocked')
  assert.match(
    waited.message,
    /^a\.test\.ts: Error: thrown: "Exceeded timeout.*It opens a local port, which is blocked here\.$/,
  )
  const slow = read(jest(`● uses it\n\n${timeout}\n`))
  assert.equal(slow.code, 'test-failed')
  assert.doesNotMatch(slow.message, /local port/)
  const vitest = read({
    testResults: [
      { status: 'failed', message: 'Hook timed out in 5000ms.', assertionResults: [{ status: 'skipped' }] },
    ],
  })
  assert.equal(vitest.code, 'test-failed', 'Vitest does not report the port, so nothing is guessed')
  assert.equal(suiteFailure(null, 'a.test.ts', '/checkout'), undefined)
})

test('system programs are the only thing a Node test gains', () => {
  const before = testPolicy('/node', '/py', '/checkout', '/output')
  const gained =
    '(allow process-exec (subpath "/bin") (subpath "/usr/bin"))(allow file-read* (subpath "/bin") (subpath "/usr/bin"))'
  assert.equal(testPolicy('/node', '/py', '/checkout', '/output', true).replace(gained, ''), before)
  assert.equal(before.includes('"/bin"'), false)
})

test('a Node test can start a shell and node, and stays inside its checkout', mac, async (t) => {
  let reached = 0
  const server = createServer((_, response) => {
    reached++
    response.end('reached')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  process.env.PR_TEST_SECRET = 'host-only-value'
  t.after(() => delete process.env.PR_TEST_SECRET)
  const root = await checkout(t, {
    'isolated.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
const sh = (command) => spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
const outside = ${JSON.stringify(join(import.meta.dirname, '../package.json'))}
const home = ${JSON.stringify(process.env.HOME)}
test('a shell and node start', () => {
  assert.equal(sh('echo ready').stdout, 'ready\\n')
  assert.equal(spawnSync('node', ['-p', '1+1'], { encoding: 'utf8' }).stdout, '2\\n')
})
test('files outside the checkout stay closed', () => {
  assert.throws(() => readFileSync(outside), { code: 'EPERM' })
  assert.notEqual(sh('cat ' + JSON.stringify(outside)).status, 0)
  assert.notEqual(sh('ls ' + JSON.stringify(home)).status, 0)
  assert.notEqual(sh('touch ../outside').status, 0)
  assert.equal(existsSync('../outside'), false)
})
test('the network stays closed', async () => {
  const code = await new Promise((done) => connect(${port}, '127.0.0.1').on('connect', () => done('connected')).on('error', (error) => done(error.code)))
  assert.equal(code, 'EPERM')
  for (const host of ['127.0.0.1:${port}', 'localhost:${port}', 'example.com'])
    assert.notEqual(sh('/usr/bin/curl -sS -m 3 http://' + host).status, 0)
})
test('credentials stay out of reach', () => {
  assert.equal(sh('env').stdout.includes('host-only-value'), false)
  assert.notEqual(sh('/usr/bin/security find-generic-password -s "gh:github.com" -w').status, 0)
  assert.notEqual(sh('/usr/bin/security dump-keychain').status, 0)
})`,
  })
  assert.deepEqual(await run(root, 'isolated.test.mjs'), ['Passed isolated.test.mjs'])
  assert.equal(reached, 0)
})
