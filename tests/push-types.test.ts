import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import type { Principal } from '../runtime/toolkit/contracts.ts'
import {
  checkPushTypes,
  checkTypes,
  recordTypedPush,
  typeScripts,
  type PushedVersion,
  type TypeResult,
} from '../runtime/toolkit/push-types.ts'
import { LeftToCi } from '../runtime/toolkit/pr-test-output.ts'
import { tempPack } from './fixtures/pack.ts'
import { noTypedWorkspace, typedWorkspace } from './fixtures/typed-workspace.ts'

const signal = () => AbortSignal.timeout(170_000)
const put = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}
const version = (tree: string, rest: Partial<PushedVersion> = {}): PushedVersion => ({
  repository: 'Acme/Ledger',
  tree,
  changed: async () => ['a.ts'],
  checkout: async () => {},
  toBase: async () => {},
  trustedLock: async () => true,
  ...rest,
})
const wolf = (root: string) => ({ root, actor: 'agent' }) as Principal
const problem = { file: 'src/a.ts', line: 4, code: 'TS2304', message: 'Cannot find name x' }

test('the commands a package already has decide what is run', () => {
  assert.deepEqual(typeScripts({ typecheck: 'tsc --noEmit', 'test:types': 'node x.mjs', build: 'tsc' }), [
    'typecheck',
    'test:types',
  ])
  assert.deepEqual(typeScripts({ 'test:types': 'tsc -p tsconfig.test.json', build: 'tsup' }), ['test:types'])
  assert.deepEqual(typeScripts({ check: 'tsc --noEmit' }), ['check'])
  assert.deepEqual(typeScripts({ build: 'tsc -p .' }), ['build'])
  assert.deepEqual(typeScripts({ check: 'prettier --check .', build: 'tsup' }), [])
})

test('type errors stop the first push of a version, and the same version then goes through', async (t) => {
  const { p } = tempPack(t)
  let runs = 0
  const check = async (): Promise<TypeResult> => (runs++, { state: 'errors', errors: [problem] })
  const push = (root: string, tree = 'one') =>
    checkPushTypes(p, wolf(root), version(tree), signal(), undefined, { check })
  await assert.rejects(push('a'), (error: any) => {
    assert.equal(error.code, 'type-errors')
    assert.match(error.message, /Nothing was pushed: 1 type error\. src\/a\.ts:4 TS2304 Cannot find name x\./)
    return true
  })
  assert.match((await push('a'))!, /1 type error you were shown: src\/a\.ts:4/)
  // Another job has not seen them yet.
  await assert.rejects(push('b'), /src\/a\.ts:4/)
  assert.match((await push('b'))!, /you were shown/)
  assert.match((await push('a'))!, /you were shown/)
  assert.equal(runs, 1)
  await assert.rejects(push('a', 'two'), /Nothing was pushed/)
  assert.equal(runs, 2)
  recordTypedPush(p, 'acme/ledger', 'one', 'f'.repeat(40))
  recordTypedPush(p, 'acme/ledger', 'one', 'e'.repeat(40))
  assert.deepEqual(
    p.rows('select tree,held,head from push_type_checks order by tree').map((row) => ({ ...row })),
    [
      { tree: 'one', held: 2, head: 'f'.repeat(40) },
      { tree: 'two', held: 1, head: null },
    ],
  )
})

test('a check that cannot run leaves the push alone and says so once per version', async (t) => {
  const { p } = tempPack(t)
  let runs = 0
  const push = (check: () => Promise<TypeResult>, tree: string) =>
    checkPushTypes(p, wolf('a'), version(tree), signal(), undefined, {
      check: () => (runs++, check()),
    })
  const broken = async () => {
    throw Error('/Users/someone/secret broke')
  }
  for (let i = 0; i < 2; i++) {
    const line = (await push(broken, 'one'))!
    assert.match(line, /not fully checked here.*CI still has to prove them/)
    assert.doesNotMatch(line, /someone/)
  }
  assert.equal(runs, 1)
  assert.equal(await push(async () => ({ state: 'none', errors: [] }), 'docs'), undefined)
})

