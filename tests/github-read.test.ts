import assert from 'node:assert/strict'
import test from 'node:test'
import { githubRead, GithubReadLimit } from '../runtime/apps/github-read.ts'

const success = 'HTTP/2.0 200 OK\r\n\r\n{"data":true}'

test('independent GitHub queries overlap while mutations fence later queries', async () => {
  const signal = new AbortController().signal
  const cancelled = new AbortController()
  const started: string[] = []
  const gates = Array.from({length:7}, () => Promise.withResolvers<string>())
  const request = (name: string, gate: number, query: boolean, requestSignal = signal) =>
    githubRead(requestSignal, () => {
      started.push(name)
      return gates[gate].promise
    }, query)

  const first = gates.slice(0,4).map((_, index) => request('query ' + index, index, true))
  const removed = request('cancelled while queued', 4, true, cancelled.signal)
  const next = request('next query', 4, true)
  const mutation = request('mutation', 5, false)
  const after = request('after mutation', 6, true)
  try {
    assert.deepEqual(started, ['query 0','query 1','query 2','query 3'])
    cancelled.abort()
    await assert.rejects(removed, {name:'AbortError'})

    gates[0].resolve(success)
    await first[0]
    assert.equal(started.at(-1), 'next query')
    assert.equal(started.length, 5)
    for (const gate of gates.slice(1,5)) gate.resolve(success)
    await Promise.all([...first,next])
    assert.equal(started.at(-1), 'mutation')
    assert.equal(started.length, 6)

    gates[5].resolve(success)
    await mutation
    assert.equal(started.at(-1), 'after mutation')
    gates[6].resolve(success)
    assert.deepEqual(await after, {data:true})
  } finally {
    cancelled.abort()
    for (const gate of gates) gate.resolve(success)
    await Promise.allSettled([...first,removed,next,mutation,after])
  }
})

test('GitHub rate-limit backoff stops both new queries and mutations', async () => {
  const signal = new AbortController().signal
  await assert.rejects(githubRead(signal, async () => {
    throw {stdout:'HTTP/2.0 429 Too Many Requests\r\nRetry-After: 30\r\n\r\n{"message":"rate limit"}'}
  }, true), GithubReadLimit)
  for (const query of [true,false]) {
    await assert.rejects(githubRead(signal, async () => {
      assert.fail('A request ran during shared GitHub rate-limit backoff')
    }, query), GithubReadLimit)
  }
})
