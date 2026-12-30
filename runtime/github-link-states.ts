import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { ghBin, environment } from './toolkit/github-repository.ts'
import { checkoutRemotes } from './team-evidence.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'

type Status = {
  state: 'Open' | 'Closed' | 'Merged' | 'Draft' | 'Unavailable'
  checked: number
  kind?: string
}
const cached = new WeakMap<Pack, Map<string, Status>>()
const exec = promisify(execFile)
const ttl = 10 * 60_000
// An open pull request leaves draft, merges or closes at any moment. Reads without a sign-in are rationed, so those keep.
const openTtl = 45_000
const keepFor = (status: Status, signedIn: boolean) =>
  status.state === 'Unavailable' ? 120_000 : signedIn && ['Open', 'Draft'].includes(status.state) ? openTtl : ttl
// Other repositories can expose public status without presenting the Mac’s GitHub credentials.
let publicWindow = 0,
  publicReads = 0,
  publicBackoff = 0
async function publicStatus(
  ref: NonNullable<ReturnType<typeof githubItemLink>>,
) {
  const now = Date.now()
  if (now - publicWindow >= 3600000) {
    publicWindow = now
    publicReads = 0
  }
  if (publicBackoff > now || publicReads >= 24) return
  publicReads++
  try {
    const endpoint = ref.kind === 'PR' ? 'pulls' : 'issues'
    const response = await fetch(
      'https://api.github.com/repos/' +
        ref.repo +
        '/' +
        endpoint +
        '/' +
        ref.number,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Wolfpack-desktop',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(3500),
      },
    )
    if (response.status === 403 || response.status === 429)
      publicBackoff = now + 600000
    if (!response.ok) return
    const item = await response.json()
    if (item.number !== ref.number) return
    return {
      __typename:
        ref.kind === 'PR' || item.pull_request ? 'PullRequest' : 'Issue',
      state:
        item.merged_at || item.pull_request?.merged_at
          ? 'MERGED'
          : String(item.state).toUpperCase(),
      isDraft: item.draft,
    }
  } catch {
    return
  }
}
export async function cachedGithubLinkStates(p: Pack, urls: string[]) {
  const cache = cached.get(p)
  if (!cache) return {}
  const {homebase} = storedWorkspace(p)
  const now = Date.now()
  const result: Record<string,Status> = {}
  for (const url of urls) {
    const hit = cache.get(homebase+' '+url)
    if (hit && now-hit.checked<ttl) result[url] = hit
  }
  return result
}
const askGithub = async (query: string) =>
  (
    await exec(await ghBin(), ['api', 'graphql', '-f', 'query=' + query], {
      env: environment(),
      timeout: 8000,
      maxBuffer: 200000,
    })
  ).stdout
export async function githubLinkStates(p: Pack, input: unknown, ask = askGithub) {
  const urls = z.array(z.string().max(500)).max(32).parse(input)
  const refs = urls.map(githubItemLink).filter((r) => r !== undefined)
  const cache = cached.get(p) ?? new Map<string, Status>()
  cached.set(p, cache)
  const result: Record<string, Status> = {}
  const now = Date.now(),
    { homebase } = storedWorkspace(p)
  const allowed = new Set(
    p
      .rows(
        "select lower(json_extract(r.value,'$.github.repo')) repo from team_audit a,json_each(a.report,'$.repos') r where a.homebase=?",
        homebase,
      )
      .map((r) => r.repo),
  )
  if (homebase)
    for (const remote of await checkoutRemotes(
      homebase,
      AbortSignal.timeout(4000),
    ).catch(() => []))
      if (remote.github) allowed.add(remote.github.toLowerCase())
  const pending = refs.filter((r) => {
    const hit = cache.get(homebase + ' ' + r.url)
    if (hit && now - hit.checked < keepFor(hit, allowed.has(r.repo))) {
      result[r.url] = hit
      return false
    }
    return true
  })
  if (!pending.length) return result
  const local = pending.filter((r) => allowed.has(r.repo))
  let data: Record<string, any> = {}
  if (local.length) {
    const fields = local.map((r, i) => {
      const [owner, repo] = r.repo.split('/')
      return (
        'r' +
        i +
        ':repository(owner:' +
        JSON.stringify(owner) +
        ',name:' +
        JSON.stringify(repo) +
        '){item:issueOrPullRequest(number:' +
        r.number +
        '){__typename ... on Issue{state} ... on PullRequest{state isDraft}}}'
      )
    })
    try {
      data = JSON.parse(await ask('query {' + fields.join(' ') + '}')).data ?? {}
    } catch (e) {
      try {
        data = JSON.parse(String((e as { stdout?: string }).stdout)).data ?? {}
      } catch {}
    }
  }
  const publicItems = new Map<string, any>()
  const external = pending.filter((r) => !allowed.has(r.repo))
  for (let i = 0; i < external.length; i += 4) {
    const batch = external.slice(i, i + 4)
    await Promise.all(
      batch.map(async (ref) =>
        publicItems.set(ref.url, await publicStatus(ref)),
      ),
    )
  }
  for (const r of pending) {
    const item = publicItems.get(r.url) ?? data['r' + local.indexOf(r)]?.item
    const state =
      item?.state === 'OPEN'
        ? item.isDraft
          ? 'Draft'
          : 'Open'
        : item?.state === 'CLOSED'
          ? 'Closed'
          : item?.state === 'MERGED'
            ? 'Merged'
            : 'Unavailable'
    const status: Status = {
      state,
      checked: now,
      kind:
        item?.__typename === 'PullRequest'
          ? 'PR'
          : item?.__typename === 'Issue'
            ? 'Issue'
            : r.kind,
    }
    result[r.url] = status
    if (cache.size >= 1024) cache.delete(cache.keys().next().value!)
    cache.set(homebase + ' ' + r.url, status)
  }
  return result
}
