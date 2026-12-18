/** Public dependency observations. Callers persist observations and schedule work only for changes. */
export type RegistryDependency = {
  ecosystem: 'npm' | 'crates.io'
  name: string
  version: string
  /** Exact public registry resolution from the lockfile. */
  source: string
}

type RegistryRelease = {
  latest: string | null
  source: string
  repository?: string
  detail?: string
}

type Advisory = { id: string; modified: string; source: string }
export type DependencySourceObservation = {
  dependency: RegistryDependency
  checkedAt: number
  release: RegistryRelease | null
  advisories: Advisory[] | null
  errors: string[]
}

type Fetcher = typeof fetch
type SourceOptions = { fetch?: Fetcher; now?: number }

const registryConcurrency = 8
const advisoryBatchSize = 100
const timeout = 8_000
const validPackageName = /^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/

function packageKey(dependency: RegistryDependency) {
  return JSON.stringify([dependency.ecosystem, dependency.name])
}

function versionKey(dependency: RegistryDependency) {
  return JSON.stringify([dependency.ecosystem, dependency.name, dependency.version])
}

function registryEndpoint(dependency: RegistryDependency): string | undefined {
  const { ecosystem, name, source } = dependency
  if (!validPackageName.test(name)) return
  if (ecosystem === 'npm') {
    try {
      const bundled = source.startsWith('bundled:')
      const url = new URL(bundled ? source.slice('bundled:'.length) : source.replace(/^configured:/, ''))
      if (url.origin !== 'https://registry.npmjs.org' || url.username || url.password) return
      const resolved = decodeURIComponent(url.pathname)
      if ((!bundled && !resolved.startsWith('/' + name + '/-/')) || !resolved.includes('/-/') || !resolved.endsWith('.tgz')) return
      return 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest'
    } catch { return }
  }
  if (name.includes('/') || ![
    'registry+https://github.com/rust-lang/crates.io-index',
    'registry+https://index.crates.io/',
    'sparse+https://index.crates.io/',
  ].includes(source)) return
  const lower = name.toLowerCase()
  const directory = lower.length < 3 ? String(lower.length)
    : lower.length === 3 ? '3/' + lower[0]
    : lower.slice(0, 2) + '/' + lower.slice(2, 4)
  return 'https://index.crates.io/' + directory + '/' + lower
}

function stableParts(version: string): bigint[] | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z.-]+)?$/.exec(version)
  return match?.slice(1).map(part => BigInt(part))
}

function compareStable(a: string, b: string) {
  const left = stableParts(a)!
  const right = stableParts(b)!
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return 0
}

async function request(fetcher: Fetcher, url: string, init?: RequestInit) {
  const response = await fetcher(url, { ...init, signal: AbortSignal.timeout(timeout), redirect: 'error' })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return response
}

function publicRepository(value: unknown): string | undefined {
  const candidate = typeof value === 'string' ? value
    : value && typeof value === 'object' && 'url' in value && typeof value.url === 'string' ? value.url
    : undefined
  if (!candidate) return
  try {
    const url = new URL(candidate.replace(/^git\+/, ''))
    if (url.protocol === 'https:' && !url.username && !url.password) return url.toString()
  } catch { /* No public repository link. */ }
}

async function lookupRelease(fetcher: Fetcher, dependency: RegistryDependency, endpoint: string): Promise<RegistryRelease> {
  const response = await request(fetcher, endpoint)
  if (dependency.ecosystem === 'npm') {
    const payload = await response.json() as { name?: unknown; version?: unknown; repository?: unknown }
    if (payload.name !== dependency.name || typeof payload.version !== 'string') throw Error('Invalid public registry metadata')
    return { latest: payload.version, source: endpoint, repository: publicRepository(payload.repository) }
  }
  const lines = (await response.text()).trim().split('\n')
  const entries = lines.map(line => JSON.parse(line) as { name?: unknown; vers?: unknown; yanked?: unknown })
  if (!entries.length || entries.some(entry => typeof entry.name !== 'string' || entry.name.toLowerCase() !== dependency.name.toLowerCase()) ||
      entries.some(entry => typeof entry.vers !== 'string' || typeof entry.yanked !== 'boolean'))
    throw Error('Invalid public crate index')
  const stable = entries.filter(entry => !entry.yanked && stableParts(entry.vers as string)).map(entry => entry.vers as string)
  stable.sort(compareStable)
  return { latest: stable.at(-1) ?? null, source: endpoint,
    ...(!stable.length && { detail: 'No non-yanked stable version is listed.' }) }
}

