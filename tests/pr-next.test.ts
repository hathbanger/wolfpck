import assert from 'node:assert/strict'
import test from 'node:test'
import { prNext, type PrFacts } from '../runtime/pr-next.ts'

const head = 'a'.repeat(40)
const check = (name: string, state: string) => ({ name, state })
const facts = (over: Partial<PrFacts> = {}, checks = [check('test', 'SUCCESS')]): PrFacts => ({
  state: 'OPEN',
  head,
  baseBranch: 'main',
  draft: false,
  ci: 'SUCCESS',
  review: 'APPROVED',
  mergeable: 'MERGEABLE',
  threads: 0,
  failed: [],
  requiredChecks: { complete: true, head, base: 'main', checks } as PrFacts['requiredChecks'],
  ...over,
})
const care = (group: string, running = false, retryAt?: number) => ({
  care: { group, summary: 'Rowan is fixing the tests', running, retryAt },
})

test('a passing pull request is ready, and offers merging only while merging is off', () => {
  assert.deepEqual(prNext(facts()), { group: 'ready', line: 'Everything has passed', action: 'merge' })
  assert.deepEqual(prNext(facts(), { merging: true }), { group: 'ready', line: 'Everything has passed. Merging next' })
})

test('unread or outdated evidence never counts as passed', () => {
  const policy = facts().requiredChecks!
  for (const over of [
    { requiredChecks: undefined },
    { requiredChecks: { ...policy, complete: false } },
    { requiredChecks: { ...policy, head: 'b'.repeat(40) } },
    { requiredChecks: { ...policy, base: 'dev' } },
    { threads: null },
    { threads: undefined },
    { mergeable: 'UNKNOWN' },
    { requiredChecks: undefined, ci: 'PENDING' },
    { review: 'REVIEW_REQUIRED' },
    { draft: true },
  ] as Partial<PrFacts>[])
    assert.equal(prNext(facts(over)).group, 'waiting', JSON.stringify(over).slice(0, 80))
  assert.equal(prNext(facts({}, [check('test', 'IN_PROGRESS')])).line, 'Waiting for the test check')
})

test('an optional failure holds nothing once the required checks are known', () => {
  assert.equal(prNext(facts({ failed: ['license'], ci: 'FAILURE' })).group, 'ready')
  assert.equal(prNext(facts({ failed: ['license'], requiredChecks: undefined })).line, 'The license check failed')
  assert.equal(prNext(facts({ failed: ['license', 'test'] }, [check('test', 'FAILURE')])).line, 'The test check failed')
})

test('checks are named the way a person would say them', () => {
  const failed = (name: string) => prNext(facts({}, [check(name, 'FAILURE')])).line
  assert.equal(failed('License compliance check'), 'The License compliance check failed')
  assert.equal(failed('.github/workflows/dependency-review.yml'), 'The dependency-review workflow failed')
  assert.equal(
    prNext(facts({}, [check('build', 'FAILURE'), check('test', 'FAILURE')])).line,
    '2 checks failed: build, test',
  )
})

test('a problem nobody is fixing comes to the owner with a way to fix it', () => {
  assert.deepEqual(prNext(facts({ failed: ['test'] }, [check('test', 'FAILURE')])), {
    group: 'you',
    line: 'The test check failed',
    action: 'fix',
  })
  assert.deepEqual(prNext(facts({ threads: 2 })), { group: 'you', line: '2 open review comments', action: 'fix' })
  assert.deepEqual(prNext(facts({ mergeable: 'CONFLICTING' })), {
    group: 'you',
    line: 'Conflicts with main',
    action: 'fix',
  })
})

test('an agent on the job keeps the pull request away from the owner until it needs them', () => {
  const broken = facts({ failed: ['test'] }, [check('test', 'FAILURE')])
  assert.deepEqual(prNext(broken, care('care', true)), { group: 'fixing', line: 'Rowan is fixing the tests' })
  assert.match(
    prNext(broken, care('following', false, Date.now() + 600_000)).line,
    /^The test check failed\. Next try at /,
  )
  assert.equal(prNext(broken, care('following')).action, 'retry')
  assert.deepEqual(prNext(broken, care('decision', true)), {
    group: 'you',
    line: 'Rowan is fixing the tests',
    action: 'answer',
  })
  assert.equal(prNext(facts(), { ...care('care', true), approval: { name: 'Sentinel' } }).action, 'approve_run')
})

test('a repair that has stopped trying says what it needs, unless an agent is back on it', () => {
  const need = 'Needs a change to a file the agent may not edit'
  const stopped = (running: boolean, held = false) => ({
    care: { group: 'following', summary: 'Rowan is merging main', running, need: { text: need, held } },
  })
  const conflict = facts({ mergeable: 'CONFLICTING' })
  assert.deepEqual(prNext(conflict, stopped(false)), {
    group: 'you',
    line: 'Conflicts with main. ' + need,
    action: 'retry',
  })
  assert.equal(prNext(conflict, stopped(true)).line, 'Rowan is merging main')
  assert.equal(prNext(conflict, stopped(false, true)).action, 'override')
  assert.equal(prNext(facts(), { ...stopped(false), merging: false }).action, 'merge')
})

test('finished pull requests need nothing', () => {
  assert.deepEqual(prNext(facts({ state: 'MERGED', threads: 3 }), care('decision')), { group: 'done', line: 'Merged' })
  assert.equal(prNext(facts({ state: 'CLOSED' })).line, 'Closed without merging')
})
