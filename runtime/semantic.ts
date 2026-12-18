// Derived, disposable vectors. Only current, shared files in this Pack can enter either search.
import { randomUUID } from 'node:crypto'
import type { Pack } from './store.ts'
import {
  localEmbeddings,
  embeddingFailure,
  type EmbeddingModel,
  type Embeddings,
} from './embeddings.ts'

export const semanticSchema = `
 CREATE TABLE IF NOT EXISTS search_settings(singleton INTEGER PRIMARY KEY CHECK(singleton=1),target TEXT,published TEXT);
 INSERT OR IGNORE INTO search_settings(singleton) VALUES(1);
 CREATE TABLE IF NOT EXISTS search_generations(id TEXT PRIMARY KEY, provider TEXT NOT NULL,model TEXT NOT NULL,digest TEXT NOT NULL,dimensions INTEGER NOT NULL,family TEXT NOT NULL,chunker TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS search_files(generation TEXT REFERENCES search_generations ON DELETE CASCADE,doc TEXT,version TEXT NOT NULL,name TEXT NOT NULL,hash TEXT NOT NULL,cursor INTEGER NOT NULL,complete INTEGER NOT NULL,PRIMARY KEY(generation,doc));
 CREATE TABLE IF NOT EXISTS search_chunks(generation TEXT,doc TEXT,start INTEGER,end INTEGER NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(generation,doc,start), FOREIGN KEY(generation,doc) REFERENCES search_files ON DELETE CASCADE);
 PRAGMA user_version=12;`

const chunker = 'utf16-720-overlap-96-v1'
const currentFile =
  'd.active=1 and d.id=f.doc and d.head=f.version and d.name=f.name'
type Generation = EmbeddingModel & { id: string; chunker: string }
type Chunk = { start: number; end: number; text: string }
// Never split a surrogate pair. Offsets always refer to the original JS string.
const boundary = (s: string, i: number) =>
  i > 0 && i < s.length && /[\uDC00-\uDFFF]/.test(s[i]) ? i - 1 : i
