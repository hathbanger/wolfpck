import { parse } from 'yaml'
import { requiredEntries, requirementMet } from './required-checks.ts'
import { remainingReviewThreads } from './watch-threads.ts'
import type { Pack } from '../store.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import { access } from '../toolkit/host.ts'
import {
  GithubWriteRejected,
  githubRepositoryApi,
  repository,
} from '../toolkit/github-repository.ts'

// Some Sentinel workflows list synchronize but run it only for staging auto-merge candidates.
// For ordinary PRs in those repositories the protected base still declares the label handshake.
export function usesSentinelLabel(text: string, target?: { base: string; labels?: string[] }) {
  if (!text || text.length > 65536) return false
  const workflow = parse(text)
  const events = workflow?.on?.pull_request?.types
  return (
    Array.isArray(events) &&
    events.includes('labeled') &&
    Object.values(workflow.jobs ?? {}).some((value) => {
      const job = value as Row
      return (
        typeof job?.if === 'string' &&
        /github\.event\.label\.name\s*==\s*['"]ai-review['"]/.test(job.if) &&
        (!events.includes('synchronize') || (
          target && Array.isArray(target.labels) &&
          !(target.base === 'staging' && target.labels.includes('auto-merge-candidate')) &&
          /github\.event\.action\s*!=\s*['"]synchronize['"]\s*\|\|\s*\(\s*github\.base_ref\s*==\s*['"]staging['"]\s*&&\s*contains\(\s*github\.event\.pull_request\.labels\.\*\.name\s*,\s*['"]auto-merge-candidate['"]\s*\)\s*\)/.test(job.if)
        )) &&
        Array.isArray(job.steps) &&
        job.steps.some((s: Row) =>
          /^[\w.-]+\/Sentinel-gh-action@[\da-f]{40}$/i.test(s.uses),
        )
      )
    })
  )
}

export function guardReview(p: Pack, c: Principal, w: Row, signal: AbortSignal) {
  signal.throwIfAborted()
  c.guard()
  access(p, c, 'github.watch')
  access(p, c, 'github.issues')
  access(p, c, 'github.issue_update')
  if (
    !p.rows(
      `select 1 from github_watches w join watch_care c on c.watch=w.id where w.id=? and w.member=? and
      w.generation=? and w.status='watching' and (select paused from pack)=0 and not exists
      (select 1 from json_each(w.resources) x where not exists(select 1 from kit_sources where id=x.value) or
      exists(select 1 from kit_denials where member=w.member and resource=x.value))`,
      w.id,
      c.member,
      w.generation,
    ).length
  )
    throw Error('Watch changed.')
}

const deliveryGrace = 5 * 60000

export function sentinelRequest(p: Pack, watch: string, head: string) {
  return p.rows('select phase,attempt,sent_at from watch_review_requests where watch=? and head=?',watch,head)[0]
}

export function sentinelDeliveryDetail(request?: Row) {
  if (!request || request.phase !== 'sent' || !request.sent_at) return
  if (request.attempt === 2 && Date.now() - request.sent_at >= deliveryGrace)
    return 'GitHub shows no Sentinel review run after two requests'
  return request.attempt === 2 ? 'Sentinel requested again · waiting for GitHub to start the run' :
    'Sentinel requested · waiting for GitHub to start the run'
}

