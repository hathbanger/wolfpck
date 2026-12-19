import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { extensionId, permissionChanges, readManifest, resolveSettings, type ExtensionManifest } from './manifest.ts'
import { readInstalled, versionDir, writeInstalled, extensionsDir, packExtensionsSchema, type InstalledRecord } from './installed.ts'
export { packExtensionsSchema }
import { importExtension, packTreeDigest } from './registry.ts'
import '../toolkit/contracts.ts'

const skipped = new Set(['node_modules', '.git', '.DS_Store', 'target'])
const skippedFile = (name: string) => skipped.has(name) || name.endsWith('.tgz') || name.endsWith('.tgz.sha256')

export function treeFiles(dir: string) {
  const out: { path: string; data: Buffer }[] = []
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (skippedFile(entry.name)) continue
      const full = join(at, entry.name)
      if (entry.isSymbolicLink()) throw Error(`Extensions cannot contain symbolic links: ${relative(dir, full)}.`)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.push({ path: relative(dir, full).split('\\').join('/'), data: readFileSync(full) })
    }
  }
  walk(dir)
  if (out.length > 2000) throw Error('Extensions are limited to 2000 files.')
  return out
}

export const treeDigest = (dir: string) => packTreeDigest(treeFiles(dir))

export type Inspection = {
  id: string; name: string; version: string; description: string; source: string; sha256: string
  permissions: ExtensionManifest['permissions']; settings: ExtensionManifest['settings']
  installed?: { version: string; sha256: string }; permissionChanges: string[]
}

type Staged = { dir: string; cleanup: () => void; source: string }

function extract(archive: string, into: string) {
  execFileSync('tar', ['-xzf', archive, '-C', into], { stdio: 'ignore' })
  const entries = readdirSync(into).filter(name => name !== '.DS_Store')
  if (entries.length === 1 && statSync(join(into, entries[0])).isDirectory() && !existsSync(join(into, 'wolfpack-extension.json')))
    return join(into, entries[0])
  return into
}

function checkArchiveDigest(archive: string, expected?: string) {
  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const sidecar = archive + '.sha256'
  const pinned = expected ?? (existsSync(sidecar) ? readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0] : undefined)
  if (pinned && pinned !== actual) throw Error(`Hash mismatch for ${basename(archive)}: expected ${pinned}, got ${actual}.`)
}

