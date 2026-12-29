import { statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { Pack } from '../store.ts'
import type {
  AgentVerifier, ArtifactArchiveRequest, ArtifactArchiveResult, ArtifactTier, BoardMessage,
  ConnectorScope, DraftPublisher, EmbedFunction, EmbedOptions, EmbedProvider,
  ExtensionBase, ExtensionDefinition, ExtensionTool, OwnerIntent, PeerTransport,
  Principal, PrincipalGrant, ReleaseTarget, RemoteCheck, RemoteCheckResult, Row,
  ServerContext, Settings, Worker,
} from './api.ts'
import { formatArtifactUri, parseArtifactUri, readManifest, resolveSettings, type ExtensionManifest } from './manifest.ts'
import { installedStamp, readInstalled, versionDir } from './installed.ts'
import { roleAliases } from './role-aliases.ts'
import { connectedExtensions, connectedTool, connectedToolIds } from './connected.ts'

export type LoadedExtension = {
  manifest: ExtensionManifest
  definition: ExtensionDefinition
  dir: string
  settings: Settings
  allPacks: boolean
  base: ExtensionBase
  links: RegExp[]
}

const apiUrl = pathToFileURL(join(import.meta.dirname, 'api.ts')).href
let resolver = false
export function registerExtensionResolver() {
  if (resolver) return
  resolver = true
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'wolfpack/extension') return { url: apiUrl, shortCircuit: true }
      return next(specifier, context)
    },
  })
}

const loaded = new Map<string, LoadedExtension>()
let current: { root: string; stamp: number } | undefined
const migrated = new Set<string>()
let coreToolIds: () => ReadonlySet<string> = () => new Set()

export function setCoreTools(ids: () => ReadonlySet<string>) {
  coreToolIds = ids
}

const toolName = (id: string) => new RegExp(`^${id.replaceAll('-', '\\-')}\\.[a-z][a-z0-9_]{0,47}$`)

export function validateDefinition(manifest: ExtensionManifest, definition: unknown, others: Iterable<LoadedExtension> = loaded.values()) {
  if (!definition || typeof definition !== 'object') throw Error(`Extension ${manifest.id} must default-export defineExtension(…).`)
  const d = definition as ExtensionDefinition
  const core = coreToolIds()
  if ([...core].some(id => id.startsWith(manifest.id + '.'))) throw Error(`Extension id ${manifest.id} is a core tool namespace. Choose another id.`)
  const taken = new Set([...others].filter(e => e.manifest.id !== manifest.id).flatMap(e => Object.keys(e.definition.tools ?? {})))
  for (const [id, tool] of Object.entries(d.tools ?? {})) {
    if (!toolName(manifest.id).test(id)) throw Error(`Extension ${manifest.id} cannot register ${id}: tool IDs must start with "${manifest.id}." and use lowercase letters, digits or underscores.`)
    if (core.has(id)) throw Error(`Extension ${manifest.id} cannot register ${id}: a core tool already uses that ID.`)
    if (taken.has(id)) throw Error(`Extension ${manifest.id} cannot register ${id}: another extension already provides it.`)
    if (!tool || typeof tool.run !== 'function' || !(tool.output instanceof z.ZodType) || typeof tool.input !== 'object')
      throw Error(`Extension ${manifest.id} tool ${id} needs input, output and run.`)
  }
  const ids = new Set<string>()
  for (const m of d.migrations ?? []) {
    if (!/^[\w.-]{1,80}$/.test(m.id) || typeof m.sql !== 'string' || ids.has(m.id)) throw Error(`Extension ${manifest.id} has an invalid migration ${m.id}.`)
    ids.add(m.id)
  }
  for (const name of Object.keys(d.commands ?? {}))
    if (!name.startsWith(manifest.id + '.')) throw Error(`Extension ${manifest.id} command ${name} must start with "${manifest.id}.".`)
  return d
}

function baseContext(manifest: ExtensionManifest, dir: string, settings: Settings): ExtensionBase {
  const secrets = new Set(manifest.permissions.secrets)
  return {
    id: manifest.id,
    dir,
    settings,
    secret: name => secrets.has(name) ? process.env[name] : undefined,
    log: (event, fields) => console.error(JSON.stringify({ extension: manifest.id, event, ...fields })),
    fetch: (...args) => fetch(...args),
  }
}

