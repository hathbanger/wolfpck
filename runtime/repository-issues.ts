import { z } from 'zod'
import { cli } from './ceremony-services.ts'
import { GithubReadLimit } from './apps/github-read.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { checkoutRemotes, githubSlug } from './team-evidence.ts'
import { approvedRoot } from './toolkit/sources.ts'
import { releaseTarget } from './extensions/registry.ts'

export type IssueRemote = { name: string; repository: string | null; releaseGoals?: boolean }
export async function issueRemote(p: Pack): Promise<IssueRemote | null> {
  const home = storedWorkspace(p).homebase
  if (!home || (await approvedRoot(p, home).catch(() => null)) !== home)
    return null
  const remotes = await checkoutRemotes(home, AbortSignal.timeout(10000), true)
  const remote = remotes.find((r) => r.github) ?? remotes[0]
  return remote && storedWorkspace(p).homebase === home
    ? { name: remote.name, repository: remote.github ?? null, ...(remote.github && remote.github.toLowerCase() === releaseTarget(p)?.repository ? { releaseGoals: true } : {}) }
    : null
}
export function cachedIssueRemote(o: { fresh?: number; stale?: number; now?: () => number; load?: typeof issueRemote } = {}) {
  const fresh = o.fresh ?? 15_000
  const stale = o.stale ?? 10 * 60_000
  const now = o.now ?? Date.now
  const load = o.load ?? issueRemote
  const saved = new WeakMap<Pack, { home: string | undefined; value: IssueRemote | null; at: number }>()
  const pending = new WeakMap<Pack, { home: string | undefined; run: Promise<IssueRemote | null> }>()
  function refresh(p: Pack, home: string | undefined) {
    const inflight = pending.get(p)
    if (inflight && inflight.home === home) return inflight.run
    const run = load(p).then((value) => {
      if (storedWorkspace(p).homebase === home) saved.set(p, { home, value, at: now() })
      return value
    }).finally(() => {
      if (pending.get(p)?.run === run) pending.delete(p)
    })
    pending.set(p, { home, run })
    return run
  }
  return {
    get(p: Pack, freshRead = false): Promise<IssueRemote | null> {
      const home = storedWorkspace(p).homebase
      if (freshRead) return refresh(p, home)
      const hit = saved.get(p)
      if (hit && hit.home === home) {
        const age = now() - hit.at
        if (age < fresh) return Promise.resolve(hit.value)
        if (age < stale) {
          refresh(p, home).catch(() => {})
          return Promise.resolve(hit.value)
        }
      }
      return refresh(p, home)
    },
    warm(p: Pack) {
      return this.get(p).then(() => {}, () => {})
    },
  }
}
export function issueRepositoryGuard(p: Pack, repository: string, workspace?: { home: string; remote: string }) {
  const home = storedWorkspace(p).homebase
  return async () => {
    const remote = await issueRemote(p)
    if (
      !repository ||
      remote?.repository !== repository ||
      (workspace && (home !== workspace.home || remote.name !== workspace.remote)) ||
      storedWorkspace(p).homebase !== home
    )
      throw Error(
        'The homebase or its Git remote changed. Reopen Issues for the current repository.',
      )
  }
}
export async function issueQuery(
  repository: string,
  query: string,
  variables: string[],
  run = cli,
) {
  const [owner, name] = repository.split('/')
  try {
    const raw = await run(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        'graphql',
        '-f',
        'query=' + query,
        '-f',
        'owner=' + owner,
        '-f',
        'name=' + name,
        ...variables,
      ],
      '/',
      AbortSignal.timeout(35000),
    )
    if (!raw?.errors?.length && raw?.data?.repository) return raw.data
  } catch (e) {
    if (e instanceof GithubReadLimit) throw e
  }
  throw Error(
    'Could not read GitHub issues for ' +
      repository +
      '. Check your connection and gh repository access, then retry.',
  )
}
const input = z.object({
  repository: z.string().min(1).max(140),
  sort: z.enum(['oldest', 'newest', 'updated', 'comments']).default('oldest'),
  state: z.enum(['open', 'closed', 'all']).default('open'),
  text: z.string().trim().max(180).default(''),
  label: z.string().trim().max(100).default(''),
  assignee: z.string().trim().max(100).default(''),
  size: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(25),
  cursor: z.string().min(1).max(4096).nullish(),
})
export type IssueFilters = Pick<
  z.infer<typeof input>,
  'sort' | 'state' | 'label' | 'assignee' | 'text' | 'size'
