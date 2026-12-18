import { basename } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { RegistryDependency } from './dependency-sources.ts'

export type LockedDependency = RegistryDependency & {
  locations: string[]
  direct: boolean | null
  requires: string[]
}

export type LockInventory = {
  kind: 'npm' | 'pnpm' | 'cargo'
  dependencies: LockedDependency[]
  unresolved: number
}

type Resolution = Record<string, unknown>
type LockRecord = {
  name?: string
  version?: string
  resolved?: string
  link?: boolean
  inBundle?: boolean
  dependencies?: Resolution
  requires?: Resolution
  devDependencies?: Resolution
  optionalDependencies?: Resolution
  peerDependencies?: Resolution
  resolution?: { tarball?: string; repo?: string; commit?: string; directory?: string }
}

type PnpmLock = {
  importers?: Record<string, LockRecord>
  packages?: Record<string, LockRecord>
  snapshots?: Record<string, LockRecord>
}

function requirements(record: LockRecord) {
  return [...new Set(Object.keys({ ...record.requires, ...record.dependencies, ...record.optionalDependencies, ...record.peerDependencies }))].sort()
}

function consolidate(rows: LockedDependency[]) {
  const versions = new Map<string, LockedDependency>()
  for (const row of rows) {
    const key = JSON.stringify([row.ecosystem, row.name, row.version, row.source])
    const existing = versions.get(key)
    if (!existing) { versions.set(key, row); continue }
    existing.locations = [...new Set([...existing.locations, ...row.locations])].sort()
    existing.requires = [...new Set([...existing.requires, ...row.requires])].sort()
    if (existing.direct !== true) existing.direct = row.direct === true ? true : existing.direct ?? row.direct
  }
  return [...versions.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version) || a.source.localeCompare(b.source))
}

function npmInventory(text: string): LockInventory {
  const lock = JSON.parse(text) as { packages?: Record<string, LockRecord>; dependencies?: Record<string, LockRecord> }
  const rows: LockedDependency[] = []
  let unresolved = 0
  if (lock.packages) {
    const root = lock.packages[''] ?? {}
    const direct = new Set(Object.keys({ ...root.dependencies, ...root.devDependencies, ...root.optionalDependencies }))
    for (const [location, entry] of Object.entries(lock.packages)) {
      if (!location) continue
      if (!entry || typeof entry.version !== 'string') { unresolved++; continue }
      const name = entry.name || location.split('node_modules/').at(-1)!
      const ancestor = location.includes('/node_modules/') ? location.slice(0, location.lastIndexOf('/node_modules/')) : ''
      const bundleSource = entry.inBundle && ancestor && lock.packages[ancestor]?.resolved
      const source = entry.resolved ?? (bundleSource ? 'bundled:' + bundleSource : '')
      rows.push({ ecosystem: 'npm', name, version: entry.version, source,
        locations: [location], direct: direct.has(name) && location === 'node_modules/' + name,
        requires: requirements(entry) })
    }
  } else if (lock.dependencies) {
    // npm v1: nested dependencies are the resolved dependency tree.
    const visit = (dependencies: Record<string, LockRecord>, parent = '') => {
      for (const [name, entry] of Object.entries(dependencies)) {
        const location = parent + 'node_modules/' + name
        if (!entry || typeof entry.version !== 'string') { unresolved++; continue }
        rows.push({ ecosystem: 'npm', name, version: entry.version, source: entry.resolved ?? '',
          locations: [location], direct: !parent, requires: requirements(entry) })
        if (entry.dependencies) visit(entry.dependencies as Record<string, LockRecord>, location + '/')
      }
    }
    visit(lock.dependencies)
  } else throw Error('Unsupported npm lockfile structure')
  return { kind: 'npm', dependencies: consolidate(rows), unresolved }
}