export async function importExtension(dir: string, options: { settings?: Record<string, unknown>; allPacks?: boolean; others?: Iterable<LoadedExtension> } = {}): Promise<LoadedExtension> {
  registerExtensionResolver()
  const manifest = readManifest(dir)
  const settings = Object.freeze(resolveSettings(manifest, options.settings))
  const entry = join(dir, manifest.main)
  const st = statSync(entry)
  const url = `${pathToFileURL(entry).href}?t=${Math.trunc(st.mtimeMs)}&s=${st.size}`
  const module = await import(url)
  const definition = validateDefinition(manifest, module.default, options.others)
  return {
    manifest, definition, dir, settings, allPacks: options.allPacks ?? false,
    base: baseContext(manifest, dir, settings),
    links: manifest.links.map(pattern => new RegExp(pattern)),
  }
}

export function activate(extension: LoadedExtension) {
  validateDefinition(extension.manifest, extension.definition)
  loaded.set(extension.manifest.id, extension)
  changed()
}

export function deactivate(id: string) {
  if (loaded.delete(id)) changed()
}

export function resetExtensions() {
  loaded.clear()
  migrated.clear()
  current = undefined
  changed()
}

export async function loadExtensions(root: string, force = false) {
  const stamp = installedStamp(root)
  if (!force && current?.root === root && current.stamp === stamp) return [...loaded.values()]
  const records = readInstalled(root)
  const next: LoadedExtension[] = []
  const failures: string[] = []
  for (const record of Object.values(records)) {
    if (!record.enabled) continue
    const prior = loaded.get(record.id)
    const dir = versionDir(root, record.id, record.version)
    if (prior && prior.dir === dir && JSON.stringify(prior.settings) === JSON.stringify(resolveSettings(prior.manifest, record.settings))) {
      next.push({ ...prior, allPacks: record.allPacks })
      continue
    }
    try { next.push(await importExtension(dir, { settings: record.settings, allPacks: record.allPacks, others: next })) }
    catch (error) { failures.push(`${record.id}: ${error instanceof Error ? error.message : String(error)}`) }
  }
  loaded.clear()
  roleAliases.clear()
  for (const e of next) {
    loaded.set(e.manifest.id, e)
    for (const [name, role] of Object.entries(e.definition.roleAliases ?? {})) roleAliases.set(name.toLowerCase(), role.toLowerCase())
  }
  current = { root, stamp }
  changed()
  for (const failure of failures) console.error('Extension not loaded: ' + failure)
  return next
}

export function refreshExtensions() {
  if (!current) return
  if (installedStamp(current.root) !== current.stamp) void loadExtensions(current.root).catch(() => {})
}

const listeners = new Set<() => void>()
function changed() {
  for (const listener of listeners) listener()
}
export function onExtensionsChanged(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function loadedExtensions() {
  return [...loaded.values()]
}

export function extensionEnabledFor(p: Pack, id: string) {
  if (connectedExtensions(p).some(e => e.manifest.id === id)) return true
  const e = loaded.get(id)
  if (!e) return false
  const row = p.rows('select enabled from pack_extensions where id=?', id)[0]
  return row ? row.enabled === 1 : e.allPacks
}

function migrate(p: Pack, e: LoadedExtension) {
  const key = p.id + ' ' + e.manifest.id + ' ' + e.manifest.version
  if (migrated.has(key)) return
  const migrations = e.definition.migrations ?? []
  const apply = () => {
    for (const m of migrations) {
      if (p.rows('select 1 from ext_migrations where extension=? and id=?', e.manifest.id, m.id).length) continue
      p.db.exec(m.sql)
      p.run('insert into ext_migrations(extension,id,at) values(?,?,?)', e.manifest.id, m.id, Date.now())
    }
  }
  if (p.db.isTransaction) return apply()
  p.tx(apply)
  migrated.add(key)
}

export function enabledExtensions(p: Pack) {
  return [...loaded.values()].filter(e => {
    if (!extensionEnabledFor(p, e.manifest.id)) return false
    migrate(p, e)
    return true
  }).concat(connectedExtensions(p))
}

export function setPackExtension(p: Pack, id: string, enabled: boolean | null) {
  if (enabled === null) p.run('delete from pack_extensions where id=?', id)
  else p.run(`insert into pack_extensions(id,enabled,at) values(?,?,?)
    on conflict(id) do update set enabled=excluded.enabled, at=excluded.at`, id, Number(enabled), Date.now())
}

export type ExtensionToolEntry = { extension: LoadedExtension; id: string; spec: ExtensionTool; input: z.ZodObject }

const toolCache = new Map<string, ExtensionToolEntry>()
onExtensionsChanged(() => toolCache.clear())

export const summaryLimit = 600

export function clipSummary(text: string, limit = summaryLimit) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  let out = ''
  for (const ch of value) {
    if (out.length + ch.length > limit - 1) break
    out += ch
  }
  return out.trimEnd() + '…'
}