async function lookupAdvisories(fetcher: Fetcher, dependencies: RegistryDependency[]): Promise<Advisory[][]> {
  const response = await request(fetcher, 'https://api.osv.dev/v1/querybatch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries: dependencies.map(dependency => ({
      package: { ecosystem: dependency.ecosystem, name: dependency.name }, version: dependency.version,
    })) }),
  })
  const payload = await response.json() as { results?: { vulns?: { id?: unknown; modified?: unknown }[] }[] }
  if (!Array.isArray(payload.results) || payload.results.length !== dependencies.length)
    throw Error('Incomplete advisory response')
  return payload.results.map(result => {
    if (!result || typeof result !== 'object' || (result.vulns !== undefined && !Array.isArray(result.vulns)))
      throw Error('Invalid advisory response')
    return (result.vulns ?? []).map(advisory => {
      if (typeof advisory.id !== 'string' || typeof advisory.modified !== 'string')
        throw Error('Invalid advisory')
      return { id: advisory.id, modified: advisory.modified, source: 'https://osv.dev/vulnerability/' + encodeURIComponent(advisory.id) }
    }).sort((a, b) => a.id.localeCompare(b.id) || a.modified.localeCompare(b.modified))
  })
}

/** Only packages resolved to a public registry and confirmed by an unauthenticated
 * registry request are submitted to OSV. Unknown coverage is explicit and stays
 * distinct from a successful empty response. Registry reads are shared across
 * locked versions of the same package and are bounded in parallel. */
export async function inspectDependencySources(dependencies: RegistryDependency[], options: SourceOptions = {}) {
  const fetcher = options.fetch ?? fetch
  const now = options.now ?? Date.now()
  const result = dependencies.map(dependency => ({
    dependency, checkedAt: now, release: null, advisories: null, errors: [],
  } as DependencySourceObservation))
  const groups = new Map<string, { endpoint: string; indexes: number[] }>()
  for (let i = 0; i < result.length; i++) {
    const { dependency } = result[i]
    const endpoint = registryEndpoint(dependency)
    if (!endpoint) {
      result[i].errors.push('Public source not established; source-specific observation required.')
      continue
    }
    const key = packageKey(dependency)
    const group = groups.get(key)
    if (group) group.indexes.push(i)
    else groups.set(key, { endpoint, indexes: [i] })
  }

  const releases = [...groups.values()]
  for (let i = 0; i < releases.length; i += registryConcurrency) {
    await Promise.all(releases.slice(i, i + registryConcurrency).map(async group => {
      try {
        const release = await lookupRelease(fetcher, result[group.indexes[0]].dependency, group.endpoint)
        for (const index of group.indexes) result[index].release = release
      } catch (error) {
        for (const index of group.indexes) result[index].errors.push('Registry lookup: ' + (error as Error).message)
      }
    }))
  }
  const byVersion = new Map<string, number[]>()
  for (let i = 0; i < result.length; i++) {
    if (!result[i].release) continue
    const key = versionKey(result[i].dependency)
    const group = byVersion.get(key)
    if (group) group.push(i)
    else byVersion.set(key, [i])
  }
  const versions = [...byVersion.values()]
  for (let i = 0; i < versions.length; i += advisoryBatchSize) {
    const batch = versions.slice(i, i + advisoryBatchSize)
    try {
      const advisoryResults = await lookupAdvisories(fetcher, batch.map(indexes => result[indexes[0]].dependency))
      for (let j = 0; j < batch.length; j++)
        for (const index of batch[j]) result[index].advisories = advisoryResults[j]
    } catch (error) {
      for (const indexes of batch)
        for (const index of indexes) result[index].errors.push('Advisory lookup: ' + (error as Error).message)
    }
  }
  return result
}

/** One authorized public model repository, with the immutable revision used
 * to detect changes. This never installs or switches a model. */
