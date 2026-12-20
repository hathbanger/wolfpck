import test from 'node:test'
import assert from 'node:assert/strict'
import { assertCiCapacity, ciBacklog } from '../runtime/toolkit/ci-backlog.ts'
import { KitError } from '../runtime/toolkit/contracts.ts'

const fake = (limit: unknown, queued: unknown) => {
  const calls: string[] = []
  const api = async (endpoint: string) => {
    calls.push(endpoint)
    if (endpoint.startsWith('actions/variables/')) {
      if (limit instanceof Error) throw limit
      return { name: 'WOLFPACK_CI_QUEUE_LIMIT', value: limit }
    }
    if (queued instanceof Error) throw queued
    return { total_count: queued, workflow_runs: [] }
  }
  return { api, calls }
}

test('a repository without the variable has no CI limit', async () => {
  const { api, calls } = fake(new Error('HTTP 404'), 50)
  assert.equal(await ciBacklog(api), undefined)
  assert.deepEqual(calls, ['actions/variables/WOLFPACK_CI_QUEUE_LIMIT'])
  assert.equal(await assertCiCapacity(api, 'acme/app', 'open'), undefined)
})

test('blank, zero, negative or non-integer limits turn the check off', async () => {
  for (const value of ['', '0', '-3', '2.5', 'many']) assert.equal(await ciBacklog(fake(value, 50).api), undefined, value)
})

test('the queued count comes from queued workflow runs', async () => {
  const { api, calls } = fake(' 6 ', 4)
  assert.deepEqual(await ciBacklog(api), { queued: 4, limit: 6 })
  assert.equal(calls[1], 'actions/runs?status=queued&per_page=1')
})

test('an unreadable queue does not block a push', async () => {
  assert.equal(await assertCiCapacity(fake('6', new Error('HTTP 502')).api, 'acme/app', 'open'), undefined)
  assert.equal(await assertCiCapacity(fake('6', 'lots').api, 'acme/app', 'open'), undefined)
})

test('below the limit the push goes ahead', async () => {
  assert.deepEqual(await assertCiCapacity(fake('6', 5).api, 'acme/app', 'update'), { queued: 5, limit: 6 })
})

test('at or over the limit the push is refused with a retry instruction', async () => {
  for (const queued of [6, 15]) {
    await assert.rejects(assertCiCapacity(fake('6', queued).api, 'acme/app', 'update'), (error: unknown) => {
      assert.ok(error instanceof KitError)
      assert.equal(error.outcome, 'limited')
      assert.match(error.message, new RegExp(`^CI for acme/app has ${queued} queued runs`))
      assert.match(error.message, /Nothing was pushed/)
      assert.match(error.message, /action=update again/)
      return true
    })
  }
})
