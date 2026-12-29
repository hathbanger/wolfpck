import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { packExtension, treeDigest } from './install.ts'
import { readInstalled } from './installed.ts'
import { evalSchema, extensionId, readManifest, verificationSchema } from './manifest.ts'

export const defaultRegistry = 'https://wolfpck.app/plugins/index.json'

const entry = z.object({
  id: extensionId,
  name: z.string().min(1).max(80),
  version: z.string().max(40),
  description: z.string().max(400).default(''),
  tagline: z.string().max(120).optional(),
  tags: z.array(z.string().max(24)).max(8).default([]),
  permissions: z.object({
    network: z.array(z.string()).default([]),
    secrets: z.array(z.string()).default([]),
    commands: z.array(z.string()).default([]),
    files: z.array(z.string()).default([]),
  }),
  settings: z.array(z.object({ key: z.string(), label: z.string(), secret: z.boolean().optional() })).default([]),
  eval: evalSchema.optional(),
  verification: verificationSchema.optional(),
  source: z.string().min(1).max(2000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  readme: z.string().max(20000).optional(),
  updated: z.string().max(40).optional(),
})
export type CatalogEntry = z.infer<typeof entry>
const listingSchema = z.strictObject({
  tagline: z.string().trim().max(120).optional(),
  tags: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,23}$/)).max(8).optional(),
})
const catalogSchema = z.object({ name: z.string().max(80).default('Wolfpack plugins'), plugins: z.array(entry).max(500) })
export type Catalog = z.infer<typeof catalogSchema>

const registriesFile = (root: string) => join(root, 'extensions', 'registries.json')

export function registries(root: string) {
  let saved: string[] = []
  try { saved = z.object({ registries: z.array(z.string().min(1).max(2000)) }).parse(JSON.parse(readFileSync(registriesFile(root), 'utf8'))).registries } catch {}
  const builtIn = process.env.WOLFPACK_PLUGIN_REGISTRY ?? defaultRegistry
  return [...new Set([...saved, ...(builtIn ? [builtIn] : [])])]
}

function saveRegistries(root: string, list: string[]) {
  mkdirSync(join(root, 'extensions'), { recursive: true })
  writeFileSync(registriesFile(root), JSON.stringify({ registries: list }, null, 2) + '\n', { mode: 0o600 })
}

const remote = (location: string) => /^https:\/\//.test(location) || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(location)

export function addRegistry(root: string, location: string) {
  const value = remote(location) ? location : resolve(location)
  if (!remote(value) && !existsSync(value)) throw Error(`No catalog file at ${value}.`)
  const saved = registries(root).filter(r => r !== (process.env.WOLFPACK_PLUGIN_REGISTRY ?? defaultRegistry))
  if (!saved.includes(value)) saveRegistries(root, [...saved, value])
  return value
}

export function removeRegistry(root: string, location: string) {
  const saved = registries(root).filter(r => r !== (process.env.WOLFPACK_PLUGIN_REGISTRY ?? defaultRegistry))
  const value = remote(location) ? location : resolve(location)
  if (!saved.includes(value)) throw Error(`${location} is not a saved catalog.`)
  saveRegistries(root, saved.filter(r => r !== value))
}

function absoluteSource(source: string, registry: string) {
  if (/^(?:https?:\/\/|git\+https:\/\/)/.test(source)) return source
  if (remote(registry)) return new URL(source, registry).href
  return isAbsolute(source) ? source : resolve(dirname(registry), source)
}

async function readOne(registry: string): Promise<Catalog> {
  const text = remote(registry)
    ? await fetch(registry, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } }).then(r => {
        if (!r.ok) throw Error(`HTTP ${r.status}`)
        return r.text()
      })
    : readFileSync(registry, 'utf8')
  return catalogSchema.parse(JSON.parse(text))
}

export type CatalogListing = CatalogEntry & { registry: string; installed?: string; update: boolean }

export async function readCatalog(root: string) {
  const installed = readInstalled(root)
  const seen = new Map<string, CatalogListing>()
  const failures: string[] = []
  for (const registry of registries(root)) {
    let catalog: Catalog
    try { catalog = await readOne(registry) }
    catch (e) { failures.push(`${registry}: ${e instanceof Error ? e.message : String(e)}`); continue }
    for (const p of catalog.plugins) {
      if (seen.has(p.id)) continue
      const have = installed[p.id]
      seen.set(p.id, { ...p, source: absoluteSource(p.source, registry), registry, installed: have?.version, update: !!have && have.sha256 !== p.sha256 })
    }
  }
  return { plugins: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)), failures }
}

export async function resolvePlugin(root: string, id: string) {
  const { plugins, failures } = await readCatalog(root)
  const found = plugins.find(p => p.id === id)
  if (!found) throw Error(`No plugin "${id}" in your catalogs${failures.length ? ` (${failures.length} could not be read: ${failures.join('; ')})` : ''}. See wolfpackctl ext catalog.`)
  return found
}

export function catalogEntries(folders: string[], o: { out?: string; baseUrl?: string } = {}) {
  return folders.map(folder => {
    const manifest = readManifest(folder)
    const readmePath = join(folder, 'README.md')
    const extra = listingSchema.parse(existsSync(join(folder, 'catalog.json')) ? JSON.parse(readFileSync(join(folder, 'catalog.json'), 'utf8')) : {})
    const tagline = extra.tagline ?? manifest.tagline
    const common = {
      id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description,
      ...(tagline ? { tagline } : {}), tags: extra.tags ?? manifest.tags, permissions: manifest.permissions,
      settings: Object.entries(manifest.settings).map(([key, s]) => ({ key, label: s.label, ...(s.secret ? { secret: true } : {}) })),
      ...(manifest.eval ? { eval: manifest.eval } : {}),
      ...(manifest.verification ? { verification: manifest.verification } : {}),
      ...(existsSync(readmePath) ? { readme: readFileSync(readmePath, 'utf8').slice(0, 20000) } : {}),
    }
    if (o.out) {
      mkdirSync(o.out, { recursive: true })
      const packed = packExtension(folder, o.out)
      const file = packed.archive.slice(packed.archive.lastIndexOf('/') + 1)
      return entry.parse({ ...common, source: (o.baseUrl ?? '') + file, sha256: packed.tree })
    }
    return entry.parse({ ...common, source: resolve(folder), sha256: treeDigest(folder) })
  })
}

export function pluginFolders(parent: string) {
  if (!existsSync(parent)) return []
  return readdirSync(parent, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(parent, d.name, 'wolfpack-extension.json')))
    .map(d => join(parent, d.name)).sort()
}

export function writeCatalog(file: string, name: string, plugins: CatalogEntry[]) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(catalogSchema.parse({ name, plugins }), null, 2) + '\n')
}
