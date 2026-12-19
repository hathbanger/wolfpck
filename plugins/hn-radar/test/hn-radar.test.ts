import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, { fitSummary, summaryLimit, age, itemId, kindOf, plainText, topicsFrom, whyItMatters } from '../index.ts'

const now = Math.floor(Date.now() / 1000)

function fakeContext(routes: (url: URL) => { status?: number; body?: unknown }, settings: Record<string, unknown> = {}) {
  const calls: URL[] = []
  let accessed = 0
  const ctx = {
    settings,
    signal: new AbortController().signal,
    access: () => { accessed++ },
    fetch: async (input: string | URL) => {
      const url = new URL(String(input))
      calls.push(url)
      const { status = 200, body = {} } = routes(url)
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(name: string, raw: Record<string, unknown>, ctx: never) {
  const tool = extension.tools![name]
  const args = z.strictObject(tool.input).parse(raw)
  const result = await tool.run(args, ctx)
  tool.output.parse(result.data)
  return result as { summary: string; data: any; provenance?: string[] }
}

const storyHits = [
  { objectID: '101', title: 'Show HN: A tiny SQLite sync engine', url: 'https://www.example.com/sync', points: 140, num_comments: 30, author: 'ada', created_at_i: now - 7200 },
  { objectID: '102', title: 'SQLite 3.50 released', url: null, points: 820, num_comments: 200, author: 'lin', created_at_i: now - 86400 * 2 },
]
const commentHits = [
  { objectID: '201', comment_text: '<p>We moved to SQLite &amp; never looked back.</p><p>It&#x27;s fast.', author: 'kim', created_at_i: now - 600, story_title: 'Why SQLite', story_id: 99 },
]

test('search queries Algolia with recency and point filters and ranks stories by points', async () => {
  const fake = fakeContext(url => ({ body: { hits: url.searchParams.get('tags') === 'story' ? storyHits : commentHits } }))
  const result = await run('hn-radar.search', { topics: ['sqlite'], days: 3, minPoints: 50, limit: 5 }, fake.ctx)
  const storyCall = fake.calls.find(u => u.searchParams.get('tags') === 'story')!
  assert.equal(storyCall.hostname, 'hn.algolia.com')
  assert.equal(storyCall.pathname, '/api/v1/search')
  const [, since, points] = /^created_at_i>(\d+),points>=(\d+)$/.exec(storyCall.searchParams.get('numericFilters')!)!
  assert.ok(Math.abs(Number(since) - (now - 3 * 86400)) <= 5)
  assert.equal(points, '50')
  const [topic] = result.data.topics
  assert.deepEqual(topic.stories.map((s: any) => s.id), ['102', '101'])
  assert.equal(topic.stories[0].url, 'https://news.ycombinator.com/item?id=102')
  assert.equal(topic.stories[1].domain, 'example.com')
  assert.match(topic.stories[0].whyItMatters, /^Release, a front-page hit: 820 points and 200 comments in 2d\.$/)
  assert.match(topic.stories[1].whyItMatters, /^Launch, /)
  assert.equal(topic.comments[0].text, "We moved to SQLite & never looked back. It's fast.")
  assert.equal(topic.comments[0].storyLink, 'https://news.ycombinator.com/item?id=99')
  assert.match(result.summary, /"sqlite": 2 stories, top "SQLite 3.50 released" \(820 points/)
  assert.equal(fake.accessed(), 1)
})

test('search falls back to default topics from settings and uses search_by_date for recent', async () => {
  const fake = fakeContext(() => ({ body: { hits: [] } }), { topics: ' rust, ,local-first,rust ' })
  const result = await run('hn-radar.search', { sort: 'recent', comments: 0 }, fake.ctx)
  assert.deepEqual(result.data.topics.map((t: any) => t.topic), ['rust', 'local-first'])
  assert.ok(fake.calls.every(u => u.pathname === '/api/v1/search_by_date'))
  assert.match(result.summary, /"rust": no stories with at least 20 points in the last 7 days/)
})

test('search without topics asks for setup', async () => {
  const fake = fakeContext(() => ({ body: { hits: [] } }))
  await assert.rejects(run('hn-radar.search', {}, fake.ctx), (e: any) => e.outcome === 'setup_required' && /default topics/.test(e.message))
})

test('search reports rate limits and bad responses clearly', async () => {
  await assert.rejects(run('hn-radar.search', { topics: ['x'] }, fakeContext(() => ({ status: 429 })).ctx), (e: any) => e.outcome === 'failed' && /rate limiting/.test(e.message))
  await assert.rejects(run('hn-radar.search', { topics: ['x'] }, fakeContext(() => ({ status: 503 })).ctx), /HTTP 503/)
  await assert.rejects(run('hn-radar.search', { topics: ['x'] }, fakeContext(() => ({ body: '<html>' })).ctx), /not JSON/)
  const offline = { settings: {}, access() {}, fetch: async () => { throw new TypeError('getaddrinfo ENOTFOUND') } }
  await assert.rejects(run('hn-radar.search', { topics: ['x'] }, offline as never), /Could not reach hn.algolia.com: getaddrinfo ENOTFOUND/)
})

test('thread returns the most-replied top-level comments', async () => {
  const item = {
    id: 102, type: 'story', title: 'SQLite 3.50 released', url: 'https://sqlite.org', points: 820, created_at_i: now - 3600,
    children: [
      { id: 1, author: 'a', text: 'quiet', created_at_i: now - 60, children: [] },
      { id: 2, author: 'b', text: 'busy <i>one</i>', created_at_i: now - 120, children: [{ id: 3, text: 'r1', children: [{ id: 4, text: 'r2', children: [] }] }, { id: 5, text: null, children: [] }] },
      { id: 6, author: null, text: null, children: [] },
    ],
  }
  const fake = fakeContext(url => url.pathname === '/api/v1/items/102' ? { body: item } : { status: 404 })
  const result = await run('hn-radar.thread', { id: 'https://news.ycombinator.com/item?id=102' }, fake.ctx)
  assert.equal(result.data.comments, 4)
  assert.deepEqual(result.data.topComments.map((c: any) => [c.id, c.replies, c.text]), [['2', 2, 'busy one'], ['1', 0, 'quiet']])
  assert.match(result.summary, /Most-replied: b \(2 replies\)/)
  await assert.rejects(run('hn-radar.thread', { id: '7' }, fake.ctx), /no item 7/)
  await assert.rejects(run('hn-radar.thread', { id: 'https://example.com' }, fake.ctx), /not a Hacker News item id/)
})

test('helpers', () => {
  assert.equal(plainText('a &lt;b&gt; &#47; &quot;c&quot;'), 'a <b> / "c"')
  assert.equal(age(now - 30, now), '1m')
  assert.equal(age(now - 5 * 3600, now), '5h')
  assert.equal(age(now - 90 * 86400, now), '3mo')
  assert.equal(kindOf('Ask HN: how do you back up?'), 'Community question')
  assert.equal(kindOf('Critical vulnerability in OpenSSH'), 'Security')
  assert.equal(kindOf('Acme raises $20M'), 'Business')
  assert.equal(kindOf('Thoughts on gardening'), 'Discussion')
  assert.equal(kindOf('Search book and paper catalogs offline'), 'Discussion')
  assert.equal(kindOf('Attention is all you need [pdf]'), 'Research')
  assert.match(whyItMatters('Tabs vs spaces', 40, 160, now - 3600 * 10, now), /contested, more comments than points/)
  assert.match(whyItMatters('New thing', 100, 5, now - 3600, now), /climbing fast/)
  assert.equal(itemId('123'), '123')
  assert.deepEqual(topicsFrom(['a', 'a', ' b '], 'ignored'), ['a', 'b'])
})

test('summaries stay within the host limit, ending with a count of the lines left in data', () => {
  assert.equal(fitSummary(['one', 'two']), 'one\ntwo')
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i} ` + '🐺 x'.repeat(10))
  const fitted = fitSummary(lines)
  assert.ok(fitted.length <= summaryLimit)
  assert.match(fitted, /\n…\d+ more in data\.$/)
  const single = fitSummary(['🐺'.repeat(400)])
  assert.ok(single.length <= summaryLimit)
  assert.ok(single.endsWith('…'))
  assert.doesNotMatch(single, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
})
