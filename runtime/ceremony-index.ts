import { createHash } from 'node:crypto'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { promises as fs } from 'node:fs'
import { join, dirname, relative, resolve, basename } from 'node:path'
import { fileImports } from './file-imports.ts'
import { safeFile, safeJson } from './toolkit/sources.ts'
import { scrub } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'
import type { Inventory } from './team-evidence.ts'

export type Coverage = {
  indexed: number
  paths: number
  bytes: number
  edges: number
  graphFiles: string[]
  skipped: number
  limited: boolean
}
export const indexPath = (p: Pick<Pack, 'dir'>, revision: string) =>
  join(p.dir, 'ceremony-' + revision + '.sqlite')
const binary =
  /\.(?:png|jpe?g|webp|gif|ico|icns|avif|pdf|woff2?|ttf|otf|mp[34]|wav|mov|zip|gz|tar|7z|wasm|a|o|dylib|exe|bin|jar|lockb|parquet|sketch|psd)$/i
const label = (value: unknown) =>
  typeof value === 'string'
    ? scrub(value)
        .replace(/[\x00-\x1f]/g, ' ')
        .trim()
        .slice(0, 250)
    : ''

// Publish by revision. A cancelled build can never become the next planner's index.
export async function buildIndex(
  p: Pick<Pack, 'dir'>,
  root: string,
  revision: string,
  inv: Inventory,
  signal: AbortSignal,
  progress: (s: string) => void,
): Promise<Coverage> {
  const file = indexPath(p, revision)
  const digest = createHash('sha256').update(root)
  progress('Checking the index checkpoint')
  for (let i = 0; i < inv.files.length; i += 96) {
    signal.throwIfAborted()
    const stamps = await Promise.all(
      inv.files.slice(i, i + 96).map(async (f) => {
        const stat = await fs.lstat(join(root, f)).catch(() => null)
        return [f, stat?.ino, stat?.ctimeMs, stat?.size]
      }),
    )
    digest.update(JSON.stringify(stamps))
  }
  const fingerprint = digest.digest('hex')
  const db = new DatabaseSync(file)
  let coverage: Coverage = {
    indexed: 0,
    paths: inv.files.length,
    bytes: 0,
    edges: 0,
    graphFiles: [],
    skipped: 0,
    limited: inv.limited,
  }
  const permitted = new Set(inv.files)
  try {
    await fs.chmod(file, 0o600)
    db.exec(
      'CREATE TABLE IF NOT EXISTS checkpoint(signature TEXT,position INTEGER,stats TEXT)',
    )
    const last = db.prepare('select * from checkpoint').get()
    let position = 0
    if (last?.signature === fingerprint) {
      position = Number(last.position)
      coverage = JSON.parse(String(last.stats))
      db.exec("delete from edges where origin like 'graph:%'")
      coverage.edges = Number(
        db.prepare('select count(*) n from edges').get()!.n,
      )
      coverage.graphFiles = []
    } else {
      db.exec(
        'DROP TABLE IF EXISTS paths; DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS edges; DELETE FROM checkpoint',
      )
      db.exec(`PRAGMA journal_mode=DELETE;
      CREATE TABLE paths(path TEXT PRIMARY KEY, content INTEGER);
      CREATE VIRTUAL TABLE documents USING fts5(path,body,tokenize='unicode61');
      CREATE TABLE edges(source TEXT,target TEXT,relation TEXT,path TEXT,origin TEXT);
      CREATE INDEX edges_by_path ON edges(path);`)
      db.prepare('insert into checkpoint values(?,0,?)').run(
        fingerprint,
        JSON.stringify(coverage),
      )
    }
    const record = db.prepare('INSERT INTO paths VALUES(?,?)'),
      doc = db.prepare('INSERT INTO documents(path,body) VALUES(?,?)')
    const edge = db.prepare('INSERT INTO edges VALUES(?,?,?,?,?)')
    for (let start = position; start < inv.files.length; start += 32) {
      signal.throwIfAborted()
      const batch = await Promise.all(
        inv.files.slice(start, start + 32).map(async (path) => {
          if (binary.test(path)) return { path }
          try {
            const { body } = await safeFile(
              root,
              join(root, path),
              2 * 1024 ** 2,
            )
            if (!body.includes('\uFFFD')) return { path, body }
          } catch {
            /* Path remains discoverable when content is unavailable. */
          }
          return { path }
        }),
      )
      db.exec('BEGIN')
      for (const item of batch) {
        const path = item.path
        let body = item.body
        if (body === undefined && !binary.test(path)) {
          try {
            const stat = await fs.lstat(join(root, path))
            if (
              stat.isFile() &&
              stat.size > 2 * 1024 ** 2 &&
              stat.size <= 32 * 1024 ** 2
            ) {
              const text = (
                await safeFile(root, join(root, path), 32 * 1024 ** 2)
              ).body
              if (!text.includes('\uFFFD')) body = text
            }
          } catch {}
        }

        if (body === undefined) {
          record.run(path, null)
          coverage.skipped++
          continue
        }
        const row = doc.run(path, body)
        record.run(path, row.lastInsertRowid)
        coverage.indexed++
        coverage.bytes += Buffer.byteLength(body)
        {
          const refs = fileImports(path, body)
          for (const spec of new Set(refs.targets)) {
            const target = label(spec)
            if (!target) continue
            let dest = target
            if (target.startsWith('.')) {
              const local = relative(root, resolve(root, dirname(path), target))
              dest =
                [
                  '',
                  '.ts',
                  '.tsx',
                  '.js',
                  '.jsx',
                  '.mjs',
                  '/index.ts',
                  '/index.tsx',
                  '/index.js',
                ]
                  .map((s) => local + s)
                  .find((f) => permitted.has(f)) ?? target
            }
            edge.run(path, dest, 'imports', path, refs.origin)
            coverage.edges++
          }
        }
      }
      db.prepare('update checkpoint set position=?,stats=?').run(
        Math.min(start + 32, inv.files.length),
        JSON.stringify(coverage),
      )
      db.exec('COMMIT')
      if (start % 256 === 0 || start + 32 >= inv.files.length)
        progress(
          'Indexing ' +
            Math.min(start + 32, inv.files.length).toLocaleString() +
            ' of ' +
            inv.files.length.toLocaleString() +
            ' paths',
        )
    }

    progress('Reading project graphs')
    for (const dir of new Set(
      inv.graphDirs ?? ['.', ...inv.repos.map((r) => r.path)],
    )) {
      signal.throwIfAborted()
      const path = join(dir, 'graphify-out', 'graph.json')
      try {
        // Graph node locations must resolve to eligible files in this same index.
        const g = await safeJson(root, join(root, path), 64 * 1024 ** 2)
        if (!Array.isArray(g.nodes) || !Array.isArray(g.links ?? g.edges))
          continue
        const nodes = new Map<string, { name: string; path: string }>()
        for (const node of g.nodes) {
          if (
            typeof node.source_file !== 'string' ||
            typeof node.id !== 'string'
          )
            continue
          const src = relative(root, resolve(root, dir, node.source_file))
          if (permitted.has(src))
            nodes.set(node.id, {
              name: label(node.label) || basename(src),
              path: src,
            })
        }
        db.exec('BEGIN')
        for (const link of g.links ?? g.edges) {
          const a = nodes.get(link.source),
            b = nodes.get(link.target)
          if (a && b) {
            edge.run(
              a.name,
              b.name,
              label(link.relation) || 'related',
              a.path,
              'graph:' + (label(link.confidence) || 'project'),
            )
            coverage.edges++
          }
        }
        db.exec('COMMIT')
        coverage.graphFiles.push(path)
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          coverage.limited = true
      }
    }
    signal.throwIfAborted()
    db.prepare('update checkpoint set stats=?').run(JSON.stringify(coverage))
    return coverage
  } finally {
    db.close()
  }
}