function pnpmIdentity(key: string) {
  const value = key.replace(/^\//, '').split('(')[0]
  const at = value.lastIndexOf('@')
  if (at <= 0) return
  const name = value.slice(0, at)
  const version = value.slice(at + 1)
  if (!name || !version) return
  return { name, version }
}

function importerVersion(value: unknown) {
  if (typeof value === 'string') return value.split('(')[0]
  if (value && typeof value === 'object' && 'version' in value && typeof value.version === 'string')
    return value.version.split('(')[0]
}

function pnpmInventory(text: string): LockInventory {
  const lock = parseYaml(text) as PnpmLock
  if (!lock?.packages || typeof lock.packages !== 'object') throw Error('Unsupported pnpm lockfile structure')
  const direct = new Set<string>()
  for (const importer of Object.values(lock.importers ?? {})) {
    for (const [name, value] of Object.entries({ ...importer.dependencies, ...importer.devDependencies, ...importer.optionalDependencies })) {
      const version = importerVersion(value)
      if (version) direct.add(JSON.stringify([name, version]))
    }
  }

  const snapshots = new Map<string, Set<string>>()
  for (const [key, record] of Object.entries(lock.snapshots ?? {})) {
    const identity = pnpmIdentity(key)
    if (!identity) continue
    const base = JSON.stringify([identity.name, identity.version])
    const required = snapshots.get(base) ?? new Set<string>()
    for (const name of requirements(record)) required.add(name)
    snapshots.set(base, required)
  }
  const rows: LockedDependency[] = []
  let unresolved = 0
  for (const [key, record] of Object.entries(lock.packages)) {
    const parsed = pnpmIdentity(key)
    const name = record?.name ?? parsed?.name
    const version = record?.version ?? parsed?.version
    if (!name || !version) { unresolved++; continue }
    const source = record?.resolution?.tarball ?? record?.resolution?.repo ?? ''
    const required = new Set(requirements(record ?? {}))
    for (const dependency of snapshots.get(JSON.stringify([name, version])) ?? []) required.add(dependency)
    rows.push({ ecosystem: 'npm', name, version, source, locations: [key],
      direct: direct.has(JSON.stringify([name, version])), requires: [...required].sort() })
  }
  return { kind: 'pnpm', dependencies: consolidate(rows), unresolved }
}

function cargoValue(block: string, key: 'name' | 'version' | 'source') {
  const match = new RegExp('^' + key + '\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")\\s*$', 'm').exec(block)
  return match && JSON.parse(match[1]) as string
}

function cargoInventory(text: string): LockInventory {
  const sections = text.split(/^\[\[package\]\]\s*$/m)
  if (!/^version\s*=\s*\d+/m.test(sections[0]) || sections.length < 2)
    throw Error('Unsupported Cargo lockfile structure')
  const rows: LockedDependency[] = []
  let unresolved = 0
  for (const block of sections.slice(1)) {
    const name = cargoValue(block, 'name')
    const version = cargoValue(block, 'version')
    if (!name || !version) { unresolved++; continue }
    const source = cargoValue(block, 'source') ?? ''
    const dependencies = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(block)?.[1] ?? ''
    const requires = [...dependencies.matchAll(/"([^"\n]+)"/g)].map(match => match[1]).sort()
    rows.push({ ecosystem: 'crates.io', name, version, source, locations: [name + '@' + version],
      direct: null, requires })
  }
  return { kind: 'cargo', dependencies: consolidate(rows), unresolved }
}

/** Parses actual resolved versions, retaining source provenance. A missing
 * registry URL stays missing, so a private or source-ambiguous lock entry is
 * never submitted to a public advisory service by inference alone. */
export function parseDependencyLock(filename: string, text: string): LockInventory | undefined {
  switch (basename(filename)) {
    case 'package-lock.json':
    case 'npm-shrinkwrap.json': return npmInventory(text)
    case 'pnpm-lock.yaml': return pnpmInventory(text)
    case 'Cargo.lock': return cargoInventory(text)
  }
}
