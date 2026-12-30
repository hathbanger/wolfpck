import { pendingSentinelApproval, readRequiredChecks, requiredEntries, requirementMet, type RequiredChecks } from './required-checks.ts'
import { cli } from '../ceremony-services.ts'
import { checkIdentityFields, latestCheckContexts } from './pr-observation.ts'
import { sideHolding } from '../side-holds.ts'
import { verificationTests } from '../workshop/watch-engineering.ts'
import { endMergeWait, feedbackLeft, noteMergeWait, unworkedFeedback } from './merge-queue.ts'
import { sentinelDeliveryDetail, sentinelRequest } from './watch-rereview.ts'
import { createHash, randomUUID } from 'node:crypto'
import { githubItemLink, homeClosingIssue, homeClosingIssueFields } from '../toolkit/evidence-url.ts'
import type { Pack } from '../store.ts'
import { storedWorkspace } from '../pack-config.ts'
import { clearUnread, declinedOnCard, mayBeConditional, namedHold, noteUnread, tellAgent, wordsUnread } from './named-condition.ts'
import { checkedEarlier, newCommitHold } from './new-commit.ts'
import type { carriesOver } from './carried-commit.ts'
import { resultsOn } from '../authority/named-results.ts'
import { approvedOnCondition, type MergeApprovalGate } from '../authority/merge.ts'
import { rereadMergeApproval, savedMergeApproval, savedMergeApprovalHold, unreadMergeApproval } from './saved-merge-approval.ts'
import { access, ownerPrincipal } from '../toolkit/host.ts'
import {
  githubRepositoryApi,
  GithubWriteRejected,
  markPullRequestReady,
  repository,
} from '../toolkit/github-repository.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { finishHold,finishPolicy,landingHold,unreadLanding } from './pr-finish.ts'
import { authorizesExistingIssuePR,batchWatchLead,endedBatchMerge,issueReviewsRequired,pausedBatchMerge,repositoryReviewBots,reviewSetupStep,waitForBatchReview,waitForFinishReview } from '../issue-autonomy.ts'

const sha = /^[a-f0-9]{40}$/
const connections = {
  comments:
    'url author{login __typename} editor{login __typename} viewerDidAuthor createdAt lastEditedAt body updatedAt',
  latestReviews: 'state author{login __typename} commit{oid}',
  reviewThreads:
    'id path isResolved latest:comments(last:1){totalCount nodes{id updatedAt}} comments(first:1){nodes{url bodyText updatedAt author{login __typename} commit{oid} originalCommit{oid}}}',
  contexts:
    '__typename ... on CheckRun{name '+checkIdentityFields+' status conclusion completedAt title summary detailsUrl isRequired(pullRequestNumber:$n)} ... on StatusContext{context createdAt state targetUrl isRequired(pullRequestNumber:$n)}',
} as const
type Section = keyof typeof connections
type MergeEvidence = {
  pr: Row
  repo: Row
  comments: Row[]
  latestReviews: Row[]
  reviewThreads: Row[]
  contexts: Row[]
  ci: string
  requiredChecks?: RequiredChecks
}

export async function readMergeEvidence(
  slug: string,
  number: number,
  signal: AbortSignal,
): Promise<MergeEvidence> {
  const [owner, name] = slug.split('/')
  const cursors = new Map<Section, string | null>(
    (Object.keys(connections) as Section[]).map((key) => [key, null]),
  )
  const result: MergeEvidence = {
    pr: {},
    repo: {},
    comments: [],
    latestReviews: [],
    reviewThreads: [],
    contexts: [],
    ci: '',
  }
  for (let page = 0; page < 100 && cursors.size; page++) {
    const fields: string[] = [],
      declarations: string[] = [],
      args: string[] = []
    for (const [key, cursor] of cursors) {
      if (cursor) {
        declarations.push('$' + key + ':String!')
        args.push('-f', key + '=' + cursor)
      }
      const field =
        key +
        '(first:' + (key === 'contexts' ? 25 : 100) +
        (cursor ? ',after:$' + key : '') +
        '){pageInfo{hasNextPage endCursor} nodes{' +
        connections[key] +
        '}}'
      fields.push(
        key === 'contexts'
          ? 'commits(last:1){nodes{commit{oid statusCheckRollup{state ' +
              field +
              '}}}}'
          : field,
      )
    }
    const query =
      'query($o:String!,$r:String!,$n:Int!' +
      (declarations.length ? ',' + declarations.join(',') : '') +
      '){repository(owner:$o,name:$r){id databaseId nameWithOwner squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed pr:pullRequest(number:$n){id number state isDraft updatedAt headRefOid baseRefOid baseRefName mergeable mergeStateStatus reviewDecision body ' +
      homeClosingIssueFields + ' ' + fields.join(' ') +
      '}}}'
    const payload = await cli(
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
        '-F',
        'n=' + number,
        ...args,
      ],
      '/',
      signal,
    )
    const repo = payload.data?.repository,
      pr = repo?.pr
    if (
      payload.errors?.length ||
      !pr?.id ||
      pr.number !== number ||
      repo.nameWithOwner.toLowerCase() !== slug.toLowerCase() ||
      (page &&
        ['id', 'headRefOid', 'baseRefOid', 'baseRefName', 'updatedAt'].some(
          (k) => pr[k] !== result.pr[k],
        ))
    )
      throw Error('GitHub review evidence changed or is incomplete.')
    result.pr = pr
    result.repo = repo
    for (const key of [...cursors.keys()]) {
      let connection = pr[key]
      if (key === 'contexts') {
        const commit = pr.commits?.nodes?.[0]?.commit
        if (!commit || commit.oid !== pr.headRefOid)
          throw Error('Check results are for another commit.')
        if (commit.statusCheckRollup === null) {
          cursors.delete(key)
          continue
        }
        connection = commit.statusCheckRollup?.contexts
        result.ci = commit.statusCheckRollup?.state
      }
      if (
        !Array.isArray(connection?.nodes) ||
        connection.nodes.some((n: Row) => !n) ||
        typeof connection.pageInfo?.hasNextPage !== 'boolean'
      )
        throw Error('GitHub review evidence is incomplete.')
      result[key].push(...connection.nodes)
      if (!connection.pageInfo.hasNextPage) cursors.delete(key)
      else if (
        connection.pageInfo.endCursor &&
        connection.pageInfo.endCursor !== cursors.get(key)
      )
        cursors.set(key, connection.pageInfo.endCursor)
      else throw Error('GitHub review evidence is incomplete.')
    }
  }
  if (cursors.size) throw Error('GitHub review evidence is incomplete.')
  result.contexts = latestCheckContexts(result.contexts)
  result.requiredChecks = await readRequiredChecks(slug, result.pr, result.contexts, signal, result.repo.databaseId)
  return result
}

