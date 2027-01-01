import { issueEvidence } from './apps/issue-presentation.ts'
import { githubAuthor, githubAuthorFilter } from './toolkit/github-author.ts'
import { githubRead } from './apps/github-read.ts'
import { githubReads } from './toolkit/github-cache.ts'
import { githubBody, noteRefusal } from './toolkit/github-limit.ts'
import { checkEvidence, checkIdentityFields, reviewEvidence, feedbackNote } from './apps/pr-observation.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { safeFile, safeJson } from './toolkit/sources.ts'
import { KitError, scrub } from './toolkit/contracts.ts'
import { wholeName } from './credential-redaction.ts'
import { externalEvidenceUrl, githubItemLink } from './toolkit/evidence-url.ts'
import type { AuditRepo } from './team-evidence.ts'
import { homeClosingIssue, homeClosingIssueFields } from './toolkit/evidence-url.ts'

import { hostPathExecutable } from './toolkit/host-executable.ts'

const execute = promisify(execFile)
export async function cli(
  name: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw Error('Invalid CLI name')
  const fallback = process.platform === 'darwin'
    ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map((bin) => join(bin, name))
    : []
  const path = hostPathExecutable([name], [cwd], fallback)
  if (!path) throw Error(`CLI unavailable: install ${name} on the trusted host PATH.`)
  const graphql=name==='gh' && args[0]==='api' && args.includes('graphql')
  const env = {
    HOME: userInfo().homedir,
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    CI: '1',
    NO_COLOR: '1',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    FLY_NO_UPDATE_CHECK: '1',
  }
  // Pages that gh joins into one list have no headers of their own.
  const headers=name==='gh' && args[0]==='api' && !args.includes('--paginate')
  const run=(extra: string[] = [])=>execute(path, headers?[...args,'--include',...extra]:args, {
    cwd,
    signal,
    timeout: graphql ? 25000 : 10000,
    maxBuffer: 6 * 1024 ** 2,
    env,
  })
  if (graphql) return githubRead(signal,async()=>(await run()).stdout,args.some(arg => /^query=\s*query\b/.test(arg)))
  const plain = headers && args.length===4 && args[1]==='--hostname' ? args[3] : undefined
  const body = plain ? githubReads(env)(plain,async (extra)=>(await run(extra)).stdout) :
    run().then(({stdout}) => headers ? githubBody(stdout,env) : stdout)
  return JSON.parse(await body.catch(async (error) => {
    if (name==='gh' && !signal.aborted) await noteRefusal(path,env,error)
    throw error
  }))
}
const clean = (v: unknown) =>
  typeof v === 'string'
    ? scrub(v)
        .replace(/[\x00-\x1f]/g, ' ')
        .slice(0, 140)
    : ''
