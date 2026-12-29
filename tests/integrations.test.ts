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
import { mount, tick } from '../runtime/toolkit/sources.ts'
import { manageWatches, stopWatch } from '../runtime/github-watches.ts'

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
      await assert.rejects(
        runSelectedTests(root, [selected], AbortSignal.timeout(6000), undefined, undefined, undefined, async () => false),
        /dependency lock differs from its trusted base/,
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
    await assert.rejects(run('selected.test.mjs'), { outcome: 'setup_required', message: /dependency lock differs from its trusted base/ })
    assert.equal(locks.length, 1)
    assert.deepEqual(await readdir(parent), ['checkout'])
    await assert.rejects(run('view.test.tsx'), /Select Node or Python test files/)
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', packageManager: 'pnpm@9.15.4', scripts: { test: 'vitest run' } }))
    await assert.rejects(run('view.test.tsx'), /dependency lock differs from its trusted base/)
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
      await assert.rejects(
        runSelectedTests(root, [selected], AbortSignal.timeout(6000), undefined, undefined, undefined, lookup),
        /npm dependency lock differs from its trusted base/,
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
  }, undefined, undefined, async (_, file) => { locks.push(file ?? ''); return false }), /npm dependency lock differs from its trusted base/)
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
  await assert.rejects(runSelectedTests(root, ['app/selected.test.js'], AbortSignal.timeout(20000), {
    kind: 'behavior', source: 'owner', whenUncertain: 'stop', ciManifest: 'ci.json', ciScript: 'review',
    supportedTest: 'supported', restrictedTest: 'restricted',
  }, undefined, (path, outcome) => seen.push(path + ' ' + outcome), async (_, file) => { seen.push('lock ' + (file ?? 'pnpm-lock.yaml')); return false },
  (stream, line) => { if (stream === 'status') seen.push(...[line].flat()) }), /PR dependency lock differs from its trusted base/)
  assert.deepEqual(seen, ['Running review', 'Passed review', 'lock pnpm-lock.yaml', 'app/selected.test.js missing-dependency'])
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

test('a large homebase indexes beyond both former caps, respects nested ignores, and removes deleted files', async () => {
  const base = await realpath(
      await mkdtemp(join(tmpdir(), 'wolfpack-monorepo-')),
    ),
    dir = join(base, 'source'),
    p = new Pack(join(base, 'profile', 'packs'), randomUUID(), 'Large')
  try {
    await mkdir(dir)
    await mkdir(join(dir, 'src'))
    await mkdir(join(dir, 'src', 'fixtures'))
    await writeFile(join(dir, 'src', '.gitignore'), 'fixtures/\n')
    await writeFile(join(dir, 'src', 'fixtures', 'sample.md'), 'excluded')
    const text = 'a line of sample content\n'.repeat(460)
    for (let i = 0; i < 2250; i += 50)
      await Promise.all(
        Array.from({ length: 50 }, (_, j) =>
          writeFile(join(dir, 'src', 'page-' + (i + j) + '.md'), text),
        ),
      )
    const source = await mount(p, dir)
    await tick(p)
    assert.equal(
      p.one('select state from kit_sources where id=?', source).state,
      'ready',
    )
    assert.equal(
      p.one('select count(*) n from kit_files where source=?', source).n,
      2250,
    )
    assert.equal(
      p.rows("select path from kit_files where path like '%fixtures/%'").length,
      0,
    )
    await rm(join(dir, 'src', 'page-0.md'))
    await toolkitCommand(p, 'toolkitReindex', { id: source })
    await tick(p)
    assert.equal(
      p.one('select count(*) n from kit_files where source=?', source).n,
      2249,
    )
  } finally {
    p.db.close()
    await rm(base, { recursive: true, force: true })
  }
})

