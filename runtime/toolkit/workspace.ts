import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Pack } from '../store.ts'
import { KitError, type Row, type Principal } from './contracts.ts'
import { mountedRoot, checkTree, getSource, safeFile, checkSourcePath, deniedSourcePaths, indexedPathAllowed, sourceUnavailable, nestedSourceMounts } from './sources.ts'
type CachedCompiler = {
  worker: Worker
  revision: string
  busy: boolean
  resources: Set<string>
  timer?: NodeJS.Timeout
}
const caches = new WeakMap<Pack, Map<string, CachedCompiler>>()
export function checkCodeSource(p: Pack,c: Principal,a: Row) {
  const s = getSource(p,c,a.source)
  if (s.kind !== 'disk') throw new KitError('setup_required','Select a repository source.')
  if (a.revision && s.revision!==a.revision) throw new KitError('stale','The workspace revision changed.')
  const denied = deniedSourcePaths(p,c,s)
  if (!indexedPathAllowed(a.path,denied)) sourceUnavailable()
  if (!/\.[cm]?[tj]sx?$/.test(a.path) || !p.rows('select 1 from kit_files where source=? and path=?',s.id,a.path).length)
    throw new KitError('setup_required','Select an indexed JavaScript or TypeScript file.')
  return {s,denied,mounts:nestedSourceMounts(p,s)}
}

export async function inspectCode(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  resources: Set<string>,
) {
  const {s,denied,mounts} = checkCodeSource(p,c,a)
  // Reuse a compiler only when its input snapshot and nested-source grants match.
  const scope = JSON.stringify([s.revision,denied,mounts])
  const verifyScope = () => {
    c.guard()
    const current = checkCodeSource(p,c,a)
    if (JSON.stringify([current.s.revision,current.denied,current.mounts])!==scope)
      throw new KitError('stale','The workspace or its source access changed. Retry the inspection with the current source.')
  }
  await checkTree(p,s)
  signal.throwIfAborted()
  verifyScope()
  let cache = caches.get(p)
  if (!cache) {
    cache = new Map()
    caches.set(p, cache)
  }
  let entry = cache.get(s.id)
  if (!entry || entry.busy || entry.revision !== scope) {
    if (entry && !entry.busy) {
      clearTimeout(entry.timer)
      void entry.worker.terminate()
    }
    const files = p
      .rows('select path,body from kit_files where source=?', s.id)
      .filter(f=>/\.[cm]?[tj]sx?$/.test(f.path) && indexedPathAllowed(f.path,denied))
    const worker = new Worker(new URL('./compiler.ts', import.meta.url), {
      workerData: { files },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 240 },
    })
    const dependencies = new Set<string>([s.id])
    for (const mount of mounts)
      if (files.some(file=>!indexedPathAllowed(file.path,[mount.path]))) dependencies.add(mount.id)
    entry = { worker, revision: scope, busy: false, resources: dependencies }
    cache.set(s.id, entry)
  }
  clearTimeout(entry.timer)
  entry.busy = true
  const current = entry,
    worker = entry.worker
  const dispose = () => {
    if (cache!.get(s.id) === current) cache!.delete(s.id)
    void worker.terminate()
  }
  try {
    const analysis = await new Promise<Row>((ok, fail) => {
      function clear() {
        worker.off('message', message)
        worker.off('error', error)
        worker.off('exit', error)
        signal.removeEventListener('abort', cancel)
      }
      function message(data: Row) {
        clear()
        data.failed
          ? fail(
              new KitError(
                'failed',
                'Check the symbol position in the current file.',
              ),
            )
          : ok(data)
      }
      function error() {
        clear()
        dispose()
        fail(
          new KitError('failed', 'Compiler stopped. Check the workspace size.'),
        )
      }
      function cancel() {
        clear()
        dispose()
        fail(new KitError('cancelled', 'Code inspection cancelled.'))
      }
      worker.once('message', message)
      worker.once('error', error)
      worker.once('exit', error)
      signal.addEventListener('abort', cancel, { once: true })
      worker.postMessage(a)
    })
    await checkTree(p, s)
    signal.throwIfAborted()
    verifyScope()
    for (const id of current.resources) resources.add(id)
    return {
      ...analysis,
      source: s.id,
      revision: s.revision,
      branch: s.branch,
      commit: s.commit_hash,
      worktree: s.label,
    }
  } finally {
    entry.busy = false
    if (cache.get(s.id) !== entry) dispose()
    else {
      worker.unref()
      entry.timer = setTimeout(dispose, 30000)
      entry.timer.unref()
    }
  }
}
function readableBlock(node: Nodes): string {
  if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'text') return node.value
  if (node.type === 'html') return node.value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ').replace(/\s+/g, ' ').trim()
  if ('children' in node) return node.children.map(readableBlock).join(
    ['list', 'listItem', 'blockquote'].includes(node.type) ? '\n' : '')
  return ''
}