export async function requestSentinelReview(
  p: Pack,
  c: Principal,
  w: Row,
  state: Row,
  pr: Row,
  signal: AbortSignal,
  createApi = githubRepositoryApi,
  resolveRepo = repository,
) {
  const head = state.head
  if (
    !c.privateAccess ||
    state.state !== 'OPEN' ||
    !/^[\da-f]{40}$/.test(head) ||
    !/^[\da-f]{40}$/.test(pr.baseRefOid)
  )
    return
  const receipt = sentinelRequest(p,w.id,head)
  const pending = p.rows(
    "select head,phase,attempt from watch_review_requests where watch=? and phase in ('removing','adding') order by rowid limit 1",
    w.id,
  )[0]
  const sentinel = state.reviewers?.Sentinel
  const checkingFix =
    !!state.reviewers?.Sentry?.previousReviewAt ||
    !!p.rows('select 1 from watch_merge where watch=?', w.id).length
  const wantsReview =
    remainingReviewThreads(state) === 0 && !pr.isDraft && sentinel?.open == null && !sentinel?.pending &&
    !!(
      sentinel?.previousFindingsAt ||
      (sentinel?.previousReviewAt && checkingFix)
    )
  if (!pending) {
    if (!wantsReview) return
    if (receipt && (receipt.phase !== 'sent' || receipt.attempt >= 2 ||
        Date.now() - receipt.sent_at < deliveryGrace || state.requiredChecks?.head !== head ||
        state.requiredChecks?.base !== pr.baseRefName || state.requiredChecks?.sentinelRunMissing !== true)) return
  }
  const guard = () => guardReview(p, c, w, signal)
  guard()
  const repo = await resolveRepo(p, c, {}, signal, new Set())
  if (repo.toLowerCase() !== w.repository.toLowerCase()) return
  const api = await createApi(repo, signal)
  const matches = (target: Row) =>
    target.node_id === state.providerId &&
    target.head?.sha === head &&
    target.base?.sha === pr.baseRefOid &&
    target.state === 'open' &&
    target.head?.repo?.full_name?.toLowerCase() === repo.toLowerCase()
  const target = await api('pulls/' + w.number)
  if (!matches(target)) return
  const labeled = target.labels?.some((l: Row) => l.name === 'ai-review')
  const route = 'issues/' + w.number + '/labels'
  function recordSent(revision: string, attempt: number) {
    const now = Date.now()
    p.tx(() => {
      p.run("update watch_review_requests set phase='sent',sent_at=? where watch=? and head=? and attempt=?",
        now,w.id,revision,attempt)
      p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',w.id,
        (attempt === 2 ? 'sentinel-retry:' : 'sentinel-review:') + revision,
        (attempt === 2 ? 'Requested Sentinel again after GitHub showed no review run on ' : 'Requested Sentinel review on ') + revision.slice(0,7),now)
    })
  }
  // Finish the previously started label change even if the PR moved on during a restart.
  // A second add after a lost response preserves all other labels and fires no new event.
  if (
    pending &&
    (pending.phase === 'adding' ||
      !labeled ||
      pending.head !== head ||
      !wantsReview)
  ) {
    guard()
    if (!labeled) {
      const labels = await api(route, 'POST', { labels: ['ai-review'] })
      if (!Array.isArray(labels) || !labels.some((l) => l.name === 'ai-review'))
        throw Error('GitHub did not confirm the review label.')
    }
    recordSent(pending.head,pending.attempt)
    return
  }
  if (!labeled || target.draft) return
  const file = await api(
    'contents/.github/workflows/review-sentinel.yml?ref=' + pr.baseRefOid,
  )
  if (file.encoding !== 'base64' || file.size > 65536) return
  const workflow = Buffer.from(file.content, 'base64').toString()
  const supportsLabel = (candidate: Row) => usesSentinelLabel(workflow, {
    base: pr.baseRefName,
    labels: Array.isArray(candidate.labels) ? candidate.labels.map((label: Row) => label.name) : undefined,
  })
  if (!supportsLabel(target)) return
  if (!pending) {
    const runs = await api(
      'actions/workflows/review-sentinel.yml/runs?event=pull_request&head_sha=' +
        head +
        '&per_page=100',
    )
    if (
      !Array.isArray(runs.workflow_runs) || !Number.isSafeInteger(runs.total_count) ||
      runs.total_count !== runs.workflow_runs.length ||
      runs.workflow_runs.some(
        (run: Row) =>
          run.head_sha === head &&
          (!run.pull_requests?.length || run.pull_requests.some((r: Row) => r.number === w.number)) &&
          (receipt || !['cancelled', 'skipped', 'failure', 'timed_out'].includes(
            run.conclusion,
          )),
      )
    )
      return
    const latest = await api('pulls/' + w.number)
    if (!matches(latest) || latest.draft || !latest.labels?.some((l:Row) => l.name === 'ai-review') || !supportsLabel(latest)) return
    guard()
    const claim = receipt
      ? p.run("update watch_review_requests set phase='removing',attempt=2,sent_at=null where watch=? and head=? and phase='sent' and attempt=1",w.id,head)
      : p.run("insert or ignore into watch_review_requests(watch,head,phase) values(?,?,'removing')",w.id,head)
    if (!claim.changes) return
  }
  if (sentinelRequest(p,w.id,head)?.phase === 'removing') {
    guard()
    if (labeled) await api(route + '/ai-review', 'DELETE')
    p.run(
      "update watch_review_requests set phase='adding' where watch=? and head=?",
      w.id,
      head,
    )
  }
  guard()
  // Adding a label that is already present is idempotent after a lost response.
  const labels = await api(route, 'POST', { labels: ['ai-review'] })
  if (!Array.isArray(labels) || !labels.some((l) => l.name === 'ai-review'))
    return
  recordSent(head,pending?.attempt ?? (receipt ? 2 : 1))
}

