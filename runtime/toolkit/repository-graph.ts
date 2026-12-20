import { Worker, parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join, resolve, relative, dirname } from 'node:path'
import { fileImports } from '../file-imports.ts'
import type { Pack } from '../store.ts'
import { safeJson, gitRevision } from './sources.ts'
import { scrub } from './contracts.ts'

export type ProjectGraph = {
  path: string
  built: string
  checkout: string
  inferred: number
  extracted: number
  issue?: string
}
type Input = {
  database: string
  source: string
  root: string
  directories: string[]
  model: string
}
type Edge = [string, string, string, string, string]
type Output = { files: number; embedded: number; projects: ProjectGraph[] }
const commit = (value: unknown) =>
  typeof value === 'string' && /^[a-f\d]{40,64}$/i.test(value) ? value : ''

// Approximate neighbours of file vectors. Six independent sign buckets bound
// the candidate search in large repositories. All passages contribute to the
// file centroid. A similarity edge makes no claim about runtime dependencies.
function semanticLinks(
  db: DatabaseSync,
  input: Input,
  add: (edge: Edge) => void,
) {
  type File = { path: string; vector: Float32Array }
  const buckets = new Map<number, File[]>()
  let path = '',
    sum = new Float32Array(0),
    total = 0
  function finishFile() {
    if (!path) return
    const norm = Math.sqrt(sum.reduce((s, n) => s + n * n, 0))
    if (!norm) return
    const vector = sum.map((n) => n / norm)
    const keys = Array.from({ length: 6 }, (_, k) => {
      let key = k
      for (let j = 0; j < 7; j++)
        key = key * 2 + Number(vector[(k * 43 + j * 97) % vector.length] >= 0)
      return key
    })
    const candidates = new Set(keys.flatMap((key) => buckets.get(key) ?? []))
    const best = [...candidates]
      .map((other) => {
        let score = 0
        for (let i = 0; i < vector.length; i++)
          score += other.vector[i] * vector[i]
        return { path: other.path, score }
      })
      .filter((hit) => hit.score >= 0.82)
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, 2)
    for (const hit of best)
      add([
        path,
        hit.path,
        'similar content',
        'semantic',
        'Cosine similarity ' + hit.score.toFixed(3),
      ])
    const file = { path, vector }
    for (const key of keys) {
      const bucket = buckets.get(key) ?? []
      if (bucket.length === 64) bucket.shift()
      bucket.push(file)
      buckets.set(key, bucket)
    }
    total++
  }
  for (const row of db
    .prepare(
      'select c.path,coalesce(v.vector,c.vector) vector from kit_chunks c left join kit_vectors v on v.source=c.source and v.hash=c.content_hash and v.model=c.model where c.source=? and c.model=? and coalesce(v.vector,c.vector) is not null order by c.path,c.line',
    )
    .iterate(input.source, input.model)) {
    const bytes = row.vector as Uint8Array
    const vector = new Float32Array(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    )
    if (row.path !== path) {
      finishFile()
      path = String(row.path)
      sum = new Float32Array(vector.length)
    }
    if (vector.length !== sum.length)
      throw Error('Embedding dimensions changed during indexing.')
    for (let i = 0; i < sum.length; i++) sum[i] += vector[i]
  }
  finishFile()
  return total
}

