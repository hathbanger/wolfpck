import { existsSync } from 'node:fs'
import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { fixtureCases, FixtureBindDenied, fixturePins, fixtureRequestAllowed, hostedCheckRequired,
  registeredFixture, sameFixtureDenial, scopedFixtureTests, type HostedContract } from '../runtime/toolkit/pr-hosted-fixture.ts'

const registryUrl = new URL('../private/hosted-fixtures.ts', import.meta.url)
const owner = existsSync(registryUrl)
  ? (await import(registryUrl.href) as { registry: readonly HostedContract[] }).registry[0]?.repository
  : undefined
const test = owner ? nodeTest : nodeTest.skip
const repo = owner ?? 'example/none'
const path = 'tests/provider-mcp.test.ts'
const capability = registeredFixture(repo,'main',[path])!
const {fixture,contract} = capability ?? { fixture: { path, blob: '', cases: ['', ''] }, contract: undefined! }
const raw = (file: string, header = ':100644 100644 1234567 abcdef1 M') => header+'\0'+file+'\0'
const detail = `  ---
  failureType: 'testCodeFailure'
  error: 'listen EPERM: operation not permitted 127.0.0.1'
  code: 'EPERM'
  stack: |-
    Server.setupListenHandle [as _listen2] (node:net:1986:21)
  ...`
const stdout = `TAP version 13
# Subtest: ${fixture.cases[0]}
not ok 1 - ${fixture.cases[0]}
${detail}
# Subtest: ${fixture.cases[1]}
not ok 2 - ${fixture.cases[1]}
${detail}
1..2
# tests 2
# suites 0
# pass 0
# fail 2
# cancelled 0
# skipped 0
# todo 0
# duration_ms 12.2`

test('requires a host-reviewed repository, branch, and exact fixture', () => {
  assert.equal(registeredFixture(repo.toUpperCase(),'main',[path])?.fixture.path,path)
  assert.equal(registeredFixture('other/wolfpack','main',[path]),undefined)
  assert.equal(registeredFixture(repo,'dev',[path]),undefined)
  assert.equal(registeredFixture(repo,'main',[path,'tests/arbitrary.test.ts']),undefined)
  assert.equal(registeredFixture(repo,'main',['tests/command-center-receipts.test.ts']),undefined)
  assert.equal(registeredFixture(repo,'main',['tests/arbitrary.test.ts']),undefined)
  assert.equal(fixturePins(capability)[path],fixture.blob)
})

nodeTest('denies an unregistered repository with or without the private registry', () => {
  assert.equal(registeredFixture('example/public','main',[path]),undefined)
})

nodeTest('allows an explicit existing draft update but never a ready PR or implicit opt-in', () => {
  assert.equal(fixtureRequestAllowed('update',true,{draft:true}),true)
  assert.equal(fixtureRequestAllowed('check',true,{draft:true}),true)
  assert.equal(fixtureRequestAllowed('open',true,undefined),true)
  for (const pr of [undefined,{}, {draft:false},{draft:'true'}]) assert.equal(fixtureRequestAllowed('update',true,pr),false)
  assert.equal(fixtureRequestAllowed('update',undefined,{draft:true}),false)
  assert.equal(fixtureRequestAllowed('open',true,{draft:true}),false)
})

test('rejects altered workflows, checks, locks, fixtures and suite deletions in the whole draft', () => {
  const source = raw('runtime/engine.ts')
  assert.deepEqual(scopedFixtureTests(source,capability,true),[])
  assert.deepEqual(scopedFixtureTests(source+raw('tests/other.test.ts'),capability,true),['tests/other.test.ts'])
  for (const edit of [path,'tests/fixtures/fake.ts','.github/workflows/ci.yml','.github/workflows/other.yml',
    'scripts/ci-selection.mjs','package-lock.json','package.json','.npmrc','.gitattributes'])
    for (const full of [false,true]) assert.equal(scopedFixtureTests(source+raw(edit),capability,full),undefined,edit)
  assert.equal(scopedFixtureTests(source+raw('runtime/redirect.ts',':100644 120000 1234567 abcdef1 T'),capability,true),undefined)
  assert.equal(scopedFixtureTests(source+raw('tests/other.test.ts',':100644 000000 1234567 0000000 D'),capability,true),undefined)
  assert.equal(scopedFixtureTests(raw('tests/other.test.ts'),capability,true),undefined)
})

test('requires both exact direct loopback bind cases, never assertions or timeouts', () => {
  const names = fixtureCases({code:1,stdout})
  assert.deepEqual(names,fixture.cases)
  const denial = new FixtureBindDenied(path,names!)
  assert.ok(sameFixtureDenial(denial,new FixtureBindDenied(path,names!),fixture))
  const different = new FixtureBindDenied(path,['arbitrary assertion'])
  assert.equal(sameFixtureDenial(different,different,fixture),false)
  assert.equal(sameFixtureDenial(undefined,denial,fixture),false)
  // Node's real assert.fail emits this diagnostic even with exact listen wording.
  const assertion = detail.replace("code: 'EPERM'","code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n  operator: 'fail'")
    .replace('Server.setupListenHandle [as _listen2] (node:net:1986:21)','TestContext.<anonymous> (file:///example/test.mjs:1:105)')
  for (const invalid of [stdout.replace(detail,assertion), stdout.replace('127.0.0.1','0.0.0.0'),stdout.replace('listen EPERM','connect EPERM'),
    stdout.replace("code: 'EPERM'","code: 'ERR_ASSERTION'"),stdout.replace("'testCodeFailure'","'hookFailed'"),
    stdout.replace('# cancelled 0','# cancelled 1'),stdout.replace('# fail 2','# fail 1'),stdout.replace('not ok 1','  not ok 1'),
    stdout.replace('    Server.setupListenHandle','    AssertionError\n    Server.setupListenHandle')])
    assert.equal(fixtureCases({code:1,stdout:invalid}),undefined)
  assert.equal(fixtureCases({code:1,killed:true,stdout}),undefined)
  assert.equal(fixtureCases({code:1,stderr:'dependency failed',stdout}),undefined)
})

test('requires a GitHub Actions pinned required check', () => {
  const gate = contract.gate
  assert.ok(hostedCheckRequired(null,{checks:[{context:'test',app_id:15368}]},gate))
  assert.ok(hostedCheckRequired([{type:'required_status_checks',parameters:{required_status_checks:[{context:'test',integration_id:15368}]}}],null,gate))
  assert.equal(hostedCheckRequired(null,{checks:[{context:'test',app_id:123}]},gate),false)
  assert.equal(hostedCheckRequired(null,{contexts:['test']},gate),false)
})