>
const totalCount = z.number().int().nonnegative()
const actor = z.object({ login: z.string() })
const linkedPull = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean(),
  repository: z.object({
    nameWithOwner: z
      .string()
      .refine((name) => githubSlug('https://github.com/' + name) === name),
  }),
})
export type IssuePull = z.infer<typeof linkedPull>
const pullConnection = z
  .object({
    nodes: z.array(linkedPull),
    pageInfo: z.object({
      hasNextPage: z.boolean(),
      endCursor: z.string().nullable(),
    }),
  })
  .nullable()
function pullSelection(after = false) {
  return `linkedPulls:closedByPullRequestsReferences(first:50,includeClosedPrs:true${after ? ',after:$after' : ''}){nodes{number title state isDraft repository{nameWithOwner}} pageInfo{hasNextPage endCursor}}`
}
// Most rows fit in the list query. Finish longer connections before declaring that an issue has no open PR.
async function linkedPullsForIssue(
  repository: string,
  number: number,
  first: z.infer<typeof pullConnection>,
  check: () => Promise<void>,
  run: typeof cli,
) {
  if (!first) return null
  const pulls = new Map<string, IssuePull>(),
    cursors = new Set<string>()
  let page = first
  while (true) {
    for (const pr of page.nodes)
      pulls.set(pr.repository.nameWithOwner.toLowerCase() + '/' + pr.number, pr)
    if (!page.pageInfo.hasNextPage) break
    const cursor = page.pageInfo.endCursor
    if (!cursor || cursors.has(cursor))
      throw Error(
        'GitHub returned an incomplete linked PR page. Refresh the issues.',
      )
    cursors.add(cursor)
    await check()
    const data = await issueQuery(
      repository,
      `query($owner:String!,$name:String!,$n:Int!,$after:String!){repository(owner:$owner,name:$name){issue(number:$n){${pullSelection(true)}}}}`,
      ['-F', 'n=' + number, '-f', 'after=' + cursor],
      run,
    )
    await check()
    const next = pullConnection.parse(
      data.repository.issue?.linkedPulls ?? null,
    )
    if (!next) return null
    page = next
  }
  const rank = (pr: IssuePull) =>
    pr.state === 'OPEN' ? (pr.isDraft ? 1 : 0) : pr.state === 'MERGED' ? 2 : 3
  return [...pulls.values()].sort(
    (a, b) => rank(a) - rank(b) || b.number - a.number,
  )
}
const issue = z.object({
  number: z.number().int().positive(),
  state: z.enum(['OPEN', 'CLOSED']),
  title: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  milestone: z.object({ title: z.string() }).nullable(),
  linkedPulls: pullConnection,
  author: actor.nullable(),
  comments: z.object({ totalCount }),
  labels: z.object({
    totalCount,
    nodes: z.array(z.object({ name: z.string() })),
  }),
  assignees: z.object({ totalCount, nodes: z.array(actor) }),
})
const connection = z.object({
  totalCount,
  pageInfo: z.object({
    hasNextPage: z.boolean(),
    endCursor: z.string().nullable(),
  }),
  nodes: z.array(issue),
})
const order = {
  oldest: ['CREATED_AT', 'ASC', 'created-asc'],
  newest: ['CREATED_AT', 'DESC', 'created-desc'],
  updated: ['UPDATED_AT', 'DESC', 'updated-desc'],
  comments: ['COMMENTS', 'DESC', 'comments-desc'],
} as const
const fields = `number state title createdAt updatedAt milestone{title} author{login} comments{totalCount} labels(first:5){totalCount nodes{name}} assignees(first:100){totalCount nodes{login}} ${pullSelection()}`
const quoted = (s: string) => JSON.stringify(s)
export async function repositoryIssues(p: Pack, args: unknown, run = cli) {
  const { repository, sort, cursor, size, state, text, label, assignee } =
    input.parse(args)
  const check = issueRepositoryGuard(p, repository)
  await check()
  const [field, direction, searchOrder] = order[sort]
  const variables = [
    '-F',
    'size=' + size,
    ...(cursor ? ['-f', 'after=' + cursor] : []),
  ]
  const search = !!text || assignee === '@me' || assignee === 'unassigned'
  const selection =
    'totalCount pageInfo{hasNextPage endCursor} nodes{' + fields + '}'
  let query: string
  if (search) {
    // Keep arbitrary input inside literal search terms and verify each result's repository ID.
    const terms = [
      'repo:' + repository,
      'is:issue',
      ...(state === 'all' ? [] : ['is:' + state]),
      ...text.split(/\s+/).filter(Boolean).map(quoted),
      ...(label ? ['label:' + quoted(label)] : []),
      ...(assignee
        ? [
            assignee === 'unassigned'
              ? 'no:assignee'
              : 'assignee:' + (assignee === '@me' ? '@me' : quoted(assignee)),
          ]
        : []),
      'sort:' + searchOrder,
    ]
    variables.push('-f', 'q=' + terms.join(' '))
    query = `query($owner:String!,$name:String!,$after:String,$size:Int!,$q:String!){
      repository(owner:$owner,name:$name){id nameWithOwner hasIssuesEnabled}
      matches:search(type:ISSUE,query:$q,first:$size,after:$after){totalCount:issueCount pageInfo{hasNextPage endCursor} nodes{... on Issue{repository{id} ${fields}}}}}`
  } else {
    const filter = [
      ...(label ? ['labels:[$label]'] : []),
      ...(assignee ? ['assignee:$assignee'] : []),
    ]
    if (label) variables.push('-f', 'label=' + label)
    if (assignee) variables.push('-f', 'assignee=' + assignee)
    query = `query($owner:String!,$name:String!,$after:String,$size:Int!${label ? ',$label:String!' : ''}${assignee ? ',$assignee:String!' : ''}){
      repository(owner:$owner,name:$name){id nameWithOwner hasIssuesEnabled issues(first:$size,after:$after,states:${state === 'all' ? '[OPEN,CLOSED]' : state.toUpperCase()},
      ${filter.length ? 'filterBy:{' + filter.join(',') + '},' : ''}orderBy:{field:${field},direction:${direction}}){${selection}}}}`
  }
  const data = await issueQuery(repository, query, variables, run)
  await check()
  const meta = data.repository,
    raw = search ? data.matches : meta.issues
  const parsed = connection.safeParse(raw)
  if (
    !parsed.success ||
    typeof meta.nameWithOwner !== 'string' ||
    githubSlug('https://github.com/' + meta.nameWithOwner) !==
      meta.nameWithOwner ||
    (search &&
      raw.nodes.some(
        (i: { repository?: { id: string } }) =>
          !meta.id || i.repository?.id !== meta.id,
      ))
  )
    throw Error(
      'GitHub returned an incomplete issue list. Refresh to try again.',
    )
  const { totalCount: total, nodes, pageInfo } = parsed.data
  if (
    pageInfo.hasNextPage &&
    (!pageInfo.endCursor || cursor === pageInfo.endCursor)
  )
    throw Error('GitHub returned an incomplete page cursor. Refresh the list.')
  return {
    repository: String(meta.nameWithOwner),
    enabled: !!meta.hasIssuesEnabled,
    total,
    searchLimited: search && total > 1000,
    next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
    issues: await Promise.all(
      nodes.map(async (row) => ({
        ...row,
        linkedPulls: await linkedPullsForIssue(
          repository,
          row.number,
          row.linkedPulls,
          check,
          run,
        ),
      })),
    ),
  }
}
export type IssuePage = Awaited<ReturnType<typeof repositoryIssues>>
const detailInput = z.object({
  repository: z.string().min(1).max(140),
  number: z.number().int().positive(),
  cursor: z.string().min(1).max(4096).nullish(),
  workspace: z.object({ home: z.string().min(1).max(4096), remote: z.string().min(1).max(1024) }).optional(),
})
const detailSchema = z.object({
  linkedPulls: pullConnection,
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  state: z.enum(['OPEN', 'CLOSED']),
  updatedAt: z.string(),
  createdAt: z.string(),
  author: actor.nullable(),
  milestone: z
    .object({ title: z.string(), number: z.number().int().positive() })
    .nullable(),
  viewerCanLabel: z.boolean(),
  viewerCanAssign: z.boolean(),
  viewerCanSetMilestone: z.boolean(),
  viewerCanUpdate: z.boolean(),
  viewerCanClose: z.boolean(),
  viewerCanReopen: z.boolean(),
  locked: z.boolean(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  assignees: z.object({ nodes: z.array(actor) }),
  comments: z.object({
    totalCount,
    pageInfo: z.object({
      hasNextPage: z.boolean(),
      endCursor: z.string().nullable(),
    }),
    nodes: z.array(
      z.object({
        id: z.string(),
        body: z.string(),
        createdAt: z.string(),
        author: actor.nullable(),
      }),
    ),
  }),
})
export async function repositoryIssueDetail(p: Pack, args: unknown, run = cli) {
  const { repository, number, cursor, workspace } = detailInput.parse(args)
  const check = issueRepositoryGuard(p, repository, workspace)
  await check()
  const data = await issueQuery(
    repository,
    `query($owner:String!,$name:String!,$n:Int!,$after:String){repository(owner:$owner,name:$name){isArchived issue(number:$n){
    number title body state updatedAt createdAt author{login} milestone{title number} viewerCanLabel viewerCanAssign viewerCanSetMilestone viewerCanUpdate viewerCanClose viewerCanReopen locked
    ${pullSelection()} labels(first:100){nodes{name}} assignees(first:100){nodes{login}}
    comments(first:25,after:$after){totalCount pageInfo{hasNextPage endCursor} nodes{id body createdAt author{login}}}}}}`,
    ['-F', 'n=' + number, ...(cursor ? ['-f', 'after=' + cursor] : [])],
    run,
  )
  await check()
  if (!data.repository.issue)
    throw Error('This issue is unavailable in the current repository.')
  const detail = detailSchema.parse(data.repository.issue)
  return {
    ...detail,
    linkedPulls: await linkedPullsForIssue(
      repository,
      number,
      detail.linkedPulls,
      check,
      run,
    ),
    archived: !!data.repository.isArchived,
  }
}
export type IssueDetail = Awaited<ReturnType<typeof repositoryIssueDetail>>

const catalogInput = z.object({
  repository: input.shape.repository,
  field: z.enum(['labels', 'assignees', 'milestone']),
  text: z.string().trim().max(100).default(''),
  cursor: input.shape.cursor,
})
export async function repositoryIssueOptions(
  p: Pack,
  args: unknown,
  run = cli,
) {
  const { repository, field, text, cursor } = catalogInput.parse(args)
  const check = issueRepositoryGuard(p, repository)
  await check()
  const select = {
    labels: 'labels(first:30,query:$text,after:$after){nodes{name}',
    assignees:
      'assignableUsers(first:30,query:$text,after:$after){nodes{name:login}',
    milestone:
      'milestones(first:30,states:[OPEN],query:$text,after:$after){nodes{name:title number}',
  }[field]
  const data = await issueQuery(
    repository,
    `query($owner:String!,$name:String!,$text:String,$after:String){repository(owner:$owner,name:$name){options:${select} pageInfo{hasNextPage endCursor}}}}`,
    [
      ...(text ? ['-f', 'text=' + text] : []),
      ...(cursor ? ['-f', 'after=' + cursor] : []),
    ],
    run,
  )
  await check()
  const result = z
    .object({
      nodes: z.array(
        z.object({
          name: z.string(),
          number: z.number().int().positive().optional(),
        }),
      ),
      pageInfo: z.object({
        endCursor: z.string().nullable(),
        hasNextPage: z.boolean(),
      }),
    })
    .parse(data.repository.options)
  return {
    options: result.nodes,
    next: result.pageInfo.hasNextPage ? result.pageInfo.endCursor : null,
  }
}
