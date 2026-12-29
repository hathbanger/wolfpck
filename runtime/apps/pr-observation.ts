import { scrub } from '../toolkit/contracts.ts'
import { externalEvidenceUrl, githubItemLink } from '../toolkit/evidence-url.ts'
import { reviewExcerpt } from './issue-presentation.ts'

type Row = Record<string, any>
// A rollup includes old attempts. Keep jobs distinct across workflows, events
// and publishers, and keep legacy commit statuses separate from check runs.
export function latestCheckContexts(contexts: Row[]) {
  const latest = new Map<string,Row>()
  for (const row of contexts) {
    const suite = row.checkSuite, workflow = suite?.workflowRun
    const key = row.context ? ['status',row.context] : ['run',row.name,suite?.app?.databaseId ?? suite?.app?.slug,
      workflow?.workflow?.name,workflow?.event]
    const id = JSON.stringify(key)
    const previous = latest.get(id)
    if (!previous || (row.databaseId && previous.databaseId ? row.databaseId >= previous.databaseId :
      String(row.startedAt ?? row.createdAt ?? '') >= String(previous.startedAt ?? previous.createdAt ?? ''))) latest.set(id,row)
  }
  return [...latest.values()]
}

export const checkIdentityFields = 'databaseId startedAt checkSuite{app{databaseId slug} workflowRun{event workflow{name}}}'
export function feedbackNote(node?: Row) {
  if (!node?.id || !githubItemLink(node.url)) return null
  return {
    id: String(node.id),
    url: String(node.url),
    by: scrub(String(node.author?.login || '')).slice(0, 100),
    at: String(node.createdAt || ''),
    mine: node.viewerDidAuthor === true,
    // A reply on a diff creates an empty COMMENTED review as well as the actual inline comment.
    ...(node.state === 'COMMENTED' && typeof node.body === 'string' && !node.body.trim() && {emptyReview:true}),
  }
}
export function checkEvidence(pr: Row) {
  const commit = pr.commits?.nodes?.[0]?.commit
  if (!commit || commit.oid !== pr.headRefOid)
    return {
      ci: '',
      checks: [], failed: [],
      coverage: 'Head changed or check coverage unknown',
    }
  const rollup = commit.statusCheckRollup,
    contexts = rollup?.contexts
  return summarizeChecks(contexts?.nodes ?? [],rollup?.state,
    // GitHub answers null, rather than an empty list, for a commit no check has reported on.
    rollup !== null && (!Array.isArray(contexts?.nodes) || contexts.pageInfo?.hasNextPage !== false))
}

export function failedCheck(state: string) {
  return ['FAILURE','ERROR','TIMED_OUT','CANCELLED','ACTION_REQUIRED','STARTUP_FAILURE'].includes(state)
}

export function summarizeChecks(rows: Row[], state: string | undefined, partial = false) {
  const checks = latestCheckContexts(rows.filter(Boolean)).map(x => {
    const url = x.detailsUrl || x.targetUrl
    return {
      name: String(x.name || x.context || 'Unnamed').slice(0, 120),
      state: String(x.conclusion || x.state || x.status || 'UNKNOWN').slice(
        0,
        40,
      ),
      ...(typeof x.isRequired === 'boolean' && { required: x.isRequired }),
      ...(x.checkSuite?.app?.databaseId && { appId: x.checkSuite.app.databaseId }),
      ...(externalEvidenceUrl(url) && { url }),
      // An Actions check is read through the job in its URL. Any other check keeps its own report under this ID.
      ...(x.databaseId && !/\/job\/\d/.test(url ?? '') && { run: x.databaseId }),
    }
  })
  const outcomes = new Set(checks.map((x: { state: string }) => x.state))
  const ci =
    checks.length === 0
      ? ''
      : outcomes.has('CANCELLED') &&
          [...outcomes].every((x) =>
            ['CANCELLED', 'SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(String(x)),
          )
        ? 'CANCELLED'
        : partial && state !== 'FAILURE'
          ? ''
          : outcomes.size === 1 && outcomes.has('SKIPPED')
            ? 'SKIPPED'
            : outcomes.size === 1 && outcomes.has('NEUTRAL')
              ? 'NEUTRAL'
              : String(state || '')
  return {
    checks,
    failed: checks.filter(c => failedCheck(c.state)).map(c => c.name).sort(),
    ci,
    coverage: partial
      ? 'Check details incomplete'
      : checks.length
        ? 'Check details complete'
        : 'No reported checks',
  }
}
export async function reviewEvidence(
  pr: Row,
  more: (cursor: string) => Promise<Row>,
  includeComments = false,
) {
  const rows: Row[] = []
  let page = pr.reviewThreads
  for (let i = 0; i < 10 && page; i++) {
    if (
      !Array.isArray(page.nodes) ||
      !page.pageInfo ||
      page.nodes.some((r: Row) => typeof r?.isResolved !== 'boolean')
    )
      break
    rows.push(...page.nodes)
    if (page.pageInfo.hasNextPage === false)
      return {
        latestInline:
          rows
            .filter((r) => !r.isResolved)
            .map((r) => feedbackNote(r.latest?.nodes?.[0]))
            .filter((r) => r !== null)
            .sort((a, b) => b.at.localeCompare(a.at))[0] ?? null,
        threads: rows.filter((r) => !r.isResolved).length,
        outdatedUnresolved: rows.filter((r) => !r.isResolved && r.isOutdated)
          .length,
        threadCoverage: 'Threads complete',
        ...(includeComments && {
          threadExamples: rows
            .filter((r) => !r.isResolved)
            .flatMap((r) => {
              const note = r.comments?.nodes?.[0]
              if (
                !githubItemLink(note?.url) ||
                !/#discussion_r[1-9]\d*$/.test(note.url)
              )
                return []
              return [
                {
                  path: scrub(String(r.path || '')).slice(0, 200),
                  url: note.url,
                  ...(r.id && {threadId: r.id}),
                  ...reviewExcerpt(
                    scrub(String(note.body || '')),
                    scrub(String(note.bodyText || '')),
                  ),
                  ...(note.author?.login && {
                    author: scrub(String(note.author.login)).slice(0, 100),
                  }),
                  ...(Number.isInteger(r.line ?? r.originalLine) && {
                    line: r.line ?? r.originalLine,
                  }),
                  outdated: r.isOutdated === true,
                },
              ]
            })
            .slice(0, 10),
        }),
      }
    if (!page.pageInfo.endCursor) break
    const next = await more(page.pageInfo.endCursor)
    if (next.id !== pr.id || next.headRefOid !== pr.headRefOid)
      throw Error('Head changed during review pagination.')
    page = next.reviewThreads
  }
  return {
    threads: null,
    outdatedUnresolved: null,
    threadCoverage: 'Threads incomplete',
  }
}