function nodes(v: any): any[] {
  return Array.isArray(v) ? v : (v?.edges ?? []).map((e: any) => e.node)
}
export type Deployment = {
  provider: 'Railway' | 'Fly'
  source: string
  state: 'connected' | 'partial' | 'setup required'
  detail: string
  records: string[]
  issue?: string
}
// A deleted environment can invalidate status while the linked project is still accessible.
// Match the owner's exact directory-to-project ID before returning any project metadata.
async function railwayProject(root: string, cwd: string, signal: AbortSignal) {
  const configDir = join(userInfo().homedir, '.railway')
  const links = (
    await safeJson(configDir, join(configDir, 'config.json'), 2 * 1024 ** 2)
  ).projects
  let dir = cwd
  let id: string | undefined
  while (dir === root || dir.startsWith(root + '/')) {
    const entry = links?.[dir]
    if (entry?.projectPath === dir && typeof entry.project === 'string') {
      id = entry.project
      break
    }
    if (dir === root) break
    dir = dirname(dir)
  }
  if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return
  const projects = await cli(
    'railway',
    ['project', 'list', '--json'],
    cwd,
    signal,
  )
  const project = nodes(projects).find((p) => p.id === id && !p.deletedAt)
  if (!project) return
  return {
    name: clean(project.name),
    records: [
      ...nodes(project.services).map((s) => 'Service ' + clean(s.name)),
      ...nodes(project.environments)
        .filter((e) => e.canAccess !== false)
        .map((e) => 'Environment ' + clean(e.name)),
    ],
  }
}
export async function deploymentContext(
  root: string,
  files: string[],
  signal: AbortSignal,
  storedRailway?: () => Promise<{ id: string; status: string; createdAt: string }[]>,
): Promise<Deployment[]> {
  const out: Deployment[] = []
  const railwayFiles = files.filter((f) =>
    /^railway\.(json|toml)$/i.test(basename(f)),
  )
  const flyFiles = files.filter((f) =>
    /^fly(?:\.[\w-]+)?\.toml$/i.test(basename(f)),
  )
  let railway: Deployment = {
    provider: 'Railway', source: '.', state: 'setup required', records: [],
    detail: 'Link this homebase with railway link and sign in with railway login.',
  }
  if (storedRailway) {
    railway.source = 'Pack toolkit'
    railway.detail = 'Connect a Railway project token for this project and environment in Toolkit settings.'
    try {
      const records = await storedRailway()
      railway.state = 'connected'
      railway.detail = 'Pack-authorized Railway project and environment'
      railway.records = records.map(d => [d.id, d.status, d.createdAt].join(' · '))
    } catch {
      signal.throwIfAborted()
    }
  }
  // Railway links can exist only in the owner's CLI configuration.
  const roots = [...new Set(['.', ...railwayFiles.map(dirname)])]
  for (const dir of storedRailway ? [] : roots.slice(0, 8)) {
    signal.throwIfAborted()
    try {
      const cwd = join(root, dir)
      if ((await fs.realpath(cwd)) !== cwd && dir !== '.') continue
      const project = await cli('railway', ['status', '--json'], cwd, signal)
      const name = clean(project.name ?? project.project?.name)
      if (!name) continue
      const records = [
        ...nodes(project.services).map((s) => 'Service ' + clean(s.name)),
        ...nodes(project.environments).map(
          (e) => 'Environment ' + clean(e.name),
        ),
      ]
      railway = {
        provider: 'Railway',
        source: dir,
        state: 'connected',
        detail: name,
        records: records.slice(0, 80),
      }
      try {
        const deployments = await cli(
          'railway',
          ['deployment', 'list', '--limit', '12', '--json'],
          cwd,
          signal,
        )
        for (const d of nodes(deployments))
          railway.records.push(
            [clean(d.id), clean(d.status), clean(d.createdAt)]
              .filter(Boolean)
              .join(' · '),
          )
      } catch {
        signal.throwIfAborted()
      }
      break
    } catch (e) {
      signal.throwIfAborted()
      if (
        /environment is deleted/i.test(
          String((e as { stderr?: string }).stderr),
        )
      ) {
        const issue =
          'The linked environment was deleted. Select a current environment with railway environment to read deployment history.'
        railway.detail = issue
        try {
          const project = await railwayProject(root, join(root, dir), signal)
          if (project) {
            railway = {
              provider: 'Railway',
              source: dir,
              state: 'partial',
              detail: project.name,
              records: project.records,
              issue,
            }
            break
          }
        } catch {
          signal.throwIfAborted()
        }
      }
    }
  }
  out.push(railway)
  const apps = new Set<string>()
  for (const file of flyFiles.slice(0, 12)) {
    signal.throwIfAborted()
    let app = ''
    try {
      app =
        /^\s*app\s*=\s*["']([a-z0-9][a-z0-9-]{0,62})["']/m.exec(
          (await safeFile(root, join(root, file))).body,
        )?.[1] ?? ''
    } catch {}
    if (!app || apps.has(app)) continue
    apps.add(app)
    try {
      const s = await cli(
        'flyctl',
        ['status', '--app', app, '--json'],
        '/',
        signal,
      )
      out.push({
        provider: 'Fly',
        source: file,
        state: 'connected',
        detail: app,
        records: nodes(s.Machines ?? s.machines)
          .slice(0, 40)
          .map((m) =>
            [
              clean(m.id ?? m.ID),
              clean(m.state ?? m.State),
              clean(m.region ?? m.Region),
            ]
              .filter(Boolean)
              .join(' · '),
          ),
      })
    } catch {
      signal.throwIfAborted()
      out.push({
        provider: 'Fly',
        source: file,
        state: 'setup required',
        detail: 'Check fly auth login and access to ' + app + '.',
        records: [],
      })
    }
  }
  if (!apps.size)
    out.push({
      provider: 'Fly',
      source: '.',
      state: 'setup required',
      detail: 'No Fly app found in a project fly.toml.',
      records: [],
    })
  return out
}

