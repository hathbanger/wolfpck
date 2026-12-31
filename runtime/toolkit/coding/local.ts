import { yieldToServer } from '../../agent-priority.ts'
import { offlinePolicy, run as runSandbox } from '../../sandbox.ts'
import { watchBuildOutput, type BuildOutput } from '../../issue-builder-view.ts'
import { spawn } from 'node:child_process'
import { constants, promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir, userInfo } from 'node:os'
import { dirname, extname, isAbsolute, join, sep } from 'node:path'
import type { Pack } from '../../store.ts'
import { storedWorkspace } from '../../pack-config.ts'
import {
  KitError,
  deny,
  scrub,
  type Principal,
  type Row,
} from '../contracts.ts'
import { allowedSources, freshnessNote, getSource, indexFreshness, mountedRoot, safeFile } from '../sources.ts'
import { codingTools, type CodingId, type Options } from './settings.ts'

export const digest = (s: string | Buffer) =>
  createHash('sha256').update(s).digest('hex')
export const managed = join(
  userInfo().homedir,
  '.local/share/wolfpack/coding-tools',
)
export async function scratch() {
  return fs.realpath(await fs.mkdtemp(join(tmpdir(), 'wolfpack-coding-')))
}
export const cleanEnv = (dir: string) => ({
  HOME: dir,
  TMPDIR: dir,
  PATH: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
  LANG: 'en_US.UTF-8',
  NO_COLOR: '1',
  PYTHONNOUSERSITE: '1',
  SEMGREP_SEND_METRICS: 'off',
  SEMGREP_ENABLE_VERSION_CHECK: '0',
  SEMGREP_SETTINGS_FILE: join(dir, 'settings.yml'),
})
export async function run(
  exe: string,
  args: string[],
  dir: string,
  signal: AbortSignal,
  offline = false,
  env: NodeJS.ProcessEnv = cleanEnv(dir),
  log?: BuildOutput,
) {
  signal.throwIfAborted()
  if (offline && process.platform !== 'darwin')
    throw new KitError(
      'setup_required',
      'The local offline scanner requires the macOS desktop host.',
    )
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)])
  return new Promise<{ stdout: string; stderr: string; code: number }>(
    (resolve, reject) => {
      const launch = (command: string, argv: string[]) => spawn(command, argv, {
        cwd: dir,
        // The scanner stops at launch without certificates. This public list spares it the keychain service.
        env: offline ? { ...env, SSL_CERT_FILE: '/private/etc/ssl/cert.pem' } : env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      })
      const child = offline
        ? runSandbox(offlinePolicy, { argv: [exe, ...args], launch })
        : launch(exe, args)
      yieldToServer(child)
      const output: Buffer[] = [],
        errors: Buffer[] = []
      let size = 0
      const stop = () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {}
        }
      }
      const collect = (list: Buffer[], chunk: Buffer) => {
        size += chunk.length
        if (size > 4 * 1024 * 1024) {
          stop()
          return
        }
        list.push(chunk)
      }
      child.stdout.on('data', (b) => collect(output, b))
      child.stderr.on('data', (b) => collect(errors, b))
      watchBuildOutput(child,log)
      deadline.addEventListener('abort', stop, { once: true })
      child.once('error', () => {
        deadline.removeEventListener('abort', stop)
        reject(
          new KitError(
            'setup_required',
            'The executable could not start. Check its location and runtime dependencies.',
          ),
        )
      })
      child.once('close', (code) => {
        deadline.removeEventListener('abort', stop)
        if (deadline.aborted) return reject(deadline.reason)
        if (size > 4 * 1024 * 1024)
          return reject(
            new KitError(
              'limited',
              'Output exceeded the 4 MB limit. Narrow the target.',
            ),
          )
        if (code === null)
          return reject(
            new KitError(
              'failed',
              'The tool stopped before producing a complete result.',
            ),
          )
        resolve({
          code,
          stdout: Buffer.concat(output).toString(),
          stderr: Buffer.concat(errors).toString(),
        })
      })
    },
  )
}
const commands = {
  'coding.serena': 'serena',
  'coding.ast_grep': 'ast-grep',
  'coding.semgrep': 'semgrep',
} as const
export type LocalId = keyof typeof commands
export async function discoverBinary(
  id: LocalId,
  o: Options,
  signal: AbortSignal,
) {
  const exe = commands[id],
    home = userInfo().homedir
  const paths = o.executable
    ? [o.executable]
    : [
        join(managed, 'node_modules/.bin', exe),
        join(home, '.local/bin', exe),
        ...(process.env.PATH ?? '')
          .split(':')
          .filter(isAbsolute)
          .map((d) => join(d, exe)),
        '/opt/homebrew/bin/' + exe,
        '/usr/local/bin/' + exe,
      ]
  let file: string | undefined
  for (const path of paths) {
    try {
      await fs.access(path, constants.X_OK)
      if ((await fs.stat(path)).isFile()) {
        file = await fs.realpath(path)
        break
      }
    } catch {}
  }
  if (!file)
    throw new KitError(
      'setup_required',
      'Install ' +
        codingTools[id].name +
        ' or set its absolute executable path in Edit Pack.',
    )
  const dir = await scratch()
  try {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)])
    const offline = id === 'coding.semgrep'
    const version = await run(file, ['--version'], dir, timeout, offline)
    const expected = codingTools[id].version
    const named =
      id === 'coding.semgrep'
        ? /^\s*(\d+\.\d+\.\d+)\s*$/m
        : id === 'coding.serena'
          ? /^Serena (\d+\.\d+\.\d+)/im
          : /^ast-grep (\d+\.\d+\.\d+)/im
    const detected = version.stdout.match(named)?.[1]
    if (version.code || detected !== expected)
      throw new KitError(
        'setup_required',
        'Expected ' +
          codingTools[id].name +
          ' ' +
          expected +
          '. Check the configured executable.',
      )
    const [args, flags]: [string[], string[]] =
      id === 'coding.serena'
        ? [
            ['start-mcp-server', '--help'],
            ['--agent-interface', '--project', '--enable-web-dashboard'],
          ]
        : id === 'coding.ast_grep'
          ? [
              ['run', '--help'],
              ['--json', '--config', '--rewrite'],
            ]
          : [
              ['scan', '--help'],
              ['--metrics', '--disable-version-check', '--json'],
            ]
    const help = await run(file, args, dir, timeout, offline)
    const cleaned = (help.stdout + help.stderr).replace(/.\x08/g, '')
    if (help.code || !flags.every((f) => cleaned.includes(f)))
      throw new KitError(
        'setup_required',
        'Required ' +
          codingTools[id].name +
          ' command options are unavailable.',
      )
    return { file, version: detected }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

