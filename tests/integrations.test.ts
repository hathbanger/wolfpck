import { changedLock, leftToCi } from '../runtime/toolkit/pr-test-output.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { withNpmDiskReserve } from '../runtime/toolkit/pr-npm-tests.ts'
import {
  mkdtemp,
  realpath,
  mkdir,
  readdir,
  rm,
  writeFile,
  readFile,
  symlink,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { readSentryIssue, sentryScope, sentryWindow } from '../runtime/toolkit/integrations.ts'
import {
  ownerPrincipal,
  toolkitCommand,
  invoke,
} from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import {
  applyEdits,
  runSelectedTests,
} from '../runtime/toolkit/pull-request.ts'
import { scrub } from '../runtime/toolkit/contracts.ts'

test('isolated npm installs stop when the host runs low on disk during extraction',async t=>{
  let free=2*1024*1024*1024
  t.mock.method(fs,'statfs',async()=>({bavail:free,bsize:1}))
  let started=false
  const pending=withNpmDiskReserve(tmpdir(),AbortSignal.timeout(5000),signal=>new Promise<void>((_,reject)=>{
    started=true
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
    free=120*1024*1024
  }))
  await assert.rejects(pending,/isolated package install was stopped/)
  assert.equal(started,true)
  await assert.rejects(withNpmDiskReserve(tmpdir(),new AbortController().signal,async()=>assert.fail('install must not start')),/low on disk/)
  free=2*1024*1024*1024
  await assert.rejects(withNpmDiskReserve(tmpdir(),new AbortController().signal,async()=>{
    free=120*1024*1024
    return 'installed'
  }),/low on disk/)
  free=2*1024*1024*1024
  assert.equal(await withNpmDiskReserve(tmpdir(),new AbortController().signal,async()=> 'installed'),'installed')
})

test('isolated checks name test files missing from the exact checkout', { skip: process.platform !== 'darwin' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pr-missing-test-')))
  try {
    await assert.rejects(
      runSelectedTests(root, ['tests/missing.test.ts'], AbortSignal.timeout(6000)),
      /Isolated test failed: tests\/missing\.test\.ts\. The selected test file is absent from the exact checkout/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('pnpm exec package suites require a trusted lock before running', { skip: process.platform !== 'darwin' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pr-package-')))
  try {
    const selected = 'selected.test.js'
    await writeFile(join(root, selected), "throw new Error('unexpected test execution')")
    await writeFile(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'")
    for (const framework of ['jest', 'vitest']) {
      await writeFile(join(root, 'package.json'), JSON.stringify({
        name: 'fixture', packageManager: 'pnpm@9.15.4', scripts: { test: 'pnpm exec ' + framework },
      }))
      assert.deepEqual(
        await runSelectedTests(root, [selected], AbortSignal.timeout(6000), undefined, undefined, undefined, async () => false),
        [leftToCi(selected, changedLock)],
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a plain Node test in a pnpm repository installs only a lock trusted by the base', { skip: process.platform !== 'darwin' }, async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-pnpm-lock-')))
  const root = join(parent, 'checkout')
  try {
    await mkdir(root)
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', packageManager: 'pnpm@9.15.4' }))
    await writeFile(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'")
    await writeFile(join(root, 'selected.test.mjs'), "import 'missing-fixture-package'\n")
    await writeFile(join(root, 'view.test.tsx'), 'export {}\n')
    const locks: (string | undefined)[] = []
    const run = (path: string) => runSelectedTests(root, [path], AbortSignal.timeout(6000), undefined, undefined, undefined,
      async (_, file) => { locks.push(file); return false })
    assert.deepEqual(await run('selected.test.mjs'), [leftToCi('selected.test.mjs', changedLock)])
    assert.equal(locks.length, 1)
    assert.deepEqual(await readdir(parent), ['checkout'])
    await assert.rejects(run('view.test.tsx'), /Select Node or Python test files/)
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', packageManager: 'pnpm@9.15.4', scripts: { test: 'vitest run' } }))
    assert.deepEqual(await run('view.test.tsx'), [leftToCi('view.test.tsx', changedLock)])
    assert.equal(locks.length, 2)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('an isolated Node test can only prepare an npm lock trusted by the base', { skip: process.platform !== 'darwin' }, async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-npm-lock-')))
  const root = join(parent, 'checkout')
  try {
    const selected = 'selected.test.mjs'
    const ambient = join(parent, 'node_modules', 'fixture', 'index.js')
    await mkdir(root)
    await mkdir(join(parent, 'node_modules', 'fixture'), { recursive: true })
    await writeFile(ambient, 'export const value = true')
    await writeFile(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }))
    const verified: string[] = []
    const lookup = async (oid: string, file?: string) => {
      if (file === 'package-lock.json') verified.push(oid)
      return false
    }
    for (const source of ["import 'missing-fixture-package'\n",
      `import {readFileSync} from 'node:fs'; readFileSync(${JSON.stringify(ambient)})`]) {
      await writeFile(join(root, selected), source)
      assert.deepEqual(
        await runSelectedTests(root, [selected], AbortSignal.timeout(6000), undefined, undefined, undefined, lookup),
        [leftToCi(selected, changedLock)],
      )
    }
    const outside = join(parent, 'fixture.txt')
    await writeFile(outside, 'outside')
    await writeFile(join(root, selected), `import {readFileSync} from 'node:fs'; readFileSync(${JSON.stringify(outside)})`)
    await assert.rejects(
      runSelectedTests(root,[selected],AbortSignal.timeout(6000),undefined,undefined,undefined,lookup),
      /requested an operation outside its sandbox/,
    )
    assert.equal(verified.length, 2)
    assert.equal(verified[0], verified[1])
    assert.match(verified[0], /^[a-f0-9]{40}$/)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('an isolated behavior review checks the base lock for missing suite dependencies', { skip: process.platform !== 'darwin' }, async t => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-review-lock-')))
  const pack = new Pack(parent, randomUUID(), 'Review fixture')
  t.after(async () => { pack.db.close(); await rm(parent, { recursive: true, force: true }) })
  const root = join(parent, 'checkout')
  await mkdir(root)
  const selected = 'suite.test.mjs'
  await writeFile(join(root, selected), "import 'missing-fixture-package'\n")
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { review: 'node --test ' + selected } }))
  await writeFile(join(root, 'ci.json'), JSON.stringify({ gates: [{ run: ['npm run review'] }] }))
  await writeFile(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }))
  const locks: string[] = []
  await assert.rejects(runSelectedTests(root, [selected], AbortSignal.timeout(6000), {
    kind: 'behavior', source: 'owner', whenUncertain: 'stop', ciManifest: 'ci.json', ciScript: 'review',
    supportedTest: 'supported', restrictedTest: 'restricted',
  }, undefined, undefined, async (_, file) => { locks.push(file ?? ''); return false }), /changes the dependency lock/)
  assert.deepEqual(locks, ['package-lock.json'])
})

test('a behavior suite can load its trusted offline dependency without writing its checkout', { skip: process.platform !== 'darwin' }, async t => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-review-dependency-')))
  const pack = new Pack(parent, randomUUID(), 'Review fixture')
  t.after(async () => { pack.db.close(); await rm(parent, { recursive: true, force: true }) })
  const root = join(parent, 'checkout')
  await mkdir(root)
  const locked = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/yaml']
  const dependencies = { yaml: locked.version }
  await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies, scripts: { review: 'node --test suite.test.mjs' } }))
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies }, 'node_modules/yaml': locked } })
  await writeFile(join(root, 'package-lock.json'), lock)
  await writeFile(join(root, 'ci.json'), JSON.stringify({ gates: [{ run: ['npm run review'] }] }))
  await writeFile(join(root, 'suite.test.mjs'), `import test from 'node:test'; import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs'; import {parse} from 'yaml';
test('locked parser works', () => assert.equal(parse('ok: true').ok, true));
test('checkout stays read-only', () => assert.throws(() => writeFileSync('unexpected', 'no'), {code:'EPERM'}));`)
  const { createHash } = await import('node:crypto')
  const oid = createHash('sha1').update('blob ' + Buffer.byteLength(lock) + '\0').update(lock).digest('hex')
  const result = await runSelectedTests(root, [], AbortSignal.timeout(30000), {
    kind: 'behavior', source: 'owner', whenUncertain: 'stop', ciManifest: 'ci.json', ciScript: 'review',
    supportedTest: 'locked parser works', restrictedTest: 'checkout stays read-only',
  }, undefined, undefined, async (id, path) => path === 'package-lock.json' && id === oid)
  assert.deepEqual(result, ['Passed review · locked parser works · checkout stays read-only'])
  await assert.rejects(fs.stat(join(root, 'unexpected')), { code: 'ENOENT' })
})