export type ReportFinding = {path:string; revision:string; summary:string; url:string}

// Sentinel edits its summary in place. Retain bounded history alongside the watch snapshot.
export function rememberReportFindings(history: ReportFinding[], current: ReportFinding[]) {
  const seen = new Set<string>()
  return [...current,...history].filter(finding => {
    const key = JSON.stringify([finding.revision,finding.path,finding.summary])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0,80)
}

export function recurringReviewFiles(threads: Row[], reports: ReportFinding[] = [], history: ReportFinding[] = []) {
  const files = new Map<string, {revisions: Set<string>; open: Set<string>; notes: Map<string,{revision:string;open:boolean;summary:string;url?:string}>}>()
  function record(path:string, revision:string, open:boolean, summary?:string, url?:string) {
    if (typeof path !== 'string' || !path || !sha.test(revision ?? '')) return
    const file = files.get(path) ?? {revisions: new Set<string>(), open: new Set<string>(), notes:new Map()}
    file.revisions.add(revision)
    if (open) file.open.add(revision)
    if (summary && (!file.notes.get(revision)?.open || open))
      file.notes.set(revision,{revision:revision.slice(0,8),open,
        summary:scrub(summary.slice(0,1000)).replace(/\s+/g,' ').slice(0,240),url})
    files.set(path,file)
  }
  for (const finding of [...history].reverse()) record(finding.path,finding.revision,false,finding.summary,finding.url)
  for (const thread of threads) {
    const note = thread.comments?.nodes?.[0]
    const revision = note?.originalCommit?.oid ?? note?.commit?.oid
    record(thread.path,revision,thread.isResolved === false,note?.bodyText,note?.url)
  }
  for (const finding of reports) record(finding.path,finding.revision,true,finding.summary,finding.url)
  return [...files].filter(([,file]) => file.open.size && file.revisions.size > 1)
    .map(([path,file]) => ({path,revisions:file.revisions.size,
      reviewedHeads:[...file.revisions].slice(-100), openHeads:[...file.open],
      findings:[...file.notes.values()].reverse().sort((a,b)=>Number(b.open)-Number(a.open)).slice(0,4)}))
    .sort((a,b) => b.revisions-a.revisions || a.path.localeCompare(b.path)).slice(0,8)
}

const descriptionHold = 'PR description asks to hold the merge'
const checklist = /^ {0,3}(?:#{1,6} +|\*\*|__)?before (?:(?:marking|making) (?:(?:it|this) )?ready|merg(?:e|ing)\b|landing\b|(?:it|this) (?:merges|lands|is merged)\b)/i
function asksToHoldMerge(body: unknown) {
  if (typeof body !== 'string') return false
  let fence = '', gated = false
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = ''
      continue
    }
    if (fence) continue
    // An unticked box under “Before marking ready” is work its author says must come first.
    if (checklist.test(line) && /^ {0,3}(?:#|\*\*|__)|:\s*$/.test(line)) gated = true
    else if (/^ {0,3}#{1,6} /.test(line)) gated = false
    if (gated && /^\s*[-+*] \[ \] /.test(line)) return true
    if (/^ {0,3}(?:[-+] |\* )?(?:\*\*|__)?(?:(?:draft|partial|wip)\b[^.!?;]*[.!?;]\s+)?(?:do not|don['’]t) merge\b/i.test(line)) return true
  }
  return false
}

export function mergeBlockers(e: MergeEvidence, target: string, request?: Row, observedReviewers?: WatchReviewers, requiredBots:ReadonlyArray<string>=[]) {
  const { pr, reviewThreads } = e
  const required = e.requiredChecks
  const blockers: string[] = []
  if (pr.state !== 'OPEN' || pr.isDraft !== false)
    blockers.push('PR must be open and ready')
  if (asksToHoldMerge(pr.body)) blockers.push(descriptionHold)
  if (pr.baseRefName !== target) blockers.push('Target branch changed')
  if (!sha.test(pr.headRefOid)) blockers.push('Commit unverified')
  const unresolved = reviewThreads.filter((t) => t.isResolved !== true).length
  if (unresolved)
    blockers.push(
      unresolved + ' open review ' + (unresolved === 1 ? 'thread' : 'threads'),
    )
  if (
    pr.reviewDecision === 'CHANGES_REQUESTED' ||
    e.latestReviews.some((r) => r.state === 'CHANGES_REQUESTED')
  )
    blockers.push('Changes requested')
  if (
    !['APPROVED', null].includes(pr.reviewDecision) &&
    pr.reviewDecision !== 'CHANGES_REQUESTED'
  )
    blockers.push('Approval required')
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') blockers.push('Merge conflicts')
  else if (pr.mergeable !== 'MERGEABLE' || !['CLEAN','UNSTABLE','HAS_HOOKS'].includes(pr.mergeStateStatus)) {
    const scans = pr.mergeStateStatus === 'BLOCKED' && required && required.head === pr.headRefOid && required.base === target
      ? required.protections?.filter(rule => rule.report).map(rule => rule.name+' reports '+rule.report) : []
    blockers.push(['GitHub merge status', String(pr.mergeStateStatus || 'unknown').toLowerCase(), ...(scans ?? [])].join(' · '))
  }
  if (!required?.complete || required.head !== pr.headRefOid || required.base !== target)
    blockers.push('Required checks unverified')
  for (const check of requiredEntries(required)) {
    if (requirementMet(check)) continue
    const approval = check.workflow && check.state==='ACTION_REQUIRED' &&
      required?.workflowApprovals?.runs.find(r => r.approval && r.url===check.url)
    blockers.push(approval ? approval.name+' awaits workflow approval' : check.name+' · '+check.state.toLowerCase().replaceAll('_',' '))
  }
  for (const [name, reviewer] of Object.entries(reviewersForHead(e))) {
    if (reviewer.open === null && !requiredBots.includes(name)) continue
    if (name==='Sentinel' && pendingSentinelApproval(required,pr.headRefOid,target,reviewer))
      blockers.push('Sentinel needs workflow approval on GitHub')
    else if (name==='Sentinel' && reviewer.open === null && !reviewer.pending && required?.sentinelRunMissing &&
        required.head === pr.headRefOid && required.base === target && request)
      blockers.push(sentinelDeliveryDetail(request) ?? 'Sentinel clearance pending')
    else if (reviewer.open === null) {
      const deferred = observedReviewers?.[name as keyof WatchReviewers]?.deferredThread
      blockers.push(deferred && unresolved && !reviewer.pending ? name+' review deferred until thread is addressed' : name+' clearance pending')
    }
    else if (reviewer.open > 0) blockers.push(pluralFindings(name, reviewer.open))
  }
  return blockers
}

type Reviewer = { open: number | null; links: string[]; deferredThread?: string; findings?: ReportFinding[]; signature?: string; previousFindingsAt?: string; previousReviewAt?: string; pending?: boolean; startedAt?: string }
export type WatchReviewers = { Sentinel: Reviewer; Sentry: Reviewer }
export function reviewersForHead(e: MergeEvidence): WatchReviewers {
  const { pr, contexts, reviewThreads } = e
  const linksFor = (urls: unknown[]) => urls.filter((url): url is string => {
    const ref = githubItemLink(url)
    return ref?.kind === 'PR' && ref.number === pr.number && ref.repo === e.repo.nameWithOwner?.toLowerCase()
  }).slice(0,20)
  // A green Sentinel workflow means the reviewer ran. Its signed-in bot's report
  // carries the actual open findings and the SHA they were reviewed against.
  const reports = e.comments
    .filter(
      (c) =>
        c.author?.__typename === 'Bot' &&
        c.author.login === 'github-actions' &&
        typeof c.body === 'string' &&
        c.body.includes('<!-- sentinel-review -->'),
    )
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  const report = reports[0]
  const trustedEditor =
    !report?.lastEditedAt ||
    (report.editor?.__typename === 'Bot' &&
      report.editor.login === 'github-actions')
  const marker =
    trustedEditor &&
    report?.body.match(/<!--\s*sentinel-fingerprints\s+([^]*?)\s*-->/)
  let sentinel: Row | undefined
  if (marker) {
    try {
      sentinel = JSON.parse(marker[1])
    } catch {
      /* Unreadable evidence holds the merge. */
    }
  }
  const latestRun = (name: string, app: string) => contexts
    .filter(r => r.name === name && r.checkSuite?.app?.slug === app)
    .sort((a,b) => {
      // GitHub allocates a new run ID for each attempt. A superseded run
      // still listed as pending must not hide a newer verified result.
      if (a.databaseId && b.databaseId) return b.databaseId - a.databaseId
      return Number(b.status !== 'COMPLETED') - Number(a.status !== 'COMPLETED') ||
        String(b.completedAt || '').localeCompare(String(a.completedAt || ''))
    }).at(0)
  const sentinelRun = latestRun('Review: Sentinel','github-actions')
  const sentinelRan = sentinelRun?.status === 'COMPLETED' && sentinelRun.conclusion === 'SUCCESS'
  const sentinelOpen = sentinel && sentinel.reviewed_sha === pr.headRefOid && Array.isArray(sentinel.open) &&
    (sentinelRan || sentinel.open.length > 0) ? sentinel.open : null

  const seer = latestRun('Seer Code Review','sentry')
  const summary = String(seer?.summary ?? '')
  const count = summary.match(/^\s*(\d+) comments? published\s*$/im)
  const sentryThreads = reviewThreads.filter((t) => {
    const note = t.comments?.nodes?.[0]
    return note?.author?.__typename === 'Bot' && note.author.login === 'sentry'
  })
  const unresolved = sentryThreads.filter(t => t.isResolved !== true)
  const threadHead=(thread:Row) => {
    const note=thread.comments.nodes[0]
    return note.originalCommit?.oid || note.commit?.oid
  }
  const prior=sentryThreads.find(t=>t.isResolved===true && sha.test(threadHead(t)) && threadHead(t)!==pr.headRefOid)
  const reviewed = sentryThreads.filter(t => t.isResolved === true &&
    threadHead(t) === pr.headRefOid).length
  const current = summary
    .split(/\r?\n/)
    .includes('Review for commit ' + pr.headRefOid)
  const clean = /^\s*No issues found[.!]?\s*$/im.test(summary)
  const accounted = count && Number(count[1]) <= reviewed
  const completed = current && seer?.status === 'COMPLETED'
  const sentryOpen = Math.max(unresolved.length, completed && count ? Number(count[1]) - reviewed : 0)
  const cleared = completed && ((seer.conclusion === 'SUCCESS' && (count ? accounted : clean)) ||
    (seer.conclusion === 'NEUTRAL' && accounted))
  const reportLinks = linksFor([report?.url])
  const findings: ReportFinding[] = !reportLinks.length ? [] : (sentinelOpen ?? []).slice(0,80).flatMap((finding: Row | null) =>
    typeof finding?.file === 'string' && typeof finding.title === 'string' ? [{
      path:scrub(finding.file).slice(0,512), revision:pr.headRefOid,
      summary:scrub(finding.title).replace(/\s+/g,' ').slice(0,240),url:reportLinks[0],
    }] : [])
  return {
    Sentinel: { open: sentinelOpen?.length ?? null,
      ...(sentinelRun && sentinelRun.status !== 'COMPLETED' && {pending:true,startedAt:sentinelRun.startedAt}),
      links: reportLinks, ...(findings.length && {findings}),
      ...(sentinel && Array.isArray(sentinel.open) && sha.test(sentinel.reviewed_sha) && sentinel.reviewed_sha!==pr.headRefOid && {previousReviewAt:sentinel.reviewed_sha}),
      ...(Array.isArray(sentinel?.open) && sentinel.open.length && sha.test(sentinel.reviewed_sha) &&
        sentinel.reviewed_sha!==pr.headRefOid && {previousFindingsAt:sentinel.reviewed_sha}),
      ...(sentinelOpen?.length && {signature:createHash('sha256').update(JSON.stringify(sentinelOpen)).digest('hex')}) },
    Sentry: { open: sentryOpen || (cleared ? 0 : null),
      ...(seer && seer.status!=='COMPLETED' && {pending:true,startedAt:seer.startedAt}),
      ...(prior && {previousReviewAt:threadHead(prior)}),
      links: linksFor(unresolved.map(t => t.comments.nodes[0].url)) },
  }
}
function pluralFindings(source: string, count: number) {
  return count + ' open ' + source + ' finding' + (count === 1 ? '' : 's')
}

// The drawer and an explicit owner chat command authorize the same watch and base.
// Call inside the transaction that records the owner's action.
export const watchMergeRequestSchema = `
CREATE TABLE IF NOT EXISTS watch_merge_requests(watch TEXT NOT NULL, consent TEXT NOT NULL, thread TEXT NOT NULL, member TEXT NOT NULL,
  owner_event TEXT NOT NULL, head TEXT, PRIMARY KEY(watch,consent,thread));
CREATE TRIGGER IF NOT EXISTS clear_watch_merge_requests AFTER DELETE ON watch_merge
  BEGIN DELETE FROM watch_merge_requests WHERE watch=old.watch AND consent=old.consent; END;`

class MergeHold extends Error {}

const settled = (e: MergeEvidence) =>
  e.contexts.length > 0 && resultsOn(e).every(({finished}) => finished)

export function recordMergeRequest(p: Pack, watch: string, thread: string, member: string, ownerEvent: string, head?: string) {
  const policy = p.one('select consent from watch_merge where watch=?',watch)
  p.run(`insert into watch_merge_requests(watch,consent,thread,member,owner_event,head) values(?,?,?,?,?,?)
    on conflict(watch,consent,thread) do update set member=excluded.member,owner_event=excluded.owner_event,head=excluded.head`,
    watch,policy.consent,thread,member,ownerEvent,head ?? null)
}

export function mergeRequestHold(p: Pack, w: Row, consent: string, head: string | undefined) {
  for (const r of p.rows('select * from watch_merge_requests where watch=? and consent=? order by rowid',w.id,consent)) {
    if (r.head && r.head !== head)
      return 'Approved head '+r.head.slice(0,12)+' · the PR is now at '+String(head ?? 'an unknown head').slice(0,12)+' · ask the owner to approve the new head'
    const entitled = p.rows(`select 1 from active_threads h where h.id=? and h.owner=? and h.peer is null
      and (h.id=? or exists(select 1 from watch_subscribers u where u.watch=? and u.thread=h.id))
      and not exists(select 1 from kit_denials d where d.member=h.owner and (d.resource in ('github.watch','github.issues','github.pull_request')
        or d.resource in (select value from json_each(?))))`,r.thread,r.member,w.thread,w.id,w.resources).length
    if (!entitled) return 'The chat that requested this merge no longer has access · merge is on hold'
    try {
      const requester = ownerPrincipal(p,r.member)
      for (const tool of ['github.watch','github.issues','github.pull_request'] as const) access(p,requester,tool)
    } catch {
      return 'The chat that requested this merge no longer has access · merge is on hold'
    }
  }
}

export function enableWatchMerge(p: Pack, watch: string, base: string, draft: boolean) {
  const current = p.rows('select base from watch_merge where watch=?',watch)[0]
  if (current && current.base !== base) throw Error('The target branch changed. Turn off the previous merge request before selecting the new branch.')
  p.run('insert or ignore into watch_merge(watch,consent,base,detail) values(?,?,?,?)',
    watch,randomUUID(),base,draft ? 'Queued to mark ready for review' : 'Checking merge conditions')
  p.run('update github_watches set next_at=min(next_at,?) where id=?',Date.now(),watch)
}

export async function checkWatchMerge(
  p: Pack,
  c: Principal,
  w: Row,
  state: Row,
  signal: AbortSignal,
  inspect: typeof readMergeEvidence | MergeEvidence = readMergeEvidence,
  createApi = githubRepositoryApi,
  resolveRepo = repository,
  markReady = markPullRequestReady,
  carries?: typeof carriesOver,
) {
  const policy = p.rows('select * from watch_merge where watch=?', w.id)[0]
  if (!policy || state.kind !== 'pull_request' || state.state !== 'OPEN')
    return false
  const evidenceOnly = typeof inspect !== 'function'
  if (evidenceOnly && (state.draft !== false || !p.rows(`
    select 1 from issue_batch_reviews r join issue_batch_review_scopes s on s.task=r.task
    join tasks t on t.id=r.task
    where r.watch=? and r.head=? and s.consent=? and (r.verdict is null or r.verdict='waiting') and t.state='completed'
  `,w.id,state.head,policy.consent).length)) return false
  const adopted = p.rows(`select a.batch,a.issue,b.homebase from issue_batch_existing_prs a
    join issue_batches b on b.task=a.batch where a.watch=? and a.consent=?`,w.id,policy.consent)[0]
  const record = (detail: string) => {
    endMergeWait(p, w.id)
    return p.run(
      'update watch_merge set detail=?,checked=?,head=? where watch=? and consent=?',
      detail,
      Date.now(),
      state.head,
      w.id,
      policy.consent,
    )
  }
  if (endedBatchMerge(p,w.id,policy.consent)) {
    if (!evidenceOnly) record('The previous backlog ended · waiting for an active backlog or a new merge request')
    return false
  }
  const preflight = () => p.rows(`select g.detail from serial_issue_batch_watches s
    join issue_batch_items item on item.batch=s.batch join issue_batch_preflight g on g.batch=item.batch and g.url=item.url
    where s.watch=? and s.consent=? and item.closed_at is null and (
      item.url=? or exists(select 1 from consultation_pr_targets pr
        where pr.task=item.worker and pr.url=? and pr.opened=1 and pr.home_repo=1))
    order by item.rowid limit 1`,w.id,policy.consent,adopted?.issue ?? null,w.url)[0]?.detail
  const hold = preflight()
  if (hold) {
    if (!evidenceOnly) record(hold)
    return false
  }
  const active = adopted && batchWatchLead(p,w.id,policy.consent)
  if (active && !authorizesExistingIssuePR(active.input,policy.base)) {
    if (!evidenceOnly) record('The backlog instruction needs an explicit merge target for this PR')
    return false
  }
  const saved = () => savedMergeApproval(p,w.id,policy.consent)
  const authorizationHold = () => {
    if (pausedBatchMerge(p,w.id,policy.consent)) return 'The backlog is paused · merge is on hold'
    const approval = saved()
    if (policy.needs_saved_approval && !approval) return 'Saved merge approval is missing · merge is on hold'
    return (approval && savedMergeApprovalHold(p,w,policy.base,approval)) ?? declinedOnCard(p,w,policy.consent) ?? mergeRequestHold(p,w,policy.consent,state.head)
  }
  if (typeof inspect === 'function' && !pausedBatchMerge(p,w.id,policy.consent)) {
    try {
      const { repository: slug } = w
      const hold = await newCommitHold(p,w,state,{carries,
        api:() => createApi(slug,signal),
        evidence:() => inspect(slug,w.number,signal),
        guard:() => {
          signal.throwIfAborted()
          for (const tool of ['github.watch','github.issues','github.pull_request'] as const) access(p,c,tool)
        }},signal)
      if (hold) {
        record(hold)
        return false
      }
    } catch (error) {
      signal.throwIfAborted()
      console.error('New commit on '+w.url+':',error instanceof Error ? error.message : error)
      record('Merge checks unavailable · retrying on the next poll')
      return false
    }
  }
  const requestHold = authorizationHold()
  if (requestHold) {
    if (!evidenceOnly) record(requestHold)
    return false
  }
  const guard = () => {
    signal.throwIfAborted()
    if (preflight()) throw Error('Issue preflight changed.')
    const hold = authorizationHold()
    if (hold) throw new MergeHold(hold)
    access(p, c, 'github.watch')
    access(p, c, 'github.issues')
    access(p, c, 'github.pull_request')
    if (adopted) {
      const active = batchWatchLead(p,w.id,policy.consent)
      if (!active || !authorizesExistingIssuePR(active.input,policy.base) || storedWorkspace(p).homebase!==adopted.homebase ||
          !p.rows('select 1 from issue_batch_items where batch=? and url=? and closed_at is null',adopted.batch,adopted.issue).length)
        throw Error('Merge authorization changed.')
    }
    if (
      !c.privateAccess ||
      !p.rows(
        `select 1 from watch_merge m join github_watches w on w.id=m.watch join watch_care c on c.watch=w.id
      where m.watch=? and m.consent=? and w.generation=? and w.member=? and w.status='watching' and (select paused from pack)=0
      and not exists(select 1 from serial_issue_batch_watches s join tasks lead on lead.id=s.batch
        where s.watch=w.id and s.consent=m.consent and lead.state!='waiting_for_teammate')
      and not exists(select 1 from json_each(w.resources) x where not exists(select 1 from kit_sources where id=x.value) or exists(select 1 from kit_denials where member=w.member and resource=x.value))`,
        w.id,
        policy.consent,
        w.generation,
        c.member,
      ).length
    )
      throw Error('Merge authorization changed.')
  }
  // Owner messages are read again only when everything else is ready, right before GitHub is changed.
  const reread = async (passes?: (gate: MergeApprovalGate) => string | undefined) => {
    const approval = saved()
    if (approval) return rereadMergeApproval(p,w,policy.base,state,approval,signal)
    return landingHold(p,w,policy.consent,state,signal,batchWatchLead(p,w.id,policy.consent),passes)
  }
  const guardWrite = () => {
    guard()
    const approval = saved()
    const unread = approval ? unreadMergeApproval(p,w,policy.base,state,approval)
      : unreadLanding(p,w,policy.consent,state,batchWatchLead(p,w.id,policy.consent))
    if (unread) throw new MergeHold(unread)
  }
  let submitted: 'merge' | 'ready' | undefined
  try {
    guard()
    if (state.baseBranch !== policy.base) {
      if (evidenceOnly) return false
      record('Target changed · turn off and re-enable for the new branch')
      // Do not let an unexpected retarget renew itself, even if later changed back.
      p.run(
        "update watch_merge set base='' where watch=? and consent=?",
        w.id,
        policy.consent,
      )
      return false
    }
    const slug = await resolveRepo(p, c, {}, signal, new Set())
    if (slug.toLowerCase() !== w.repository.toLowerCase())
      throw Error('Repository changed.')
    const lead = batchWatchLead(p,w.id,policy.consent)
    if (evidenceOnly && !lead) return false
    if (state.draft === true) {
      if (policy.ready_observed || adopted) {
        record('Returned to draft · waiting for the author to mark it ready again')
        return false
      }
      // Drafts can suppress review workflows. Promotion uses only the live PR
      // identity, independent of checks and reviews that may not exist yet.
      const api = await createApi(slug, signal)
      const pr = await api('pulls/' + w.number)
      if (!state.providerId || !state.repositoryId || !sha.test(state.head) ||
        pr?.node_id !== state.providerId || pr.number !== w.number || pr.state !== 'open' ||
        pr.head?.sha !== state.head || pr.base?.ref !== policy.base || pr.base?.repo?.node_id !== state.repositoryId ||
        typeof pr.draft !== 'boolean') {
        record('PR changed · checking its draft status again')
        return false
      }
      if (asksToHoldMerge(pr.body)) {
        record(descriptionHold)
        return false
      }
      if ((await resolveRepo(p,c,{},signal,new Set())).toLowerCase() !== slug.toLowerCase())
        throw Error('Repository changed.')
      const wait = await reread()
      if (wait) {
        record(wait)
        return false
      }
      guardWrite()
      if (pr.draft) {
        record('Marking ready for review')
        submitted = 'ready'
        const confirmed = await markReady(pr.node_id,signal,guardWrite)
        if (!confirmed || confirmed.id !== state.providerId || confirmed.number !== w.number || confirmed.repository?.id !== state.repositoryId ||
          confirmed.state !== 'OPEN' || confirmed.isDraft !== false || confirmed.baseRefName !== policy.base ||
          confirmed.headRefOid !== state.head) throw Error('Draft transition unconfirmed.')
      }
      guard()
      p.run('update watch_merge set ready_observed=1 where watch=? and consent=?',w.id,policy.consent)
      record('Ready for review · rechecking CI and reviews')
      return 'ready_for_review' as const
    }
    const e = typeof inspect === 'function' ? await inspect(slug, w.number, signal) : inspect
    guard()
    if (
      !state.providerId ||
      e.pr.id !== state.providerId ||
      e.repo.id !== state.repositoryId ||
      e.pr.headRefOid !== state.head
    ) {
      if (!evidenceOnly) record('PR changed · checking again on the next poll')
      return false
    }
    if (evidenceOnly && (e.pr.number!==w.number || e.pr.state!=='OPEN' || e.pr.isDraft!==false || e.pr.baseRefName!==policy.base ||
        !p.rows(`select 1 from github_watches current where current.id=? and current.checked=? and
          json_extract(current.snapshot,'$.head')=? and not exists(select 1 from watch_live live
            where live.watch=current.id and live.generation=current.generation and live.observed>current.checked
              and json_extract(live.snapshot,'$.head')!=?)`,w.id,w.checked,state.head,state.head).length)) return false
    if (!evidenceOnly && !policy.ready_observed && e.pr.isDraft === false && e.pr.state === 'OPEN' && e.pr.baseRefName === policy.base)
      p.run('update watch_merge set ready_observed=1 where watch=? and consent=?',w.id,policy.consent)
    if (adopted && homeClosingIssue(e.pr,e.repo) !== adopted.issue) {
      if (evidenceOnly) return false
      const closing = e.pr.closingIssuesReferences
      if (e.pr.state === 'OPEN' && e.pr.baseRefName === policy.base && e.pr.headRepository?.id === e.repo.id &&
          closing?.totalCount === 0 && closing.nodes?.length === 0) {
        p.tx(() => {
          p.run('delete from watch_merge where watch=? and consent=?',w.id,policy.consent)
          p.run('update issue_batches set next_check=min(next_check,?) where task=?',Date.now(),adopted.batch)
          p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
            w.id,'closing-link-removed:'+policy.consent,
            'GitHub confirmed this PR no longer closes '+adopted.issue+'. Automatic merge is off. A separate merge request can be queued from chat.',
            Date.now())
        })
      } else record('The PR no longer has a verified closing link to '+adopted.issue)
      return false
    }
    const reviewsRequired = issueReviewsRequired(p,w.repository)
    const blockers = mergeBlockers(e, policy.base, sentinelRequest(p,w.id,e.pr.headRefOid),state.reviewers,
      reviewsRequired ? repositoryReviewBots(p,w.repository) : [])
    const waitsOn = (gate?: MergeApprovalGate, seen = e) => [
      ...((gate === 'checks-pass' || gate === 'checks-pass-and-reviewed') && seen.ci !== 'SUCCESS' ? ['Waiting for this PR’s checks to pass'] : []),
      ...((gate === 'reviewed' || gate === 'checks-pass-and-reviewed') && seen.pr.reviewDecision !== 'APPROVED' ? ['Waiting for GitHub approval'] : []),
    ]
    blockers.push(...waitsOn(saved()?.gate))
    blockers.push(...reviewSetupStep(p,w.repository,blockers,reviewersForHead(e)))
    const queued = () => p.rows(`select r.task from issue_batch_reviews r join tasks t on t.id=r.task
      where r.watch=? and r.head=? and t.state='queued' order by r.task`,w.id,state.head).map(row=>row.task).join(',')
    const previousQueue = evidenceOnly ? queued() : ''
    const review=lead && waitForBatchReview(p,lead,w,e.pr.headRefOid,policy.consent,e.comments,
      {githubConditionsMet:blockers.length===0,evidenceOnly})
    if (evidenceOnly) {
      if (!review || queued()===previousQueue) return false
      record(review)
      return 'review_queued' as const
    }
    if (review) blockers.push(review)
    const watched = {w,consent:policy.consent,state,approval:saved()}
    if (!blockers.length && !(lead && reviewsRequired)) {
      // Read what the owner asked for before a teammate is asked to review it.
      const hold = (!saved() && await reread(gate => waitsOn(gate).join(' · ') || undefined)) || await finishHold(p,w,policy.consent,state.head,e.requiredChecks,await createApi(slug, signal),
        (reviewer,files) => waitForFinishReview(p,w,state.head,policy.consent,e.comments,reviewer,files,lead),lead)
      guard()
      if (hold) {
        blockers.push(hold)
        if (wordsUnread(p,watched)) noteUnread(p,watched)
      }
    }
    // A check that failed or never ran can hold the merge before the last step, so the owner's condition is read here too.
    const conditionHold = async (seen: MergeEvidence) => {
      const hold = await namedHold(p,watched,seen,signal)
      guard()
      if (hold && !('why' in hold)) noteUnread(p,watched)
      else clearUnread(p,watched)
      // A check can be slow to appear. Only the second look in a row that finds nothing is worth a message.
      if (hold && 'why' in hold && (hold.why !== 'unmatched' || (policy.head === state.head && String(policy.detail).includes(hold.detail))))
        tellAgent(p,watched,hold)
      return hold?.detail
    }
    if (blockers.length) {
      if (settled(e) && approvedOnCondition(p,w.repository,w.number)) {
        await reread()
        const hold = await conditionHold(e)
        if (hold) blockers.push(hold)
      }
      record(blockers.join(' · '))
      return false
    }
    const care = p.one(
      `select c.task,c.disposition,t.state,c.topic,
        exists(select 1 from watch_care_jobs j where j.task=t.id) and
        not exists(select 1 from app_requests a where a.task=t.id) automatic
        from watch_care c left join tasks t on t.id=c.task where c.watch=?`,
      w.id,
    )
    // This follow-up cannot start while a side quest has the pull request, so the merge waits for that one instead. The
    // side quest lets go for a repair that has to run itself, and the merge waits for it as usual.
    const holder = sideHolding(p, w.url)
    const verifies = care.state === 'queued' && verificationTests(p, w.id).length > 0
    if (holder && !verifies && care.state !== 'running' && !['critical', 'needs_decision'].includes(care.disposition)) {
      const left = feedbackLeft(p, w, state)
      if (left.length) {
        record('Waiting for the side quest that has this pull request to deal with its feedback · ' + left.join(' · '))
        noteMergeWait(p, w.id, policy.consent, '', state.head)
        return false
      }
    } else if (
      care.disposition === 'critical' || care.disposition === 'needs_decision' ||
      care.state === 'running' ||
      (care.state === 'queued' && !(care.automatic && care.topic === 'failing checks'))
    ) {
      record('Waiting for the babysitter’s current work')
      if (care.state === 'queued') noteMergeWait(p, w.id, policy.consent, care.task, state.head)
      return false
    } else {
      // A side quest let go of the pull request without dealing with it. The next follow-up has not been made yet.
      const left = unworkedFeedback(p, w, state)
      if (left.length) {
        record('Waiting for a follow-up on feedback nobody has dealt with · ' + left.join(' · '))
        noteMergeWait(p, w.id, policy.consent, '', state.head)
        return false
      }
    }
    const method = e.repo.squashMergeAllowed
      ? 'squash'
      : e.repo.mergeCommitAllowed
        ? 'merge'
        : e.repo.rebaseMergeAllowed
          ? 'rebase'
          : null
    if (!method) {
      record('Repository has no available merge method')
      return false
    }
    const api = await createApi(slug, signal)
    if (
      (await resolveRepo(p, c, {}, signal, new Set())).toLowerCase() !==
      slug.toLowerCase()
    )
      throw Error('Repository changed.')
    const wait = await reread(gate => waitsOn(gate).join(' · ') || undefined)
    if (wait) {
      if (wordsUnread(p,watched)) noteUnread(p,watched)
      record(wait)
      return false
    }
    if (mayBeConditional(p,watched)) {
      // Reading takes a while, so the results are fetched again and checked against the same commit.
      let held = await conditionHold(e)
      if (!held) {
        const again = await inspect(slug, w.number, signal)
        if (again.pr.id !== state.providerId || again.pr.headRefOid !== state.head) held = 'PR changed · checking again on the next poll'
        else held = await conditionHold(again) ?? (waitsOn(saved()?.gate,again).length || again.ci !== e.ci || again.pr.reviewDecision !== e.pr.reviewDecision ||
          again.latestReviews.some(review => review.state === 'CHANGES_REQUESTED') ? 'Checks or reviews changed · checking again on the next poll' : undefined)
      }
      if (held) {
        record(held)
        return false
      }
    }
    guardWrite()
    if (issueReviewsRequired(p,w.repository) !== reviewsRequired) {
      record('Review policy changed · rechecking merge conditions')
      return false
    }
    const earlier = checkedEarlier(p,w,state)
    record('Submitting merge to GitHub')
    submitted = 'merge'
    const result = await api('pulls/' + w.number + '/merge', 'PUT', {
      sha: state.head,
      merge_method: method,
    })
    if (result?.merged !== true || !sha.test(result.sha)) {
      record('Awaiting GitHub merge confirmation')
      return false
    }
    record(['Merged into ' + policy.base, earlier].filter(Boolean).join(' · '))
    return true
  } catch (error) {
    signal.throwIfAborted()
    if (evidenceOnly) return false
    // The owner sees a short retry note. Keep the cause, or a broken check looks like a slow one.
    if (!(error instanceof GithubWriteRejected || error instanceof MergeHold))
      console.error('Merge check for '+w.url+':',error instanceof Error ? error.message : error)
    record(
      error instanceof GithubWriteRejected || error instanceof MergeHold
        ? error.message
        : submitted === 'ready'
          ? 'Ready-for-review status unconfirmed · checking GitHub again'
          : submitted === 'merge'
          ? 'GitHub merge unconfirmed · verifying on the next poll'
          : 'Merge checks unavailable · retrying on the next poll',
    )
    return false
  }
}