export function homeSource(p: Pack, c: Principal) {
  c.guard()
  const home = storedWorkspace(p).homebase
  if (!home)
    throw new KitError(
      'setup_required',
      'Choose and index a Pack homebase in Edit Pack.',
    )
  if (c.actor === 'agent') {
    const manifest = JSON.parse(
      p.one(
        'select manifest from segments where id=? and thread=?',
        c.run,
        c.session,
      ).manifest,
    )
    if (manifest.workspace?.homebase !== home)
      throw new KitError(
        'stale',
        'The homebase changed. Start a new run in the current worktree.',
      )
  }
  const record = p.rows(
    "select id from kit_sources where kind='disk' and location=?",
    home,
  )[0]
  if (!record)
    throw new KitError(
      'setup_required',
      'Mount and index the Pack homebase in Toolkit → Sources.',
    )
  return getSource(p, c, record.id, true)
}
export function pathGranted(
  p: Pack,
  c: Principal,
  root: string,
  rel: string,
  excluded: string[],
  installedPackageManifest = false,
) {
  const allowModules =
    installedPackageManifest &&
    /^node_modules\/(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*\/package\.json$/.test(
      rel,
    )
  return pathPolicy(p, c, root, excluded, allowModules)(rel)
}
function pathPolicy(
  p: Pack,
  c: Principal,
  root: string,
  excluded: string[],
  allowModules = false,
) {
  const allowed = new Set(allowedSources(p, c).map((x) => x.id))
  const deniedMounts = p
    .rows("select id,location from kit_sources where kind='disk'")
    .filter((s) => !allowed.has(s.id))
  const rules = excluded.map((rule) => ({
    path: rule.replace(/^!/, ''),
    include: rule.startsWith('!'),
  }))
  return (rel: string) => {
    const parts = rel.split('/')
    const rule = rules.findLast(
      ({ path }) =>
        rel === path || rel.startsWith(path + '/') || parts.includes(path),
    )
    if (
      isAbsolute(rel) ||
      parts.some(
        (x, index) =>
          !x ||
          x.startsWith('.') ||
          (x === 'node_modules' && !(index === 0 && allowModules)),
      ) ||
      rel.includes('\\') ||
      (rule && !rule.include)
    )
      return false
    const path = join(root, rel)
    return !deniedMounts.some(
      (s) => path === s.location || path.startsWith(s.location + sep),
    )
  }
}
const keywords = new Set(
  'as async await break case catch class const continue def default defer delete do elif else enum export extends false fn for from func function if impl import in instanceof interface is let match mod mut new nil none null package pass pub raise return self static struct super switch this throw true try type typeof undefined use var void while with yield'.split(' '),
)
export function patternTerms(pattern: string) {
  return [
    ...new Set(
      pattern.replace(/\$+[A-Z_][A-Z0-9_]*|\$+/g, ' ').match(/[A-Za-z_]\w*/g) ?? [],
    ),
  ]
    .filter((w) => !keywords.has(w))
    .slice(0, 12)
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>
export async function snapshot(
  p: Pack,
  c: Principal,
  source: Row,
  o: Options,
  path: string | undefined,
  extensions: string[],
  signal: AbortSignal,
  focus?: string,
  terms: string[] = [],
  limit = { files: 300, bytes: 8 * 1024 * 1024 },
) {
  const root = await mountedRoot(p, source)
  if (path && !pathGranted(p, c, root, path, o.excluded)) deny()
  const granted = pathPolicy(p, c, root, o.excluded)
  const rows = p
    .rows(
      'select path' +
        (terms.length ? ',' + terms.map(() => '(instr(body,?)>0)').join('+') + ' score' : '') +
        ' from kit_files where source=? order by path',
      ...terms,
      source.id,
    )
    .filter(
      (f) =>
        extensions.includes(extname(f.path).toLowerCase()) &&
        (!path || f.path === path || f.path.startsWith(path + '/')) &&
        granted(f.path),
    )
  if (path && !rows.length)
    throw new KitError(
      'failed',
      'Choose an indexed source file or directory in the supported language.',
    )
  if (focus) {
    const folder = dirname(focus)
    const score = (f: Row) =>
      f.path === focus ? 0 : dirname(f.path) === folder ? 1 : 2
    rows.sort((a, b) => score(a) - score(b))
  } else if (terms.length) rows.sort((a, b) => b.score - a.score)
  const files = new Map<string, string>()
  const unsearched: Row[] = []
  let bytes = 0
  const hashes: [string, string][] = []
  for (const [i, f] of rows.entries()) {
    signal.throwIfAborted()
    if (files.size >= limit.files || bytes >= limit.bytes) {
      unsearched.push(...rows.slice(i))
      break
    }
    try {
      const { body } = await safeFile(root, join(root, f.path))
      const size = Buffer.byteLength(body)
      if (bytes + size > limit.bytes) {
        unsearched.push(f)
        continue
      }
      bytes += size
      files.set(f.path, body)
      hashes.push([f.path, digest(body)])
    } catch (e) {
      if (path === f.path) throw e
      unsearched.push(f)
    }
  }
  const folders = new Map<string, number>()
  for (const f of unsearched) {
    const top = f.path.includes('/') ? f.path.split('/')[0] + '/' : f.path
    folders.set(top, (folders.get(top) ?? 0) + 1)
  }
  const freshness = await indexFreshness(source)
  return {
    root,
    files,
    revision: digest(
      JSON.stringify(hashes.sort(([a], [b]) => a.localeCompare(b))),
    ),
    source: source.id as string,
    coverage: {
      eligible: rows.length,
      inspected: files.size,
      skipped: unsearched.length,
      ...(unsearched.length
        ? {
            unsearched: [...folders]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 8)
              .map(([path, files]) => ({ path, files })),
          }
        : {}),
      ...(terms.length
        ? {
            terms,
            candidates: rows.filter((f) => f.score === terms.length).length,
            candidatesSkipped: unsearched.filter((f) => f.score === terms.length).length,
          }
        : {}),
      indexedAt: source.indexed as number | null,
      indexState: String(source.state),
      ...(freshness ? { freshness } : {}),
      scope: 'Indexed source files, using current disk contents',
    },
  }
}
export function coverageNote(coverage: Snapshot['coverage']) {
  const notes: string[] = []
  if (coverage.skipped) {
    const where = (coverage.unsearched ?? []).map((f) => f.path).slice(0, 4).join(', ')
    notes.push(
      coverage.terms && !coverage.candidatesSkipped
        ? 'searched all ' + coverage.candidates + ' files containing ' + coverage.terms.join(', ') +
          '; ' + coverage.skipped + ' files without them were not searched'
        : 'searched ' + coverage.inspected + ' of ' + coverage.eligible + ' files; ' + coverage.skipped +
          ' not searched' + (where ? ' (' + where + ')' : '') + '. Pass path to search them before concluding a pattern is absent',
    )
  }
  const stale = freshnessNote(coverage.freshness)
  if (stale) notes.push(stale)
  return notes.join(' · ')
}
export async function materialize(dir: string, files: Map<string, string>) {
  for (const [path, body] of files) {
    await fs.mkdir(dirname(join(dir, path)), { recursive: true })
    await fs.writeFile(join(dir, path), body, { mode: 0o600, flag: 'wx' })
  }
}
export function safeDiagnostic(s: string, dir: string) {
  return scrub(s.replaceAll(dir, '[workspace]'))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .trim()
    .slice(0, 700)
}