test('a behavior review sends selected package tests to the locked pnpm runner after its suite', { skip: process.platform !== 'darwin' }, async t => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-review-package-')))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const root = join(parent, 'checkout')
  await mkdir(join(root, 'app'), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'fixture', packageManager: 'pnpm@9.15.4', scripts: { review: 'node --test suite.test.mjs' },
  }))
  await writeFile(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'")
  await writeFile(join(root, 'ci.json'), JSON.stringify({ gates: [{ run: ['pnpm review'] }] }))
  await writeFile(join(root, 'suite.test.mjs'), "import test from 'node:test'; test('supported', () => {}); test('restricted', () => {})")
  await writeFile(join(root, 'app/package.json'), JSON.stringify({ name: 'app', scripts: { test: 'vitest run' } }))
  await writeFile(join(root, 'app/selected.test.js'), "import 'vitest'")
  const seen: string[] = []
  const result = await runSelectedTests(root, ['app/selected.test.js'], AbortSignal.timeout(20000), {
    kind: 'behavior', source: 'owner', whenUncertain: 'stop', ciManifest: 'ci.json', ciScript: 'review',
    supportedTest: 'supported', restrictedTest: 'restricted',
  }, undefined, (path, outcome) => seen.push(path + ' ' + outcome), async (_, file) => { seen.push('lock ' + (file ?? 'pnpm-lock.yaml')); return false },
  (stream, line) => { if (stream === 'status') seen.push(...[line].flat()) })
  const note = leftToCi('app/selected.test.js', changedLock)
  assert.deepEqual(result, ['Passed review · supported · restricted', note])
  assert.deepEqual(seen, ['Running review', 'Passed review', 'lock pnpm-lock.yaml', note])
})