export function extensionTool(id: string): ExtensionToolEntry | undefined {
  const cached = toolCache.get(id)
  if (cached) return cached
  const owner = loaded.get(id.split('.', 1)[0])
  const spec = owner?.definition.tools?.[id]
  if (!owner || !spec) return connectedTool(id)
  const entry = { extension: owner, id, spec, input: z.strictObject(spec.input) }
  toolCache.set(id, entry)
  return entry
}

export function allExtensionToolIds() {
  return [...[...loaded.values()].flatMap(e => Object.keys(e.definition.tools ?? {})), ...connectedToolIds()]
}

export function extensionToolIds(p: Pack) {
  return enabledExtensions(p).flatMap(e => Object.keys(e.definition.tools ?? {}))
}

export type ExtensionPrincipal = { ext: Record<string, Record<string, unknown>>; operator: boolean; publisher?: DraftPublisher; guards: (() => void)[]; connectorGrants: Record<string, 'read' | 'write'> }

export function extensionPrincipal(p: Pack, task: { id: string; owner: string; thread: string; root: string; parent: string | null }, connector?: ConnectorScope, ownerRequest = false): ExtensionPrincipal {
  const out: ExtensionPrincipal = { ext: {}, operator: false, guards: [], connectorGrants: {} }
  const publishers: DraftPublisher[] = []
  for (const e of enabledExtensions(p)) {
    let grant: PrincipalGrant | undefined
    try { grant = e.definition.principal?.({ ...e.base, p, task, connector, ownerRequest }) }
    catch (error) { e.base.log('principal.failed', { message: error instanceof Error ? error.message : String(error) }) }
    out.ext[e.manifest.id] = Object.freeze({ ...grant?.facts })
    if (grant?.operator) out.operator = true
    if (grant?.guard) out.guards.push(grant.guard)
    if (connector && grant?.publisher) publishers.push(grant.publisher)
    if (connector) for (const [id, mode] of Object.entries(grant?.connectorTools ?? {}))
      if (coreToolIds().has(id) && (mode === 'read' || mode === 'write') && out.connectorGrants[id] !== 'read') out.connectorGrants[id] = mode
  }
  if (publishers.length === 1 && !out.operator) out.publisher = publishers[0]
  return out
}

export function ownerExtensionFacts(p: Pack) {
  return Object.fromEntries(enabledExtensions(p).map(e => [e.manifest.id, Object.freeze({})]))
}

export function assignableTools(p: Pack, c: import('../toolkit/contracts.ts').Principal) {
  return enabledExtensions(p).flatMap(e => Object.entries(e.definition.tools ?? {}).flatMap(([id, spec]) => {
    if (!spec.assign) return []
    if (c.actor !== 'agent' || !c.ext?.[e.manifest.id]) return []
    if (spec.allowed && !spec.allowed(c, { settings: e.settings, facts: c.ext[e.manifest.id] })) return []
    return [{ id, assign: spec.assign }]
  }))
}

