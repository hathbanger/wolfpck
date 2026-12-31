import { GithubReadError, GithubReadLimit } from '../apps/github-read.ts'
import { promises as fs } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { parseEnv } from 'node:util'
import { checkoutHead, checkoutRemotes, githubSlug } from '../team-evidence.ts'
import { liveGithubIssues } from '../ceremony-services.ts'
import {
  environmentFacts,
  projectWebsite,
  type ProjectFact,
} from '../project-environment.ts'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { approvedRoot, allowedSources, safeFile, safeJson } from './sources.ts'
import { KitError, scrub, type Principal, type Row } from './contracts.ts'

export function checkProjectScope(p: Pack,c: Principal,input: Row,resources: Set<string>) {
  const root = storedWorkspace(p).homebase
  if (!root)
    throw new KitError('setup_required', 'Choose a homebase in Edit Pack.')
  const dir = join(root, input.directory || '.')
  if (dir !== root && !dir.startsWith(root+sep))
    throw new KitError('setup_required','Choose an accessible directory inside the Pack homebase.')
  const paths = new Set<string>()
  function check(path: string) {
    if (storedWorkspace(p).homebase !== root)
      throw new KitError(
        'stale',
        'The Pack homebase changed. Retry in the current project.',
      )
    const allowed = new Set(allowedSources(p, c).map((s) => s.id))
    for (const mount of p.rows(
      "select id,location from kit_sources where kind='disk'",
    )) {
      if (path !== mount.location && !path.startsWith(mount.location + sep))
        continue
      if (!allowed.has(mount.id))
        throw new KitError('denied','This assignment cannot access the selected project directory. Use an approved project source.','context')
      resources.add(mount.id)
    }
    paths.add(path)
  }
  check(dir)
  return {root,dir,check,paths}
}

const auditedCheckouts = (p: Pack, root: string): string[] => {
  const audit = p.rows('select report from team_audit where homebase=?', root)[0]?.report
  return audit ? JSON.parse(audit).repos.map((r: { path: string }) => r.path).filter((d: string) => d !== '.') : []
}
/** The GitHub repositories of the checkouts this agent could already name with `directory`. */
async function projectRepositories(p: Pack, root: string, check: (path: string) => void, signal: AbortSignal) {
  const found = new Set<string>()
  for (const path of ['.', ...auditedCheckouts(p, root)]) {
    const dir = path === '.' ? root : join(root, path)
    try {
      check(dir)
      if ((await approvedRoot(p, dir)) !== dir) continue
      const slug = (await checkoutRemotes(dir, signal))[0]?.github
      if (slug) found.add(slug)
    } catch {
      signal.throwIfAborted()
    }
    if (found.size > 20) break
  }
  return [...found]
}

export async function projectLookup(
  p: Pack,
  c: Principal,
  tool: 'project.context' | 'github.issues',
  input: Row,
  signal: AbortSignal,
  environment: ((root: string) => Promise<ProjectFact[]>) | undefined,
  resources: Set<string>,
  issues = liveGithubIssues,
) {
  const {root,dir,check,paths} = checkProjectScope(p,c,input,resources)
  if ((await approvedRoot(p,dir).catch(()=>null))!==dir || !(await fs.stat(dir)).isDirectory())
    throw new KitError('setup_required','Choose an accessible directory inside the Pack homebase.')
  check(dir)
  const remotes = await checkoutRemotes(dir, signal)
  const selected = input.remote
    ? remotes.find((r) => r.name === input.remote)
    : remotes[0]
  if (input.remote && !selected)
    throw new KitError(
      'setup_required',
      'Choose a configured remote returned by project.context.',
    )
  const slug = selected?.github
  if (c.telegramOwnerRepository && slug?.toLowerCase() !== c.telegramOwnerRepository)
    throw new KitError('denied','Choose the Telegram owner’s configured repository.')
  if (tool === 'github.issues') {
    const filtered = !!(input.state || input.base || input.head || input.search || input.allProjects)
    if (input.number && filtered)
      throw new KitError('failed', 'state, base, head, search and allProjects apply to lists. Leave out number, or the filters.')
    // Work limited to one repository stays there.
    if (input.allProjects && (c.care || c.telegramOwnerRepository || c.slackOperator || c.authenticatedIssue || c.issueBuild || c.batchReview || c.batchRepair || c.telegramGuestLevel))
      throw new KitError('denied', 'This assignment reads one repository. Leave out allProjects.', 'context')
    if (input.number && input.author)
      throw new KitError('failed', 'Use the author filter on a list, or supply a number to inspect its author.')
    if (!slug)
      throw new KitError(
        'setup_required',
        'No GitHub remote was found for this checkout. Use project.context to inspect repository and tracker hints.',
      )
    if (input.expectedRepository && input.expectedRepository.toLowerCase() !== slug.toLowerCase())
      throw new KitError('stale', 'This item belongs to a different GitHub repository than the Pack homebase.')
    const repositories = input.allProjects ? (await projectRepositories(p, root, check, signal)).filter((one) => one !== slug) : undefined
    let result
    try {
      result = await issues(
        slug,
        input.cursor,
        input.number,
        signal,
        input.label,
        input.kind,
        input.triage,
        input.evidence,
        input.author,
        undefined,
        input.closingPulls === true,
        filtered ? { state: input.state, base: input.base, head: input.head, search: input.search, repositories } : undefined,
      )
    } catch(e) {
      signal.throwIfAborted()
      if (e instanceof KitError) throw e
      if(e instanceof GithubReadLimit) throw Object.assign(new KitError('limited',e.message),{githubLimit:e.until})
      if(e instanceof GithubReadError) throw new KitError('failed',e.message)
      throw new KitError(
        'failed',
        (input.number
          ? 'Could not resolve #' + input.number + ' in '
          : 'Could not read ') +
          'https://github.com/' +
          slug +
          (input.number
            ? '. Check the number and gh access to this repository, then retry.'
            : '/issues. Check network access and the gh sign-in for this repository, then retry.'),
      )
    }
    if (
      !(await checkoutRemotes(dir, signal)).some(
        (r) => r.name === selected.name && r.github === slug,
      )
    )
      throw new KitError(
        'stale',
        'The Git remote changed. Retry with the current checkout.',
      )
    check(dir)
    return {
      ...result,
      repository: result.canonical,
      configuredRepository: slug,
      tracker: 'https://github.com/' + result.canonical + '/issues',
      homepage: result.homepage
        ? (projectWebsite(result.homepage) ?? null)
        : null,
      checkedAt: Date.now(),
    }
  }
  const facts = await discoverProjectFacts(
    root,
    dir,
    environment,
    check,
    signal,
  )
  for (const path of paths) check(path)
  signal.throwIfAborted()
  const checkouts = auditedCheckouts(p, root)
  return {
    directory: relative(root, dir) || '.',
    remotes: remotes.map((r) => ({
      name: r.name,
      url: r.url,
      tracker: r.github ? r.url + '/issues' : null,
    })),
    facts: facts.slice(0, 120),
    checkouts: checkouts
      .filter((d) => {
        try {
          check(join(root, d))
          return true
        } catch {
          return false
        }
      })
      .slice(0, 6),
    checkedAt: Date.now(),
  }
}