test('a behavior suite reports how it ended once, and its name never as a test file', { skip: process.platform !== 'darwin' }, async t => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'pr-suite-result-')))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const ended = async (suite: string, script = 'node --test suite.test.mjs', paths: string[] = [], signal = AbortSignal.timeout(20000)) => {
    const root = await mkdtemp(join(parent, 'checkout-'))
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { review: script } }))
    await writeFile(join(root, 'ci.json'), JSON.stringify({ gates: [{ run: ['npm run review'] }] }))
    await writeFile(join(root, 'suite.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'\n" + suite)
    await writeFile(join(root, 'own.test.mjs'), "import test from 'node:test'; test('own', () => { throw Error('no') })")
    const files: string[] = [], suites: string[] = []
    const passed = await runSelectedTests(root, paths, signal, {
      kind: 'behavior', source: 'owner', whenUncertain: 'stop', ciManifest: 'ci.json', ciScript: 'review',
      supportedTest: 'supported', restrictedTest: 'restricted',
    }, undefined, (path, outcome) => files.push(path + ' ' + outcome), undefined, undefined, undefined,
    (name, outcome) => suites.push(name + ' ' + outcome)).then(() => true, () => false)
    return { passed, files, suites }
  }
  const both = "test('supported', () => {}); test('restricted', () => {})"
  assert.deepEqual(await ended(both), { passed: true, files: [], suites: ['review passed'] })
  assert.deepEqual(await ended(both, undefined, ['own.test.mjs']), { passed: false, files: ['own.test.mjs failed'], suites: ['review passed'] })
  assert.deepEqual(await ended("test('supported', () => assert.equal(1, 2)); test('restricted', () => {})"), { passed: false, files: [], suites: ['review test-failed'] })
  assert.deepEqual(await ended("test('supported', () => {})"), { passed: false, files: [], suites: ['review not-confirmed'] })
  assert.deepEqual(await ended("import 'missing-fixture-package'"), { passed: false, files: [], suites: ['review test-blocked'] })
  assert.deepEqual(await ended(both, 'mocha suite.test.mjs'), { passed: false, files: [], suites: ['review not-supported'] })
  assert.deepEqual((await ended(both, undefined, [], AbortSignal.abort())).suites, [], 'a stopped job is no result')
})