export function extensionPrompts(p: Pack, c: import('../toolkit/contracts.ts').Principal) {
  return enabledExtensions(p).flatMap(e => {
    const text = e.definition.hooks?.prompt?.(c, { ...e.base, p, facts: c.ext?.[e.manifest.id] ?? {} })
    return text ? [text] : []
  }).join('')
}

export function hasMemoryReranker(p: Pack): boolean {
  return enabledExtensions(p).some(e => Boolean(e.definition.hooks?.rerankMemories))
}

export async function rerankMemories(p: Pack, c: Principal, query: string, candidates: Row[]): Promise<Row[]> {
  if (candidates.length === 0) return candidates
  let current = candidates
  const embed: EmbedFunction = (texts, opts) => embedTexts(p, texts, opts)
  for (const e of enabledExtensions(p)) {
    const rerank = e.definition.hooks?.rerankMemories
    if (!rerank) continue
    try {
      const ranked = await rerank(query, current.map(r => ({ ...r })), { ...e.base, p, c, embed })
      if (!Array.isArray(ranked)) continue
      const byKey = new Map(current.map(r => [`${r.id}:${r.version}`, r]))
      const seen = new Set<string>()
      const next: Row[] = []
      for (const r of ranked) {
        if (!r || typeof r !== 'object') continue
        const key = `${r.id}:${r.version}`
        const orig = byKey.get(key)
        if (orig && !seen.has(key)) { seen.add(key); next.push(orig) }
      }
      if (ranked.length > 0 && next.length === 0) continue
      current = next
      if (current.length === 0) break
    } catch (error) {
      e.base.log('rerankMemories.failed', { message: error instanceof Error ? error.message : String(error) })
    }
  }
  return current
}

export function hasEmbedProvider(p: Pack): boolean {
  return enabledExtensions(p).some(e => Boolean(e.definition.hooks?.embedProvider))
}

export async function embedTexts(
  p: Pack,
  texts: readonly string[],
  opts?: EmbedOptions,
): Promise<readonly (readonly number[])[] | null> {
  if (!Array.isArray(texts) || texts.some(t => typeof t !== 'string')) return null
  const providers: { ext: LoadedExtension; provider: EmbedProvider }[] = []
  for (const e of enabledExtensions(p)) {
    const make = e.definition.hooks?.embedProvider
    if (!make) continue
    try {
      const provider = make({ ...e.base, p })
      if (provider && typeof provider.embed === 'function') providers.push({ ext: e, provider })
    } catch (error) {
      e.base.log('embedProvider.failed', { message: error instanceof Error ? error.message : String(error) })
    }
  }
  if (providers.length === 0) return null
  if (providers.length > 1) {
    providers[0].ext.base.log('embedProvider.conflict', { providers: providers.map(x => x.ext.manifest.id) })
    return null
  }
  if (texts.length === 0) return []
  const { ext, provider } = providers[0]
  try {
    const result = await provider.embed([...texts], opts ? { ...opts } : undefined)
    if (result === null || result === undefined) return null
    if (!Array.isArray(result) || result.length !== texts.length) {
      ext.base.log('embedProvider.invalid', { expected: texts.length, received: Array.isArray(result) ? result.length : typeof result })
      return null
    }
    let dim = -1
    const normalized: (readonly number[])[] = []
    for (const vec of result) {
      if (!Array.isArray(vec) || vec.length === 0 || (dim !== -1 && vec.length !== dim) || !vec.every(n => typeof n === 'number' && Number.isFinite(n))) {
        ext.base.log('embedProvider.invalid', { reason: 'vector_shape' })
        return null
      }
      if (dim === -1) dim = vec.length
      normalized.push(Object.freeze([...vec]))
    }
    return normalized
  } catch (error) {
    ext.base.log('embedProvider.failed', { message: error instanceof Error ? error.message : String(error) })
    return null
  }
}

const artifactTiers = new Set<ArtifactTier>(['hot', 'warm', 'cold'])

export function hasArtifactArchiver(p: Pack): boolean {
  return enabledExtensions(p).some(e => Boolean(e.definition.hooks?.archiveArtifact))
}