export async function discoverProjectFacts(
  root: string,
  dir: string,
  environment?: (root: string) => Promise<ProjectFact[]>,
  check: (path: string) => void = () => {},
  signal = AbortSignal.timeout(20000),
) {
  const facts: ProjectFact[] = []
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const sources = entries.filter((e) => e.isFile()).map((e) => e.name)
  function source(path: string) {
    return relative(root, join(dir, path))
  }
  function add(kind: string, value: unknown, src: string) {
    if (
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 240 &&
      scrub(value) === value
    )
      facts.push({ kind, value, source: src })
  }
  const head = await checkoutHead(dir, signal)
  if (head) {
    add('Branch', head.branch || 'Detached HEAD', 'Git checkout')
    add('Commit', head.revision, 'Git checkout')
  }
  if (sources.includes('package.json')) {
    const path = join(dir, 'package.json')
    check(path)
    const pkg = await safeJson(dir, path, 512 * 1024).catch(() => null)
    if (pkg) {
      const src = source('package.json')
      if (typeof pkg.name === 'string' && /^[@\w./-]{1,160}$/.test(pkg.name))
        add('Package', pkg.name, src)
      if (typeof pkg.homepage === 'string')
        add('Website', projectWebsite(pkg.homepage), src)
      const repo =
        typeof pkg.repository === 'string'
          ? pkg.repository
          : pkg.repository?.url
      if (typeof repo === 'string') {
        const slug =
          githubSlug(
            repo
              .replace(/^git\+/, '')
              .replace(/^github:/, 'https://github.com/'),
          ) ?? githubSlug('https://github.com/' + repo)
        if (slug) add('Repository hint', 'https://github.com/' + slug, src)
      }
      const bugs = typeof pkg.bugs === 'string' ? pkg.bugs : pkg.bugs?.url
      if (
        typeof bugs === 'string' &&
        /^https:\/\/[a-zA-Z0-9.-]+\/[\w./-]+$/.test(bugs)
      )
        add('Tracker hint', bugs, src)
    }
  }
  const envFiles = sources
    .filter((n) => /^\.env(?:\.[\w-]+){0,3}$/.test(n))
    .sort()
  for (const name of envFiles.slice(0, 24)) {
    const path = join(dir, name)
    check(path)
    const f = await safeFile(dir, path, 128 * 1024).catch(() => null)
    if (f) facts.push(...environmentFacts(parseEnv(f.body), source(name)))
  }
  if (environment) facts.push(...(await environment(root)))
  const configs = sources.filter((n) =>
    /^(?:fly(?:\.[\w-]+)?\.toml|railway\.(?:json|toml)|vercel\.json|netlify\.toml|wrangler\.(?:toml|jsonc?)|compose\.ya?ml|Dockerfile)$/.test(
      n,
    ),
  )
  for (const name of configs) {
    check(join(dir, name))
    add('Deployment configuration', source(name), source(name))
    if (/^fly.*\.toml$/.test(name)) {
      const f = await safeFile(dir, join(dir, name)).catch(() => null)
      const app = /^\s*app\s*=\s*["']([a-z\d-]{1,63})["']/im.exec(
        f?.body || '',
      )?.[1]
      if (app) {
        add('Fly app', app, source(name))
        add('Deployment URL hint', 'https://' + app + '.fly.dev', source(name))
      }
    }
  }
  return facts.slice(0, 120)
}