test('Sentry dashboard and scoped MCP links retain authority, project and time window', () => {
  const s = sentryScope(
    'https://demo.sentry.io/issues/?project=-1&statsPeriod=24h',
  )
  assert.deepEqual([s.org, s.project, s.period], ['demo', '', '24h'])
  assert.equal(
    sentryScope('https://mcp.sentry.dev/mcp/demo/backend').project,
    'backend',
  )
  assert.equal(
    sentryScope('https://demo.sentry.io/issues/?project=123&statsPeriod=14d')
      .project,
    '123',
  )
  for (const url of [
    'https://other.example/issues/',
    'https://demo.sentry.io.evil.test/issues/',
    'https://user@demo.sentry.io/issues/',
    'https://demo.sentry.io/issues/?project=12&project=34',
    'file:///tmp/projects',
  ])
    assert.throws(() => sentryScope(url))
})

test('first, repeated and catch-up Sentry scans use supported MCP periods and preserve the requested cutoff', () => {
  for (const window of ['24h', '1d'])
    assert.deepEqual(sentryWindow(window, ''), {
      period: '24h',
      query: 'is:unresolved',
    })
  assert.deepEqual(sentryWindow('3d', 'is:unresolved'), {
    period: '7d',
    query: '(is:unresolved) lastSeen:-3d',
  })
  assert.deepEqual(sentryWindow('336h', 'level:error'), {
    period: '14d',
    query: 'level:error',
  })
  assert.throws(
    () => sentryScope('https://demo.sentry.io/issues/?statsPeriod=91d'),
    /90 days/,
  )
})

test('Sentry reads a linked issue directly while keeping the Pack’s project scope', async () => {
  const target = 'https://mcp.sentry.dev/mcp/demo/cli?statsPeriod=7d'
  const url = 'https://demo.sentry.io/issues/1234567890'
  const exact = sentryScope(target+'&inspectIssue='+encodeURIComponent(url)).target
  assert.deepEqual(sentryScope(exact).inspectIssues,['1234567890'])
  assert.equal(sentryScope(exact).project,'cli')
  assert.equal(sentryScope(exact).period,'7d')
  assert.throws(() => sentryScope(target+'&inspectIssue=https://other.sentry.io/issues/1234567890'),/outside/)

  const result = {
    issue:{shortId:'WEB-A1',title:'Receipt unavailable',url:'https://demo.sentry.io/issues/WEB-A1',
      project:'web',occurrences:8,usersImpacted:5,status:'unresolved',substatus:'regressed'},
    event:{tags:[{key:'release',value:'release-17'},{key:'environment',value:'production'}],
      user:{email:'fixture@example.com'}},
  }
  const calls: unknown[] = []
  const signal = new AbortController().signal
  const connect: NonNullable<Parameters<typeof readSentryIssue>[3]> = async (org, project, _, read) => {
    calls.push({org,project})
    return read(async (name,args) => {
      calls.push({name,args})
      return name === 'find_projects' ? {projects:[{slug:'cli'}]} : result
    })
  }
  const item = await readSentryIssue(exact, '<'+url+'/?ref=slack|Sentry issue>', signal, connect)
  assert.deepEqual(calls, [
    {org:'demo',project:''},
    {name:'get_sentry_resource',args:{url,fresh:true}},
  ])
  assert.equal(item.items[0].url,url)
  assert.equal(item.items[0].status,'unresolved')
  assert.match(item.items[0].detail,/8 events · 5 affected users/)
  assert.match(item.items[0].detail,/Environment production · Latest event release release-17/)
  assert.doesNotMatch(JSON.stringify(item),/fixture@example.com/)

  await assert.rejects(readSentryIssue(target,url,signal,connect),/outside.*project/)
  await assert.rejects(readSentryIssue(exact,'WEB-A1',signal,connect),/outside.*project/)
  await assert.rejects(readSentryIssue(exact,'https://other.sentry.io/issues/1234567890',signal,connect),/outside.*organization/)
  await assert.rejects(readSentryIssue(target,'WEB-A2',signal,connect),/did not return/)
  await assert.rejects(readSentryIssue('https://demo.sentry.io/issues/?project=42',url,signal,connect),/outside.*project/)
  assert.deepEqual(calls.at(-1),{name:'find_projects',args:{query:'42',fresh:true}})
  result.issue = {...result.issue,project:'cli'}
  assert.equal((await readSentryIssue('https://demo.sentry.io/issues/?project=42',url,signal,connect)).scope,'demo/cli · exact issue')
})