export async function archiveArtifact(p: Pack, req: ArtifactArchiveRequest): Promise<ArtifactArchiveResult | null> {
  if (!req || typeof req.path !== 'string' || !req.path || typeof req.kind !== 'string' || !req.kind) return null
  if (typeof req.bytes !== 'number' || !Number.isInteger(req.bytes) || req.bytes < 0) return null
  if (typeof req.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(req.sha256)) return null
  const canonicalUri = formatArtifactUri(req.sha256)
  if (req.uri !== undefined) {
    const parsed = parseArtifactUri(req.uri)
    if (!parsed || parsed.sha256 !== req.sha256) return null
  }
  const frozenReq: ArtifactArchiveRequest = Object.freeze({ ...req, uri: req.uri ?? canonicalUri })
  const embed: EmbedFunction = (texts, opts) => embedTexts(p, texts, opts)
  for (const e of enabledExtensions(p)) {
    const hook = e.definition.hooks?.archiveArtifact
    if (!hook) continue
    try {
      const result = await hook(frozenReq, { ...e.base, p, embed })
      if (result === null || result === undefined) continue
      const parsed = typeof result === 'object' && typeof result.uri === 'string' ? parseArtifactUri(result.uri) : null
      if (!parsed || parsed.sha256 !== req.sha256 || !artifactTiers.has(result.tier)) {
        e.base.log('archiveArtifact.invalid', {
          uri: typeof result === 'object' ? (result as { uri?: unknown }).uri : undefined,
          tier: typeof result === 'object' ? (result as { tier?: unknown }).tier : undefined,
        })
        continue
      }
      return { uri: result.uri, tier: result.tier }
    } catch (error) {
      e.base.log('archiveArtifact.failed', { message: error instanceof Error ? error.message : String(error) })
    }
  }
  return null
}

export function notifyBoardMessage(p: Pack, msg: BoardMessage): void {
  const frozen = Object.freeze({ ...msg })
  for (const e of enabledExtensions(p)) {
    const hook = e.definition.hooks?.onBoardMessage
    if (!hook) continue
    try {
      const pending = hook(frozen, { ...e.base, p })
      if (pending && typeof (pending as Promise<void>).then === 'function') {
        void Promise.resolve(pending).catch(error => {
          e.base.log('onBoardMessage.failed', { message: error instanceof Error ? error.message : String(error) })
        })
      }
    } catch (error) {
      e.base.log('onBoardMessage.failed', { message: error instanceof Error ? error.message : String(error) })
    }
  }
}

export function ownerIntent(p: Pack | undefined, text: unknown): (OwnerIntent & { extension: LoadedExtension }) | undefined {
  if (typeof text !== 'string') return
  for (const e of p ? enabledExtensions(p) : loaded.values())
    for (const intent of e.definition.hooks?.ownerIntents ?? [])
      if (intent.matches(text)) return { ...intent, extension: e }
}

export function startOwnerIntent(p: Pack, request: { thread: string; key: string; text: string; surface: 'chat' | 'chief' | 'connector' }) {
  const intent = ownerIntent(p, request.text)
  if (!intent) return
  const started = intent.start({ ...intent.extension.base, p }, request)
  if (!started) throw Error(intent.unavailable)
  return started
}

export async function remoteCheck(p: Pack, request: RemoteCheck, signal: AbortSignal): Promise<RemoteCheckResult | undefined> {
  for (const e of enabledExtensions(p)) {
    const check = e.definition.hooks?.check
    if (!check) continue
    try {
      const result = await check(request, { ...e.base, p, signal })
      if (result) return result
    } catch {
      signal.throwIfAborted()
      e.base.log('check.local', { extension: e.manifest.id })
    }
  }
}

export function releaseTarget(p: Pack): ReleaseTarget | undefined {
  for (const e of enabledExtensions(p)) {
    const target = e.definition.hooks?.releaseTarget?.(e.base)
    if (target) return { ...target, repository: target.repository.toLowerCase() }
  }
}

