import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, extname, join, relative, isAbsolute, sep } from 'node:path'
import type { Pack } from '../store.ts'
import { storedWorkspace } from '../pack-config.ts'
import { KitError, deny, type Principal, type Row } from './contracts.ts'
import {
  allowedSources,
  formats,
  freshnessNote,
  indexFreshness,
  mountedRoot,
  queue,
  visitSourceFiles,
} from './sources.ts'
import { cleanEnv, run, scratch } from './coding/local.ts'

const valid = (path: string) =>
  !isAbsolute(path) &&
  !/[\\\x00-\x1f]/.test(path) &&
  path.split('/').every((p) => p && p !== '.' && p !== '..')
const code = /\.(?:[cm]?[jt]sx?|py|rs|go|swift|java|c|cpp|h)$/i
async function analyzer() {
  for (const dir of [
    join(userInfo().homedir, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
  ]) {
    const exe = join(dir, 'graphify')
    if (
      await fs.access(exe, 1).then(
        () => true,
        () => false,
      )
    )
      return exe
  }
  throw new KitError(
    'setup_required',
    'Install Graphify to build or query a graph.',
  )
}
export function checkRepoIndexScope(p: Pack,c: Principal,resources: Set<string>) {
  const root = storedWorkspace(p).homebase || ''
  const src = p.rows(
    "select * from kit_sources where kind='disk' and location=?",
    root,
  )[0]
  if (!src)
    throw new KitError(
      'setup_required',
      'Choose and index a Pack homebase first.',
    )
  if (
    c.actor === 'agent' &&
    JSON.parse(
      p.one(
        'select manifest from segments where id=? and thread=?',
        c.run,
        c.session,
      ).manifest,
    ).workspace?.homebase !== root
  )
    deny()
  const allowed = new Set(allowedSources(p, c).map((s) => s.id))
  if (!allowed.has(src.id)) deny()
  for (const s of p.rows(
    "select id,location from kit_sources where kind='disk'",
  )) {
    if (
      s.location.startsWith(root + sep) ||
      root.startsWith(s.location + sep)
    ) {
      if (!allowed.has(s.id)) deny()
      resources.add(s.id)
    }
  }
  resources.add(src.id)
  return {root,src}
}

export async function repoIndex(
  p: Pack,
  c: Principal,
  tool: string,
  a: Row,
  signal: AbortSignal,
  guard: () => void,
  resources: Set<string>,
) {
  const {root,src} = checkRepoIndexScope(p,c,resources)
  function check() {
    guard()
    const current = checkRepoIndexScope(p,c,resources)
    if (current.root!==root || current.src.id!==src.id) deny()
  }
  check()
  resources.add('source.read')
  const graph =
    p.rows(
      'select revision,built,files from kit_graphify where source=?',
      src.id,
    )[0] ?? null
  if (tool === 'index.status') {
    const job =
      p.rows(
        'select id,state,phase from kit_jobs where source=? and (? is null or id=?) order by created desc limit 1',
        src.id,
        a.job ?? null,
        a.job ?? null,
      )[0] ?? null
    if (a.job && !job)
      throw new KitError('stale', 'No such job for this homebase.')
    const freshness = await indexFreshness(src).then((f) => !f ? 'unknown' : f.behind ? freshnessNote(f) : 'current with ' + f.upstream)
    check()
    return {
      native: {
        state: src.state,
        revision: src.revision ?? '',
        indexed: src.indexed,
        freshness,
        issue: src.issue,
        job,
      },
      graph,
    }
  }
  await mountedRoot(p, src)
  check()
  if (tool === 'index.refresh') return { job: queue(p, src.id) }
  if (tool === 'index.coverage') {
    const path = a.path
    if (!valid(path)) deny()
    let state = p.rows(
      'select 1 from kit_files where source=? and path=?',
      src.id,
      path,
    ).length
      ? 'indexed'
      : 'excluded or absent'
    const behind = freshnessNote(await indexFreshness(src))
    if (state !== 'indexed')
      await visitSourceFiles(
        root,
        async (f) => {
          if (relative(root, f) !== path) return
          const stat = await fs.lstat(f)
          state = !formats.has(extname(path).toLowerCase())
            ? 'unsupported'
            : stat.size > 262144 || stat.nlink !== 1
              ? 'excluded'
              : src.state === 'failed'
                ? 'failed'
                : 'not indexed'
        },
        { signal, enter: (dir) => join(root, path).startsWith(dir + sep) },
      )
    check()
    return { path, state: state === 'excluded or absent' && behind ? state + '. ' + behind : state }
  }
  if (!['ready', 'degraded'].includes(src.state))
    throw new KitError(
      'stale',
      'Wait for the native index before using Graphify.',
    )
  if (tool === 'graph.query' && graph?.revision !== src.revision)
    throw new KitError(
      'stale',
      'Run graph.refresh for the current native index.',
    )
  const exe = await analyzer(),
    dir = await scratch()
  try {
    const stage = join(dir, 'repo')
    await fs.mkdir(stage)
    const cli = async (args: string[]) => {
      const r = await run(exe, args, stage, signal, false, {
        ...cleanEnv(dir),
        PYTHONSAFEPATH: '1',
        MPLCONFIGDIR: dir,
      })
      if (r.code !== 0)
        throw new KitError(
          'failed',
          'Graphify failed: ' +
            r.stderr.replaceAll(dir, '<snapshot>').slice(-400),
        )
      return r.stdout
    }
    const current = () => {
      check()
      const s = p.rows(
        'select state,revision from kit_sources where id=?',
        src.id,
      )[0]
      if (
        s?.revision !== src.revision ||
        !['ready', 'degraded'].includes(s.state)
      )
        throw new KitError('stale', 'Index changed during analysis.')
    }
    if (tool === 'graph.query') {
      if (a.question.trimStart().startsWith('-'))
        throw new KitError(
          'failed',
          'Supply a question or symbol, not a command option.',
        )
      const file = join(dir, 'snapshot.json')
      await fs.writeFile(
        file,
        p.one('select graph from kit_graphify where source=?', src.id).graph,
      )
      const text = await cli([
        'query',
        a.question,
        '--graph',
        file,
        '--budget',
        '850',
      ])
      current()
      return {
        text: text.replaceAll(stage + '/', '').slice(0, 6000),
        revision: src.revision,
      }
    }
    let files = 0,
      bytes = 0
    for (const row of p.db
      .prepare('select path,body from kit_files where source=?')
      .iterate(src.id)) {
      const path = String(row.path)
      if (!valid(path) || !code.test(path)) continue
      const body = String(row.body)
      bytes += Buffer.byteLength(body)
      if (++files > 10000 || bytes > 64 * 1024 * 1024)
        throw new KitError(
          'failed',
          'Graphify snapshot exceeds the Pack resource limit.',
        )
      signal.throwIfAborted()
      await fs.mkdir(dirname(join(stage, path)), { recursive: true })
      await fs.writeFile(join(stage, path), body, { flag: 'wx' })
    }
    if (!files)
      throw new KitError(
        'setup_required',
        'No indexed code files for Graphify.',
      )
    await cli(['update', '.'])
    const out = join(stage, 'graphify-out'),
      file = join(out, 'graph.json')
    if ((await fs.stat(file)).size > 64 * 1024 * 1024)
      throw new KitError(
        'failed',
        'Graphify output exceeds the Pack resource limit.',
      )
    const json = await fs.readFile(file, 'utf8'),
      report = (await fs.readFile(join(out, 'GRAPH_REPORT.md'), 'utf8')).slice(
        0,
        2000,
      )
    current()
    p.run(
      'insert or replace into kit_graphify(source,revision,built,files,graph) values(?,?,?,?,?)',
      src.id,
      src.revision,
      Date.now(),
      files,
      json,
    )
    return { report, files, revision: src.revision }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