async function stage(source: string, cwd = process.cwd()): Promise<Staged> {
  const temp = mkdtempSync(join(tmpdir(), 'wolfpack-ext-'))
  const cleanup = () => rmSync(temp, { recursive: true, force: true })
  try {
    if (/^git\+https:\/\//.test(source)) {
      const [url, ref] = source.slice(4).split('#')
      const out = join(temp, 'git')
      execFileSync('git', ['clone', '--quiet', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', url, out], { stdio: 'ignore', timeout: 120_000 })
      rmSync(join(out, '.git'), { recursive: true, force: true })
      return { dir: out, cleanup, source }
    }
    if (/^https:\/\//.test(source) || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(source)) {
      const res = await fetch(source, { redirect: 'follow', signal: AbortSignal.timeout(60_000) })
      if (!res.ok) throw Error(`Could not download ${source}: HTTP ${res.status}.`)
      const data = Buffer.from(await res.arrayBuffer())
      if (data.length > 50_000_000) throw Error('Extension archives are limited to 50 MB.')
      const archive = join(temp, 'download.tgz')
      writeFileSync(archive, data)
      const out = join(temp, 'unpacked')
      mkdirSync(out)
      return { dir: extract(archive, out), cleanup, source }
    }
    const path = resolve(cwd, source)
    if (!existsSync(path)) throw Error(`No extension at ${source}.`)
    if (statSync(path).isDirectory()) return { dir: path, cleanup, source: path }
    if (!/\.(?:tgz|tar\.gz)$/.test(path)) throw Error('Install a folder, a .tgz, an https:// tarball or a git+https:// URL.')
    checkArchiveDigest(path)
    const out = join(temp, 'unpacked')
    mkdirSync(out)
    return { dir: extract(path, out), cleanup, source: path }
  } catch (error) {
    cleanup()
    throw error
  }
}

function describe(root: string, staged: Staged): Inspection {
  const manifest = readManifest(staged.dir)
  const prior = readInstalled(root)[manifest.id]
  return {
    id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description,
    source: staged.source, sha256: treeDigest(staged.dir), permissions: manifest.permissions, settings: manifest.settings,
    ...(prior && { installed: { version: prior.version, sha256: prior.sha256 } }),
    permissionChanges: prior ? permissionChanges(prior.permissions as ExtensionManifest['permissions'], manifest.permissions) : [],
  }
}

export async function inspectExtension(root: string, source: string, cwd?: string) {
  const staged = await stage(source, cwd)
  try { return describe(root, staged) } finally { staged.cleanup() }
}

export type Confirm = (inspection: Inspection) => boolean | Promise<boolean>

export function formatInspection(i: Inspection) {
  const list = (items: string[]) => items.length ? items.join(', ') : 'none'
  return [
    `${i.name} (${i.id}) ${i.version}${i.installed ? `, replacing ${i.installed.version}` : ''}`,
    i.description && `  ${i.description}`,
    `  Source:   ${i.source}`,
    `  SHA-256:  ${i.sha256}`,
    `  Network:  ${list(i.permissions.network)}`,
    `  Secrets:  ${list(i.permissions.secrets)}`,
    `  Commands: ${list(i.permissions.commands)}`,
    ...(i.permissions.files.length ? [`  Files:    ${list(i.permissions.files)}`] : []),
    ...(i.permissionChanges.length ? [`  New permissions: ${i.permissionChanges.join('; ')}`] : []),
    '  Extensions run inside wolfpackd with the same authority as Wolfpack itself. Install only code you trust.',
  ].filter(Boolean).join('\n')
}

async function place(root: string, staged: Staged, i: Inspection) {
  const target = versionDir(root, i.id, i.version)
  const temp = target + '.installing-' + process.pid
  rmSync(temp, { recursive: true, force: true })
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  cpSync(staged.dir, temp, { recursive: true, filter: from => !skippedFile(basename(from)) || from === staged.dir })
  if (treeDigest(temp) !== i.sha256) {
    rmSync(temp, { recursive: true, force: true })
    throw Error('The extension changed while it was being installed. Nothing changed.')
  }
  if (existsSync(join(temp, 'package-lock.json')))
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: temp, stdio: 'ignore', timeout: 300_000 })
  try {
    await importExtension(temp, { others: [] })
  } catch (error) {
    rmSync(temp, { recursive: true, force: true })
    throw error
  }
  rmSync(target, { recursive: true, force: true })
  renameSync(temp, target)
  return target
}

export type InstallOptions = { confirm: Confirm; sha256?: string; force?: boolean; cwd?: string }

export async function installExtension(root: string, source: string, o: InstallOptions) {
  const staged = await stage(source, o.cwd)
  try {
    const i = describe(root, staged)
    if (o.sha256 && o.sha256 !== i.sha256) throw Error(`Hash mismatch for ${i.id}: expected ${o.sha256}, got ${i.sha256}. Nothing changed.`)
    const records = readInstalled(root)
    const prior = records[i.id]
    if (prior && prior.version === i.version && prior.sha256 === i.sha256 && existsSync(versionDir(root, i.id, i.version)))
      return { inspection: i, record: prior, changed: false }
    if (prior && prior.version === i.version && !o.force)
      throw Error(`${i.id} ${i.version} is already installed with different contents (${prior.sha256.slice(0, 12)} ≠ ${i.sha256.slice(0, 12)}). Bump the version, or reinstall with --force.`)
    if (!(await o.confirm(i))) throw Error('Install cancelled. Nothing changed.')
    await place(root, staged, i)
    const manifest = readManifest(versionDir(root, i.id, i.version))
    const now = Date.now()
    const record: InstalledRecord = {
      id: i.id, name: i.name, version: i.version, source: i.source, sha256: i.sha256, permissions: manifest.permissions,
      enabled: prior?.enabled ?? true, allPacks: prior?.allPacks ?? false,
      settings: prior ? pickSettings(manifest, prior.settings) : {},
      installedAt: prior?.installedAt ?? now, ...(prior && { updatedAt: now }),
    }
    writeInstalled(root, { ...readInstalled(root), [i.id]: record })
    if (prior && prior.version !== i.version) rmSync(versionDir(root, i.id, prior.version), { recursive: true, force: true })
    return { inspection: i, record, changed: true }
  } finally { staged.cleanup() }
}