test('Pack integrations persist, inherit, revoke and stay out of other Packs and unauthorized callers', async () => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), 'wolfpack-connect-')),
  )
  const id = randomUUID(),
    other = new Pack(base, randomUUID(), 'Other')
  let p = new Pack(base, id, 'Team')
  try {
    function add(pack: Pack, name: string) {
      return pack.one(
        'select owner from threads where id=?',
        pack.agent(name, 'Engineer', 'W', {
          provider: 'ollama',
          model: 'qwen3:8b',
        }),
      ).owner
    }
    const a = add(p, 'A'),
      b = add(other, 'B')
    const tools = (pack: Pack, member: string) =>
      accountToolkit(
        pack,
        ownerPrincipal(pack, member),
        new AbortController().signal,
      ).tools.map((t) => t.id)
    assert(!tools(p, a).includes('sentry.issues'))
    await toolkitCommand(p, 'toolkitConfigureIntegration', {
      tool: 'sentry.issues',
      target: 'https://demo.sentry.io/issues/?project=-1',
    })
    assert(tools(p, a).includes('sentry.issues'))
    assert(!tools(other, b).includes('sentry.issues'))
    const later = add(p, 'Later')
    assert(tools(p, later).includes('sentry.issues'))
    await toolkitCommand(p, 'toolkitAccess', {
      resource: 'sentry.issues',
      member: later,
      enabled: false,
    })
    assert(!tools(p, later).includes('sentry.issues'))
    assert.equal(
      (
        await invoke(p, ownerPrincipal(p, later), 'sentry.issues', {
          member: a,
        })
      ).outcome,
      'denied',
    )
    assert.equal(
      (await invoke(p, ownerPrincipal(p, a), 'sentry.issues', { org: 'other' }))
        .outcome,
      'failed',
    )
    p.db.close()
    p = new Pack(base, id)
    assert(tools(p, a).includes('sentry.issues'))
    await toolkitCommand(p, 'toolkitConfigureIntegration', {
      tool: 'sentry.issues',
      remove: true,
    })
    assert(!tools(p, a).includes('sentry.issues'))
    const peer = {
      ...ownerPrincipal(p, a),
      actor: 'agent' as const,
      privateAccess: false,
    }
    assert.equal(
      (await invoke(p, peer, 'github.pull_request', { action: 'open' }))
        .outcome,
      'denied',
    )
    await toolkitCommand(p, 'toolkitConfigureIntegration', {
      tool: 'github.pull_request',
      remove: true,
    })
    assert(!tools(p, a).includes('github.pull_request'))
    assert(tools(p, a).includes('github.issues'))
  } finally {
    p.db.close()
    other.db.close()
    await rm(base, { recursive: true, force: true })
  }
})