function nextBatch(body: string, name: string, start: number) {
  const chunks: Chunk[] = []
  let complete = false
  while (!complete && chunks.length < 8) {
    const end = boundary(body, Math.min(start + 720, body.length))
    chunks.push({
      start,
      end,
      text: name.replace(/\.md$/, '') + '\n' + body.slice(start, end),
    })
    complete = end === body.length
    start = complete ? end : boundary(body, end - 96)
  }
  return { chunks, cursor: start, complete }
}
function unit(values: number[], dimensions: number) {
  if (
    !Array.isArray(values) ||
    values.length !== dimensions ||
    !values.every(Number.isFinite)
  )
    throw Error('Local model returned invalid vector dimensions.')
  const norm = Math.hypot(...values)
  if (!Number.isFinite(norm) || !norm)
    throw Error('Local model returned an invalid vector.')
  return Float32Array.from(values, (v) => v / norm)
}
export class SemanticIndex {
  private p: Pack
  private adapter: Embeddings
  private working?: Promise<void>
  private scanAt = 0
  private retryAt = 0
  private lastError = ''
  private selection = 0
  private queries = new Map<string, Promise<Float32Array>>()
  constructor(pack: Pack, adapter: Embeddings = localEmbeddings) {
    this.p = pack
    this.adapter = adapter
  }
  private settings() {
    return this.p.one('select target,published from search_settings')
  }
  private target(): Generation | undefined {
    return this.p.rows(
      'select g.* from search_settings s join search_generations g on g.id=s.target',
    )[0] as Generation | undefined
  }
  status() {
    const g = this.target()
    if (!g) return { state: 'off' }
    const { total, indexed } = this.p.one(
      `select count(*) total,count(f.doc) as "indexed" from knowledge_docs d left join search_files f on ${currentFile} and f.complete=1 and f.generation=? where d.active=1`,
      g.id,
    )
    return {
      state: this.lastError
        ? 'unavailable'
        : this.settings().published === g.id && total === indexed
          ? 'ready'
          : 'indexing',
      model: g.model,
      digest: g.digest,
      dimensions: g.dimensions,
      total,
      indexed,
      error: this.lastError,
      retryAt: this.lastError ? this.retryAt : undefined,
    }
  }
  models() {
    return this.adapter.models()
  }
  private choose(g?: EmbeddingModel) {
    const p = this.p
    p.tx(() => {
      const id = g ? randomUUID() : null
      if (g)
        p.run(
          'insert into search_generations values(?,?,?,?,?,?,?)',
          id,
          'ollama',
          g.model,
          g.digest,
          g.dimensions,
          g.family,
          chunker,
        )
      p.run(
        'update search_settings set target=?,published=case when ? is null then null else published end',
        id,
        id,
      )
      p.run(
        'delete from search_generations where id is not (select target from search_settings) and id is not (select published from search_settings)',
      )
    })
    this.scanAt = 0
    this.queries.clear()
    this.lastError = ''
    this.retryAt = 0
  }
  async selectInstalled() {
    const request = this.selection
    const available = (await this.models()).sort((a, b) =>
      a.model.localeCompare(b.model),
    )
    if (
      request !== this.selection ||
      this.p.one('select search_mode from kit_preferences').search_mode !==
        'auto'
    )
      return false
    const current = this.target()
    const best =
      available.find((m) => m.model === current?.model) ?? available[0]
    if (!best) return null
    if (best.digest === current?.digest && best.model === current.model)
      return false
    this.choose(best)
    return true
  }
  async configure(model: string | null, rebuild = false) {
    const request = ++this.selection
    if (model === null) this.choose()
    else {
      const config = (await this.models()).find((m) => m.model === model)
      if (request !== this.selection) return this.status()
      if (!config) throw Error('Select an installed local embedding model.')
      const g = this.target()
      if (
        rebuild ||
        !g ||
        g.model !== model ||
        g.digest !== config.digest ||
        g.dimensions !== config.dimensions ||
        g.chunker !== chunker
      )
        this.choose(config)
      this.lastError = ''
      this.retryAt = 0
    }
    return this.status()
  }
  private failure(e: unknown) {
    this.lastError = embeddingFailure(e)
    this.retryAt = Date.now() + 15000
  }
  // Single-flight per Pack. Persist each small batch and resume from its cursor on restart.
  tick(idleDelayMs = 0): Promise<void> {
    if (this.working) return this.working
    if (Date.now() < Math.max(this.retryAt, this.scanAt))
      return Promise.resolve()
    const g = this.target()
    if (!g) return Promise.resolve()
    this.working = this.batch(g, idleDelayMs)
      .catch((e) => {
        if (this.target()?.id === g.id) this.failure(e)
      })
      .finally(() => {
        this.working = undefined
      })
    return this.working
  }
  private async batch(g: Generation, idleDelayMs: number) {
    const p = this.p
    if (g.chunker !== chunker) {
      this.choose(g)
      return
    }
    p.knowledge.sync()
    p.run(
      `delete from search_files as f where generation=? and not exists(select 1 from knowledge_docs d where ${currentFile})`,
      g.id,
    )
    const doc = p.rows(
      `select d.id,d.name,d.head,v.hash,v.body,coalesce(f.cursor,0) cursor from knowledge_docs d join knowledge_versions v on v.id=d.head left join search_files f on f.generation=? and f.doc=d.id where d.active=1 and coalesce(f.complete,0)=0 order by d.id limit 1`,
      g.id,
    )[0]
    if (doc) {
      const b = nextBatch(doc.body, doc.name, doc.cursor)
      const vectors = await this.adapter.embed(
        g,
        b.chunks.map((c) => c.text),
        'document',
      )
      if (!Array.isArray(vectors) || vectors.length !== b.chunks.length)
        throw Error('Local model returned an incomplete batch.')
      const normalized = vectors.map((v) => unit(v, g.dimensions))
      p.knowledge.sync()
      if (
        this.target()?.id !== g.id ||
        !p.rows(
          'select 1 from knowledge_docs where active=1 and id=? and head=? and name=?',
          doc.id,
          doc.head,
          doc.name,
        ).length
      )
        return
      p.tx(() => {
        p.run(
          'insert into search_files values(?,?,?,?,?,?,?) on conflict(generation,doc) do update set cursor=excluded.cursor,complete=excluded.complete',
          g.id,
          doc.id,
          doc.head,
          doc.name,
          doc.hash,
          b.cursor,
          Number(b.complete),
        )
        for (const [i, c] of b.chunks.entries())
          p.run(
            'insert into search_chunks values(?,?,?,?,?)',
            g.id,
            doc.id,
            c.start,
            c.end,
            Buffer.from(normalized[i].buffer),
          )
      })
      this.lastError = ''
    } else {
      this.scanAt = Date.now() + idleDelayMs
    }
    if (
      this.settings().published !== g.id &&
      !p.rows(
        `select 1 from knowledge_docs d where d.active=1 and not exists(select 1 from search_files f where ${currentFile} and f.generation=? and f.complete=1) limit 1`,
        g.id,
      ).length
    ) {
      p.tx(() => {
        p.run(
          'update search_settings set published=? where target=?',
          g.id,
          g.id,
        )
        p.run('delete from search_generations where id<>?', g.id)
      })
    }
  }
  private queryVector(g: Generation, query: string) {
    const key = g.id + '\n' + query
    let promise = this.queries.get(key)
    if (!promise) {
      promise = this.adapter
        .embed(g, [query], 'query')
        .then((v) => unit(v[0], g.dimensions))
      this.queries.set(key, promise)
      if (this.queries.size > 32)
        this.queries.delete(this.queries.keys().next().value!)
      promise.catch(() => {
        if (this.queries.get(key) === promise) this.queries.delete(key)
      })
    }
    return promise
  }
  async search(query: string, limit = 5) {
    const p = this.p,
      lexical = () => p.knowledge.search(query, limit)
    const first = lexical(),
      g = this.target()
    if (
      first.length >= limit ||
      !g ||
      g.chunker !== chunker ||
      this.settings().published !== g.id ||
      Date.now() < this.retryAt
    )
      return first
    let vector: Float32Array
    try {
      vector = await this.queryVector(g, query.trim())
    } catch (e) {
      if (this.target()?.id === g.id) this.failure(e)
      return lexical()
    }
    const hits = lexical() // Reconcile edits, renames and deletions made while awaiting the model.
    if (this.settings().target !== g.id || this.settings().published !== g.id)
      return hits
    this.lastError = ''
    const seen = new Set(hits.map((h) => h.id))
    const best = new Map<
      string,
      { score: number; start: number; end: number }
    >()
    for (const r of p.db
      .prepare(
        `select f.doc,c.start,c.end,c.vector from search_files f join knowledge_docs d on ${currentFile} join search_chunks c on c.generation=f.generation and c.doc=f.doc where f.generation=? and f.complete=1`,
      )
      .iterate(g.id)) {
      const id = String(r.doc)
      if (seen.has(id)) continue
      const bytes = r.vector as Uint8Array
      if (bytes.byteLength !== vector.byteLength) continue
      const values = Buffer.from(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      )
      let score = 0
      for (let i = 0; i < vector.length; i++)
        score += values.readFloatLE(i * 4) * vector[i]
      if (score >= 0.5 && score > (best.get(id)?.score ?? -1))
        best.set(id, { score, start: Number(r.start), end: Number(r.end) })
    }
    for (const [id, match] of [...best]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, limit - hits.length)) {
      const { body, ...source } = p.one(
        'select d.id,d.name,d.head version,v.hash,v.author,v.at,v.body from knowledge_docs d join knowledge_versions v on v.id=d.head where d.id=? and d.active=1',
        id,
      )
      hits.push({
        ...source,
        text: body.slice(match.start, match.end),
        match: 'semantic',
        start: match.start,
        end: match.end,
      })
    }
    return hits
  }
}