export function checkDocsSource(p: Pack,c: Principal,a: Row) {
  const s = getSource(p,c,a.source)
  if (s.kind !== 'disk') throw new KitError('setup_required','Mount the project containing its package manifest.')
  checkSourcePath(p,c,s,'package.json')
  checkSourcePath(p,c,s,'node_modules/'+a.package+'/package.json')
  return s
}

export async function lookupDocs(p: Pack, c: Principal, a: Row, resources: Set<string>) {
  const s = checkDocsSource(p,c,a)
  const root = await mountedRoot(p,s), pkg = a.package
  const readPaths = new Set<string>()
  const read = async (path: string,max?: number) => {
    c.guard()
    getSource(p,c,s.id)
    checkSourcePath(p,c,s,path)
    const file = await safeFile(root,join(root,path),max)
    c.guard()
    getSource(p,c,s.id)
    checkSourcePath(p,c,s,path)
    readPaths.add(path)
    return file.body
  }
  let manifest: Row
  try {
    manifest = JSON.parse(await read('package.json'))
  } catch(error) {
    if (error instanceof KitError && error.outcome==='denied') throw error
    throw new KitError(
      'setup_required',
      'Select a workspace with a readable package.json.',
    )
  }
  const declared =
    manifest.dependencies?.[pkg] ??
    manifest.devDependencies?.[pkg] ??
    manifest.peerDependencies?.[pkg]
  if (!declared)
    throw new KitError(
      'setup_required',
      'This dependency is absent from the workspace manifest.',
    )
  let locked: string | undefined
  try {
    locked = JSON.parse(await read('package-lock.json', 8 * 1024 * 1024))
      .packages?.['node_modules/' + pkg]?.version
  } catch {}
  const base = 'node_modules/' + pkg + '/'
  let installed: Row
  try {
    installed = JSON.parse(await read(base + 'package.json'))
  } catch(error) {
    if (error instanceof KitError && error.outcome==='denied') throw error
    throw new KitError(
      'setup_required',
      'Install this dependency in the selected workspace to read its versioned documentation.',
    )
  }
  let path = '',
    body = ''
  for (const f of ['README.md', 'readme.md', 'README', 'Readme.md'])
    try {
      body = await read(base + f, 512000)
      path = base + f
      break
    } catch {}
  c.guard()
  checkDocsSource(p,c,a)
  for (const readPath of readPaths) checkSourcePath(p,c,s,readPath,resources)
  if (!path)
    throw new KitError(
      'setup_required',
      'This installed package has no readable bundled README.',
    )
  const hash = createHash('sha256').update(body).digest('hex'),
    cache = p.rows(
      'select * from kit_docs where source=? and package=? and hash=? and version=?',
      s.id,
      pkg,
      hash,
      installed.version,
    )[0]
  const at = !a.refresh && cache ? cache.at : Date.now()
  if (!cache || a.refresh)
    p.run(
      'insert or replace into kit_docs values(?,?,?,?,?,?)',
      s.id,
      pkg,
      installed.version,
      hash,
      body,
      at,
    )
  const words = String(a.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const blocks = fromMarkdown(body).children.map(node => ({
    text: readableBlock(node).trim(), line: node.position?.start.line ?? 1, kind: node.type,
  })).filter(block => /[\p{L}\p{N}]/u.test(block.text))
  const hits = blocks.map((b, index) => ({
    index, score: words.filter(w => b.text.toLowerCase().includes(w)).length,
    heading: b.kind === 'heading' ? 1 : 0,
  })).filter(h => h.score).sort((a,b) => b.score - a.score || b.heading - a.heading)
  const i = hits[0]?.index ?? 0
  return {
    package: pkg,
    declared,
    locked: locked ?? null,
    requested: a.version ?? locked ?? declared,
    actual: installed.version,
    coverage:
      a.query && !hits.length
        ? 'Topic absent from bundled README'
        : (a.version ?? locked ?? installed.version) !== installed.version
          ? 'Version mismatch'
          : 'Installed documentation',
    retrieved: at,
    path,
    line: blocks[i]?.line ?? 1,
    hash,
    url:
      'https://www.npmjs.com/package/' +
      (/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(installed.name)
        ? installed.name
        : pkg) +
      '/v/' +
      encodeURIComponent(installed.version),
    excerpt: blocks
      .slice(i, i + 6).map(b => b.text)
      .join('\n\n')
      .slice(0, 2600),
  }
}
