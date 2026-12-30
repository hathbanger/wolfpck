import assert from 'node:assert/strict'
import test from 'node:test'
import type { PackHistoryPage, PackSnapshotView } from '../runtime/pack-snapshot.ts'
import { snapshotView } from './fixtures/snapshot-view.ts'
import { addHistoryPage, mergeSnapshotHistory, type PackHistory } from '../ui/snapshot-history.ts'
import { applySyncDelta } from '../ui/snapshot-sync.ts'
import {
  HistoryPreload,
  historyPreloadReads,
  recentChatThreads,
  shouldRevealEarlier,
} from '../ui/app/historyPreload.ts'

function chat(id: string) {
  return { id }
}

function message(thread: string, at: number, extra: Record<string, unknown> = {}) {
  return { id: `${thread}-${at}`, thread, at, kind: 'text', author: 'owner', task: null, body: {}, ...extra }
}

const page = (thread: string) => ({
  thread,
  events: [],
  tasks: [],
  roots: [],
  conversationWork: [],
  liveMessages: [],
  historyBefore: null,
})
const request = (thread: string, before: string, pack = 'pack', limit = 80) => ({ pack, thread, before, limit })

test('only the three most recently messaged chats are selected, not background statuses or hidden messages', () => {
  const snapshot = {
    threads: ['a', 'b', 'c', 'd', 'e'].map(chat),
    events: [
      message('a', 1),
      message('b', 2),
      message('c', 3),
      message('d', 4),
      message('a', 5),
      message('e', 6, { kind: 'status' }),
      message('c', 7, { hidden: 1 }),
      message('removed', 8),
    ],
  } as PackSnapshotView
  assert.deepEqual(recentChatThreads(snapshot), ['a', 'd', 'c'])
})

test('warmup fills at most three initial windows and reserves only one ahead request for the open chat', () => {
  const snapshot = snapshotView({ eventHistory: { a: 'a1', b: 'b1', c: 'c1', d: 'd1' } })
  const recent = ['a', 'b', 'c']
  assert.deepEqual(historyPreloadReads(snapshot, 'pack', recent, new Map()), [
    request('a', 'a1', 'pack', 20),
    request('b', 'b1', 'pack', 20),
    request('c', 'c1', 'pack', 20),
  ])
  const history: PackHistory = new Map()
  const open = { thread: 'b', before: 'b1', limit: 80 }
  assert.deepEqual(
    historyPreloadReads(snapshot, 'pack', recent, history, open),
    historyPreloadReads(snapshot, 'pack', recent, history),
    'opening a warmed thread shares its initial request',
  )
  addHistoryPage(history, 'b1', { ...page('b'), events: [message('b', 1)], historyBefore: 'b0' })
  assert.deepEqual(
    historyPreloadReads(snapshot, 'pack', recent, history, { ...open, before: 'b0' })[1],
    request('b', 'b0', 'pack', 20),
  )
  addHistoryPage(history, 'b0', {
    ...page('b'),
    events: Array.from({ length: 20 }, (_, i) => message('b', -i)),
    historyBefore: 'b-19',
  })
  assert.deepEqual(historyPreloadReads(snapshot, 'pack', recent, history, { ...open, before: 'b-19' }), [
    request('b', 'b-19'),
    request('a', 'a1', 'pack', 20),
    request('c', 'c1', 'pack', 20),
  ])
})

test('an open chat can consume the same prefetched page without a second transport request', async () => {
  const cache = new HistoryPreload()
  const query = request('a', 'boundary')
  const fetched: string[] = []
  const fetch = async ({ thread }: typeof query) => {
    fetched.push(thread)
    return page(thread)
  }
  cache.retain([query], fetch, () => {})
  cache.retain([query], fetch, () => {})
  const buffered = cache.get(query)
  assert.ok(buffered)
  assert.deepEqual(await buffered.pending, page('a'))
  assert.deepEqual(buffered.page, page('a'))
  assert.deepEqual(fetched, ['a'])
})

test('only retained Pack, thread and cursor windows can use a late speculative reply', async () => {
  const cache = new HistoryPreload()
  const old = request('a', 'old')
  const next = request('a', 'new')
  const otherPack = request('a', 'new', 'other-pack')
  const callbacks: string[] = []
  const resolvers = new Map<string, (page: PackHistoryPage) => void>()
  const fetch = (query: typeof old) =>
    new Promise<PackHistoryPage>((resolve) => resolvers.set(query.pack + query.before, resolve))
  cache.retain([old], fetch, (query) => callbacks.push(query.before))
  const pending = cache.get(old)!.pending
  cache.retain([next, otherPack], fetch, (query) => callbacks.push(query.pack))
  resolvers.get('packold')!(page('a'))
  assert.equal(await pending, undefined)
  assert.equal(cache.get(old), undefined)
  resolvers.get('packnew')!(page('not-a'))
  resolvers.get('other-packnew')!(page('a'))
  assert.equal(await cache.get(next)!.pending, undefined)
  assert.deepEqual(await cache.get(otherPack)!.pending, page('a'))
  assert.deepEqual(callbacks, ['other-pack'])
})

test('failed speculation is quiet and leaves the caller free to load on demand', async () => {
  const cache = new HistoryPreload()
  const query = request('a', 'boundary')
  cache.retain(
    [query],
    async () => {
      throw new Error('offline')
    },
    () => assert.fail('invalid page was published'),
  )
  assert.equal(await cache.get(query)!.pending, undefined)
  assert.equal(cache.get(query)!.page, undefined)
})

test('near-edge paging runs while reading upward, not at the live end or during a message jump', () => {
  const reading = { scrollTop: 400, clientHeight: 700 }
  assert.equal(shouldRevealEarlier(reading, true, false), true)
  assert.equal(shouldRevealEarlier(reading, false, false), false)
  assert.equal(shouldRevealEarlier(reading, true, true), false)
  assert.equal(shouldRevealEarlier({ ...reading, scrollTop: 481 }, true, false), false)
})

test('consuming a preloaded page after a sync delta keeps the newer message and edit', () => {
  const original = snapshotView({
    pack: { id: 'pack' },
    eventHistory: { a: 'a-2' },
    events: [message('a', 2, { body: { text: 'Original' } })],
  })
  const updated = applySyncDelta(original, {
    seq: 2,
    events: [message('a', 2, { body: { text: 'Edited on the server' } }), message('a', 3, { body: { text: 'New' } })],
  } as Parameters<typeof applySyncDelta>[1])
  const history: PackHistory = new Map()
  addHistoryPage(history, 'a-2', {
    ...page('a'),
    events: [message('a', 1, { body: { text: 'Older' } })],
  })
  assert.deepEqual(
    mergeSnapshotHistory(updated, history).events.map((event) => event.body.text),
    ['Older', 'Edited on the server', 'New'],
  )
})