function pickSettings(m: ExtensionManifest, saved: Record<string, unknown>) {
  const kept = Object.fromEntries(Object.entries(saved).filter(([key, value]) => m.settings[key]?.type === typeof value))
  return kept as Record<string, string | number | boolean>
}

function record(root: string, id: string) {
  const r = readInstalled(root)[extensionId.parse(id)]
  if (!r) throw Error(`Extension ${id} is not installed.`)
  return r
}

export async function updateExtension(root: string, id: string, o: Omit<InstallOptions, 'force'> & { latest?: { version: string; source: string; sha256: string } }) {
  const prior = record(root, id)
  if (o.latest) {
    if (o.latest.version === prior.version) {
      if (o.latest.sha256 !== prior.sha256)
        throw Error(`Hash mismatch for ${id} ${prior.version}: installed ${prior.sha256}, catalog lists ${o.latest.sha256}. The plugin changed without a new version. Nothing changed.`)
      return { inspection: undefined, record: prior, changed: false }
    }
    return installExtension(root, o.latest.source, { ...o, sha256: o.latest.sha256 })
  }
  const staged = await stage(prior.source, o.cwd)
  try {
    const i = describe(root, staged)
    if (i.id !== prior.id) throw Error(`The recorded source now provides ${i.id}, not ${prior.id}. Nothing changed.`)
    if (i.version === prior.version) {
      if (i.sha256 !== prior.sha256)
        throw Error(`Hash mismatch for ${id} ${i.version}: installed ${prior.sha256}, source now ${i.sha256}. The source changed without a new version. Nothing changed.`)
      return { inspection: i, record: prior, changed: false }
    }
  } finally { staged.cleanup() }
  return installExtension(root, prior.source, o)
}

export function listExtensions(root: string) {
  const packs = join(root, 'packs')
  const ids = existsSync(packs) ? readdirSync(packs).filter(name => z.uuid().safeParse(name).success && existsSync(join(packs, name, 'state.sqlite'))) : []
  const enablement = new Map<string, { pack: string; enabled: boolean }[]>()
  for (const pack of ids) {
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(join(packs, pack, 'state.sqlite'), { readOnly: true, timeout: 2000 })
      if (!db.prepare("select 1 from sqlite_master where name='pack_extensions'").get()) continue
      for (const row of db.prepare('select id,enabled from pack_extensions').all() as { id: string; enabled: number }[])
        enablement.set(row.id, [...enablement.get(row.id) ?? [], { pack, enabled: row.enabled === 1 }])
    } catch { continue } finally { db?.close() }
  }
  return Object.values(readInstalled(root)).map(r => {
    const explicit = enablement.get(r.id) ?? []
    const packsUsing = r.allPacks ? ids.filter(pack => !explicit.some(e => e.pack === pack && !e.enabled)) : explicit.filter(e => e.enabled).map(e => e.pack)
    return { ...r, packs: r.enabled ? packsUsing : [] }
  })
}

export function setServerEnabled(root: string, id: string, enabled: boolean, allPacks?: boolean) {
  const r = record(root, id)
  writeInstalled(root, { ...readInstalled(root), [r.id]: { ...r, enabled, ...(allPacks !== undefined && { allPacks }) } })
}

export function setPackEnabled(root: string, id: string, pack: string, enabled: boolean) {
  const r = record(root, id)
  const file = join(root, 'packs', z.uuid().parse(pack), 'state.sqlite')
  if (!existsSync(file)) throw Error(`No Pack ${pack} in ${root}.`)
  const db = new DatabaseSync(file, { timeout: 5000 })
  try {
    db.exec(packExtensionsSchema)
    db.prepare(`insert into pack_extensions(id,enabled,at) values(?,?,?)
      on conflict(id) do update set enabled=excluded.enabled, at=excluded.at`).run(r.id, Number(enabled), Date.now())
  } finally { db.close() }
  if (enabled && !r.enabled) setServerEnabled(root, id, true)
}

export function saveSettings(root: string, id: string, values: Record<string, unknown>) {
  const r = record(root, id)
  const manifest = readManifest(versionDir(root, r.id, r.version))
  for (const key of Object.keys(values)) if (!manifest.settings[key]) throw Error(`${id} has no setting ${key}.`)
  const settings = { ...r.settings, ...values } as Record<string, string | number | boolean>
  resolveSettings(manifest, settings)
  writeInstalled(root, { ...readInstalled(root), [r.id]: { ...r, settings } })
  return resolveSettings(manifest, settings)
}