test('isolated PR edits accept visible CLI text beside a generated Authorization header', async () => {
  const work = await realpath(await mkdtemp(join(tmpdir(), 'wolfpack-edits-header-')))
  const path = 'ctl.ts'
  const before = [
    "const help = 'List commands'",
    "const headers = { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) }",
  ].join('\n')
  try {
    await writeFile(join(work, path), before)
    await applyEdits(work, [{ path, before: 'List commands', after: 'Show commands' }])
    const updated = await readFile(join(work, path), 'utf8')
    assert.equal(updated, before.replace('List commands', 'Show commands'))
    assert.equal(scrub(scrub(updated)), scrub(updated))
    for (const text of [
      'Bearer synthetic_fixture_value',
      'Authorization: Bearer synthetic_fixture_value',
      "authorization: 'Bearer synthetic_fixture_value'",
    ]) {
      assert.doesNotMatch(scrub(text), /synthetic_fixture_value/)
    }
    await writeFile(join(work, path), "const headers = { authorization: 'Bearer synthetic_fixture_value' }")
    await assert.rejects(
      applyEdits(work, [{ path, before: 'authorization:', after: 'label:' }]),
      /changes how protected text is displayed/,
    )
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('isolated PR edits require exact originals and confine new and existing files', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'wolfpack-edits-'))),
    work = join(base, 'checkout')
  try {
    await mkdir(work)
    await writeFile(join(work, 'module.js'), 'line one\nline two\n')
    await applyEdits(work, [
      { path: 'module.js', before: 'line two', after: 'new result' },
      { path: 'tests/case.js', before: '', after: 'pass' },
    ])
    assert.equal(
      await readFile(join(work, 'module.js'), 'utf8'),
      'line one\nnew result\n',
    )
    await assert.rejects(
      applyEdits(work, [{ path: 'module.js', before: 'absent', after: 'x' }]),
      /match exactly once/,
    )
    await assert.rejects(
      applyEdits(work, [{ path: 'tests/case.js', before: '', after: 'x' }]),
      /already exists/,
    )
    await symlink(base, join(work, 'outside'))
    await assert.rejects(
      applyEdits(work, [{ path: 'outside/escape', before: '', after: 'x' }]),
    )
    await assert.rejects(
      applyEdits(work, [{ path: '.git/config', before: '', after: 'x' }]),
    )
    const privateLine = 'access_token=sample_fixture'
    await writeFile(join(work, 'config.txt'), 'name=one\n' + privateLine + '\nenabled=false\n')
    await applyEdits(work, [
      { path: 'config.txt', before: 'name=one', after: 'name=two' },
      { path: 'config.txt', before: 'enabled=false', after: 'enabled=true' },
    ])
    for (const before of [privateLine, 'sample_fixture', 'access_token=[redacted]']) {
      await assert.rejects(
        applyEdits(work, [{ path: 'config.txt', before, after: 'x' }]),
        /match exactly once/,
      )
    }
    await assert.rejects(
      applyEdits(work,[{path:'config.txt',before:'access_token=',after:'label='}]),
      /changes how protected text is displayed/,
    )
    await writeFile(join(work,'duplicate.txt'),privateLine+'\nname=sample_fixture\n')
    await assert.rejects(
      applyEdits(work,[{path:'duplicate.txt',before:'sample_fixture',after:'x'}]),
      /match exactly once/,
    )
    assert.equal(
      await readFile(join(work, 'config.txt'), 'utf8'),
      'name=two\n' + privateLine + '\nenabled=true\n',
    )
    if (process.platform === 'darwin') {
      const reviewedTest = '.claude/skills/example/scripts/format.test.mjs'
      await mkdir(join(work,'.claude/skills/example/scripts'),{recursive:true})
      await writeFile(join(work,reviewedTest),"import {test} from 'node:test';test('uses the verified review path',()=>{});")
      await assert.rejects(runSelectedTests(work,[reviewedTest],AbortSignal.timeout(6000)),/regular project source/)
      assert.deepEqual(await runSelectedTests(work,[reviewedTest],AbortSignal.timeout(6000),undefined,new Set([reviewedTest])),['Passed '+reviewedTest])
      const outside = join(base, 'outside.txt')
      await writeFile(outside, 'fixture')
      await writeFile(
        join(work, 'isolation.test.mjs'),
        "import fs from 'node:fs';import assert from 'node:assert/strict';assert.throws(()=>fs.readFileSync(" +
          JSON.stringify(outside) +
          '));assert.throws(()=>fs.writeFileSync(' +
          JSON.stringify(outside) +
          ",'changed'));",
      )
      assert.deepEqual(
        await runSelectedTests(
          work,
          ['isolation.test.mjs'],
          AbortSignal.timeout(6000),
        ),
        ['Passed isolation.test.mjs'],
      )
      await writeFile(
        join(work, 'fails.test.mjs'),
        "throw new Error('test failure')",
      )
      await assert.rejects(
        runSelectedTests(work, ['fails.test.mjs'], AbortSignal.timeout(6000)),
        /Isolated test failed/,
      )
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