export type Inspection = {
  kind: string
  query: string
  source: string
  offset: number
}
export function indexLookup(db: DatabaseSync, q: Inspection) {
  const query = q.query.trim(),
    offset = Math.min(32 * 1024 ** 2, Math.max(0, q.offset))
  switch (q.kind) {
    case 'paths':
      return db
        .prepare(
          'select path,content is not null as readable from paths where instr(lower(path),lower(?))>0 order by path limit 50 offset ?',
        )
        .all(query, offset)
    case 'read': {
      const row = db
        .prepare(
          'select p.path,substr(d.body,?+1,5500) as excerpt,length(d.body) as characters from paths p join documents d on d.rowid=p.content where p.path=?',
        )
        .get(offset, q.source)
      return (
        row ?? {
          issue:
            'Path is outside the indexed text or missing. Use paths to locate it.',
        }
      )
    }
    case 'search': {
      const words = query.match(/[\p{L}\p{N}_]+/gu)?.slice(0, 12) ?? []
      if (!words.length) return []
      return db
        .prepare(
          "select path,snippet(documents,1,'','',' … ',20) as excerpt from documents where documents match ? order by rank limit 14 offset ?",
        )
        .all(words.map((w) => '"' + w + '"').join(' OR '), offset)
    }
    case 'graph':
      return db
        .prepare(
          "select source,target,relation,path,origin from edges where instr(lower(path||' '||source||' '||target),lower(?))>0 limit 35 offset ?",
        )
        .all(query, offset)
    default:
      throw Error('Unknown homebase index operation.')
  }
}

// Keep SQLite writes, graph parsing and tokenization off the service event loop.
export async function indexInWorker(
  p: Pack,
  root: string,
  revision: string,
  inventory: Inventory,
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./ceremony-index.ts', import.meta.url), {
    execArgv: [],
    workerData: {
      ceremonyIndex: true,
      dir: p.dir,
      root,
      revision,
      inventory: { ...inventory, samples: [] },
    },
  })
  const stop = () => {
    void worker.terminate()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await new Promise<Coverage>((ok, fail) => {
      worker.on('message', (m) => {
        if (signal.aborted) return
        if (m.progress) progress(m.progress)
        if (m.coverage) ok(m.coverage)
      })
      worker.once('error', fail)
      worker.once('exit', () =>
        fail(
          Error(
            'Indexing was interrupted. Retry to resume from its checkpoint.',
          ),
        ),
      )
    })
  } finally {
    signal.removeEventListener('abort', stop)
    await worker.terminate()
  }
}
if (parentPort && workerData?.ceremonyIndex) {
  const port = parentPort
  const { dir, root, revision, inventory } = workerData
  const coverage = await buildIndex(
    { dir },
    root,
    revision,
    inventory,
    new AbortController().signal,
    (s) => port.postMessage({ progress: s }),
  )
  port.postMessage({ coverage })
}