export async function removeExtension(root: string, id: string, o: { purge?: boolean } = {}) {
  const r = record(root, id)
  const dir = versionDir(root, r.id, r.version)
  if (o.purge) {
    let downs: string[] = []
    try {
      const loaded = await importExtension(dir, { others: [] })
      downs = [...loaded.definition.migrations ?? []].reverse().flatMap(m => m.down ? [m.down] : [])
    } catch { downs = [] }
    const packs = join(root, 'packs')
    for (const pack of existsSync(packs) ? readdirSync(packs) : []) {
      const file = join(packs, pack, 'state.sqlite')
      if (!z.uuid().safeParse(pack).success || !existsSync(file)) continue
      const db = new DatabaseSync(file, { timeout: 5000 })
      try {
        db.exec(packExtensionsSchema)
        db.exec('begin')
        if (db.prepare('select 1 from ext_migrations where extension=?').get(r.id)) for (const sql of downs) db.exec(sql)
        db.prepare('delete from ext_migrations where extension=?').run(r.id)
        db.prepare('delete from pack_extensions where id=?').run(r.id)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error } finally { db.close() }
    }
  }
  const rest = readInstalled(root)
  delete rest[r.id]
  writeInstalled(root, rest)
  rmSync(join(extensionsDir(root), r.id), { recursive: true, force: true })
  return r
}

export function packExtension(folder: string, outDir = process.cwd()) {
  const dir = resolve(folder)
  const manifest = readManifest(dir)
  const files = treeFiles(dir)
  if (!files.some(f => f.path === manifest.main)) throw Error(`main ${manifest.main} is missing from ${folder}.`)
  const sha256 = packTreeDigest(files)
  mkdirSync(outDir, { recursive: true })
  const archive = join(resolve(outDir), `${manifest.id}-${manifest.version}.tgz`)
  execFileSync('tar', ['-czf', archive, '-C', dir, ...files.map(f => f.path)], { stdio: 'ignore', env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const archiveSha = createHash('sha256').update(readFileSync(archive)).digest('hex')
  writeFileSync(archive + '.sha256', `${archiveSha}  ${basename(archive)}\n`)
  return { archive, sha256: archiveSha, tree: sha256, id: manifest.id, version: manifest.version }
}

export function scaffoldExtension(id: string, parent = process.cwd()) {
  extensionId.parse(id)
  const dir = resolve(parent, id)
  if (existsSync(dir)) throw Error(`${dir} already exists.`)
  mkdirSync(join(dir, 'test'), { recursive: true })
  const tool = `${id}.hello`
  writeFileSync(join(dir, 'wolfpack-extension.json'), JSON.stringify({
    id, name: id[0].toUpperCase() + id.slice(1), version: '0.1.0', description: `The ${id} extension.`,
    wolfpack: '>=0.1.0', main: 'index.ts',
    permissions: { network: [], secrets: [], commands: [] },
    settings: { greeting: { type: 'string', label: 'Greeting', default: 'Hello' } },
  }, null, 2) + '\n')
  writeFileSync(join(dir, 'index.ts'), `import { defineExtension, z } from 'wolfpack/extension'

export default defineExtension({
  tools: {
    '${tool}': {
      group: 'Extensions', label: '${id}', verb: 'read',
      description: 'Greet someone by name. Use it to check that the ${id} extension is installed.',
      input: { name: z.string().trim().min(1).max(80) },
      output: z.object({ greeting: z.string() }),
      run: async (args, ctx) => {
        const greeting = \`\${String(ctx.settings.greeting)}, \${args.name}.\`
        return { summary: greeting, data: { greeting } }
      },
    },
  },
})
`)
  writeFileSync(join(dir, 'test', 'hello.test.ts'), `import assert from 'node:assert/strict'
import test from 'node:test'
import extension from '../index.ts'

test('${tool} greets by name', async () => {
  const tool = extension.tools!['${tool}']
  const result = await tool.run({ name: 'Ada' }, { settings: { greeting: 'Hello' } } as never)
  assert.equal(result.summary, 'Hello, Ada.')
})
`)
  writeFileSync(join(dir, 'README.md'), `# ${id}\n\nA Wolfpack extension. Test it with \`wolfpack ext test .\`, share it with \`wolfpack ext pack .\` and install it with \`wolfpack ext install <folder|.tgz>\`.\n`)
  return dir
}