export async function inspectPublicModel(repo: string, options: SourceOptions = {}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(repo))
    throw Error('Choose a public Hugging Face model repository')
  const source = 'https://huggingface.co/api/models/' + repo
  const response = await request(options.fetch ?? fetch, source)
  const model = await response.json() as { id?: unknown; sha?: unknown; lastModified?: unknown; private?: unknown; siblings?: { rfilename?: unknown }[] }
  if (model.private === true || typeof model.id !== 'string' || model.id.toLowerCase() !== repo.toLowerCase() ||
      typeof model.sha !== 'string' || !/^[0-9a-f]{40,64}$/i.test(model.sha) || typeof model.lastModified !== 'string')
    throw Error('Public model revision not verified')
  const files = Array.isArray(model.siblings) ? model.siblings.flatMap(file => typeof file.rfilename === 'string' ? [file.rfilename] : []) : []
  return { repo: model.id, revision: model.sha, modified: model.lastModified, files, source, checkedAt: options.now ?? Date.now() }
}

/** Recent public model releases from an explicitly watched publisher. The
 * bounded catalog is a discovery feed; individual candidates are pinned by inspectPublicModel. */
export async function inspectPublicModelPublisher(publisher: string, options: SourceOptions = {}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(publisher))
    throw Error('Choose a public Hugging Face model publisher')
  const url = new URL('https://huggingface.co/api/models')
  url.search = new URLSearchParams({ author: publisher, sort: 'lastModified', direction: '-1', limit: '50', full: 'true' }).toString()
  const source = url.toString()
  const response = await request(options.fetch ?? fetch, source)
  const payload = await response.json() as { id?: unknown; modelId?: unknown; lastModified?: unknown; sha?: unknown; private?: unknown }[]
  if (!Array.isArray(payload)) throw Error('Invalid public model catalog')
  const models = payload.flatMap(model => {
    const id = typeof model.id === 'string' ? model.id : model.modelId
    if (model.private === true || typeof id !== 'string' || id.split('/')[0].toLowerCase() !== publisher.toLowerCase()) return []
    return [{ repo: id, modified: typeof model.lastModified === 'string' ? model.lastModified : null,
      revision: typeof model.sha === 'string' ? model.sha : null }]
  })
  return { publisher, models, source, checkedAt: options.now ?? Date.now() }
}

/** Inspect the upstream of one pinned public GitHub dependency. Private and
 * unavailable sources remain unresolved and their commit is never sent to OSV. */
export async function inspectPublicGitSource(source: string, options: SourceOptions = {}) {
  const match = /^git\+https:\/\/github\.com\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+?)(?:\.git)?(?:\?[^#]*)?#([0-9a-f]{40,64})$/i.exec(source)
  if (!match) throw Error('A pinned GitHub dependency is required')
  const [, owner, repo, revision] = match
  const fetcher = options.fetch ?? fetch
  const api = 'https://api.github.com/repos/' + owner + '/' + repo
  const repository = await (await request(fetcher, api)).json() as { private?: boolean; default_branch?: unknown; full_name?: unknown }
  if (repository.private !== false || typeof repository.full_name !== 'string' ||
      repository.full_name.toLowerCase() !== (owner + '/' + repo).toLowerCase() || typeof repository.default_branch !== 'string')
    throw Error('Public repository not verified')
  const [head, release] = await Promise.allSettled([
    request(fetcher, api + '/commits/' + encodeURIComponent(repository.default_branch)).then(response => response.json() as Promise<{ sha?: string }>),
    request(fetcher, api + '/releases/latest').then(response => response.json() as Promise<{ tag_name?: string; html_url?: string; published_at?: string }>),
  ])
  const advisories = await request(fetcher, 'https://api.osv.dev/v1/query', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commit: revision }),
  }).then(response => response.json() as Promise<{ vulns?: { id?: string; modified?: string }[] }>).catch(() => null)
  return {
    source, repository: 'https://github.com/' + owner + '/' + repo, revision,
    head: head.status === 'fulfilled' && typeof head.value.sha === 'string' ? head.value.sha : null,
    release: release.status === 'fulfilled' && typeof release.value.tag_name === 'string' ? {
      tag: release.value.tag_name, source: release.value.html_url, publishedAt: release.value.published_at,
    } : null,
    advisories: advisories && (advisories.vulns ?? []).flatMap(advisory =>
      typeof advisory.id === 'string' && typeof advisory.modified === 'string' ? [{
        id: advisory.id, modified: advisory.modified, source: 'https://osv.dev/vulnerability/' + encodeURIComponent(advisory.id),
      }] : []),
    checkedAt: options.now ?? Date.now(),
  }
}