// Read-only issue/PR inspection is restricted to the GitHub remotes from this audit.
export async function githubLookup(
  repos: AuditRepo[],
  source: string,
  query: string,
  offset: number,
  signal: AbortSignal,
) {
  const repo = repos.find((r) => r.github?.repo === source)?.github
  if (!repo)
    return {
      issue: 'Choose an observed GitHub remote.',
      remotes: repos.flatMap((r) => (r.github ? [r.github.repo] : [])),
    }
  const number = /^#?([1-9]\d{0,8})$/.exec(query)?.[1]
  try {
    const keywords =
      !number &&
      query
        .match(/[\p{L}\p{N}_-]+/gu)
        ?.slice(0, 10)
        .join(' ')
    const route = keywords
      ? 'search/issues?' +
        new URLSearchParams({
          q: 'repo:' + repo.repo + ' ' + keywords,
          per_page: '20',
          page: String(1 + Math.floor(offset / 20)),
        })
      : 'repos/' +
        repo.repo +
        '/issues' +
        (number
          ? '/' + number
          : '?state=open&per_page=20&page=' + (1 + Math.floor(offset / 20)))
    const data = await cli(
      'gh',
      ['api', '--hostname', 'github.com', route],
      '/',
      signal,
    )
    const items = keywords
      ? (data.items ?? []).filter(
          (i: { repository_url?: string }) =>
            i.repository_url?.toLowerCase() ===
            'https://api.github.com/repos/' + repo.repo.toLowerCase(),
        )
      : Array.isArray(data)
        ? data
        : [data]
    return items.map((i: any) => ({
      ref: repo.repo + '#' + i.number,
      kind: i.pull_request ? 'PR' : 'Issue',
      author: githubAuthor(i.user),
      title: clean(i.title),
      state: clean(i.state),
      labels: (i.labels ?? []).slice(0, 6).map((l: any) => clean(l.name)),
      ...(number
        ? { excerpt: scrub(String(i.body ?? '')).slice(0, 4000) }
        : {}),
    }))
  } catch {
    signal.throwIfAborted()
    return {
      detail:
        'Live GitHub read unavailable. Indexed issue and PR titles follow.',
      items: repo.items.filter((i) => !number || i.number === Number(number)),
    }
  }
}

export async function deploymentLookup(
  root: string,
  connections: Deployment[],
  source: string,
  query: string,
  signal: AbortSignal,
) {
  const d = connections.find(
    (c) =>
      c.state === 'connected' &&
      (source === c.provider || source === c.provider + ':' + c.detail),
  )
  if (!d || !query) return connections
  try {
    if (d.provider === 'Fly') {
      const releases = await cli(
        'flyctl',
        ['releases', '--app', d.detail, '--json'],
        '/',
        signal,
      )
      return nodes(releases)
        .slice(0, 30)
        .map((r: any) => ({
          version: r.Version ?? r.version,
          status: clean(r.Status ?? r.status),
          date: clean(r.CreatedAt ?? r.created_at),
        }))
    }
    if (!d.records.includes('Service ' + query))
      return { services: d.records.filter((r) => r.startsWith('Service ')) }
    const result = await cli(
      'railway',
      ['deployment', 'list', '--service', query, '--limit', '20', '--json'],
      join(root, d.source),
      signal,
    )
    return nodes(result).map((r) => ({
      id: clean(r.id),
      status: clean(r.status),
      created: clean(r.createdAt),
    }))
  } catch {
    signal.throwIfAborted()
    return { issue: 'Detailed deployment history is unavailable.', observed: d }
  }
}

