import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { SemanticIndex } from '../runtime/semantic.ts'
import { embeddingFailure, type Embeddings, type EmbeddingModel } from '../runtime/embeddings.ts'

const models: EmbeddingModel[] = [2, 3].map((n) => ({
  model: 'local-' + n,
  digest: String(n).repeat(64),
  dimensions: n,
  family: 'test',
}))
function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-vectors-'))
  const id = randomUUID()
  let p = new Pack(base, id, 'Studio')
  const requests: string[] = []
  const adapter: Embeddings = {
    async models() {
      return models
    },
    async embed(g, texts) {
      requests.push(...texts)
      return texts.map((s) => {
        const v = Array<number>(g.dimensions).fill(0)
        v[/ice|frost|chill/i.test(s) ? 0 : 1] = 1
        return v
      })
    },
  }
  let index = new SemanticIndex(p, adapter)
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  return {
    base,
    adapter,
    requests,
    get p() {
      return p
    },
    get index() {
      return index
    },
    restart() {
      p.db.close()
      p = new Pack(base, id)
      index = new SemanticIndex(p, adapter)
    },
    file(name: string) {
      return join(p.knowledgeDir(), name + '.md')
    },
  }
}
async function ready(index: SemanticIndex) {
  for (let i = 0; i < 20; i++) {
    await index.tick()
    if (index.status().state === 'ready') return
  }
  assert.fail(JSON.stringify(index.status()))
}

test('only current shared notes enter the embedding request and results, including across an in-flight query', async (t) => {
  const f = fixture(t)
  writeFileSync(f.file('Dispatch'), 'Pack with ice. Code 19.')
  const foreign = new Pack(f.base, randomUUID(), 'Other')
  const outside = join(foreign.knowledgeDir(), 'Offsite.md')
  writeFileSync(outside, 'ice private marker')
  symlinkSync(outside, f.file('Alias'))
  foreign.db.close()
  writeFileSync(join(f.p.dir, 'Private.md'), 'ice hidden marker')
  assert.deepEqual(await f.index.search('chill'), [])
  assert.equal(f.requests.length, 0)
  await f.index.configure(models[0].model)
  await ready(f.index)
  const [hit] = await f.index.search('chill')
  assert.equal(hit.match, 'semantic')
  assert.equal(hit.text, 'Pack with ice. Code 19.')
  assert.equal(hit.version, f.p.knowledge.detail(hit.id).head)
  assert.deepEqual(f.requests, ['Dispatch\nPack with ice. Code 19.', 'chill'])
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const embed = f.adapter.embed
  f.adapter.embed = async (...args) => {
    entered.resolve()
    await release.promise
    return embed(...args)
  }
  const inFlight = f.index.search('frost')
  await entered.promise
  writeFileSync(f.file('Dispatch'), 'Violin tuning manual.')
  writeFileSync(f.file('Current'), 'frost checklist')
  release.resolve()
  const fresh = await inFlight
  assert.deepEqual(
    fresh.map((h) => h.name),
    ['Current.md'],
  )
  assert.equal(fresh[0].text, 'frost checklist')
  unlinkSync(f.file('Current'))
  assert.deepEqual(await f.index.search('frost'), [])
  await ready(f.index)
  assert.equal(f.p.one('select count(*) n from search_files').n, 1)
  assert(!f.requests.some((s) => s.includes('marker')))
})

test('switching dimensions preserves keyword search and resumes a partial new generation after restart', async (t) => {
  const f = fixture(t)
  writeFileSync(
    f.file('Runbook'),
    'ice ' + Array.from({ length: 1350 }, (_, i) => 'step' + i).join(' '),
  )
  await f.index.configure(models[0].model)
  await ready(f.index)
  const [source] = await f.index.search('chill')
  assert.equal(source.name, 'Runbook.md')
  await f.index.configure(models[1].model)
  await f.index.tick()
  assert.equal(f.index.status().state, 'indexing')
  assert.equal(f.p.one('select count(*) n from search_generations').n, 2)
  assert.deepEqual(await f.index.search('chill'), [])
  assert.equal((await f.index.search('step1299'))[0].id, source.id)
  const previousRequests = f.requests.length
  f.restart()
  await ready(f.index)
  assert(f.requests.slice(previousRequests).every((s) => !s.includes('step0 ')))
  assert.equal(f.p.one('select count(*) n from search_generations').n, 1)
  assert.equal(f.index.status().dimensions, 3)
  assert.equal((await f.index.search('chill'))[0].version, source.version)
  assert.equal(
    f.p.one('select count(*) n from search_chunks where length(vector)<>12').n,
    0,
  )
  assert.equal((await f.index.search(source.id))[0].id, source.id)
})

test('unavailable or malformed embeddings leave keyword search usable and disabling discards pending work', async (t) => {
  const f = fixture(t)
  writeFileSync(f.file('Dispatch'), 'ice marker.')
  await f.index.configure(models[0].model)
  const good = f.adapter.embed
  f.adapter.embed = async () => [[1, 2, 3]]
  await f.index.tick()
  assert.equal(f.index.status().state, 'unavailable')
  assert.ok(Number(f.index.status().retryAt) > Date.now())
  assert.equal((await f.index.search('marker'))[0].text, 'ice marker.')
  assert.equal(f.p.one('select count(*) n from search_chunks').n, 0)
  await f.index.configure(models[0].model)
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  f.adapter.embed = async (...a) => {
    entered.resolve()
    await release.promise
    return good(...a)
  }
  const building = f.index.tick()
  await entered.promise
  await f.index.configure(null)
  release.resolve()
  await building
  assert.equal(f.index.status().state, 'off')
  assert.equal(f.p.one('select count(*) n from search_chunks').n, 0)
  f.adapter.embed = good
  await f.index.configure(models[0].model)
  await ready(f.index)
  f.adapter.embed = async () => {
    throw Error('socket refused')
  }
  assert.equal((await f.index.search('ice'))[0].text, 'ice marker.')
  assert.equal(f.index.status().state, 'unavailable')
})

test('indexing classifies local provider failures without returning sensitive error details', () => {
  assert.match(embeddingFailure(new DOMException('temporary', 'TimeoutError')), /too long/)
  assert.match(embeddingFailure(new TypeError('fetch failed')), /reach local Ollama/)
  assert.doesNotMatch(embeddingFailure(new Error('untrusted private payload')), /untrusted|private payload/)
})