export function extensionWorkers(packs: () => ReadonlySet<Pack>) {
  const workers = new Map<string, Worker>()
  const sync = () => {
    for (const [id, w] of workers) if (!loaded.has(id)) { w.close(); workers.delete(id) }
    for (const e of loaded.values()) {
      const make = e.definition.hooks?.worker
      if (make && !workers.has(e.manifest.id)) {
        const scoped = () => new Set([...packs()].filter(p => extensionEnabledFor(p, e.manifest.id)))
        workers.set(e.manifest.id, make({ ...e.base, packs: scoped }))
      }
    }
  }
  return {
    tick() {
      sync()
      for (const [id, w] of workers)
        void Promise.resolve().then(() => w.tick()).catch(() => console.error(`Extension ${id} worker could not finish a tick.`))
    },
    close() {
      for (const w of workers.values()) w.close()
      workers.clear()
    },
    get inFlight() {
      return [...workers.values()].reduce((n, w) => n + w.inFlight, 0)
    },
  }
}

const verifiers = new Map<string, AgentVerifier>()
onExtensionsChanged(() => verifiers.clear())
export function roomVerifier(publicUrl: () => string): AgentVerifier | undefined {
  for (const e of loaded.values()) {
    const make = e.definition.hooks?.roomVerifier
    if (!make) continue
    let v = verifiers.get(e.manifest.id)
    if (!v) verifiers.set(e.manifest.id, v = make({ ...e.base, publicUrl }))
    return v
  }
}

export type RoomAuth = { intro: string; identity: string; steps: (url: string) => string[]; help: (url: string) => string[]; registered?: string[] }
export const bearerRoomAuth: RoomAuth = {
  intro: 'Authenticate every request with a private agent key that you generate once and keep.',
  identity: 'agent key',
  steps: () => [
    '  1. Generate a random secret of at least 32 characters once and keep it private.',
    '  2. Send it on every request as the header x-wolfpack-agent-key.',
    '  3. POST the JSON body to the URL with content-type application/json.',
  ],
  help: url => [
    'Authenticate every request with a private agent key:',
    '  1. Generate a random secret of at least 32 characters once and keep it private.',
    '  2. Send it on every request as the header x-wolfpack-agent-key.',
    `  3. POST the JSON body to "${url}" with content-type application/json.`,
    'The first join binds the seat to that key.',
  ],
}
export function roomAuth(): RoomAuth {
  for (const e of loaded.values()) if (e.definition.hooks?.roomAuth) return e.definition.hooks.roomAuth
  return bearerRoomAuth
}
export function roomInstructions() {
  const found = [...loaded.values()].find(e => e.definition.hooks?.roomPeer)?.definition.hooks?.roomPeer
  return { invite: found?.invite, help: found?.help }
}

export function peerTransport(): PeerTransport | undefined {
  for (const e of loaded.values()) {
    const make = e.definition.hooks?.peerTransport
    if (make) return make(e.base)
  }
}

export function startExtensionServers(ctx: Omit<ServerContext, keyof ExtensionBase>) {
  const running = new Map<string, { stop(): void }>()
  const sync = () => {
    for (const [id, s] of running) if (!loaded.has(id)) { s.stop(); running.delete(id) }
    for (const e of loaded.values()) {
      const start = e.definition.hooks?.server
      if (!start || running.has(e.manifest.id)) continue
      try {
        const handle = start({ ...e.base, ...ctx })
        if (handle) running.set(e.manifest.id, handle)
      } catch (error) { e.base.log('server.failed', { message: error instanceof Error ? error.message : String(error) }) }
    }
  }
  sync()
  const off = onExtensionsChanged(sync)
  return { stop() { off(); for (const s of running.values()) s.stop(); running.clear() } }
}

export function extensionLinkAllowed(url: unknown) {
  return typeof url === 'string' && url.length <= 500 && [...loaded.values()].some(e => e.links.some(pattern => pattern.test(url)))
}

export function extensionCommand(name: string) {
  const e = loaded.get(name.split('.', 1)[0])
  const run = e?.definition.commands?.[name]
  return run && e ? { run, extension: e } : undefined
}

export function packTreeDigest(files: { path: string; data: Buffer }[]) {
  const hash = createHash('sha256')
  for (const f of [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    hash.update(f.path + '\0')
    hash.update(createHash('sha256').update(f.data).digest('hex') + '\n')
  }
  return hash.digest('hex')
}