// Keep references beyond the preview of the PR body. Sentry short IDs use
// alphanumeric suffixes, including all-letter values.
export function pullIssueReferences(body: string) {
  const references = scrub(body).match(/https:\/\/[a-z0-9-]+\.sentry\.io\/issues\/\d+\/?|(?<![\w-])[A-Z][A-Z0-9_-]{0,60}-[A-Z0-9]{1,16}(?![\w-])/g)
  return [...new Set(references)].slice(0,100)
}
// Fill the two presentation fields missing in watches saved by older releases.
export async function githubWatchFacts(repo: string, numbers: number[], signal: AbortSignal) {
  if (!numbers.length || numbers.length > 50 || !numbers.every(n => Number.isSafeInteger(n) && n > 0))
    throw Error('Invalid pull request batch.')
  const [owner, name] = repo.split('/')
  const fields = numbers.map(n => 'pr' + n + ':pullRequest(number:' + n + '){id number url baseRefName totalCommentsCount}')
  const query = 'query($o:String!,$r:String!){repository(owner:$o,name:$r){' + fields.join(' ') + '}}'
  const response = await cli('gh',['api','--hostname','github.com','graphql','-f','query=' + query,'-f','o=' + owner,'-f','r=' + name],'/',signal)
  return Object.values(response.data?.repository ?? {}) as Record<string,any>[]
}
export type GithubListFilter = {
  state?: 'open' | 'closed' | 'merged' | 'all'
  base?: string
  head?: string
  search?: string
  /** Other repositories to search beside this one. The caller checks that the agent may read each. */
  repositories?: string[]
}
// These would widen a search past the repositories the caller chose.
const repositoryQualifier = /(?:^|[^\w])(?:repo|org|user|owner|enterprise)\s*:/i
// Like gh, closed includes merged. Each row says which it is.
const listStates = { open: ['OPEN'], closed: ['CLOSED', 'MERGED'], merged: ['MERGED'], all: ['OPEN', 'CLOSED', 'MERGED'] }
// The words go inside one pair of brackets, so they must not close it early and search on outside it.
function balanced(words: string) {
  const bare = words.replace(/"[^"]*"/g, '')
  let depth = 0
  for (const one of bare) if ((depth += one === '(' ? 1 : one === ')' ? -1 : 0) < 0) return false
  return !depth && !bare.includes('"')
}
const searchStates = { open: ['is:open'], closed: ['is:closed'], merged: ['is:merged'], all: [] as string[] }

