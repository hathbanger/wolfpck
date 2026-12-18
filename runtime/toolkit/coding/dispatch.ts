import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Pack } from '../../store.ts'
import { KitError, deny, type Row, type Principal } from '../contracts.ts'
import { freshnessNote, mountedRoot, safeFile, safeJson } from '../sources.ts'
import { pnpmVersion, yarnVersion } from './locked-version.ts'
import { browserBinary, checkBrowser } from '../browser.ts'
import { context7Remote, endpoint, validatePublic } from './context7.ts'
import { codingTools, config, type CodingId } from './settings.ts'
import {
  coverageNote,
  digest,
  discoverBinary,
  patternTerms,
  homeSource,
  pathGranted,
  run,
  scratch,
  snapshot,
  type Snapshot,
} from './local.ts'
import { astGrep, languages, semgrep } from './scanners.ts'
import { preview } from './edits.ts'
import { serena, retireSerena } from './serena.ts'

export type Broker = (
  op: string,
  args: Row,
  signal?: AbortSignal,
) => Promise<any>
async function docs(
  p: Pack,
  ref: string,
  input: Row | null,
  signal: AbortSignal,
  broker?: Broker,
) {
  if (!ref) return context7Remote(input, undefined, signal, !input)
  const grant = credential(p, ref)
  if (!broker)
    throw new KitError(
      'setup_required',
      'Start the desktop app to use its protected Context7 credential.',
    )
  const result = await broker(
    'context7',
    { pack: p.id, member: grant.member, ref, input },
    signal,
  )
  signal.throwIfAborted()
  credential(p, ref)
  if (result.failure) throw new KitError(result.failure, result.message)
  return result
}
function credential(p: Pack, ref: string) {
  const grant = p.rows(
    "select member from grants where ref=? and scope='toolkit.context7' and enabled=1 and member in(select id from active_agents)",
    ref,
  )[0]
  if (!grant)
    throw new KitError(
      'setup_required',
      'Choose an active approved Context7 credential in Edit Pack.',
    )
  return grant
}
export async function health(
  p: Pack,
  id: CodingId,
  signal: AbortSignal,
  broker?: Broker,
) {
  const o = config(p, id)
  if (id === 'coding.context7')
    return {
      file: endpoint,
      version: (await docs(p, o.credential, null, signal, broker)).version,
    }
  if (id === 'browser.verify') {
    const file = browserBinary(o.executable)
    if (!file)
      throw new KitError(
        'setup_required',
        'Install Playwright Chromium or choose a compatible Chrome executable.',
      )
    const dir = await scratch()
    try {
      const r = await run(file, ['--version'], dir, signal)
      if (r.code || !/(chrom(e|ium))/i.test(r.stdout))
        throw new KitError(
          'setup_required',
          'Choose a Chromium-compatible executable.',
        )
      const browserVersion = await checkBrowser(
        p.one('select origin from kit_settings').origin,
        file,
        signal,
      )
      return {
        file,
        version: codingTools[id].version + ' · Chromium ' + browserVersion,
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }
  const bin = await discoverBinary(id, o, signal)
  const s: Snapshot = {
    root: '',
    files: new Map([
      ['health.ts', 'export function wolfpackHealth() { return true }'],
    ]),
    revision: 'health',
    source: 'health',
    coverage: {
      eligible: 1,
      inspected: 1,
      skipped: 0,
      indexedAt: null,
      indexState: 'ready',
      scope: 'synthetic health check',
    },
  }
  if (id === 'coding.semgrep') await semgrep(bin.file, s, signal)
  if (
    id === 'coding.ast_grep' &&
    (
      await astGrep(
        bin.file,
        s,
        { language: 'typescript', pattern: 'return true' },
        signal,
      )
    ).total !== 1
  )
    throw new KitError('failed', 'Structural check failed.')
  if (id === 'coding.serena') {
    const key = 'check-' + randomUUID()
    try {
      const check = await serena(
        key + '/fixture',
        bin.file,
        s,
        { action: 'find', path: 'health.ts', symbol: 'wolfpackHealth' },
        signal,
      )
      if (!JSON.stringify(check.symbols).includes('wolfpackHealth'))
        throw new KitError(
          'setup_required',
          'Serena connected but its TypeScript language service did not locate the fixture symbol.',
        )
    } finally {
      await retireSerena(key)
    }
  }
  return bin
}
export async function executeCoding(
  p: Pack,
  c: Principal,
  id: Exclude<CodingId, 'browser.verify'>,
  a: Row,
  key: string,
  signal: AbortSignal,
  guard: () => void,
  broker?: Broker,
) {
  const source = homeSource(p, c),
    o = config(p, id),
    root = await mountedRoot(p, source)
  const validate = () => {
    guard()
    if (homeSource(p, c).id !== source.id) deny()
    signal.throwIfAborted()
  }
  validate()
  if (id === 'coding.context7') {
    let requested: string | null = null
    const lock = 'package-lock.json'
    if (pathGranted(p, c, root, lock, o.excluded)) {
      try {
        const json = await safeJson(root, join(root, lock), 16 * 1024 * 1024)
        requested =
          json.packages?.['node_modules/' + a.library]?.version ??
          json.dependencies?.[a.library]?.version ??
          null
      } catch {}
    }
    const installedManifest = 'node_modules/' + a.library + '/package.json'
    if (
      !requested &&
      pathGranted(p, c, root, installedManifest, o.excluded, true)
    ) {
      try {
        requested =
          (await safeJson(root, join(root, installedManifest), 256 * 1024))
            .version ?? null
      } catch {}
    }
    if (!requested && pathGranted(p, c, root, 'pnpm-lock.yaml', o.excluded)) {
      try {
        requested = pnpmVersion(
          (await safeFile(root, join(root, 'pnpm-lock.yaml'), 16 * 1024 * 1024))
            .body,
          a.library,
        )
      } catch {}
    }
    if (
      !requested &&
      pathGranted(p, c, root, 'yarn.lock', o.excluded) &&
      pathGranted(p, c, root, 'package.json', o.excluded)
    ) {
      try {
        const pkg = await safeJson(root, join(root, 'package.json'), 256 * 1024)
        const selector =
          pkg.dependencies?.[a.library] ??
          pkg.devDependencies?.[a.library] ??
          pkg.optionalDependencies?.[a.library]
        if (typeof selector === 'string')
          requested = yarnVersion(
            (await safeFile(root, join(root, 'yarn.lock'), 16 * 1024 * 1024))
              .body,
            a.library,
            selector,
          )
      } catch {}
    }
    const q = validatePublic({ ...a, version: requested })
    if (o.credential) credential(p, o.credential)
    const cacheKey = digest(
      JSON.stringify([
        1,
        source.id,
        source.device,
        source.inode,
        c.member,
        c.audience,
        o.credential,
        q,
      ]),
    )
    const known = p.rows(
      "select detected from kit_coding where tool='coding.context7'",
    )[0]?.detected
    const hit = p.rows(
      "select result from kit_coding_cache where request=? and expires>? and json_extract(result,'$.version')=? order by expires desc limit 1",
      cacheKey,
      Date.now(),
      known ?? '',
    )[0]
    const data = hit
      ? JSON.parse(hit.result)
      : await docs(p, o.credential, q, signal, broker)
    validate()
    if (!hit)
      p.run(
        'insert or replace into kit_coding_cache values(?,?,?,?)',
        digest(
          JSON.stringify([cacheKey, data.library, data.version, data.returned]),
        ),
        cacheKey,
        JSON.stringify(data),
        Date.now() + 3600000,
      )
    return {
      summary: 'Context7 · ' + data.library + ' · version ' + data.versionState,
      data: { ...data, cached: !!hit, source: source.id },
      source: source.id,
      location: endpoint,
    }
  }
  const bin = await discoverBinary(id, o, signal)
  const extensions =
    id === 'coding.ast_grep'
      ? languages[a.language]
      : id === 'coding.serena'
        ? ['.ts', '.tsx', '.mts', '.cts']
        : ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']
  const s = await snapshot(
    p,
    c,
    source,
    o,
    id === 'coding.serena' ? undefined : a.path,
    extensions,
    signal,
    id === 'coding.serena' ? a.path : undefined,
    id === 'coding.ast_grep' ? patternTerms(a.pattern) : [],
  )
  validate()
  let data: Row, summary: string
  if (id === 'coding.serena') {
    if (!s.files.has(a.path))
      throw new KitError(
        'failed',
        'Choose a TypeScript file within the scoped source snapshot.',
      )
    data = await serena(
      [
        p.id,
        source.id,
        c.member,
        c.session,
        c.actor === 'agent'
          ? p.one('select task from segments where id=?', c.run).task
          : c.root,
        c.actor === 'agent' ? c.run : 'owner',
      ].join('/'),
      bin.file,
      s,
      a,
      signal,
    )
    summary = 'Serena · ' + data.operation + ' · ' + a.path
  } else if (id === 'coding.semgrep') {
    data = await semgrep(bin.file, s, signal)
    summary = data.total + ' findings across ' + data.scanned + ' scanned files'
  } else {
    data = await astGrep(bin.file, s, a, signal)
    summary = data.total + ' structural matches'
  }
  validate()
  if (data.after !== undefined) {
    const edit = await preview(p, key, s, a.path, data.after, signal, validate)
    delete data.after
    Object.assign(data, edit)
    summary = 'Review proposed edit to ' + a.path
  }
  const note = id === 'coding.serena' ? freshnessNote(s.coverage.freshness) : coverageNote(s.coverage)
  return {
    summary: (summary + (note ? ' · ' + note : '')).slice(0, 600),
    data: {
      ...data,
      source: source.id,
      revision: s.revision,
      version: bin.version,
      coverage: s.coverage,
    },
    source: source.id,
    location: bin.file,
  }
}
