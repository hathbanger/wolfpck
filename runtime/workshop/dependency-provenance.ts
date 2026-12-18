import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { LockedDependency } from './dependency-inventory.ts'

const execute = promisify(execFile)
type ConfigRead = (key: string) => Promise<string>

function publicNpmRegistry(value: string) {
  try {
    const url = new URL(value)
    return url.origin === 'https://registry.npmjs.org' && url.pathname === '/' &&
      !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}

/** pnpm's integrity-only lockfile entries inherit its effective registry.
 * Read only the registry config properties; never read token or auth values.
 * A scope with a different or unavailable registry remains private/unknown. */
export async function resolvePnpmSources(dependencies: LockedDependency[], directory: string,
  config: ConfigRead = async key => (await execute('pnpm', ['config', 'get', key], {
    cwd: directory, timeout: 5000, maxBuffer: 4096, encoding: 'utf8',
  })).stdout.trim(),
) {
  const unknown = dependencies.filter(dep => !dep.source && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?$/.test(dep.version))
  if (!unknown.length) return dependencies
  const defaultRegistry = await config('registry').catch(() => '')
  const scopes = [...new Set(unknown.filter(dep => dep.name.startsWith('@')).map(dep => dep.name.split('/')[0]))]
  const registry = new Map<string, string>([['', defaultRegistry]])
  for (let i = 0; i < scopes.length; i += 8)
    await Promise.all(scopes.slice(i, i + 8).map(async scope => {
      const value = await config(scope + ':registry').catch(() => '')
      registry.set(scope, value === 'undefined' || value === 'null' ? defaultRegistry : value)
    }))
  function resolvedSource(dep: LockedDependency) {
    const scope = dep.name.startsWith('@') ? dep.name.split('/')[0] : ''
    if (!/^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/.test(dep.name) ||
        !publicNpmRegistry(registry.get(scope) ?? '')) return dep
    const name = dep.name.split('/').at(-1)
    return { ...dep, source: 'configured:https://registry.npmjs.org/' + dep.name + '/-/' + name + '-' + dep.version + '.tgz' }
  }
  const eligible = new Set(unknown)
  return dependencies.map(dep => eligible.has(dep) ? resolvedSource(dep) : dep)
}

type GithubRead = (endpoint: string) => Promise<unknown>

/** Owner-configured homebase lockfile Git origins may use the host's existing
 * GitHub identity to inspect the exact repository. No token, private package
 * names or private commit hashes are sent to advisory databases. */
export async function inspectAuthorizedGitSource(source: string,
  read: GithubRead = async endpoint => JSON.parse((await execute('gh', ['api', endpoint], {
    timeout: 10_000, maxBuffer: 512 * 1024, encoding: 'utf8',
  })).stdout),
) {
  const match = /^git\+https:\/\/github\.com\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+?)(?:\.git)?(?:\?[^#]*)?#([0-9a-f]{40,64})$/i.exec(source)
  if (!match) throw Error('A pinned GitHub dependency is required')
  const [, owner, repo, revision] = match
  const fullName = owner + '/' + repo
  const api = 'repos/' + fullName
  const repository = await read(api) as { full_name?: unknown; default_branch?: unknown; private?: unknown }
  if (typeof repository.full_name !== 'string' || repository.full_name.toLowerCase() !== fullName.toLowerCase() ||
      typeof repository.default_branch !== 'string') throw Error('Authorized repository not verified')
  const [head, release] = await Promise.allSettled([
    read(api + '/commits/' + encodeURIComponent(repository.default_branch)) as Promise<{ sha?: string }>,
    read(api + '/releases/latest') as Promise<{ tag_name?: string; html_url?: string; published_at?: string }>,
  ])
  return { source, repository: 'https://github.com/' + fullName, revision,
    head: head.status === 'fulfilled' && typeof head.value.sha === 'string' ? head.value.sha : null,
    release: release.status === 'fulfilled' && typeof release.value.tag_name === 'string' ? {
      tag: release.value.tag_name, source: release.value.html_url, publishedAt: release.value.published_at,
    } : null,
    advisories: null, checkedAt: Date.now(),
  }
}