export async function liveGithubIssues(
  repo: string,
  cursor: string | undefined,
  number: number | undefined,
  signal: AbortSignal,
  label?: string,
  kind: 'issue' | 'pull_request' = 'issue',
  triage = false,
  evidence = false,
  author?: string,
  run = cli,
  closingPulls = false,
  filter?: GithubListFilter,
) {
  // The caller resolves repo from a live, validated checkout. The worker cannot supply an API route.
  const [owner, name] = repo.split('/')
  const pulls = kind === 'pull_request'
  if (filter && (number || triage)) throw new KitError('failed', 'List filters do not apply to a number or to triage.')
  if (filter && !pulls && (filter.base || filter.head || filter.state === 'merged'))
    throw new KitError('failed', 'Merged state, base and head apply to pull requests. Add kind=pull_request.')
  if (filter?.search && repositoryQualifier.test(filter.search))
    throw new KitError('failed', 'Leave repository, organization and user qualifiers out of search. Use directory for another project, or allProjects to search every project.')
  if (filter?.search && !balanced(filter.search))
    throw new KitError('failed', 'Close every bracket and quote in search.')
  const state = filter?.state ?? 'open'
  const queue = triage && kind === 'issue' && !number
  const dependencies = queue && closingPulls
  const fields = 'id number title updatedAt author{login __typename} ' + (queue
    ? 'labels(first:40){nodes{name}}'+(evidence||closingPulls?' body':'')
    : filter
    ? 'createdAt labels(first:5){nodes{name}}' + (pulls ? ' isDraft headRefName headRefOid mergedAt reviewDecision' : ' closedAt') +
      (pulls && state === 'open' ? ' mergeable commits(last:1){nodes{commit{statusCheckRollup{state}}}}' : '')
    : 'body labels(first:5){nodes{name}}')
  const queueFields = queue ? 'assignees(first:1){totalCount} closedByPullRequestsReferences(first:' +
    (evidence
      ? '3){totalCount nodes{url state isDraft reviewDecision mergeable mergeStateStatus commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}'
      : closingPulls ? '20){totalCount nodes{url baseRefName state}}' : '1){totalCount}') +
    (dependencies ? ' blockedBy(first:20){totalCount nodes{number state repository{nameWithOwner}}}' +
      ' issueDependenciesSummary{blockedBy totalBlockedBy}' +
      ' subIssues(first:20){totalCount nodes{url state}} subIssuesSummary{total completed}' : '') : ''
  const listing = kind === 'pull_request' ? 'pullRequests' : 'issues'
  const noteFields = 'id url createdAt viewerDidAuthor author{login}'
  const threadFields = 'isResolved isOutdated latest:comments(last:1){nodes{'+noteFields+'}}' + (number && evidence ? ' id path line originalLine comments(first:1){nodes{url author{login} body bodyText}}' : '')
  const required = ' isRequired(pullRequestNumber:$n)'
  const checkFields = '... on CheckRun{name status conclusion '+checkIdentityFields + required + (evidence ? ' detailsUrl' : '') + '} ... on StatusContext{context createdAt state' + required + (evidence ? ' targetUrl' : '') + '}'
  const prFacts = 'baseRefName totalCommentsCount'
  const discussion = 'comments(last:1){totalCount nodes{'+noteFields+'}} assignees(first:20){nodes{login}}'
  const issueDiscussion = evidence ? 'recentIssueComments:comments(last:5){nodes{'+noteFields+' bodyText}}' : ''
  if (number && author) throw Error('The author filter applies to lists.')
  // GitHub knows @me as the signed-in account.
  const mine = author?.trim().toLowerCase() === '@me'
  const authorLogin = author && (mine ? '@me' : githubAuthorFilter(author))
  const elsewhere = filter?.repositories ?? []
  // A plain listing is exact and complete. GitHub's search lags behind it and stops at 1,000 results.
  const qualifiers = (authorLogin || filter?.search || elsewhere.length) && [
    pulls ? 'is:pr' : 'is:issue', ...searchStates[state],
    ...(authorLogin ? ['author:' + authorLogin] : []),
    ...(filter?.base ? ['base:' + filter.base] : []), ...(filter?.head ? ['head:' + filter.head] : []),
    ...(label ? ['label:' + JSON.stringify(label)] : []), ...(filter?.search ? ['(' + filter.search + ')'] : []), 'sort:updated-desc',
  ].join(' ')
  const pageSize = queue || filter ? 50 : 12
  const states = listStates[state].filter(one => pulls || one !== 'MERGED').join(',')
  const query = number
    ? `query($o:String!,$r:String!,$n:Int!) {
        repository(owner:$o,name:$r) {
          id nameWithOwner homepageUrl
          item:issueOrPullRequest(number:$n) {
            __typename
            ... on Issue {
              state ${fields} ${discussion} ${issueDiscussion}
              closedByPullRequestsReferences(first:20,includeClosedPrs:true){nodes{number state}}
            }
            ... on PullRequest {
              prState:state ${prFacts} ${fields} ${discussion} reviews(last:1){totalCount nodes{${noteFields} state body}}
              reviewDecision mergeable isDraft headRefOid baseRef{target{oid}} ${homeClosingIssueFields}
              reviewThreads(first:100){pageInfo{hasNextPage endCursor} nodes{${threadFields}}}
              commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:25){pageInfo{hasNextPage endCursor}
                nodes{${checkFields}}
              }}}}}
            }
          }
        }
      }`
    : qualifiers
    ? `query($o:String!,$r:String!,$c:String,$q:String!){
        repository(owner:$o,name:$r){id nameWithOwner homepageUrl}
        matches:search(type:${filter ? 'ISSUE_ADVANCED' : 'ISSUE'},query:$q,first:${pageSize},after:$c){
          totalCount:issueCount pageInfo{hasNextPage endCursor}
          nodes{__typename ... on ${kind === 'pull_request' ? 'PullRequest' : 'Issue'}{repository{id nameWithOwner} state ${fields} ${kind === 'pull_request' ? prFacts : ''} ${queueFields}}}
        }}`
    : `query($o:String!,$r:String!,$c:String${label ? ',$l:String!' : ''}${filter?.base ? ',$b:String!' : ''}${filter?.head ? ',$h:String!' : ''}){repository(owner:$o,name:$r){nameWithOwner homepageUrl issues:${listing}(states:[${states}],first:${pageSize},after:$c,${label ? 'labels:[$l],' : ''}${filter?.base ? 'baseRefName:$b,' : ''}${filter?.head ? 'headRefName:$h,' : ''}orderBy:{field:UPDATED_AT,direction:DESC}){totalCount pageInfo{hasNextPage endCursor} nodes{__typename state ${fields} ${kind === 'pull_request' ? prFacts : ''} ${queueFields}}}}}`
  // A project this GitHub account cannot see is reported instead of failing the search of the others.
  const others = (await Promise.all(elsewhere.map(async slug => {
    const [o, r] = slug.split('/')
    const found = await run('gh', ['api', '--hostname', 'github.com', 'graphql', '-f',
      'query=query($o:String!,$r:String!){repository(owner:$o,name:$r){id nameWithOwner}}', '-f', 'o=' + o, '-f', 'r=' + r], '/', signal)
      .then(answer => answer.data?.repository, () => undefined)
    signal.throwIfAborted()
    return { slug, id: found?.id as string | undefined, name: found?.nameWithOwner as string | undefined }
  })))
  const readable = others.filter(other => other.id && other.name)
  const fetchPage = (searchRepo: string) => run(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      'graphql',
      '-f',
      'query=' + query,
      '-f',
      'o=' + owner,
      '-f',
      'r=' + name,
      ...(number
        ? ['-F', 'n=' + number]
        : [
            ...(cursor ? ['-f', 'c=' + cursor] : []),
            ...(qualifiers ? ['-f', 'q=' + (readable.length ? '(' + [searchRepo, ...readable.map(other => other.name)].map(one => 'repo:' + one).join(' OR ') + ')' : 'repo:' + searchRepo) + ' ' + qualifiers] : [
              ...(label ? ['-f', 'l=' + label] : []),
              ...(filter?.base ? ['-f', 'b=' + filter.base] : []),
              ...(filter?.head ? ['-f', 'h=' + filter.head] : []),
            ]),
          ]),
    ],
    '/',
    signal,
  )
  let raw = await fetchPage(repo)
  // GitHub resolves renamed remotes. Search by the canonical name as well.
  const newName = raw.data?.repository?.nameWithOwner
  if (qualifiers && typeof newName === 'string' && newName.toLowerCase() !== repo.toLowerCase())
    raw = await fetchPage(newName)
  if(raw.errors?.length)throw Error('Incomplete GitHub response.')
  const r = raw.data?.repository
  const page = qualifiers ? raw.data?.matches : r?.issues
  if (!r || (!number && !Array.isArray(page?.nodes)))
    throw Error('Issue tracker unavailable')
  if (qualifiers && page.nodes.some((i: any) => {
    const actor = githubAuthor(i?.author)
    return !r.id || ![r.id, ...readable.map(other => other.id)].includes(i?.repository?.id) || !listStates[state].includes(i.state) ||
      // A coding agent's pull request also matches the person who asked for it. Its row names the agent.
      !!authorLogin && !mine && (!actor || (actor.type !== 'Bot' || authorLogin.startsWith('app/')) &&
        (actor.type === 'Bot' ? 'app/' : '') + actor.login.toLowerCase() !== authorLogin)
  })) throw new KitError('stale', 'GitHub search and the current item metadata disagree. Retry the ' + (authorLogin ? 'author ' : '') + 'search.')
  const canonical =
    typeof r.nameWithOwner === 'string' &&
    /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(r.nameWithOwner)
      ? r.nameWithOwner
      : repo
  let prEvidence: Record<string,unknown>|undefined
  if(r.item?.__typename==='PullRequest'){
    const pr=r.item
    const review=await reviewEvidence(pr,async(cursor)=>{
      const page=await run('gh',['api','--hostname','github.com','graphql','-f','query=query($id:ID!,$c:String!){node(id:$id){... on PullRequest{id headRefOid reviewThreads(first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{'+threadFields+'}}}}}','-f','id='+pr.id,'-f','c='+cursor],'/',signal)
      if(page.errors?.length||!page.data?.node)throw Error('Incomplete GitHub review page.')
      return page.data.node
    }, evidence)
    const commit=pr.commits?.nodes?.[0]?.commit
    const contexts=commit?.statusCheckRollup?.contexts
    if(contexts && commit.oid===pr.headRefOid){
      for(let i=1;i<40&&contexts.pageInfo?.hasNextPage&&contexts.pageInfo.endCursor;i++){
        const page=await run('gh',['api','--hostname','github.com','graphql','-f','query=query($id:ID!,$c:String!,$n:Int!){node(id:$id){... on PullRequest{id headRefOid commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:25,after:$c){pageInfo{hasNextPage endCursor} nodes{'+checkFields+'}}}}}}}}}','-f','id='+pr.id,'-f','c='+contexts.pageInfo.endCursor,'-F','n='+number],'/',signal)
        const cursorCommit=page.data?.node?.commits?.nodes?.[0]?.commit
        const next=cursorCommit?.statusCheckRollup?.contexts
        if(page.errors?.length||page.data?.node?.id!==pr.id||page.data.node.headRefOid!==pr.headRefOid||cursorCommit?.oid!==pr.headRefOid||!Array.isArray(next?.nodes))throw Error('Check pagination changed. Retry the current head.')
        contexts.nodes.push(...next.nodes);contexts.pageInfo=next.pageInfo
      }
    }
    const ci=checkEvidence(pr)
    prEvidence={...ci,...review,coverage:ci.coverage+' · '+review.threadCoverage}
  }
  const items = number ? (r.item ? [r.item] : []) : page.nodes
  const searchUrl = qualifiers && !elsewhere.length
    ? 'https://github.com/' + canonical + (pulls ? '/pulls?' : '/issues?') + new URLSearchParams({q:qualifiers}) : undefined
  return {
    canonical,
    homepage: r.homepageUrl as string | null,
    ...(searchUrl && externalEvidenceUrl(searchUrl) && { searchUrl }),
    ...(filter && {
      leftOut: 'Rows do not include ' + (pulls ? 'files, line counts, commits, ' + (state === 'open' ? 'whether GitHub is ready to merge, ' : 'checks, ') + 'who merged it, ' : '') +
        'comments, reviews or text.' + (pulls && page?.nodes.some((i: any) => i.headRefName && !wholeName(i.headRefName))
          ? ' A headBranch of null means the branch name looks like a credential.' : '') + ' If you need one of these, read that item with number and evidence=true, and say so if it is still missing.',
    }),
    ...(elsewhere.length && {
      searched: [canonical, ...readable.map(other => other.name!)],
      unread: others.filter(other => !readable.includes(other)).map(other => other.slug),
    }),
    total: number ? null : (page.totalCount as number),
    next:
      number || !page.pageInfo.hasNextPage
        ? null
        : (page.pageInfo.endCursor as string),
    issues: items.map((i: any) => ({
      number: i.number,providerId:i.id,
      author: githubAuthor(i.author),
      ...(typeof i.baseRefName === 'string' && {baseBranch: i.baseRefName}),
      ...(number && evidence && i.__typename === 'Issue' && {
        recentComments: nodes(i.recentIssueComments?.nodes).slice(-5).flatMap(note => {
          const metadata = feedbackNote(note)
          const parent = githubItemLink(metadata?.url)
          if (!metadata || parent?.kind !== 'Issue' || parent.repo !== canonical.toLowerCase() ||
            parent.number !== number || !/#issuecomment-[1-9]\d*$/.test(metadata.url) ||
            typeof note.bodyText !== 'string') return []
          const excerpt = scrub(note.bodyText).replace(/[\x00-\x08\x0b-\x1f]/g, ' ').trim().slice(0, 1200)
          return excerpt ? [{...metadata, excerpt}] : []
        }),
      }),
      ...(Number.isSafeInteger(i.totalCommentsCount) && {totalComments: i.totalCommentsCount}),
      title: clean(i.title),
      kind: i.__typename === 'PullRequest' ? 'pull_request' : 'issue',
      ...(number && i.__typename === 'PullRequest' && i.headRepository?.id !== r.id && { fork: true }),
      state: clean(i.prState ?? i.state),
      url:
        'https://github.com/' +
        (elsewhere.length ? i.repository.nameWithOwner : canonical) +
        (i.__typename === 'PullRequest' ? '/pull/' : '/issues/') +
        i.number,
      updated: clean(i.updatedAt),
      ...(filter && { created: clean(i.createdAt) }),
      ...(filter && pulls && { draft: i.isDraft === true, headBranch: wholeName(i.headRefName) ?? null, head: clean(i.headRefOid),
        ...(i.mergedAt && { merged: clean(i.mergedAt) }), ...(i.reviewDecision && { review: clean(i.reviewDecision) }),
        ...(state === 'open' && { mergeable: clean(i.mergeable), checks: clean(i.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? 'NONE') }) }),
      ...(filter && !pulls && i.closedAt && { closed: clean(i.closedAt) }),
      ...(dependencies && { dependencies: {
        total: Number.isSafeInteger(i.blockedBy?.totalCount) ? i.blockedBy.totalCount : null,
        ...(i.issueDependenciesSummary && {open:i.issueDependenciesSummary.blockedBy,totalReported:i.issueDependenciesSummary.totalBlockedBy}),
        items: nodes(i.blockedBy?.nodes).flatMap(item => {
          const repo = item?.repository?.nameWithOwner
          const link = typeof repo === 'string' && Number.isSafeInteger(item.number)
            ? githubItemLink(`https://github.com/${repo}/issues/${item.number}`) : undefined
          if (link?.kind !== 'Issue' || !['OPEN','CLOSED'].includes(item.state)) return []
          return [{ url:link.url, state:item.state }]
        }),
      } }),
      ...(dependencies && {subIssues: {
        total: Number.isSafeInteger(i.subIssues?.totalCount) ? i.subIssues.totalCount : null,
        ...(i.subIssuesSummary && {
          totalReported:i.subIssuesSummary.total,
          open:i.subIssuesSummary.total - i.subIssuesSummary.completed,
        }),
        items: nodes(i.subIssues?.nodes).flatMap(item => {
          const link = githubItemLink(item?.url)
          return link?.kind === 'Issue' && ['OPEN','CLOSED'].includes(item.state)
            ? [{url:link.url,state:item.state}] : []
        }),
      }}),
      ...(queue && {
        triage: {
          assignees: i.assignees?.totalCount ?? null,
          closingPRs: i.closedByPullRequestsReferences?.totalCount ?? null,
          ...(closingPulls && {closingPulls: nodes(i.closedByPullRequestsReferences?.nodes).map((pr:any)=>({url:pr.url,base:pr.baseRefName,state:pr.state}))}),
          ...(evidence && {pullStatus: nodes(i.closedByPullRequestsReferences?.nodes).filter(pr => pr.state === 'OPEN' && typeof pr.url === 'string').map(pr => ({
            url: pr.url,
            draft: pr.isDraft === true,
            review: clean(pr.reviewDecision),
            mergeable: clean(pr.mergeable),
            mergeState: clean(pr.mergeStateStatus),
            checks: clean(pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state),
          }))}),
        },
      }),
      ...(number && {tracking: {
        providerId:i.id,repositoryId:r.id,
        homeClosingIssue: homeClosingIssue(i, r),
        assignees: nodes(i.assignees?.nodes).map((a:any)=>clean(a.login)).sort(),
        latestComment: feedbackNote(i.comments?.nodes?.[0]), latestReview: feedbackNote(i.reviews?.nodes?.[0]),
        comments: i.comments?.totalCount ?? 0, reviews: i.reviews?.totalCount ?? 0,
        review: i.reviewDecision ?? '', mergeable: i.mergeable ?? '', draft: !!i.isDraft, head: i.headRefOid ?? '',
        ...(typeof i.baseRef?.target?.oid === 'string' && {baseTip: i.baseRef.target.oid}),
        ci: '',failed:[],...prEvidence,
        linked: nodes(i.closedByPullRequestsReferences?.nodes).map((pr:any) => '#' + pr.number + ' ' + clean(pr.state).toLowerCase()).sort(),
      }}),
      ...(!filter && (kind === 'pull_request' || evidence) ? { references: pullIssueReferences(String(i.body ?? '')) } : {}),
      ...(queue && evidence && !number ? {assessment: issueEvidence(scrub(String(i.body || '')))} : {}),
      labels: nodes(i.labels?.nodes).map((l: any) => clean(l.name)),
      excerpt: scrub(String(i.body || ''))
        .replace(/[\x00-\x08]/g, ' ')
        .slice(0, number ? 2400 : kind === 'pull_request' || closingPulls ? 1000 : 260),
    })),
  }
}