test('PR publishing runs checks on the requested base, pushes its own branch and recovers an existing PR on retry', async () => {
  const { pullRequest } = await import('../runtime/toolkit/pull-request.ts')
  const { catalog } = await import('../runtime/toolkit/contracts.ts')
  const { accountToolkit } = await import('../runtime/toolkit/adapters.ts')
  const { execFile } = await import('node:child_process')
  const exec = (await import('node:util')).promisify(execFile)
  const { saveWorkspace, resolveWorkspace } =
    await import('../runtime/pack-config.ts')
  const root = await realpath(
      await mkdtemp(join(tmpdir(), 'wolfpack-pr-test-')),
    ),
    repo = join(root, 'homebase'),
    remote = join(root, 'remote.git')
  const packs = join(root, 'profile', 'packs')
  let p = new Pack(packs, randomUUID(), 'PR')
  const git = async (args: string[], cwd = repo) =>
    (
      await exec('/usr/bin/git', args, {
        cwd,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: root,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      })
    ).stdout.trim()
  try {
    await mkdir(repo)
    await git(['init', '-qb', 'staging'])
    await git(['init', '--bare', remote])
    await git([
      'remote',
      'add',
      'origin',
      'https://github.com/fixture/project.git',
    ])
    await writeFile(join(repo,'package.json'), JSON.stringify({devDependencies:{prettier:'3.9.6'},prettier:{semi:false}}))
    await writeFile(join(repo, 'sum.mjs'), 'export const sum=(a,b)=>a-b\n')
    const script='.claude/skills/launch-hud/scripts/flight-controls.mjs'
    await mkdir(join(repo,'.claude/skills/launch-hud/scripts'),{recursive:true})
    await writeFile(join(repo,script),'export const label="before"\n')
    await git(['add', '.'])
    await git([
      '-c',
      'user.name=Test',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'initial',
    ])
    await git(['push', remote, 'staging'])
    const revision = await git(['rev-parse', 'HEAD'])
    let observedBase = revision
    saveWorkspace(p, 'PR', resolveWorkspace({ homebase: repo }, packs).settings)
    const h = p.agent('Lead', 'Engineer', 'A', {
      provider: 'ollama',
      model: 'qwen3:8b',
    })
    const principal = {
      ...ownerPrincipal(
        p,
        p.one('select owner from threads where id=?', h).owner,
      ),
      actor: 'agent' as const,
    }
    let staleHead = ''
    let defaultBranch = 'staging'
    let advanceWhileChecking: 'head' | 'base' | undefined
    const lockLookups: string[] = []
    let mergeFault: 'merge' | 'lock' | undefined
    let threadResolved = false
    let postedBody = ''
    const evidenceId = randomUUID()
    const proof = {dir:'wolfpack-proof-'+evidenceId,before:Buffer.from('baseline pixels'),after:Buffer.from('changed pixels'),
      markdown:(repo:string,commit:string)=>'\n![Before](https://github.com/'+repo+'/blob/'+commit+'/wolfpack-proof-'+evidenceId+'/before.png?raw=true)'}
    let created = 0,
      pr: Record<string, any> | undefined
    const commands = async (file: string, args: string[], cwd: string) => {
      if (file === '/usr/bin/git' && args.includes('checkout-index') && advanceWhileChecking) {
        if (advanceWhileChecking === 'head') staleHead = revision
        else observedBase = revision
        advanceWhileChecking = undefined
      }
      if (file === '/usr/bin/git' && mergeFault === 'merge' && args.includes('merge'))
        throw Object.assign(new Error('git'), {code:128,stderr:'fatal: could not fetch abc from promisor remote\n'})
      if (file === '/usr/bin/git' && mergeFault === 'lock' && args.includes('--diff-filter=U'))
        return '.npmrc\0sum.mjs\0'
      if (file === '/usr/bin/git')
        return git(
          args.map((s) =>
            s === 'https://github.com/fixture/project.git' ? remote : s,
          ),
          cwd,
        )
      const target = args[3]
      if (target==='graphql') return JSON.stringify({data:{node:{id:'thread-17',isResolved:threadResolved,path:script,
        pullRequest:{id:'fixture-pr',headRefOid:await git(['--git-dir',remote,'rev-parse',pr!.head.ref]),baseRefOid:revision}}}})
      if (target.includes('/contents/package-lock.json?ref=')) {
        lockLookups.push(target.split('?ref=')[1])
        return JSON.stringify({sha:'0'.repeat(40)})
      }
      if (target.includes('/compare/')) return JSON.stringify({merge_base_commit:{sha:revision}})
      if (target.endsWith('/pulls/17/files?per_page=100&page=1')) return JSON.stringify([{status:'modified',filename:script}])
      if (target.includes('/git/trees/')) {
        const parts=script.split('/'), index=Array.from({length:parts.length-1},(_,i)=>String(i+1).repeat(40)).indexOf(target.split('/').at(-1)!)+1
        return JSON.stringify({tree:[{path:'sum.mjs',mode:'100644',type:'blob',sha:'b'.repeat(40)},index===parts.length-1 ?
          {path:parts[index],mode:'100644',type:'blob',sha:'c'.repeat(40)} : {path:parts[index],mode:'040000',type:'tree',sha:String(index+1).repeat(40)}]})
      }
      if (target.endsWith('/git/blobs/'+'c'.repeat(40))) return JSON.stringify({size:28,encoding:'base64',content:Buffer.from('export const label="before"\n').toString('base64')})
      if (target.endsWith('/git/blobs/'+'b'.repeat(40))) return JSON.stringify({size:20,encoding:'base64',content:Buffer.from('export const sum=0').toString('base64')})
      if (target.endsWith('/pulls/17/files?per_page=100')) return JSON.stringify([{status:'modified',filename:'sum.mjs'}])
      if (target.endsWith('/pulls/17') && pr) {
        return JSON.stringify({...pr,changed_files:1,body:'Accept whole quantities.',base:{...pr.base,sha:revision,repo:{full_name:'fixture/project',default_branch:defaultBranch}},
          head:{...pr.head,sha:staleHead || await git(['--git-dir',remote,'rev-parse',pr.head.ref])}})
      }
      if (target.endsWith('/branches/staging'))
        return JSON.stringify({ commit: { sha: observedBase } })
      if (target.includes('/pulls?')) return JSON.stringify(pr ? [pr] : [])
      if (target.endsWith('/pulls') && args.includes('POST')) {
        const head = args.find((v) => v.startsWith('head='))!.slice(5)
        assert(args.includes('base=staging'))
        assert.equal(args[args.indexOf('draft=true') - 1], '-F')
        assert(
          args.some((v) =>
            v.includes(
              process.platform === 'darwin'
                ? 'Passed sum.test.mjs'
                : 'git diff --check',
            ),
          ),
        )
        postedBody = args.find(v=>v.startsWith('body=')) || ''
        created++
        pr = {
          node_id:'fixture-pr',
          draft: args.includes('draft=true'),
          number: 17,
          state: 'open',
          base: { ref: 'staging' },
          head: { ref: head, repo: { full_name: 'fixture/project' } },
        }
        return JSON.stringify(pr)
      }
      throw Error('unexpected test operation')
    }
    const input = {
      action: 'open',
      desktopProof:evidenceId,
      base: 'staging',
      revision,
      title: 'Fix addition',
      body: 'Regression coverage for addition.',
      edits: [
        { path: 'sum.mjs', before: 'a-b', after: 'a+b' },
        {
          path: 'sum.test.mjs',
          before: '',
          after:
            "import assert from 'node:assert/strict';import {sum} from './sum.mjs';assert.equal(sum(3,2),5)\n",
        },
      ],
      tests: process.platform === 'darwin' ? ['sum.test.mjs'] : [],
    }
    const call = (data: Record<string, any>) =>
      pullRequest(
        p,
        principal,
        data,
        AbortSignal.timeout(20000),
        () => {},
        commands,
        new Set(),
        data.desktopProof ? proof : undefined,
      )
    await assert.rejects(
      call({ ...input, revision: '0'.repeat(40) }),
      /revision|base changed/i,
    )
    if (process.platform === 'darwin')
      await assert.rejects(
        call({
          ...input,
          edits: [
            input.edits[0],
            { ...input.edits[1], after: 'throw Error("failing fixture")' },
          ],
        }),
        /Isolated test failed/,
      )
    assert.equal(created, 0)
    const makeJob = () => p.tx(() => {
      const root = randomUUID(), run = randomUUID()
      const objective = 'Stage the edits for this job'
      p.run('insert into roots(id,objective) values(?,?)',root,objective)
      const task = p.task(root,principal.member,h,objective)
      p.run("update tasks set state='running',started=? where id=?",Date.now(),task)
      p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,h,task,'{}','{}')
      return { ...principal,root,run,session:h,task }
    })
    const firstJob = makeJob(), secondJob = makeJob(), unrelatedJob = makeJob()
    const draftFor = (job: typeof firstJob, data: Record<string,unknown>) =>
      pullRequest(p,job,data,AbortSignal.timeout(20_000),()=>{},commands)
    const firstEdit = {path:'sum.mjs',before:'a-b',after:'a+b'}
    const secondEdit = {...firstEdit,after:'a*b'}
    const firstTest = input.edits[1]
    const secondTest = {...firstTest,after:firstTest.after.replace('),5)', '),6)')}
    const submit = {action:'check',base:'staging',revision,tests:input.tests}
    await writeFile(join(repo,'sum.mjs'),'// owner edit\nexport const sum=(a,b)=>a-b\n')
    const drafts = await Promise.all([
      draftFor(firstJob,{...submit,edits:[firstEdit,firstTest]}),
      draftFor(secondJob,{...submit,edits:[secondEdit,secondTest]}),
    ])
    assert.ok(drafts.every(draft=>draft.draftSaved))
    assert.notEqual(drafts[0].branch,drafts[1].branch)
    assert.equal(created,0)
    assert.equal(await readFile(join(repo,'sum.mjs'),'utf8'),'// owner edit\nexport const sum=(a,b)=>a-b\n')
    await git(['restore','sum.mjs'])
    assert.equal(p.one('select count(*) n from pr_job_drafts').n,2)
    // Reopen an older Pack with ordinary drafts already on disk.
    p.db.exec(`
      create table legacy_pr_job_drafts (
        task TEXT NOT NULL REFERENCES tasks, repository TEXT NOT NULL, target TEXT NOT NULL,
        branch TEXT NOT NULL, revision TEXT NOT NULL, edits TEXT NOT NULL,
        PRIMARY KEY(task,repository,target,branch,revision)
      );
      insert into legacy_pr_job_drafts select task,repository,target,branch,revision,edits from pr_job_drafts;
      drop table pr_job_drafts;
      alter table legacy_pr_job_drafts rename to pr_job_drafts;
      pragma user_version=74;
    `)
    const packId = p.id
    p.db.close()
    p = new Pack(packs,packId,'PR')
    const resume = {...submit,reuseDraft:true}
    const resumeJob = (job: typeof firstJob) => p.tx(()=>{
      p.retry(job.task)
      const task = p.claim()!
      assert.equal(task.id,job.task)
      const run = randomUUID()
      p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,h,task.id,'{}','{}')
      return { principal:{...job,run}, task }
    })
    const recovery = p.tx(() => {
      const reviewerThread = p.agent('Draft reviewer','Checks fixtures','R',{provider:'ollama',model:'fixture'})
      const reviewer = p.one('select owner from threads where id=?',reviewerThread).owner
      const source = p.one('select * from tasks where id=?',firstJob.task)
      const request = p.event(h,source.id,'owner','text',{text:source.input})
      const child = p.consult(source,reviewer,request,'Check the draft acceptance criteria')
      const childThread = p.one('select thread from tasks where id=?',child).thread
      const answer = p.event(childThread,child,reviewer,'text',{text:'The acceptance criteria are confirmed.'})
      const task = p.task(source.root,source.owner,h,source.input)
      p.run('insert into background_assignments values(?,?,?)',child,source.id,'draft-recovery')
      p.run('update consultations set continuation=?,answer=? where child=?',task,answer,child)
      p.run("update tasks set state='completed' where id=?",child)
      p.run("update tasks set state='running' where id=?",task)
      const run = randomUUID()
      p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,h,task,'{}','{}')
      return {...firstJob,task,run}
    })
    await assert.rejects(draftFor(recovery,{...resume,action:'open',title:input.title,body:input.body}),/no staged edits/)
    const recovered = await draftFor(recovery,resume)
    assert.equal(recovered.draftSaved,true)
    assert.equal(recovered.branch,drafts[0].branch)
    assert.equal(created,0)
    assert.equal(JSON.parse(p.one('select edits from pr_job_drafts where task=?',recovery.task).edits)[0].after,'a+b')
    p.run("update tasks set state='completed' where id=?",recovery.task)
    const first = resumeJob(firstJob)
    assert.equal((await draftFor(first.principal,resume)).draftSaved,true)
    await assert.rejects(draftFor(first.principal,{...resume,revision:'f'.repeat(40)}),/no staged edits/)
    const commitBase = async (message:string) => {
      await git(['add','.'])
      await git(['-c','user.name=Test','-c','user.email=fixture@example.invalid','commit','-qm',message])
      await git(['push',remote,'staging'])
      return git(['rev-parse','HEAD'])
    }
    await writeFile(join(repo,'README.md'),'An unrelated change\n')
    const advanced = observedBase = await commitBase('advance the base independently')
    const reapplied = await draftFor(first.principal,{...resume,revision:advanced,draftRevision:revision})
    assert.equal(reapplied.draftSaved,true)
    assert.equal(p.one('select revision from pr_job_drafts where task=?',first.task.id).revision,advanced)
    await writeFile(join(repo,'sum.mjs'),'export const sum=(a,b)=>a/b\n')
    const departing = observedBase = await commitBase('change the drafted text')
    await assert.rejects(draftFor(first.principal,{...resume,revision:departing,draftRevision:advanced}),/exact|unique|changed|match/i)
    assert.equal(p.one('select revision from pr_job_drafts where task=?',first.task.id).revision,advanced)
    await git(['reset','--hard',revision])
    await git(['--git-dir',remote,'update-ref','refs/heads/staging',revision,departing])
    observedBase = revision
    p.tx(()=>p.finish(first.task,'completed'))
    const second = resumeJob(secondJob)
    assert.equal((await draftFor(second.principal,resume)).draftSaved,true)
    p.tx(()=>p.finish(second.task,'completed'))
    const unrelated = resumeJob(unrelatedJob)
    await assert.rejects(draftFor(unrelated.principal,resume),/no staged edits/)
    p.tx(()=>p.finish(unrelated.task,'completed'))
    assert.deepEqual(p.rows('select edits from pr_job_drafts order by edits').map(row=>JSON.parse(row.edits)[0].after),
      ['a*b','a+b','a+b'])
    const specialist = { ...principal, privateAccess: false, workHandoff: true, draftRequested: true }
    const result = await pullRequest(p, specialist, { ...input, directory: '.' }, AbortSignal.timeout(20000), () => {}, commands, new Set(), proof)
    assert.match(result.text, /Draft pull request/)
    assert.match(result.branch, /^wolfpack\//)
    assert.equal(result.revision, await git(['--git-dir', remote, 'rev-parse', result.branch]))
    assert.equal(result.url, 'https://github.com/fixture/project/pull/17')
    assert.equal((await call(input)).url, result.url)
    assert.equal(created, 1)
    assert(postedBody.includes('/blob/'+result.revision+'/'+proof.dir+'/before.png?raw=true'))
    for (const name of ['before','after'] as const)
      assert.equal(await git(['--git-dir',remote,'show',result.revision+':'+proof.dir+'/'+name+'.png']),proof[name].toString())
    const update = {
      action: 'update',
      target: result.url,
      revision: await git(['--git-dir', remote, 'rev-parse', result.branch]),
      title: 'Address review on addition',
      edits: [{path:'sum.mjs', before:'a+b', after:'Number(a)+Number(b)'}],
      tests: input.tests,
    }
    if (process.platform==='darwin') {
      const baseline=await call({action:'check',target:result.url,revision:update.revision,tests:input.tests})
      assert.deepEqual(baseline.checks,['Passed sum.test.mjs'])
      assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),update.revision)
    }
    staleHead = update.revision
    const followup = await call(update)
    assert.equal(followup.url, result.url)
    assert.equal(followup.base, 'staging')
    assert.equal(followup.branch, result.branch)
    assert.equal(followup.revision, await git(['--git-dir',remote,'rev-parse',result.branch]))
    assert.equal(update.revision, await git(['--git-dir',remote,'rev-parse',result.branch+'^']))
    staleHead = ''
    await assert.rejects(call(update), /revision|changed/i)
    await assert.rejects(call({...update,target:'https://github.com/other/repo/pull/17'}), /Pack repository/)
    staleHead = ''
    const repair = {action:'check',target:result.url,revision:followup.revision,formatPaths:[],title:'Format changed files'}
    await assert.rejects(call({...repair,formatPaths:['package.json']}),/changed by this PR/)
    assert.match((await call(repair)).text,/sum.mjs/)
    assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),followup.revision)
    const formatted = await call({...repair,action:'update'})
    assert.notEqual(formatted.revision,followup.revision)
    assert.match(formatted.checks.join(' '),/Prettier 3.9.6 verified 1/)
    const clean = await call({...repair,revision:formatted.revision,action:'update'})
    assert.equal(clean.revision,formatted.revision)
    assert.match(clean.text,/already satisfy/)
    const together = await call({...repair,revision:clean.revision,formatPaths:['added.mjs'],edits:[{path:'added.mjs',before:'',after:'export const added=7\n'}]})
    assert.match(together.text,/added\.mjs/)
    assert.match(together.checks.join(' '),/Prettier 3.9.6 verified 1/)
    await assert.rejects(call({...repair,revision:clean.revision,formatPaths:['elsewhere.mjs'],edits:[{path:'added.mjs',before:'',after:'export const added=7\n'}]}),/changed by this PR/)
    const edits = [
      {path:'package.json',before:'{"devDependencies"',after:'{"scripts":{"format:check:changed":"exit 91"},"devDependencies"'},
      {path:'new.mjs',before:'',after:'export const value=42\n'},
    ]
    const proposed = {target:result.url,revision:clean.revision,title:'Add a formatted module',edits,tests:input.tests}
    const preview = await call({...proposed,action:'check'})
    assert.match(preview.checks.join(' '),/Prettier 3.9.6 verified 2/)
    assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),clean.revision)
    const published = await call({...proposed,action:'update'})
    assert.deepEqual(published.checks,preview.checks)
    assert.equal(await git(['--git-dir',remote,'show',published.revision+':new.mjs']),'export const value = 42')
    assert.equal(await git(['--git-dir',remote,'diff','--name-only',clean.revision,published.revision]),'new.mjs\npackage.json')
    if (process.platform === 'darwin') {
      const reviewFix={kind:'behavior',source:'sum.mjs',whenUncertain:'An absent quantity is rejected.',
        supportedTest:'accept whole quantities',restrictedTest:'reject missing quantities',
        ciManifest:'scripts/ci-gates.json',ciScript:'quantity:test'}
      const patch={target:result.url,revision:published.revision,action:'update',title:'Verify the quantity contract',reviewFix,
        edits:[
          {path:'package.json',before:'"format:check:changed":',after:'"quantity:test":"node --test test/quantity-*.mjs","format:check:changed":'},
          {path:'quantity.mjs',before:'',after:'export const valid = Number.isInteger\n'},
          {path:'test/quantity-cases.mjs',before:'',after:
            "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport {valid} from '../quantity.mjs'\n"+
            "test('accept whole quantities',()=>assert.equal(valid(3),true))\ntest('reject missing quantities',()=>assert.equal(valid(undefined),false))\n"},
          {path:'scripts/ci-gates.json',before:'',after:'{"gates":[{"run":["pnpm quantity:test"]}]}'},
        ]}
      await assert.rejects(call({...patch,reviewFix:{...reviewFix,restrictedTest:'unregistered case'}}),/did not report a passing test/)
      await assert.rejects(call({...patch,edits:patch.edits.map(e=>e.path===reviewFix.ciManifest?{...e,after:'{"gates":[]}'}:e)}),/registration/)
      assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),published.revision)
      const url=result.url, owner=ownerPrincipal(p,principal.member)
      await manageWatches(p,owner,{action:'start',target:url,care:true},async()=>({configuredRepository:'fixture/project',
        issues:[{number:17,url,kind:'pull_request',state:'OPEN',title:'Fix addition',labels:[],
          tracking:{head:published.revision,threads:1,linked:[],failed:[],assignees:[],reviews:1,comments:1}}]}),owner.guard)
      const assigned=p.one('select watch,task from watch_care')
      p.run("update watch_repair_rounds set strategy='scope_review' where task=?",assigned.task)
      p.run('insert into watch_scope_reviews(task,path) values(?,?)',assigned.task,'sum.mjs')
      const scoped=(data:Record<string,unknown>)=>pullRequest(p,{...principal,care:{task:assigned.task,watch:assigned.watch,url}},
        data,AbortSignal.timeout(20000),()=>{},commands)
      await assert.rejects(scoped(patch),/Inspect sum.mjs/)
      const overview=await scoped({action:'inspect',target:url,path:'sum.mjs'})
      assert.match(overview.text,/Accept whole quantities/)
      assert.ok(overview.text.includes(revision))
      await assert.rejects(scoped(patch),/contractQuote/)
      const verified=await scoped({...patch,reviewFix:{...reviewFix,source:'pr-description',contractQuote:'Accept whole quantities.'}})
      assert.match(verified.checks.join(' '),/Passed quantity:test · accept whole quantities · reject missing quantities/)
      assert.equal(await git(['--git-dir',remote,'rev-parse',verified.revision+'^']),published.revision)
      await scoped({action:'inspect',target:url,path:'sum.mjs'})
      await assert.rejects(scoped({...patch,revision:verified.revision}),/already published its repair/)
      p.run("update watch_repair_rounds set strategy='repair',head=? where task=?",verified.revision,assigned.task)
      p.run("update github_watches set snapshot=json_set(snapshot,'$.head',?,'$.providerId','fixture-pr','$.openThreads',json(?)) where id=?",
        verified.revision,JSON.stringify([{id:'thread-17',path:script,activity:'last-reply',url:url+'#discussion_r17',reviewer:false}]),assigned.watch)
      const inspectScript={action:'inspect',target:url,path:script}
      for (const read of [call,scoped]) {
        assert.match((await read(inspectScript)).text,/label="before"/)
        await assert.rejects(read({...inspectScript,path:script.replace('flight-controls','other')}),/is absent on/)
      }
      const fixScript={action:'check',target:url,revision:verified.revision,title:'Address HUD thread',
        edits:[{path:script,before:'"before"',after:'"after"'}],tests:input.tests}
      await assert.rejects(call(fixScript),/regular project source/)
      assert.match((await scoped(fixScript)).checks.join(' '),/Prettier/)
      threadResolved=true
      await assert.rejects(scoped({...fixScript,action:'update'}),/review thread or PR changed/)
      threadResolved=false
      const saved=await scoped({...fixScript,action:'update'})
      assert.match(await git(['--git-dir',remote,'show',saved.revision+':'+script]),/label = "after"/)
      stopWatch(p,assigned.watch)
    }
    assert.equal(created, 1)
    assert.equal(
      await git(['--git-dir', remote, 'rev-parse', 'staging']),
      revision,
    )
    assert.equal(
      await readFile(join(repo, 'sum.mjs'), 'utf8'),
      'export const sum=(a,b)=>a-b\n',
    )
    if (process.platform==='darwin') {
      const head = await git(['--git-dir',remote,'rev-parse',result.branch])
      await writeFile(join(repo,'sum.mjs'),'export const sum=(a,b)=>a*b\n')
      await writeFile(join(repo,'base-only.mjs'),'export const mainWork = true\n')
      await writeFile(join(repo,'requires-lock.test.mjs'),"import 'locked-fixture-dependency'\n")
      await writeFile(join(repo,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{}}}))
      await git(['add','sum.mjs','base-only.mjs','requires-lock.test.mjs','package-lock.json'])
      await git(['-c','user.name=Test','-c','user.email=fixture@example.invalid','commit','-qm','Advance the target'])
      await git(['push',remote,'staging'])
      observedBase = await git(['rev-parse','HEAD'])
      pr = {...pr!,state:'closed',merged:true}
      const landed = await call({action:'inspect',target:result.url,path:'sum.mjs'})
      assert.ok(landed.text)
      assert.equal((await call({action:'inspect',target:'#17',path:'sum.mjs'})).text,landed.text)
      await assert.rejects(call({action:'check',target:'#17',revision:landed.revision}),/existing pull request URL/)
      await assert.rejects(call({action:'inspect',target:result.url,base:'staging'}),/Leave out base/)
      assert.match(landed.checks.join(' '),/already merged, so it can only be read/)
      await assert.rejects(call({action:'check',target:result.url,revision:landed.revision,edits:[{path:'sum.mjs',before:'a',after:'b'}]}),/requires an open pull request/)
      pr = {...pr!,state:'open',merged:false}
      const inspect = await call({action:'inspect',target:result.url})
      assert.equal(inspect.revision,head)
      assert.equal(inspect.baseRevision,observedBase)
      const integration = {target:result.url,revision:head,baseRevision:observedBase}
      const nativeTool=accountToolkit(p,principal,AbortSignal.timeout(10_000)).tools.find(tool=>tool.id==='github.pull_request')
      assert.ok(nativeTool?.fields?.baseRevision,'the native tool must advertise the exact target commit field')
      const args = catalog['github.pull_request'].input.parse({...integration,action:'check'})
      assert.equal(args.baseRevision,observedBase)
      await assert.rejects(call({...integration,action:'check',baseRevision:revision}),/target branch changed/)
      const conflicts = await call(args)
      assert.match(conflicts.text,/Unresolved files: \["sum.mjs"\]/)
      mergeFault = 'merge'
      await assert.rejects(call(args), /Isolated git merge failed\. This is not a merge conflict\. GitHub did not supply/)
      mergeFault = 'lock'
      const mixed = await call(args)
      assert.match(mixed.text, /Unresolved files: \[".npmrc","sum.mjs"\]\nCannot be edited here, so resolve on the branch: \[".npmrc"\]\nsum.mjs at offset 0/)
      await assert.rejects(call({...args, path:'.npmrc'}), /Merge conflict\. Unresolved files: .*\.npmrc/)
      mergeFault = undefined
      const before = conflicts.text.match(/<<<<<<< HEAD[\s\S]+?>>>>>>> [^\n]+/)?.[0]
      assert.ok(before)
      const resolution = {path:'sum.mjs',before,after:'export const sum=(a,b)=>Number(a)+Number(b)'}
      await assert.rejects(call({...integration,action:'check',edits:[resolution,{...resolution,path:'base-only.mjs'}]}),
        /each unresolved file only/)
      const checkedInput = {...integration,action:'check',edits:[resolution],tests:input.tests}
      await assert.rejects(call({...checkedInput,tests:['requires-lock.test.mjs']}),/dependency lock differs from its trusted base/)
      assert.deepEqual(lockLookups,[integration.baseRevision])
      advanceWhileChecking = 'head'
      await assert.rejects(call(checkedInput), /PR or target branch moved/)
      staleHead = ''
      advanceWhileChecking = 'base'
      await assert.rejects(call(checkedInput), /PR or target branch moved/)
      observedBase = integration.baseRevision
      const integrationJob = makeJob()
      await assert.rejects(draftFor(integrationJob,{...checkedInput,tests:['missing.test.mjs']}), /Staged edits are saved.*same revision and baseRevision/)
      assert.equal(p.one('select base_revision from pr_job_drafts where task=?',integrationJob.task).base_revision,observedBase)
      assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),head)
      p.db.close()
      p = new Pack(packs,packId,'PR')
      const resumed = resumeJob(integrationJob)
      const reuse = {...integration,action:'check',reuseDraft:true,tests:input.tests}
      const checked = await draftFor(resumed.principal,reuse)
      assert.ok(checked.checks.includes('Passed sum.test.mjs'))
      assert.ok(checked.draftSaved)
      assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),head)
      await assert.rejects(draftFor(resumed.principal,{...reuse,baseRevision:undefined}),/no staged edits/)
      observedBase = revision
      await assert.rejects(draftFor(resumed.principal,{...reuse,baseRevision:revision}),/no staged edits/)
      observedBase = integration.baseRevision
      const otherIntegration = makeJob()
      await assert.rejects(draftFor(otherIntegration,reuse),/no staged edits/,'the first job is still running')
      p.run("update tasks set state='completed' where id=?",resumed.task.id)
      await assert.rejects(draftFor(otherIntegration,{...reuse,action:'update',title:'Not checked here yet'}),/no staged edits/)
      const added = {path:'sum.mjs',before:'Number(a)+Number(b)',after:'Number(b)+Number(a)'}
      const later = await draftFor(otherIntegration,{...reuse,edits:[added]})
      assert.ok(later.checks.includes('Passed sum.test.mjs'))
      assert.deepEqual(JSON.parse(p.one('select edits from pr_job_drafts where task=?',otherIntegration.task).edits),[resolution,added])
      assert.equal(JSON.parse(p.one('select edits from pr_job_drafts where task=?',resumed.task.id).edits).length,1)
      p.run("update tasks set state='running' where id=?",resumed.task.id)
      const updated = await draftFor(resumed.principal,{...reuse,action:'update',title:'Incorporate the target and resolve addition'})
      assert.equal(p.rows('select * from pr_job_drafts where task=?',resumed.task.id).length,0)
      assert.equal(await git(['--git-dir',remote,'show','-s','--format=%P',updated.revision]),head+' '+observedBase)
      assert.equal(await git(['--git-dir',remote,'rev-parse',result.branch]),updated.revision)
      assert.equal(await git(['--git-dir',remote,'rev-parse','staging']),observedBase)
      assert.equal(await git(['--git-dir',remote,'show',updated.revision+':base-only.mjs']),'export const mainWork = true')
      assert.equal(await readFile(join(repo,'sum.mjs'),'utf8'),'export const sum=(a,b)=>a*b\n')
      await assert.rejects(call({...integration,action:'update',title:'Do not replay',edits:[resolution],tests:input.tests}),/base changed|revision/)

      const workflow = '.github/workflows/ci.yml'
      const workflowSource = (branches: string, command = 'npm test') =>
        `name: CI\non:\n  pull_request:\n    branches: [${branches}]\n  workflow_dispatch:\njobs:\n  test:\n    runs-on: macos-15\n    steps:\n      - run: ${command}\n`
      const commitWorkflow = async (body: string) => {
        await mkdir(join(repo,'.github/workflows'),{recursive:true})
        await writeFile(join(repo,workflow),body)
        await git(['add',workflow])
        await git(['-c','user.name=Test','-c','user.email=fixture@example.invalid','commit','-qm','Adjust workflow'])
        return git(['rev-parse','HEAD'])
      }
      const shared = observedBase
      observedBase = await commitWorkflow(workflowSource('dev, staging'))
      await git(['push',remote,'staging'])
      await git(['checkout','--detach',shared])
      const rejectedHead = await commitWorkflow(workflowSource('staging','npm run different'))
      await git(['push',remote,rejectedHead+':refs/heads/workflow-fixture'])
      pr!.head.ref = 'workflow-fixture'
      const rejected = {target:result.url,revision:rejectedHead,baseRevision:observedBase}
      await assert.rejects(call({...rejected,action:'check'}),/Merge conflict.*Cannot be edited here, so resolve on the branch: .*ci\.yml/)
      assert.equal(await git(['--git-dir',remote,'rev-parse','workflow-fixture']),rejectedHead)

      const narrowedHead = await commitWorkflow(workflowSource('staging'))
      await git(['push',remote,narrowedHead+':refs/heads/workflow-fixture'])
      const triggers = {...rejected,revision:narrowedHead}
      const preview = await call({...triggers,action:'check'})
      assert.match(preview.checks.join(' '),/only narrows pull_request branches/)
      assert.equal(await git(['--git-dir',remote,'rev-parse','workflow-fixture']),narrowedHead)
      const updateTrigger = {...triggers,action:'update',title:'Reconcile main-only CI'}
      defaultBranch = 'workflow-fixture'
      await assert.rejects(call(updateTrigger), /repository default branch/)
      assert.equal(await git(['--git-dir',remote,'rev-parse','workflow-fixture']),narrowedHead)
      defaultBranch = 'staging'
      const repaired = await call(updateTrigger)
      assert.equal(await git(['--git-dir',remote,'show','-s','--format=%P',repaired.revision]),narrowedHead+' '+observedBase)
      assert.equal(await git(['--git-dir',remote,'rev-parse','workflow-fixture']),repaired.revision)
      assert.equal(await git(['--git-dir',remote,'rev-parse','staging']),observedBase)
      assert.equal(await git(['--git-dir',remote,'show',repaired.revision+':'+workflow]),workflowSource('staging').trimEnd())

      await git(['checkout','--detach',observedBase])
      const workflowEdit = await commitWorkflow(workflowSource('dev, staging','npm run different'))
      await git(['push',remote,workflowEdit+':refs/heads/workflow-clean-merge'])
      await git(['checkout','staging'])
      observedBase = await commitWorkflow(workflowSource('staging'))
      await git(['push',remote,'staging'])
      pr!.head.ref = 'workflow-clean-merge'
      await assert.rejects(call({target:result.url,action:'check',revision:workflowEdit,baseRevision:observedBase}),
        /integration changes a protected path.*ci.yml/)
      assert.equal(await git(['--git-dir',remote,'rev-parse','workflow-clean-merge']),workflowEdit)
    }

  } finally {
    p.db.close()
    await rm(root, { recursive: true, force: true })
  }
})