test('one check runs at a time, and stopping a push while it waits does not hold up the next', async (t) => {
  const { p } = tempPack(t)
  let running = 0
  let most = 0
  const check = async (): Promise<TypeResult> => {
    most = Math.max(most, ++running)
    await new Promise((done) => setTimeout(done, 40))
    running--
    return { state: 'clean', errors: [] }
  }
  const push = (tree: string, stop = signal()) =>
    checkPushTypes(p, wolf('a'), version(tree), stop, undefined, { check })
  const stopped = new AbortController()
  const first = push('one')
  const second = push('two', stopped.signal)
  const third = push('three')
  stopped.abort(Error('stopped by the owner'))
  await assert.rejects(second, /stopped by the owner/)
  assert.deepEqual(await Promise.all([first, third]), ['Types passed', 'Types passed'])
  assert.equal(most, 1)
  assert.equal(p.rows("select 1 from push_type_checks where tree='two'").length, 0)
})

const real = (edits: Record<string, string>, rest: Partial<PushedVersion> = {}) =>
  version(randomUUID(), {
    changed: async () => Object.keys(edits),
    checkout: async (root, only) =>
      put(
        root,
        Object.fromEntries(
          Object.entries({ ...typedWorkspace, ...edits }).filter(
            ([path]) => !only || /(?:package\.json|pnpm-lock\.yaml)$/.test(path),
          ),
        ),
      ),
    toBase: async (root) => put(root, typedWorkspace),
    ...rest,
  })
const checked = (edits: Record<string, string>, rest: Partial<PushedVersion> = {}) =>
  checkTypes(real(edits, rest), {
    signal: signal(),
    limit: 170_000,
    times: { get: () => undefined, set: () => {} },
    extend: () => {},
  })

test('only new type errors in the changed packages are reported', { skip: noTypedWorkspace }, async () => {
  const both = await checked({ 'packages/app/src/index.ts': '\n\nBAD already\nBAD fresh\n' })
  assert.deepEqual(both, {
    state: 'errors',
    errors: [{ file: 'packages/app/src/index.ts', line: 4, code: 'TS2304', message: 'Cannot find name fresh' }],
  })
  const old = await checked({ 'packages/app/src/index.ts': '\nBAD already\n' })
  assert.deepEqual([old.state, old.errors], ['left', []])
  assert.equal((await checked({ 'packages/core/src/index.ts': 'export const a = 1\n' })).state, 'clean')
  assert.equal((await checked({ 'packages/app/src/notes.md': 'BAD words\n' })).state, 'none')
})

test(
  'a changed lockfile and a failure that names no type error are left to CI',
  { skip: noTypedWorkspace },
  async () => {
    const edit = { 'packages/core/src/index.ts': 'BAD fresh\n' }
    await assert.rejects(checked(edit, { trustedLock: async () => false }), LeftToCi)
    const crashed = await checked({ ...edit, 'compile.mjs': 'throw Error("no compiler")\n' })
    assert.equal(crashed.state, 'left')
  },
)

test(
  'a package that is too slow is skipped until a day passes or the lock changes',
  { skip: noTypedWorkspace },
  async (t) => {
    const { p } = tempPack(t)
    let installs = 0
    const push = (edits: Record<string, string>, limit = 170_000) =>
      checkPushTypes(p, wolf('a'), real(edits, { trustedLock: async () => (installs++, true) }), signal(), undefined, {
        limit,
      })
    const core = { 'packages/core/src/index.ts': 'export const a = 1\n' }
    const slow = { ...core, 'compile.mjs': 'setTimeout(() => {}, 600_000)\n' }
    assert.match((await push(slow, 5000))!, /took too long.*CI still has to prove them/)
    assert.equal(installs, 1)
    assert.match((await push(core, 5000))!, /@ledger\/core: too slow to check at each push/)
    assert.equal(installs, 1)
    // The other package in the same push is still checked.
    p.run("update push_type_times set own=200000 where dir='packages/core'")
    await assert.rejects(
      push({ ...core, 'packages/app/src/index.ts': 'BAD fresh\n' }),
      /Nothing was pushed: 1 type error/,
    )
    assert.equal(installs, 2)
    p.run('update push_type_times set prepare=200000')
    assert.match((await push({ ...core, 'pnpm-lock.yaml': typedWorkspace['pnpm-lock.yaml'] + '\n' }))!, /Types passed/)
    const hour = 3_600_000
    p.run('update push_type_times set prepare=200000,at=at-?', 23 * hour)
    assert.match((await push(core))!, /too slow to check at each push/)
    assert.equal(installs, 3)
    p.run('update push_type_times set at=at-?', 2 * hour)
    assert.equal(await push(core), 'Types passed')
    assert.equal(await push(core), 'Types passed')
    assert.equal(installs, 5)
  },
)