// GitHub creates an empty check suite even when Seer has not started a review.
// Give automatic reviews one poll to start before asking once on the corrected head.
export async function requestSentryReview(
  p: Pack,
  c: Principal,
  w: Row,
  state: Row,
  pr: Row,
  comments: Row[],
  signal: AbortSignal,
  { resolvedRevisions = [], createApi = githubRepositoryApi, resolveRepo = repository }:
    { resolvedRevisions?: string[]; createApi?: typeof githubRepositoryApi; resolveRepo?: typeof repository } = {},
) {
  const head = state.head
  const checks = state.requiredChecks?.head === head ? requiredEntries(state.requiredChecks) : []
  // A public review request is the last resort. Batch fixes on one green head.
  const otherGate = checks.some(check => !/sentry|seer/i.test(check.name) && !requirementMet(check))
  const sentinel = state.reviewers?.Sentinel
  const waitingForSentinel = sentinel?.pending || sentinel?.open > 0
  const merge = p.rows('select base from watch_merge where watch=?', w.id)[0]
  const verifiedForMerge = !merge || (state.requiredChecks?.complete === true &&
    state.requiredChecks.head === head && state.requiredChecks.base === merge.base && pr.baseRefName === merge.base)
  if (
    !c.privateAccess ||
    !state.reviewers?.Sentry?.previousFindingsAt ||
    state.reviewers.Sentry.pending || state.reviewers.Sentry.open === 0 ||
    !verifiedForMerge || otherGate || waitingForSentinel ||
    remainingReviewThreads(state) !== 0 ||
    state.state !== 'OPEN' ||
    pr.isDraft ||
    !/^[a-f0-9]{40}$/.test(head)
  )
    return
  // Sentry documents the final date for the @sentry review command.
  if (Date.now() >= Date.UTC(2026, 11, 8)) return
  const prior = JSON.parse(w.snapshot)
  if (prior.head !== head || !prior.reviewers?.Sentry?.previousFindingsAt)
    return
  const stamp = 'sentry-request:' + head
  if (
    p.rows('select 1 from watch_events where watch=? and stamp=?', w.id, stamp)
      .length ||
    comments.some(
      (note) =>
        /^@sentry review\b/im.test(note.body) && note.body.includes(head),
    )
  )
    return
  const latest = p.rows("select at,stamp from watch_events where watch=? and stamp like 'sentry-request:%' order by at desc limit 1",w.id)[0]
  const published = comments.filter(note => note.viewerDidAuthor && /^@sentry review\b/i.test(note.body) && Number.isFinite(Date.parse(note.createdAt)))
    .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt))[0]
  const publishedAt = published ? Date.parse(published.createdAt) : 0
  const previousHead = latest?.stamp.slice('sentry-request:'.length)
  const answered = previousHead && resolvedRevisions.includes(previousHead) &&
    (publishedAt <= latest.at || published?.body.includes(previousHead))
  const nextRequest = Math.max(latest?.at ?? 0, publishedAt) + 30 * 60000
  if (nextRequest > Date.now() && !answered) {
    state.reviewers.Sentry.nextRequestAt = nextRequest
    return
  }
  guardReview(p, c, w, signal)
  const repo = await resolveRepo(p, c, {}, signal, new Set())
  if (repo.toLowerCase() !== w.repository.toLowerCase()) return
  const api = await createApi(repo, signal)
  const target = await api('pulls/' + w.number)
  if (
    target.node_id !== state.providerId ||
    target.head?.sha !== head ||
    target.state !== 'open' ||
    target.draft ||
    target.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase()
  )
    return
  guardReview(p, c, w, signal)
  if (
    !p.run(
      'insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
      w.id,
      stamp,
      'Requesting Sentry review on ' + head.slice(0, 7),
      Date.now(),
    ).changes
  )
    return
  try {
    const result = await api('issues/' + w.number + '/comments', 'POST', {
      body:
        '@sentry review\n\nPlease recheck the addressed review feedback on ' +
        head +
        '.',
    })
    if (!Number.isSafeInteger(result.id))
      throw Error('Unconfirmed review request')
    p.run(
      'update watch_events set detail=? where watch=? and stamp=?',
      'Requested Sentry review on ' + head.slice(0, 7),
      w.id,
      stamp,
    )
  } catch (error) {
    if (error instanceof GithubWriteRejected)
      p.run('delete from watch_events where watch=? and stamp=?', w.id, stamp)
    else
      p.run(
        'update watch_events set detail=? where watch=? and stamp=?',
        'Sentry request sent for verification · awaiting GitHub',
        w.id,
        stamp,
      )
    throw error
  }
}
