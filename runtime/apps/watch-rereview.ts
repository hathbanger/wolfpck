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