async function build(
  input: Input,
  send: (edges: Edge[]) => void,
): Promise<Output> {
  const db = new DatabaseSync(input.database, { readOnly: true })
  let batch: Edge[] = []
  const add = (edge: Edge) => {
    batch.push(edge)
    if (batch.length >= 512) {
      send(batch)
      batch = []
    }
  }
  try {
    const paths = new Set(
      db
        .prepare('select path from kit_files where source=?')
        .all(input.source)
        .map((r) => String(r.path)),
    )
    for (const row of db
      .prepare('select path,body from kit_files where source=? order by path')
      .iterate(input.source)) {
      const path = String(row.path)
      const refs = fileImports(path, String(row.body))
      for (const spec of new Set(refs.targets)) {
        const base = relative(
          input.root,
          resolve(input.root, dirname(path), spec),
        )
        const target = spec.startsWith('.')
          ? [
              base,
              base.replace(/\.js$/, '.ts'),
              ...[
                '.ts',
                '.tsx',
                '.js',
                '.jsx',
                '.mjs',
                '/index.ts',
                '/index.tsx',
                '/index.js',
              ].map((ext) => base + ext),
            ].find((p) => paths.has(p))
          : undefined
        if (target && path !== target)
          add([path, target, 'imports', refs.origin, 'Source import'])
      }
    }
    const projects: ProjectGraph[] = []
    for (const dir of input.directories) {
      const path = join(dir, 'graphify-out', 'graph.json')
      const project: ProjectGraph = {
        path,
        built: '',
        checkout: '',
        extracted: 0,
        inferred: 0,
      }
      let cursor = resolve(input.root, dir)
      while (true) {
        project.checkout = commit((await gitRevision(cursor)).split(' ').at(-1))
        if (project.checkout || cursor === input.root) break
        cursor = dirname(cursor)
      }
      try {
        const graph = await safeJson(
          input.root,
          join(input.root, path),
          64 * 1024 ** 2,
        )
        const links = graph.links ?? graph.edges
        if (!Array.isArray(graph.nodes) || !Array.isArray(links)) throw Error()
        project.built = commit(graph.built_at_commit)
        const nodes = new Map<string, { path: string; label: string }>()
        for (const node of graph.nodes) {
          if (
            typeof node?.source_file !== 'string' ||
            typeof node.id !== 'string'
          )
            continue
          const file = relative(
            input.root,
            resolve(input.root, dir, node.source_file),
          )
          if (paths.has(file))
            nodes.set(node.id, {
              path: file,
              label: scrub(String(node.label ?? '')).slice(0, 120),
            })
        }
        for (const edge of links) {
          const a = nodes.get(edge?.source),
            b = nodes.get(edge?.target)
          if (!a || !b) continue
          const confidence = String(edge.confidence ?? '').toUpperCase()
          if (confidence === 'INFERRED') project.inferred++
          if (confidence === 'EXTRACTED') project.extracted++
          const detail =
            a.label +
            ' → ' +
            b.label +
            ' · ' +
            (project.built.slice(0, 9) || 'unknown commit')
          add([
            a.path,
            b.path,
            scrub(String(edge.relation ?? 'related')).slice(0, 90),
            'project:' + confidence.slice(0, 24),
            detail,
          ])
        }
      } catch {
        project.issue = 'Project graph could not be read.'
      }
      projects.push(project)
    }
    const embedded = input.model ? semanticLinks(db, input, add) : 0
    if (batch.length) send(batch)
    return { files: paths.size, embedded, projects }
  } finally {
    db.close()
  }
}

export async function refreshRepositoryGraph(
  p: Pack,
  source: string,
  root: string,
  revision: string,
  directories: string[],
  model: string,
  signal: AbortSignal,
) {
  const stamps = await Promise.all(
    directories.map(async (dir) => {
      const info = await stat(
        join(root, dir, 'graphify-out', 'graph.json'),
      ).catch(() => undefined)
      return [
        dir,
        info?.ino,
        info?.size,
        info?.ctimeMs,
        await gitRevision(join(root, dir)),
      ]
    }),
  )
  const signature = createHash('sha256')
    .update(JSON.stringify([revision, stamps, model]))
    .digest('hex')
  if (
    p.rows(
      'select 1 from kit_graph_snapshot where source=? and signature=?',
      source,
      signature,
    ).length
  )
    return
  signal.throwIfAborted()
  p.db.exec(
    'CREATE TEMP TABLE IF NOT EXISTS next_graph_edges(a,b,relation,origin,detail); DELETE FROM next_graph_edges',
  )
  const input: Input = {
    database: join(p.dir, 'state.sqlite'),
    source,
    root,
    directories,
    model,
  }
  const worker = new Worker(new URL('./repository-graph.ts', import.meta.url), {
    execArgv: [],
    workerData: { repositoryGraph: input },
  })
  const stop = () => {
    void worker.terminate()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const snapshot = await new Promise<Output>((ok, fail) => {
      const append = p.db.prepare(
        'insert into next_graph_edges values(?,?,?,?,?)',
      )
      worker.on('message', (message) => {
        if (signal.aborted) return
        try {
          if (message.edges)
            p.tx(() => {
              for (const edge of message.edges as Edge[]) append.run(...edge)
            })
          else if (message.snapshot) ok(message.snapshot)
        } catch (e) {
          fail(e)
        }
      })
      worker.on('error', fail)
      worker.once('exit', () =>
        fail(Error('Repository graph worker stopped. Reindex to retry.')),
      )
    })
    signal.throwIfAborted()
    p.tx(() => {
      p.run('delete from kit_graph_edges where source=?', source)
      p.run(
        'insert into kit_graph_edges select ?,a,b,relation,origin,detail from next_graph_edges',
        source,
      )
      p.run(
        'insert or replace into kit_graph_snapshot values(?,?,?,?,?,?,?)',
        source,
        signature,
        revision,
        model || null,
        snapshot.files,
        snapshot.embedded,
        JSON.stringify(snapshot.projects),
      )
    })
  } finally {
    signal.removeEventListener('abort', stop)
    await worker.terminate()
    if (p.db.isOpen) p.db.exec('drop table if exists temp.next_graph_edges')
  }
}
if (workerData?.repositoryGraph && parentPort) {
  const port = parentPort
  const snapshot = await build(workerData.repositoryGraph, (edges) =>
    port.postMessage({ edges }),
  )
  port.postMessage({ snapshot })
}
