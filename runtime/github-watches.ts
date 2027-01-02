import { conditionToAsk } from './apps/named-condition.ts'
import { checkedEarlier, newCommitPending } from './apps/new-commit.ts'
import { recordPushCi } from './pr-push-tests.ts'
import { leadLimitText } from './lead-brief.ts'
import { leftOpen, ownerSetsMerge } from './apps/pr-finish.ts'
import { assessReviewReady, reviewOnlyWatch, reviewReadyPolicy, reviewReadyWatch } from './apps/watch-review-ready.ts'
import { projectLookup } from './toolkit/project.ts'
import { recordManagedPRWait } from './apps/managed-pr-wait.ts'
import { storedWorkspace } from './pack-config.ts'
import { keepRequired, pendingCheck, pendingSentinelApproval, requiredAtObservation, requiredEntries, requirementMet, type RequiredChecks } from './apps/required-checks.ts'
import { failedCheck, summarizeChecks } from './apps/pr-observation.ts'
import { externalEvidenceUrl, githubItemLink } from './toolkit/evidence-url.ts'
import { missingGuide, repairAbilities, settleLimitHit, type MissingReason } from './apps/repair-restarts.ts'
import { asksDecision, carePresentation, careRecord, observeCare, setCare, suspendCare } from './apps/watch-care.ts'
import { checkWatchMerge, enableWatchMerge, recordMergeRequest, mergeBlockers, readMergeEvidence, recurringReviewFiles, rememberReportFindings, reviewersForHead, type ReportFinding, type WatchReviewers } from './apps/watch-merge.ts'
import { archiveIssueBatchReviews,authorizesExistingIssuePR,endedBatchMerge,issueBatchHasOtherWork,issueReviewsRequired,repositoryReviewBots, reviewSetupStep } from './issue-autonomy.ts'
import { temporaryGithubRead } from './apps/github-read.ts'
import { approvalStamp, approveHeldWorkflows } from './apps/workflow-approval.ts'
import { repository } from './toolkit/github-repository.ts'
import { guardReview, requestSentinelReview, sentinelRequest } from './apps/watch-rereview.ts'
import { openWatchThreads, recordThreadDecision, type WatchThread } from './apps/watch-threads.ts'
import { observePublication } from './apps/repair-verification.ts'
import { watchPolicy, configureWatch, assistBlocker, pollDelay, watchMinutes } from './apps/watch-policy.ts'
import { createHash, randomUUID } from 'node:crypto'
import { allowedSources } from './toolkit/sources.ts'
import { agentPrincipal, invoke, access, ownerPrincipal } from './toolkit/host.ts'
import { noteTold, settleHeldFeedback } from './apps/merge-queue.ts'
import { askToRestart } from './apps/watch-restart.ts'
import { byOwner, forgetAgentStop, offWatch, recordStop, standingStop, takeBackStops } from './watch-stops.ts'
import { sideRepair } from './side-repair.ts'
import { sideHolding } from './side-holds.ts'
import { askToMerge } from './authority/ask.ts'
import { mergeAuthority, namedCommit, recordedMergeAuthority, stateFinished, type PullTarget } from './authority/merge.ts'
import { ownerRequest } from './authority/owner-request.ts'
import { mergeDecidedAfter, recordMergeDecision, saveMergeApproval, savedMergeApproval, savedMergeApprovalHold, type SavedMergeSource } from './apps/saved-merge-approval.ts'
import type { Pack } from './store.ts'
import { KitError, scrub, type Principal, type Row } from './toolkit/contracts.ts'
import { observeTaskInbox } from './task-inbox.ts'
import { changesToReport, noteChangeRequests } from './review-verdicts.ts'
import { attachWakeSignals, recoverWakeSignals, settleWakeSignals, signalObservedFacts } from './watch-signals.ts'
import { wakeWorkWatchesFromGitHub } from './work-watches.ts'

const hourlyPollBudget = 180
// Approved merges and checks the owner asks for can use these after routine checks spend the hourly budget.
const priorityPolls = 30
const approvedMerge = 'exists(select 1 from watch_merge m where m.watch=w.id)'

type Note = {id:string;url:string;by:string;at:string;mine:boolean;emptyReview?:boolean}
type Snapshot = {
  openThreads?: WatchThread[]
  checks?: ReturnType<typeof summarizeChecks>['checks']
  coverage?: string
  requiredChecks?: RequiredChecks
  recurringReviewFiles?: ReturnType<typeof recurringReviewFiles>
  sentinelHistory?: ReportFinding[]
  reviewers?: WatchReviewers
  baseBranch?: string
  baseTip?: string
  totalComments?: number
  threads?:number|null
  latestComment?:Note|null
  latestReview?:Note|null
  latestInline?:Note|null
  providerId?:string
  repositoryId?:string
  kind: 'issue' | 'pull_request'
  state: string
  title: string
  labels: string[]
  assignees: string[]
  comments: number
  reviews: number
  review: string
  mergeable: string
  conflicted?: boolean
  ci: string
  draft: boolean
  linked: string[]
  failed: string[]
  head: string
  headObservedAt?: number
}
type Lookup = (number: number, repository?: string) => Promise<Row>
function target(value: string | undefined) {
  const url = URL.parse(value || '')
  const match = url
    ? url.origin === 'https://github.com' &&
      !url.username &&
      !url.password &&
      /^\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/([1-9]\d{0,8})(?:\/(?:files|checks|commits|changes))?\/?$/i.exec(
        url.pathname,
      )
    : /^(?:([\w.-]+\/[\w.-]+)#|#?)([1-9]\d{0,8})$/.exec(value || '')
  if (!match)
    throw new KitError(
      'failed',
      'Use a GitHub issue or pull request URL, or a number such as #123.',
    )
  return { repository: match[1], number: Number(match[2]) }
}
function snapshot(result: Row, number: number) {
  const item = result.issues?.find((i: Row) => i.number === number)
  if (!item?.tracking || !['OPEN','CLOSED','MERGED'].includes(item.state))
    throw new KitError(
      'failed',
      'GitHub did not return this item and its check details. Verify the number and repository access.',
    )
  const state = {
      kind: item.kind,
      state: item.state,
      title: item.title,
      author: item.author,
      baseBranch: item.baseBranch,
      totalComments: item.totalComments,
      labels: [...item.labels].sort(),
      ...item.tracking,
    } as Snapshot
  if (state.kind === 'pull_request' && !state.requiredChecks) state.requiredChecks = requiredAtObservation(state)
  return { item, state }
}
// Preserve the history used by the repair hold, never promote a transient
// UNKNOWN to a current conflict or a positive merge decision.
function keepConflictHistory(previous: Partial<Snapshot>, state: Snapshot) {
  if (state.mergeable === 'UNKNOWN' && (previous.mergeable === 'CONFLICTING' || previous.conflicted) &&
      previous.head === state.head && previous.baseBranch === state.baseBranch) state.conflicted = true
}
function plain(value: string) {
  return value.toLowerCase().replaceAll('_', ' ')
}
// The worker can read GitHub several times before its queued polling job runs.
// Keep its verified observations visible without consuming the poll's change baseline.
export function recordCareRead(p:Pack,c:Principal,data:Row,checked=Date.now()) {
  if (!c.care) return
  const w=p.rows(`select w.* from github_watches w join watch_care j on j.watch=w.id
    where w.id=? and w.member=? and j.task=? and w.status='watching'`,c.care.watch,c.member,c.care.task)[0]
  if (!w || w.repository.toLowerCase()!==data.configuredRepository?.toLowerCase()) return
  const item=data.issues?.find((i:Row)=>i.number===w.number)
  const old=JSON.parse(w.snapshot)
  if (!item?.tracking || item.url?.toLowerCase()!==w.url.toLowerCase() || !old.providerId ||
    item.tracking.providerId!==old.providerId || item.tracking.repositoryId!==old.repositoryId) return
  const {state}=snapshot(data,w.number)
  keepConflictHistory(watchObservation(p,w).snapshot,state)
  p.run(`insert into watch_live values(?,?,?,?) on conflict(watch) do update set generation=excluded.generation,
    observed=excluded.observed,snapshot=excluded.snapshot where excluded.observed>=watch_live.observed`,
    w.id,w.generation,checked,JSON.stringify(state))
  recordPushCi(p,w.url,state,checked)
  signalObservedFacts(p,w.id,state,'read',checked)
  chatMergeStatuses(p,w.id)
}
function details(s: Snapshot) {
  return [
    plain(s.state),
    s.draft && 'draft',
    s.ci && 'CI ' + plain(s.ci),
    s.review && plain(s.review),
    s.mergeable === 'CONFLICTING' && 'merge conflicts',
    ...(s.requiredChecks?.workflowApprovals?.runs ?? []).map(r => r.name+(r.status==='admin-needed'?' · Admin needed':r.status==='accepted'?' · approval accepted':r.approval?' awaits workflow approval':' requires action on GitHub')),
    s.linked.length && 'linked PRs ' + s.linked.join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
}
function feedbackChanges(a: Snapshot, b: Snapshot) {
  const messages: string[] = []
  let link = ''
  if (b.review==='CHANGES_REQUESTED' && a.review!==b.review) messages.push('changes requested')
  for (const [old,note,delta,label] of [
    [a.latestComment,b.latestComment,b.comments-a.comments,'comment'],
    [a.latestReview,b.latestReview,b.reviews-a.reviews,'review'],
    [a.latestInline,b.latestInline,0,'inline reply'],
  ] as const) {
    const newer = old !== undefined && note && note.id !== old?.id && (!old || note.at >= old.at)
    if (delta<=0 && !newer) continue
    if ((note?.mine || note?.emptyReview) && delta<=1) continue
    messages.push(delta>1 ? delta+' new '+label+'s' : (label==='comment'?'1 new comment':'new '+label)+(note?.by?' from @'+note.by:''))
    if (note && !note.mine && !note.emptyReview) link=note.url
  }
  if (typeof a.threads==='number' && typeof b.threads==='number' && b.threads>a.threads)
    messages.push(b.threads+' unresolved review '+(b.threads===1?'thread':'threads'))
  return {messages,link}
}
function changes(a: Snapshot, b: Snapshot) {
  const parts: string[] = []
  if (a.state !== b.state) parts.push(plain(b.state))
  if (a.baseBranch && b.baseBranch && a.baseBranch !== b.baseBranch)
    parts.push('target branch changed from ' + a.baseBranch + ' to ' + b.baseBranch)
  if (a.title !== b.title) parts.push('title updated')
  const approvals = b.requiredChecks?.workflowApprovals
  const previous = a.requiredChecks?.workflowApprovals
  if (approvals) {
    for (const run of approvals.runs) if (!previous?.runs.some(r => r.url === run.url))
      parts.push(run.name+(run.approval?' awaits workflow approval':' requires action on GitHub'))
    if (approvals.complete && !approvals.runs.length && previous?.runs.length) parts.push('Workflow approval hold cleared')
  }
  if (a.labels.join() !== b.labels.join())
    parts.push(
      b.labels.length ? 'labels: ' + b.labels.join(', ') : 'labels removed',
    )
  if (a.assignees.join() !== b.assignees.join())
    parts.push(
      b.assignees.length
        ? 'assigned to ' + b.assignees.join(', ')
        : 'assignees cleared',
    )
  if (a.draft !== b.draft)
    parts.push(b.draft ? 'back in draft' : 'ready for review')
  if (a.head !== b.head && b.head)
    parts.push('new commit ' + b.head.slice(0, 7))
  if (a.ci !== b.ci || a.failed.join() !== b.failed.join())
    parts.push(
      'CI ' +
        (plain(b.ci) || 'has no reported checks') +
        (b.failed.length ? ' (' + b.failed.slice(0, 3).join(', ') + ')' : ''),
    )
  if (a.review !== b.review && b.review !== 'CHANGES_REQUESTED')
    parts.push(plain(b.review) || 'review decision cleared')
  parts.push(...feedbackChanges(a,b).messages)
  if (b.mergeable === 'CONFLICTING' && a.mergeable !== b.mergeable && !a.conflicted)
    parts.push('merge conflicts need resolution')
  if ((a.mergeable === 'CONFLICTING' || a.conflicted) && b.mergeable === 'MERGEABLE')
    parts.push('merge conflicts resolved')
  if (a.linked.join() !== b.linked.join())
    parts.push(
      b.linked.length
        ? 'linked PRs ' + b.linked.join(', ')
        : 'closing PR link removed',
    )
  return parts.join(' · ')
}
function canRepair(p: Pack, member: string) {
  try {
    access(p,ownerPrincipal(p,member),'github.pull_request')
    return true
  } catch { return false }
}
function view(row: Row) {
  const state: Snapshot = JSON.parse(row.snapshot)
  return {
    url: row.url,
    status: row.status,
    title: state.title,
    summary: details(state),
    ...(state.requiredChecks && {requiredChecks:state.requiredChecks}),
    minutes: row.minutes ?? watchMinutes,
    checked: row.checked,
    next: row.status === 'watching' ? row.next_at : null,
    error: row.error,
    ...(row.merge_base && {
      mergeWhenReady: {
        target: row.merge_base,
        // A reason recorded for an earlier commit, or before a failed read, may no longer be true.
        ...(row.status === 'watching' &&
          state.state === 'OPEN' &&
          !row.error &&
          row.merge_head === state.head && { waitingFor: row.merge_detail }),
      },
    }),
  }
}
function currentWatch(p: Pack, id: string) {
  return p.one(
    `select w.*,d.minutes,m.base merge_base,m.detail merge_detail,m.head merge_head from github_watches w
      left join watch_details d on d.watch=w.id left join watch_merge m on m.watch=w.id where w.id=?`,
    id,
  )
}
export function packWatchList(p: Pack, limit = 100) {
  return p
    .rows(
      "select w.*,a.name,d.minutes,m.consent from github_watches w left join watch_details d on d.watch=w.id left join watch_merge m on m.watch=w.id join active_agents a on a.id=w.member order by (w.status='watching') desc,w.checked desc limit ?",
      limit,
    )
    .map((row) => ({
      ...view(row),
      id: row.id,
      name: row.name,
      member: row.member,
      thread: row.thread,
      ...(['watching','paused'].includes(row.status) && JSON.parse(row.snapshot).state === 'OPEN' && {controlRevision:watchControlRevision(row)}),
    }))
}

export function watchObservation(p: Pack, watch: Row, baseline: Snapshot = JSON.parse(watch.snapshot)) {
  const live = p.rows(`select observed,snapshot from watch_live
    where watch=? and generation=? and observed>? and ?='watching'`,
  watch.id,watch.generation,watch.checked,watch.status)[0]
  if (!live) return { snapshot: baseline, checked: watch.checked as number }
  const snapshot: Snapshot = JSON.parse(live.snapshot)
  snapshot.requiredChecks = requiredAtObservation(snapshot, baseline.requiredChecks, live.observed)
  if (snapshot.head===baseline.head && snapshot.threads===baseline.threads && snapshot.latestInline?.id===baseline.latestInline?.id) {
    snapshot.reviewers = baseline.reviewers
    snapshot.openThreads = baseline.openThreads
  }
  return { snapshot, checked: live.observed as number }
}

export function watchControlRevision(watch: Row) {
  const approval = watch.consent ? '.'+createHash('sha256').update(watch.consent).digest('hex').slice(0,16) : ''
  return String(watch.generation)+approval
}

export function pullRequestMergeRevision(watch: Row, snapshot: Snapshot) {
  if (watch.status !== 'watching' || snapshot.kind !== 'pull_request' || snapshot.state !== 'OPEN' ||
      !snapshot.baseBranch || !/^[a-f0-9]{40}$/.test(snapshot.head)) return undefined
  return createHash('sha256').update(JSON.stringify([
    watch.id, watch.url, watchControlRevision(watch), snapshot.baseBranch, snapshot.head, snapshot.draft,
  ])).digest('hex')
}

function watchCheckResult(state: string) {
  if (failedCheck(state)) return 'attention'
  if (pendingCheck(state) || state === 'EXPECTED') return 'pending'
  return state === 'SUCCESS' ? 'passed' : 'other'
}

function watchFeedback(s: Snapshot, repository: string, number: number) {
  const notes = [
    {kind:'comment', note:s.latestComment},
    {kind:'review', note:s.latestReview},
    {kind:'inline', note:s.latestInline},
  ]
  return notes.flatMap(({kind,note}) => {
    if (!note || note.emptyReview) return []
    const target = githubItemLink(note.url)
    if (target?.kind !== 'PR' || target.repo !== repository.toLowerCase() || target.number !== number) return []
    return [{kind, author:note.by, at:note.at, url:note.url}]
  }).sort((a,b) => b.at.localeCompare(a.at))
}

export function sentinelApproval(p: Pack, watch: string, s: Snapshot) {
  const run = s.baseBranch ? pendingSentinelApproval(s.requiredChecks,s.head,s.baseBranch,s.reviewers?.Sentinel) : undefined
  if (!run) return
  const attempt = run.attempt ?? 1, stamp = approvalStamp(run.url,attempt)
  const seen = new Set(p.rows('select stamp from watch_events where watch=? and stamp in (?,?)',watch,stamp,'declined:'+stamp).map(e => e.stamp))
  return {url:run.url,attempt,status:seen.has(stamp) ? 'sent' as const : seen.has('declined:'+stamp) ? 'declined' as const : 'waiting' as const}
}

function watchFollowUps(s: Snapshot, sentinel?: string) {
  return [
    ...(s.requiredChecks?.workflowApprovals?.runs ?? []).filter(run => run.url!==sentinel).map(run => ({
      label:(run.status==='admin-needed' ? 'Admin needed · ' : run.status==='accepted' ? 'Approval accepted · ' : 'Workflow waiting · ')+run.name,url:run.url})),
    ...(s.openThreads ?? []).filter(thread => thread.disposition==='access').map(thread => ({label:'Maintainer needed · '+thread.path,url:thread.url})),
  ].filter(item => externalEvidenceUrl(item.url))
}

export function packPullRequestWatches(p: Pack, expanded?: string, only = false) {
  const paused = !!p.one('select paused from pack').paused
  const watches = p.rows(`select w.*,a.name owner,m.consent,m.base merge_base,m.detail merge_detail,m.head merge_head,
      (select t.state from github_watch_checks x join tasks t on t.id=x.task
       where x.watch=w.id and x.generation=w.generation and t.state in ('queued','running') limit 1) pollState
    from github_watches w join active_agents a on a.id=w.member
    left join watch_merge m on m.watch=w.id
    where w.status!='consolidated' and json_extract(w.snapshot,'$.kind')='pull_request' and (? is null or w.id=?)
    order by w.checked desc`, only ? expanded ?? '' : null, only ? expanded ?? '' : null).map(w => {
    const {snapshot: s, checked} = watchObservation(p,w)
    const care = careRecord(p,w.id)
    const activity = care && carePresentation(care,w,s,paused,w.thread)
    const checkCounts = s.checks?.reduce((counts,check) => {
      counts[watchCheckResult(check.state)]++
      return counts
    }, {attention:0,pending:0,passed:0,other:0})
    const policy = s.requiredChecks
    const requirements = policy?.complete && policy.head===s.head && policy.base===s.baseBranch
      ? requiredEntries(policy).map(check => ({name:check.name,state:check.state,met:requirementMet(check)})) : []
    const left = w.merge_base ? undefined : leftOpen(p,w)
    const merge = w.merge_base ? {
      enabled:true, target:w.merge_base,
      detail:paused || w.error ? null :
        s.baseBranch && s.baseBranch!==w.merge_base ? 'The pull request now targets '+s.baseBranch+'.' :
        w.merge_head && w.merge_head===s.head ? w.merge_detail : null,
    } : {enabled:false,...(left && {detail:left})}
    const approval = expanded===w.id && care && w.status==='watching' ? sentinelApproval(p,w.id,s) : undefined
    const followUps = expanded===w.id && s.state==='OPEN' ? watchFollowUps(s,approval?.url) : []
    return {
      id:w.id, title:s.title, number:w.number, repository:w.repository, url:w.url,
      watcher:w.owner, thread:w.thread, status:w.status, state:s.state, checked,
      next:w.status==='watching' && s.state==='OPEN' && !paused ? w.next_at : null,
      pollState:w.pollState, error:w.error, base:s.baseBranch, head:s.head, draft:s.draft,
      ci:s.ci, review:s.review, conflicts:s.mergeable==='CONFLICTING', threads:s.threads,
      comments:s.totalComments, failed:(s.failed ?? []).slice(0,5),
      checkCounts,
      ...(expanded === w.id && {observation:{
        checks:s.checks?.map(({name,state,url}) => ({
          name,state,result:watchCheckResult(state),...(externalEvidenceUrl(url) && {url}),
        })),
        checkCoverage:s.coverage?.split(' · ')[0], feedback:watchFeedback(s,w.repository,w.number),
        ...(approval && {approval}), ...(followUps.length>0 && {followUps}),
      }}),
      care:activity && {group:activity.group, summary:activity.summary},
      mergeRevision:care ? pullRequestMergeRevision(w,s) : undefined,
      ...(s.state==='OPEN' && ['watching','paused'].includes(w.status) && {controlRevision:watchControlRevision(w)}),
      ...(w.status==='watching' && s.state==='OPEN' && {merge}),
      ...(requirements.length > 0 && {required:{met:requirements.filter(check=>check.met).length, total:requirements.length, checks:requirements}}),
    }
  })
  return {paused,watches}
}

export function setPullRequestWatchMerge(p: Pack, id: string, revision: string, enabled: boolean) {
  return p.tx(() => {
    const watch = p.rows(`select w.*,m.consent from github_watches w
      join active_agents a on a.id=w.member left join watch_merge m on m.watch=w.id where w.id=?`, id)[0]
    if (!watch || !careRecord(p,id) || Boolean(watch.consent) === enabled) return false
    const {snapshot: observed} = watchObservation(p, watch)
    if (!observed.baseBranch || pullRequestMergeRevision(watch, observed) !== revision) return false
    if (enabled && p.one('select paused from pack').paused) return false

    const principal = ownerPrincipal(p, watch.member)
    access(p, principal, 'github.watch')
    if (enabled) {
      access(p, principal, 'github.pull_request')
      const sources = new Set(allowedSources(p, principal).map(source => source.id))
      if (JSON.parse(watch.resources).some((resource: string) => !sources.has(resource)))
        throw new KitError('denied','Access to this watch changed.')
      enableWatchMerge(p, id, observed.baseBranch, observed.draft)
    } else p.run('delete from watch_merge where watch=?', id)
    ownerSetsMerge(p, id, enabled)
    recordMergeDecision(p, id)
    return true
  })
}

function changeWatchPause(p: Pack, id: string, paused: boolean, now: number) {
  if (paused) suspendCare(p,id)
  p.run('update github_watches set status=?,generation=generation+1,next_at=? where id=?',
    paused?'paused':'watching',now,id)
}

export function setPullRequestWatchPaused(p: Pack, id: string, revision: string, paused: boolean, now = Date.now()) {
  return p.tx(() => {
    const watch = p.rows(`select w.*,m.consent from github_watches w
      join active_agents a on a.id=w.member left join watch_merge m on m.watch=w.id where w.id=?`,id)[0]
    if (!watch || watch.status !== (paused?'watching':'paused') || watchControlRevision(watch) !== revision) return false
    const {snapshot: observed} = watchObservation(p,watch)
    if (observed.state !== 'OPEN') return false
    changeWatchPause(p,id,paused,now)
    if (paused) recordStop(p,id,byOwner,now)
    else forgetAgentStop(p,id)
    return true
  })
}

export function stopWatch(p: Pack, id: string, who = byOwner): void {
  if (!p.db.isTransaction) return p.tx(() => stopWatch(p,id,who))
  const merging = p.rows('select 1 from watch_merge where watch=?',id).length>0
  suspendCare(p,id)
  p.run("update github_watches set status='stopped',generation=generation+1,error=null where id=? and status in ('watching','paused')",id)
  recordStop(p,id,who)
  // Only the previous version reads this. It can go once nobody would go back to that one.
  if (merging && who.by==='agent') p.run('insert or replace into watch_agent_stops select id,generation,? from github_watches where id=?',who.root,id)
}

export type ChatMergeRow = {
  url: string
  number: number
  state: string
  monitoring: string
  base: string | null
  checked: number
  descriptions: {id: number; text: string; at: number}[]
}

// Receipts qualify a watch for this personal chat, not a message to replace.
// Keep the existing scope and access checks before exposing or recording any status.
export function chatMergeStatuses(p: Pack, watch: string | null = null) {
  const rows = p.rows(`select distinct e.thread,w.id,w.number,w.url,w.status,coalesce(l.observed,w.checked) checked,w.error,
    json_extract(coalesce(l.snapshot,w.snapshot),'$.state') state,json_extract(coalesce(l.snapshot,w.snapshot),'$.head') head,
    m.base,json_extract(coalesce(l.snapshot,w.snapshot),'$.baseBranch') target,m.head mergeHead,m.detail,(select paused from pack) paused
    from watch_events receipt join events e on e.id=substr(receipt.stamp,13)
    join github_watches w on w.id=receipt.watch and w.thread=e.thread
    left join watch_live l on l.watch=w.id and l.generation=w.generation and l.observed>w.checked and w.status='watching'
    left join watch_merge m on m.watch=w.id
    join active_threads h on h.id=e.thread and h.owner=w.member
    where receipt.stamp like 'owner-merge:%' and e.author='owner' and e.kind='text'
    and h.peer is null and not context_expired(e.task)
    and not exists(select 1 from kit_disabled where tool in ('github.watch','github.issues'))
    and not exists(select 1 from kit_denials where member=w.member and (resource in ('github.watch','github.issues') or resource in (select value from json_each(w.resources))))
    and not exists(select 1 from json_each(w.resources) r where not exists(select 1 from kit_sources where id=r.value))
    and (? is null or w.id=?)
    order by w.number,w.url
    `,watch,watch)
  const statuses: Record<string, ChatMergeRow[]> = {}
  for (const r of rows) {
    const active = r.status === 'watching' && !r.paused
    const monitoring = r.state === 'MERGED' || r.state === 'CLOSED' ? 'Complete' :
      r.status === 'watching' && r.paused ? 'Paused' :
      !active ? r.status[0].toUpperCase()+r.status.slice(1) :
      r.base ? 'Merge when ready' : 'Merge when ready off'
    const text = r.state === 'MERGED' ? 'This pull request merged.' :
      r.state === 'CLOSED' ? 'This pull request closed without merging.' :
      !active ? 'Babysitting is '+monitoring.toLowerCase()+'.'+(r.status==='stopped' && r.error ? ' '+r.error : '') :
      r.error ? 'GitHub refresh delayed. Showing the last confirmed state.' :
      !r.base ? 'Merge when ready is off for this pull request.' :
      r.mergeHead === r.head && r.detail ? r.detail : 'Checking merge requirements.'
    const latest = p.rows('select text from watch_chat_descriptions where watch=? and thread=? order by id desc limit 1',r.id,r.thread)[0]
    if (latest?.text !== text)
      p.run('insert into watch_chat_descriptions(watch,thread,text,at) values(?,?,?,?)',r.id,r.thread,text,Date.now())
    const descriptions = p.rows('select id,text,at from watch_chat_descriptions where watch=? and thread=? order by id',r.id,r.thread) as ChatMergeRow['descriptions']
    ;(statuses[r.thread] ??= []).push({url:r.url,number:r.number,state:plain(r.state),monitoring,
      base:r.base || r.target || null,checked:r.checked,descriptions})
  }
  return statuses
}

type MergeOrder = {ownerEvent: string; target: PullTarget; url: string; head?: string; saved: SavedMergeSource}

function personalMergeWatches(p: Pack, task: Row, number: number, repo: string | null) {
  return p.rows(`select * from github_watches w where ((thread=? and member=?) or (status='watching' and exists(select 1 from watch_subscribers u where u.watch=w.id and u.thread=?))) and number=?
    and (? is null or repository=? collate nocase) and status!='consolidated'`,task.thread,task.owner,task.thread,number,repo,repo)
}

function confirmWatchedMerge(p: Pack, task: Row, order: MergeOrder) {
  const {number,repo,base} = order.target
  const watches = personalMergeWatches(p,task,number,repo)
  if (watches.length !== 1) return
  const w = watches[0]
  const state = watchObservation(p,w).snapshot
  if (state.kind !== 'pull_request' || state.baseBranch !== base) return
  if (order.head && state.head?.toLowerCase() !== order.head) return
  if (state.state !== 'MERGED' && (w.status !== 'watching' || state.state !== 'OPEN')) return
  return p.tx(() => confirmChatWatchMerge(p,task,w,order.ownerEvent,order.head,state,order.saved))
}

// An approved order can register a missing watch and turn on its merge.
// The poller still owns all review, check and GitHub write decisions.
async function enableOrderedMerge(p: Pack, task: Row, order: MergeOrder, signal: AbortSignal, lookupProject: typeof projectLookup,
  current: () => boolean, alive: () => void, restart?: Row) {
  const watched = confirmWatchedMerge(p,task,order)
  if (watched) return watched
  const ref = order.target
  const own = personalMergeWatches(p,task,ref.number,ref.repo)
  if (own.some(w=>w.id!==restart?.id)) throw new KitError('stale','The watch on PR #'+ref.number+' has not caught up with GitHub yet. Try again in a minute.')

  const homebase = storedWorkspace(p).homebase
  const c = ownerPrincipal(p,task.owner)
  const guard = () => {
    signal.throwIfAborted()
    alive()
    if (storedWorkspace(p).homebase !== homebase || !current())
      throw new KitError('stale','The Pack or merge instruction changed while GitHub was checked.')
    access(p,c,'github.issues')
    access(p,c,'github.watch')
    access(p,c,'github.pull_request')
  }
  guard()
  const resources = new Set<string>()
  let transferred: ReturnType<typeof confirmChatWatchMerge> | undefined
  await manageWatches(p,c,{action:'start',target:order.url,watcher:task.owner,care:false},async number=>{
    const current = await lookupProject(p,c,'github.issues',{number,expectedRepository:ref.repo},signal,undefined,resources)
    guard()
    if (!('issues' in current) || !current.configuredRepository) throw new KitError('failed','GitHub did not return PR evidence.')
    const {item,state} = snapshot(current,number)
    const verified = githubItemLink(item.url)
    if (state.kind !== 'pull_request' || verified?.kind !== 'PR' || verified.number !== number ||
        verified.repo !== current.configuredRepository.toLowerCase() || ref.repo !== verified.repo)
      throw new KitError('failed','GitHub did not verify the requested pull request in the Pack repository.')
    if (state.baseBranch !== ref.base)
      throw new KitError('stale','The pull request targets '+(state.baseBranch ?? 'an unverified branch')+
        '. Verify the target branch before requesting a merge.')
    if (state.state !== 'OPEN' && state.state !== 'MERGED')
      throw new KitError('failed','This pull request is closed. Reopen it on GitHub before requesting a merge.')
    if (!state.providerId || !state.repositoryId || !/^[a-f0-9]{40}$/.test(state.head))
      throw new KitError('failed','GitHub did not verify the identity and revision of this pull request.')
    if (order.head && state.head.toLowerCase() !== order.head)
      throw new KitError('stale','PR #'+number+(state.state === 'MERGED' ? ' was merged at ' : ' is at ')+state.head.slice(0,12)+', not '+order.head.slice(0,12)+' from the merge instruction. Recheck the PR and ask the owner to confirm the current head.')
    if (personalMergeWatches(p,task,number,verified.repo).some(w=>w.id!==restart?.id || w.generation!==restart?.generation))
      throw new KitError('stale','A watch was configured while GitHub was checked. Recheck its current merge setting.')
    return current
  },guard,Date.now(),resources,(watch, state) => p.tx(() => {
    guard()
    if (order.head && String(state.head).toLowerCase() !== order.head)
      throw new KitError('stale','The pull request moved while GitHub was checked. Recheck it against the approved head.')
    if (state.state === 'MERGED') {
      transferred = {id:watch.id,ids:[watch.id],text:'[PR #'+watch.number+']('+watch.url+') is already merged.',...(order.head && {expectedHead:order.head})}
    } else {
      const isNotification = watch.status === 'watching' && !careRecord(p,watch.id) &&
        !watchPolicy(p,watch.id).assist && !p.rows('select 1 from watch_merge where watch=?',watch.id).length
      const back = restart?.id===watch.id && restart?.generation===watch.generation
      const gone = back && !p.rows('select 1 from active_agents where id=?',watch.member).length
      if (back) {
        // The old receipt says merging was turned off since. This request turns it back on.
        p.run('delete from watch_events where watch=? and stamp=?',watch.id,'owner-merge:'+order.ownerEvent)
        p.run("update github_watches set status='watching',generation=generation+1,error=null where id=?",watch.id)
        watch = p.one('select * from github_watches where id=?',watch.id)
      }
      if (!isNotification && !gone) {
        // A teammate already looks after this PR. The owner's approval turns on merging in that watch, which keeps
        // its holder, repairs and checks. A paused watch or an existing merge setting is never changed here.
        if (watch.status !== 'watching')
          throw new KitError('stale','The watch on this pull request is '+watch.status+' now. Try this merge again.')
        if (p.rows('select 1 from watch_merge where watch=?',watch.id).length)
          throw new KitError('failed','Merge when ready is already set on this PR’s watch. Use its existing merge workflow.')
        if (JSON.parse(watch.snapshot).providerId !== state.providerId)
          throw new KitError('stale','The watched pull request changed. Recheck it before requesting a merge.')
        p.run('insert or ignore into watch_subscribers values(?,?)',watch.id,task.thread)
        transferred = confirmChatWatchMerge(p,task,watch,order.ownerEvent,order.head,state,order.saved)
        return {watches:[view(currentWatch(p,watch.id))],truncated:false}
      }
      const now = Date.now()
      p.run('insert or ignore into watch_subscribers values(?,?)',watch.id,watch.thread)
      p.run('delete from watch_subscribers where watch=? and thread=?',watch.id,task.thread)
      p.run(`update github_watches set member=?,thread=?,snapshot=?,checked=?,next_at=?,error=null,
        generation=generation+1 where id=?`,task.owner,task.thread,JSON.stringify(state),now,now,watch.id)
      const moved = p.one('select * from github_watches where id=?',watch.id)
      transferred = confirmChatWatchMerge(p,task,moved,order.ownerEvent,order.head,undefined,order.saved)
    }
    return {watches:[view(currentWatch(p,watch.id))],truncated:false}
  }))
  guard()
  if (transferred) return transferred
  // The old receipt says merging was turned off since. This request turns it back on.
  if (restart) p.run('delete from watch_events where watch=? and stamp=?',restart.id,'owner-merge:'+order.ownerEvent)
  const confirmation = confirmWatchedMerge(p,task,order)
  if (!confirmation) throw new KitError('stale','The PR watch changed before merge when ready could be enabled.')
  return confirmation
}

export function mergedWatches(p: Pack, ids: string[]) {
  return {watches:ids.map(id=>view(currentWatch(p,id))),truncated:false}
}

const mergeNotCovered = 'No owner request leads to this job, so it cannot merge a pull request. This check uses the current task, not earlier chat turns. It neither confirms nor cancels a previous merge request. Check the existing watch and PR state before retrying.'
const heldReason = (number: number, quote?: string) => 'The owner is holding PR #'+number+'.'+(quote ? ' They said: “'+quote+'”.' : '')+
  ' Do not merge it, and do not ask them again. Finish what you can without the merge.'
const leadHolds = (number: number, lead: string) => lead+' asked for PR #'+number+' not to be merged yet when handing this job on. Do not merge it. Finish what you can, then ask '+lead+
  ' in your reply: they can merge it, or hand it on without that limit.'
const wrongRepository = 'The owner’s request is about a different repository than this pull request. Check the link before retrying.'
const cardPosted = 'The owner has a card with the exact pull request, branch and commit. This job continues when they answer.'
export type RequestedMerge = {ids: string[]; text: string; expectedHead?: string} | {card: string; text: string}

// The agent the owner wrote to, or any teammate down the handoff chain, asks for a merge here. What the owner said is
// read for this exact pull request. The merge is registered in the owner's original chat, where its receipts belong.
export async function requestOwnerMerge(p: Pack, c: Principal, a: {target: string; note?: string}, signal: AbortSignal, lookupProject = projectLookup,
  otherwise?: () => Promise<RequestedMerge | undefined>): Promise<RequestedMerge> {
  const running = p.one('select t.* from segments s join tasks t on s.task=t.id where s.id=? and s.thread=? and t.owner=?',c.run,c.session,c.member)
  const ref = target(a.target)
  const lead = ownerRequest(p,running,{about:ref.number})
  if (!lead) throw new KitError('failed',mergeNotCovered)
  if (lead.limitedBy) throw new KitError('failed',leadLimitText(lead.limitedBy))
  const configured = (storedWorkspace(p).repository ?? '').toLowerCase()
  if (configured && ref.repository && ref.repository.toLowerCase() !== configured) throw new KitError('failed',wrongRepository)
  const reader = ownerPrincipal(p,lead.lead.owner)
  for (const tool of ['github.issues','github.watch','github.pull_request'] as const) access(p,reader,tool)
  const verified = async () => {
    // A live watch already holds GitHub's own answer, and its poller checks it again before anything is merged.
    const known = personalMergeWatches(p,lead.lead,ref.number,ref.repository ?? null).filter(w=>w.status==='watching')
    const seen: Snapshot | undefined = known.length===1 ? watchObservation(p,known[0]).snapshot : undefined
    if (seen?.kind==='pull_request' && seen.state==='OPEN') return {state:seen,url:String(known[0].url).toLowerCase()}
    const found = await lookupProject(p,reader,'github.issues',{number:ref.number,expectedRepository:ref.repository ?? undefined},signal,undefined,new Set())
    signal.throwIfAborted()
    if (!('issues' in found) || !found.configuredRepository) throw new KitError('failed','GitHub did not return PR evidence.')
    const {item,state} = snapshot(found,ref.number)
    if (githubItemLink(item.url)?.repo !== found.configuredRepository.toLowerCase() || (ref.repository && ref.repository.toLowerCase() !== found.configuredRepository.toLowerCase()))
      throw new KitError('failed','GitHub did not verify the requested pull request in the Pack repository.')
    return {state,url:String(item.url)}
  }
  const {state,url} = await verified()
  const link = githubItemLink(url)
  if (state.kind !== 'pull_request' || link?.kind !== 'PR' || link.number !== ref.number)
    throw new KitError('failed','GitHub did not verify the requested pull request in the Pack repository.')
  if (!state.baseBranch || !/^[a-f0-9]{40}$/i.test(state.head ?? '')) throw new KitError('failed','GitHub did not verify the branch and revision of this pull request.')
  const pull: PullTarget = {repo:link.repo,number:ref.number,base:state.baseBranch,head:state.head.toLowerCase(),title:state.title ?? ''}
  if (state.state === 'MERGED') {
    const named = namedCommit(lead.said,pull.head)
    if (named==='another') throw new KitError('stale','PR #'+pull.number+' was merged at '+pull.head.slice(0,12)+', which is not the commit the owner named. Tell them.')
    const watched = personalMergeWatches(p,lead.lead,pull.number,pull.repo).map(w=>String(w.id))
    return {...(named && {expectedHead:pull.head}),ids:watched,text:'[PR #'+pull.number+']('+link.url+') is already merged.'}
  }
  if (state.state !== 'OPEN') throw new KitError('failed','This pull request is closed. Reopen it on GitHub before requesting a merge.')
  const read = await mergeAuthority(p,running,pull,signal)
  p.guard(running)
  if (!read) throw new KitError('failed',mergeNotCovered)
  let {authority} = read
  if (authority.state === 'finish_first') {
    if (!a.note?.trim()) throw new KitError('failed','The owner wants other work finished before PR #'+pull.number+' merges'+(authority.condition && lead.lead.id===running.id ? ': “'+authority.condition+'”' : '')+
      '. Finish it, then call this again with note saying what you did and how you checked it.')
    stateFinished(p,authority.decision,a.note)
    const settled = recordedMergeAuthority(p,running,pull)
    if (!settled) throw new KitError('stale','The owner wrote something new while this was checked. Read it, then try again.')
    authority = settled
  }
  if (authority.state === 'changed') throw new KitError('stale','The owner wrote something new while this was checked. Read it, then try again.')
  if (authority.state === 'elsewhere') throw new KitError('failed',wrongRepository)
  if (authority.state === 'held') throw new KitError('failed',authority.lead ? leadHolds(pull.number,authority.lead) : heldReason(pull.number,authority.quote))
  // The saved approval stays with the branch it was given for, so a pull request that moved needs a new answer.
  const moved = authority.state === 'approved' && p.rows(`select s.base from saved_merge_approvals s where s.owner_event=? and s.number=?
    and s.repository=? collate nocase and s.base!=?`,authority.event,pull.number,pull.repo,pull.base)[0]
  if (moved) return {card:askToMerge(p,c,running,read.request,pull,{state:'ask',why:'You approved this for '+moved.base+'. It now goes into '+pull.base+'.'}),text:cardPosted}
  // This job exists because the merge that is already on is stuck, so finding it on is not an answer.
  const unmet = authority.state === 'ask' && conditionToAsk(p,String(running.id))
  if (unmet) return {card:askToMerge(p,c,running,read.request,pull,{state:'ask',why:unmet}),text:cardPosted}
  if (authority.state !== 'approved') {
    const on = p.rows(`select w.id,w.url from github_watches w join watch_merge m on m.watch=w.id
      join saved_merge_approvals s on s.watch=m.watch and s.consent=m.consent left join watch_merge_requests r on r.watch=m.watch and r.consent=m.consent
      where w.status='watching' and w.number=? and w.repository=? collate nocase and m.base=? and s.expires>? and (r.head is null or r.head=?)`,
      pull.number,pull.repo,pull.base,Date.now(),pull.head)[0]
    if (on) return {ids:[String(on.id)],text:'Merge when ready is already on for [PR #'+pull.number+']('+on.url+'), from the owner’s other request. Nothing is left to do for this merge.'}
    const moved = personalMergeWatches(p,lead.lead,pull.number,pull.repo).find(w=>w.status==='watching' &&
      newCommitPending(p,w,{baseBranch:pull.base,head:pull.head}))
    if (moved) return {ids:[String(moved.id)],text:'Merge when ready is on for [PR #'+pull.number+']('+moved.url+'), and the owner approved an earlier commit on a card. Wolfpack compares the new commit with it. It asks the owner by itself if there is more in it than '+pull.base+'. Do not ask them.'}
    const other = await otherwise?.()
    if (other) return other
    if (authority.state !== 'ask') throw new KitError('stale','Try this merge again.')
    return {card:askToMerge(p,c,running,read.request,pull,authority),text:cardPosted}
  }
  const {event,expires,gate,head} = authority
  // The owner's newest word on this pull request counts, whether it was the approval or the stop.
  const stop = standingStop(p,pull.repo,pull.number,event,[lead.lead.root,running.root])
  if (stop) return {card:askToRestart(p,c,running,stop,pull),text:'The owner approved this merge, but its watch was stopped after that. They have a card asking once whether to turn it back on. This job continues when they answer.'}
  return enableOrderedMerge(p,read.request.lead,{ownerEvent:event,target:pull,url:link.url,head,saved:{task:String(running.id),event,expires,gate}},signal,lookupProject,
    () => { const now = recordedMergeAuthority(p,running,pull); return now?.state==='approved' && now.event===event },() => p.guard(running),offWatch(p,pull.repo,pull.number))
}

// Lets toolkit.check give a refusal merge_when_ready would give, without starting a watch, asking a model or reading GitHub.
export function mergeRequestRefusal(p: Pack, c: Principal, wanted: string) {
  const task = p.rows('select t.* from segments s join tasks t on s.task=t.id where s.id=? and s.thread=? and t.owner=?',c.run,c.session,c.member)[0]
  const request = task && ownerRequest(p,task,{about:target(wanted).number})
  return !request ? mergeNotCovered : request.limitedBy && leadLimitText(request.limitedBy)
}

function matchesWatch(w: Row, ref: ReturnType<typeof target>) {
  return w.number===ref.number && (!ref.repository || w.repository.toLowerCase()===ref.repository.toLowerCase())
}

function confirmChatWatchMerge(p: Pack, task: Row, w: Row, ownerEvent: string, head?: string, state: Snapshot = JSON.parse(w.snapshot), saved?: SavedMergeSource) {
  const c = ownerPrincipal(p,task.owner)
  access(p,c,'github.watch')
  access(p,c,'github.issues')
  access(p,c,'github.pull_request')
  const grants = new Set(allowedSources(p,c).map(s=>s.id))
  if (JSON.parse(w.resources).some((id:string)=>!grants.has(id))) throw new KitError('denied','Access to this watch changed.')
  const label = '[PR #'+w.number+']('+w.url+')'
  const pinned = head ? {expectedHead:head} : {}
  if (state.state === 'MERGED') return {id:w.id,ids:[w.id],text:label+' is already merged.',...pinned}
  const stamp = 'owner-merge:'+ownerEvent
  const previous = p.rows('select detail from watch_events where watch=? and stamp=?',w.id,stamp)[0]
  if (!state.baseBranch) throw new KitError('stale','GitHub did not verify the target branch.')
  const roots = [task.root,...(saved ? p.rows('select root from tasks where id=?',saved.task).map(row=>row.root) : [])]
  if (standingStop(p,w.repository,w.number,ownerEvent,roots))
    throw new KitError('failed','The watch on this pull request was stopped after the owner’s request to merge it.')
  // The owner's latest decision stands, even after the merge is turned off. An older order that arrives late cannot replace it.
  if (saved && !previous && mergeDecidedAfter(p,w.id,saved.event))
    throw new KitError('failed','The owner has since made a newer decision about merging this PR. Check its current watch.')
  if (saved && !(previous && mergeDecidedAfter(p,w.id,saved.event))) {
    const invalid = savedMergeApprovalHold(p,w,state.baseBranch,{
      ...saved,owner_event:saved.event,repository:String(w.repository).toLowerCase(),number:w.number,base:state.baseBranch,
    })
    if (invalid) throw new KitError('failed',invalid)
    const policy = p.rows('select * from watch_merge where watch=?',w.id)[0]
    const old = policy && savedMergeApproval(p,w.id,policy.consent)
    if (policy && old?.owner_event !== saved.event) p.run('delete from watch_merge where watch=? and consent=?',w.id,policy.consent)
  }
  if (previous) return {id:w.id,ids:[w.id],text:p.rows('select 1 from watch_merge where watch=?',w.id).length ? previous.detail : 'Merge when ready has since been turned off for '+label+'.',...pinned}
  enableWatchMerge(p,w.id,state.baseBranch,state.draft)
  takeBackStops(p,w.repository,w.number)
  if (saved) saveMergeApproval(p,w,state.baseBranch,saved)
  // The owner named this pull request, so the rules for landing it unasked no longer apply.
  ownerSetsMerge(p,w.id,true)
  if (head || w.thread !== task.thread || w.member !== task.owner) recordMergeRequest(p,w.id,task.thread,task.owner,ownerEvent,head)
  // Install consent first so optional CI failures do not enqueue a repair.
  setCare(p,w,state,true)
  const detail = 'Merge when ready is on for '+label+' into `'+state.baseBranch+'`. I’ll recheck the required checks and reviews before merging. I can’t skip them to merge it sooner.'+
    (state.draft && !p.one('select ready_observed from watch_merge where watch=?',w.id).ready_observed
      ? ' It’s still a draft, so I’ll mark it ready for review myself. Don’t ask anyone to do that.' : '')
  p.run('insert into watch_events(watch,stamp,detail,at) values(?,?,?,?)',w.id,stamp,detail,Date.now())
  chatMergeStatuses(p,w.id)
  return {id:w.id,ids:[w.id],text:detail,...pinned}
}
export async function authorizeIssueBatchMerge(
  p: Pack,
  lead: Row,
  worker: string | null,
  pr: {url:string;base:string},
  repository: string,
  signal: AbortSignal,
  closingIssue?: string,
  lookupProject = projectLookup,
) {
  const target = githubItemLink(pr.url)
  const issue = githubItemLink(closingIssue)
  if (target?.kind !== 'PR' || target.repo !== repository.toLowerCase() ||
      (closingIssue && (issue?.kind !== 'Issue' || issue.repo !== target.repo))) return
  if (issue && !authorizesExistingIssuePR(lead.input,pr.base))
    return 'Adopting an existing PR needs an explicit backlog instruction for '+pr.base
  const source = p.rows(`select e.id,b.homebase from issue_batches b join events e on e.task=b.task
    where b.task=? and b.repository=? collate nocase and b.finish='closed'
    and e.author='owner' and e.kind='text' and json_extract(e.body,'$.text')=?
    and (b.base is null or b.base=?) and exists(select 1 from issue_batch_items item
      where item.batch=b.task and item.closed_at is null and (
        (item.url=? and b.base=? and exists(select 1 from serial_issue_batches s where s.batch=b.task))
        or (item.worker=? and exists(select 1 from consultation_pr_targets c
          where c.task=item.worker and c.url=? and c.opened=1 and c.home_repo=1))))`,
    lead.id,repository,lead.input,pr.base,issue?.url ?? null,pr.base,worker,target.url)[0]
  if (!source) return
  const stamp = 'owner-merge:'+source.id
  const prior = p.rows(`select w.id, m.detail, m.consent from github_watches w join watch_events e on e.watch=w.id
    left join watch_merge m on m.watch=w.id where w.url=? collate nocase and e.stamp=?`,target.url,stamp)[0]
  if (prior && (!prior.consent || !endedBatchMerge(p,prior.id,prior.consent)))
    return prior.detail ?? 'Merge when ready was turned off for '+target.url
  const initialPolicies = p.rows(`select w.id,m.consent from github_watches w join watch_merge m on m.watch=w.id
    where w.url=? collate nocase`,target.url)
  const owner = ownerPrincipal(p,lead.owner)
  const guard = () => {
    signal.throwIfAborted()
    owner.guard()
    if (storedWorkspace(p).homebase!==source.homebase) throw new KitError('stale','The Pack homebase changed.')
    if (!p.rows("select 1 from tasks where id=? and state='waiting_for_teammate'",lead.id).length)
      throw new KitError('stale','The issue batch is no longer active.')
  }
  access(p,owner,'github.watch')
  access(p,owner,'github.issues')
  access(p,owner,'github.pull_request')
  const resources = new Set<string>(['github.issues'])
  const result = await manageWatches(p,owner,{action:'start',target:target.url,care:true},async number=>{
    const current = await lookupProject(p,owner,'github.issues',{number,expectedRepository:repository},signal,undefined,resources)
    if (!('issues' in current) || !current.configuredRepository) throw new KitError('failed','GitHub did not return PR evidence.')
    const observed = current.issues?.[0]
    if (!observed || observed.url.toLowerCase()!==target.url || observed.baseBranch!==pr.base)
      throw new KitError('stale','The closing PR changed. I’ll recheck its current base.')
    if (issue && (observed.state !== 'OPEN' || observed.tracking?.homeClosingIssue !== issue.url))
      throw new KitError('stale','GitHub could not verify this PR closes only the assigned issue from a branch in this repository.')
    if (issue && observed.tracking?.draft !== false)
      throw new KitError('stale','The closing PR is still a draft. Resume once its author marks it ready.')
    return current
  },guard,Date.now(),resources)
  guard()
  const found = result.watches[0]
  if (!found || found.status !== 'watching') return
  return p.tx(() => {
    guard()
    if (issue && issueBatchHasOtherWork(p,lead.id,issue.url)) return 'Waiting for the current issue to close'
    const watch = p.one(`select w.* from github_watches w where w.url=? collate nocase and w.status='watching'
      and (w.member=? or exists(select 1 from watch_subscribers where watch=w.id and thread=?))
      order by (w.member=?) desc,w.checked desc limit 1`,found.url,lead.owner,lead.thread,lead.owner)
    if (JSON.parse(watch.snapshot).baseBranch !== pr.base) throw new KitError('stale','The watched base changed.')
    const policy = p.rows('select base,consent from watch_merge where watch=?',watch.id)[0]
    const initial = initialPolicies.find(p=>p.id===watch.id)
    if (initial && initial.consent !== policy?.consent)
      return 'The merge setting changed during the GitHub check.'
    const expired = policy?.base===pr.base && endedBatchMerge(p,watch.id,policy.consent)
    if (expired) {
      if (p.rows(`select 1 from issue_batch_reviews r join tasks t on t.id=r.task where r.watch=?
        and t.state in ('queued','running','waiting_for_input','waiting_for_teammate','waiting_for_approval')`,watch.id).length)
        return 'Waiting for the previous backlog’s review to finish before rechecking this PR.'
      archiveIssueBatchReviews(p,watch.id,policy.consent)
      p.run('delete from watch_merge where watch=? and consent=?',watch.id,policy.consent)
      p.run('delete from watch_events where watch=? and stamp=?',watch.id,stamp)
    }
    if (standingStop(p,watch.repository,watch.number,source.id,[lead.root]))
      return 'Its watch was stopped after this backlog was requested. Merging waits for the owner.'
    const confirmation = confirmChatWatchMerge(p,lead,watch,source.id).text
    if (!policy || expired) {
      p.run(`insert or replace into serial_issue_batch_watches(batch,watch,consent)
        select batch,watch,consent from serial_issue_batches,watch_merge where batch=? and watch=?`,lead.id,watch.id)
      if (issue) p.run(`insert into issue_batch_existing_prs(batch,watch,consent,issue)
        select batch,watch,consent,? from serial_issue_batch_watches where batch=? and watch=?`,issue.url,lead.id,watch.id)
    }
    return confirmation
  })
}

const stopped = (p: Pack, r: Row) => ({
  url: r.url,
  status: 'stopped',
  title: '',
  summary: 'Stopped watching',
  minutes: watchPolicy(p,r.id).minutes,
  checked: r.checked,
  next: null,
  error: null,
})

const threadsRead = (w: Row, item: Row, state: Snapshot) =>
  item.url?.toLowerCase() === w.url.toLowerCase() && state.kind === 'pull_request' && /^[a-f0-9]{40}$/.test(state.head ?? '') &&
  Number.isInteger(state.threads) && !!state.coverage?.split(' · ').includes('Threads complete')

/** A side quest reports the feedback on the pull request it has, under the same proof as a repair job. */
async function reportHeldFeedback(p: Pack, c: Principal, a: Row, lookup: Lookup, guard: () => void, now: number) {
  if (a.disposition !== 'handled' || !a.note?.trim() || !a.target)
    throw new KitError('failed','A side quest reports only feedback it has dealt with: target the pull request, use disposition handled and note what you did. If you cannot, wait with work.side and say what is missing.')
  const ref = target(a.target)
  const find = () => {
    const side = p.rows(`select w.* from github_watches w where w.status='watching' and w.number=? and (? is null or w.repository=? collate nocase)`,
      ref.number,ref.repository ?? null,ref.repository ?? null).flatMap(w => {
      const mine = sideRepair(p,c,w.url)
      return mine?.watch===w.id && careRecord(p,w.id) ? [{w,task:mine!.task,id:sideHolding(p,w.url)!.id}] : []
    })
    if (side.length !== 1) throw new KitError('denied','This side quest does not have that pull request, so its follow-up reports the feedback.')
    return side[0]
  }
  const {w} = find()
  const {item,state} = snapshot(await lookup(w.number,w.repository),w.number)
  guard()
  if (!threadsRead(w,item,state)) throw new KitError('failed','GitHub has not confirmed the full review conversation list. Try again in a minute.')
  if (state.threads !== 0) throw new KitError('failed',`GitHub still shows ${state.threads} unresolved review conversation(s). Deal with each and resolve its thread, then report.`)
  return p.tx(() => {
    const held = find()
    const later = settleHeldFeedback(p,held.id,held.w,state,held.task,scrub(a.note).trim(),now)
    if (later.length) noteTold(p,held.id,later.map(link=>({watch:held.w.id,link})),now)
    return {watches:[view(currentWatch(p,held.w.id))],truncated:false,
      confirmation:later.length ? 'Saved. Newer feedback is still open: '+later.join(' ') : 'Saved. No feedback is left on this pull request.'}
  })
}

/** Who has the watch a request did not reach, and what brings it back. */
export function watchElsewhere(p: Pack, c: Principal, wanted: string) {
  const ref = target(wanted)
  const w = p.rows(`select w.url,w.status,w.member,a.name from github_watches w join agents a on a.id=w.member
    where w.number=? and (? is null or w.repository=? collate nocase) and w.status!='consolidated' order by (w.status='watching') desc,w.checked desc limit 1`,
    ref.number,ref.repository ?? null,ref.repository ?? null)[0]
  if (!w) return
  const off = ['stopped','paused'].includes(w.status)
  return (w.member===c.member ? 'Your watch on ' : w.name+' has the watch on ')+w.url+(w.member===c.member ? ' is ' : ', and it is ')+w.status+'.'+
    (off ? ' If the owner approved merging it, merge_when_ready turns the watch back on, or asks them once when it was stopped after that.' : '')
}

export async function manageWatches(
  p: Pack,
  c: Principal,
  a: Row,
  lookup: Lookup,
  guard: () => void,
  now = Date.now(),
  resources = new Set<string>(),
  ownerMergeHandoff?: (watch: Row, state: Snapshot) => {watches: ReturnType<typeof view>[]; truncated: boolean},
) {
  guard()
  if (a.action === 'merge_when_ready') throw new KitError('denied','Merge requests belong to the owner’s personal chat.')
  if (c.side === 'side' && a.care === true)
    throw new KitError('denied','This side session does the repairs itself. Follow it with care=false and wait for its changes with work.side.')
  if (a.watcher && (a.action !== 'start' || c.care || c.monitorAssist || c.appDraft))
    throw new KitError('denied','A teammate can be assigned when starting a watch.')
  if (a.action === 'list') {
    const rows = p.rows(
      `select w.*,d.minutes,m.base merge_base,m.detail merge_detail,m.head merge_head from github_watches w
        left join watch_details d on d.watch=w.id left join watch_merge m on m.watch=w.id where (? is null or w.id=?) and
        (member=? or exists(select 1 from watch_subscribers u join threads h on u.thread=h.id where u.watch=w.id and h.owner=?)
          or exists(select 1 from watch_care j join tasks worker on worker.id=j.task where j.watch=w.id and worker.id=? and worker.owner=?))
        and status='watching' and not exists
          (select 1 from json_each(w.resources) x where not exists(select 1 from kit_sources s where s.id=x.value)
           or exists(select 1 from kit_denials d where d.member in (w.member,?) and d.resource=x.value)) order by next_at limit 101`,
      c.care?.watch ?? null,c.care?.watch ?? null,c.member,c.member,c.care?.task ?? null,c.member,c.member,
    )
    for (const row of rows.slice(0, 100))
      for (const id of JSON.parse(row.resources)) resources.add(id)
    return {
      watches: rows.slice(0, 100).map(view),
      truncated: rows.length > 100,
    }
  }
  if (a.action === 'report' && !c.care && c.side === 'side') return reportHeldFeedback(p,c,a,lookup,guard,now)
  if (a.action === 'report') {
    if (!c.care) throw new KitError('denied','Only the assigned watch task can record this outcome. Return your findings to the task that asked; leave the watch report to the assigned watcher.')
    if (!a.note || !['handled','waiting','critical','needs_decision'].includes(a.disposition)) throw new KitError('denied','Supply a short factual note and a disposition: handled, waiting, needs_decision or critical.')
    const assignment = c.care
    const w = p.rows(`select w.* from github_watches w join watch_care j on j.watch=w.id
      join tasks worker on worker.id=j.task
      where w.id=? and worker.id=? and worker.owner=? and w.status='watching'`,
      assignment.watch,assignment.task,c.member)[0]
    if (!w) throw new KitError('stale','The assignment has changed.')
    const note = scrub(a.note).trim()
    if (!note) throw new KitError('failed', 'Supply a short factual outcome.')
    if (a.disposition !== 'waiting' && careRecord(p,w.id)?.strategy === 'sort')
      throw new KitError('failed','This job only finds out what is missing. Report waiting with the missing field: '+missingGuide+'.')
    guard()
    if (a.disposition === 'handled') {
      if (careRecord(p,w.id)?.task !== assignment.task) throw new KitError('stale','The assignment has changed.')
      const observed = await lookup(w.number,w.repository)
      guard()
      const {item,state} = snapshot(observed,w.number)
      if (!threadsRead(w,item,state))
        throw new KitError('failed','GitHub has not confirmed the full review conversation list. Recheck this PR and report waiting if the list is unavailable.')
      if (state.threads !== 0) throw new KitError('failed',`GitHub still shows ${state.threads} unresolved review conversation(s). Address each finding, reply with the verification, resolve its thread, then report. Use waiting for a specific remaining blocker.`)
    }
    if (a.disposition === 'needs_decision' && !['scope_review','behavior_review'].includes(careRecord(p,w.id)?.strategy))
      throw new KitError('failed','Owner behavior decisions are available for recurring review findings.')
    if (a.disposition === 'needs_decision' && !asksDecision(note))
      throw new KitError('failed','The owner can only answer a question about intended behavior. Ask one, or use waiting and name the dependency. Never hand the owner a command to run, a failed read or missing access.')
    if (a.disposition === 'critical') {
      const verified = ['production_outage','data_loss','confirmed_compromise'].includes(a.impact)
        && externalEvidenceUrl(a.evidence)
        && p.rows(`select 1 from kit_activity k join kit_provenance v on v.invocation=k.id
          where k.root=? and k.outcome='ok' and k.tool in ('github.issues','github.repository')
          and exists(select 1 from json_each(v.refs) where lower(value)=lower(?))`, c.root, a.evidence).length
      if (!verified) throw new KitError('failed','A critical alert needs a confirmed production impact and a source from a successful live read in this task.')
    }
    return p.tx(() => {
      const result = p.run(`update watch_care set disposition=?,note=?,feedback=case
        when ?='handled' and feedback=(select feedback from watch_care_jobs where task=?) then '' else feedback end
        where watch=? and task=? and coalesce(disposition,'')!='needs_decision'`, a.disposition,note,a.disposition,assignment.task,w.id,assignment.task)
      if (!result.changes) throw new KitError('stale','The assignment has changed.')
      const round = careRecord(p,w.id)!
      const state = JSON.parse(w.snapshot)
      const assigned = p.one('select head from watch_repair_rounds where task=?',assignment.task).head
      // Marking a thread independent can release a merge, so it counts only on the commit this job was given.
      const moved = !!a.independentThreads?.length && (state.head !== assigned || (!!a.revision && a.revision !== assigned))
      if (a.independentThreads?.length && !a.revision)
        throw new KitError('failed','Supply the revision whose review threads you checked: '+assigned+'.')
      if (a.independentThreads?.length && !moved) {
        for (const id of a.independentThreads) {
          const thread = state.openThreads?.find((t:WatchThread) => t.id===id)
          if (!thread || thread.reviewer) throw new KitError('failed','Choose an open thread independent of the two requested reviewers.')
          if (!thread.disposition) recordThreadDecision(p,c,a.revision,thread,'independent')
        }
      }
      const dependency = a.disposition === 'waiting' ? scrub(a.dependency ?? '').trim() || null : null
      if (a.disposition === 'waiting' && ['compare','verify_dependency'].includes(round.strategy) && !dependency)
        throw new KitError('failed','Name the specific dependency to check next in the dependency field.')
      const missing = a.disposition === 'waiting' ? a.missing as MissingReason | undefined : undefined
      if (a.disposition === 'waiting' && !missing)
        throw new KitError('failed','Say what is missing in the missing field: '+missingGuide+'.')
      p.run('update watch_repair_rounds set note=?,dependency=?,missing=?,ability=? where task=?',note,dependency,missing ?? null,
        missing ? repairAbilities[missing] ?? null : null,assignment.task)
      settleLimitHit(p,assignment.task,now)
      if (a.disposition === 'waiting') {
        const {minutes} = watchPolicy(p,w.id)
        const attempts = round.attempts
        const delay = Math.min(6*3600000,minutes*60000 * 2**Math.min(8,Math.max(0,attempts-1)))
        const due=attempts<=1?Math.min(now+delay,w.next_at):now+delay
        p.run('update watch_care set next_work=? where watch=?',due,w.id)
      }
      if (a.disposition === 'handled') {
        // Verify the reported result immediately. Recurring findings keep their
        // normal retry window even when a worker reports the same outcome twice.
        const retryAt=now+watchPolicy(p,w.id).minutes*60000
        p.run('update watch_care set next_work=min(next_work,?) where watch=?',retryAt,w.id)
        p.run('update github_watches set next_at=min(next_at,?) where id=?',now,w.id)
      }
      if (a.disposition === 'critical' && p.run('insert or ignore into watch_care_alerts values(?,?,?)',w.id,a.evidence,a.impact).changes)
        p.event(w.thread,assignment.task,w.member,'text',{text:'Critical incident on [PR #'+w.number+']('+w.url+'). '+note+' [Evidence]('+a.evidence+')'})
      recordManagedPRWait(p,w.id,now)
      return {watches:[view(currentWatch(p,w.id))],truncated:false,
        ...(moved && {confirmation:'Report saved. The PR moved to a new commit during this job, so no thread was marked independent. The next check looks at the threads on the new commit. Do not send this report again.'})}
    })
  }
  const ref = target(a.target)
  // Stop also reaches the watches shared with this wolf that list shows it, from the owner's own chat.
  if (a.action === 'stop' && c.privateAccess && !c.care && !c.scheduled && !c.monitorAssist && !c.goalRecipient) {
    const shared = p.rows(
      `select w.* from github_watches w where w.member!=? and w.status in ('watching','paused') and w.number=?
        and (? is null or w.repository=? collate nocase)
        and exists(select 1 from watch_subscribers u join threads h on u.thread=h.id where u.watch=w.id and h.owner=?)`,
      c.member, ref.number, ref.repository ?? null, ref.repository ?? null, c.member,
    )
    const own = p.rows(
      "select * from github_watches where member=? and status in ('watching','paused') and number=? and (? is null or repository=? collate nocase)",
      c.member, ref.number, ref.repository ?? null, ref.repository ?? null,
    )
    if (shared.length) {
      const rows = [...own, ...shared]
      if (new Set(rows.map(r=>String(r.repository).toLowerCase())).size > 1)
        throw new KitError('failed','This number is watched in multiple repositories. Use the full URL.')
      for (const row of rows) {
        stopWatch(p,row.id,c.actor==='agent' ? {by:'agent',root:c.root} : byOwner)
      }
      return {watches:rows.map(r=>stopped(p,r)),truncated:false}
    }
  }
  if (['stop','pause','resume','configure'].includes(a.action)) {
    const matches = p.rows(
      "select * from github_watches where member=? and status!='consolidated' and number=? and (? is null or repository=? collate nocase)",
      c.member,
      ref.number,
      ref.repository ?? null,
      ref.repository ?? null,
    )
    if (matches.length > 1)
      throw new KitError(
        'failed',
        'This number is watched in multiple repositories. Use the full URL.',
      )
    if (matches.length){
      const row=matches[0]
      if(a.action==='stop'){
        stopWatch(p,row.id,c.actor==='agent' ? {by:'agent',root:c.root} : byOwner)
      }
      else if(a.action==='pause'||a.action==='resume'){
        if(!['MERGED','CLOSED'].includes(JSON.parse(row.snapshot).state))
          p.tx(() => {
            changeWatchPause(p,row.id,a.action==='pause',now)
            if (a.action==='pause') recordStop(p,row.id,c.actor==='agent' ? {by:'agent',root:c.root} : byOwner,now)
            else forgetAgentStop(p,row.id)
          })
      }
      configureWatch(p,row.id,a,now)
      if (a.action==='configure' && a.care !== undefined) p.tx(() => setCare(p,row,JSON.parse(row.snapshot),a.care,now))
      if(a.action!=='stop')return {watches:[view(currentWatch(p,row.id))],truncated:false}
    }
    return {
      watches: matches.map(r=>stopped(p,r)),
      truncated: false,
    }
  }
  // The caller supplies the evidence. The named teammate owns the watch and its future work.
  const destination = () => {
    if (!a.watcher) return {member:c.member, thread:c.actor === 'owner' ? c.session.slice(5) : c.session}
    const matches = p.rows(`select a.id member, a.name, h.id thread from roster_agents a
      join app_threads h on h.owner=a.id and h.peer is null and not exists(select 1 from groups g where g.id=h.id)
      where a.id=? or a.name=? collate nocase`,a.watcher,a.watcher)
    if (matches.length !== 1) throw new KitError('failed',matches.length ? 'Several members have that name. Use the Pack member ID.' : 'Choose an active member of this Pack.')
    const recipient = ownerPrincipal(p,matches[0].member)
    access(p,recipient,'github.watch')
    access(p,recipient,'github.issues')
    const grants = new Set(allowedSources(p,recipient).map(s => s.id))
    if ([...resources].some(id => !grants.has(id))) throw new KitError('denied','The assigned member cannot access this watch source.')
    return matches[0]
  }
  const assigned = destination()
  const before=p.rows('select id,generation,checked from github_watches where number=? and (? is null or repository=?)',ref.number,ref.repository??null,ref.repository??null)
  const result = await lookup(ref.number, ref.repository)
  guard()
  const { item, state } = snapshot(result, ref.number)
  if (a.kind && state.kind !== a.kind)
    throw new KitError('failed', a.kind === 'pull_request' ? 'Choose a GitHub pull request.' : 'Choose a GitHub issue.')
  const latest = destination()
  if (latest.member !== assigned.member || latest.thread !== assigned.thread)
    throw new KitError('stale','The assigned teammate changed during the GitHub lookup.')
  const member = assigned.member
  const thread = p.one(
    'select id from active_threads where id=? and owner=? and peer is null and id not in(select id from groups)',
    assigned.thread, member,
  ).id
  const identified = state.providerId && p.rows('select w.* from watch_details d join github_watches w on d.watch=w.id where d.provider_id=?',state.providerId)[0]
  const canonical = identified || (a.watcher && p.rows("select * from github_watches where repository=? collate nocase and number=? and status!='consolidated' order by (member=?) desc,(status='watching') desc,checked desc limit 1",result.configuredRepository,ref.number,member)[0])
  const prior=before.find(w=>w.id===canonical?.id)
  if(canonical && prior && (prior.checked!==canonical.checked||prior.generation!==canonical.generation))throw new KitError('stale','Watch changed during lookup. Retry with its current state.')
  if (a.watcher && canonical && canonical.member !== member) {
    if (c.actor === 'owner' && ownerMergeHandoff && identified && canonical.repository.toLowerCase() === result.configuredRepository.toLowerCase())
      return ownerMergeHandoff(canonical,state)
    const name = p.one('select name from agents where id=?',canonical.member).name
    throw new KitError('failed','This item already has a watch owned by '+name+'. Its status is '+canonical.status+'.')
  }
  if(canonical && canonical.repository.toLowerCase()!==result.configuredRepository.toLowerCase()){
    p.run('update github_watches set repository=?,url=?,generation=generation+1 where id=?',result.configuredRepository,item.url,canonical.id)
  }
  if (canonical && canonical.member !== member) {
    return p.tx(() => {
      p.run('insert or ignore into watch_subscribers values(?,?)',canonical.id,thread)
      if (canonical.status !== 'watching' && state.state === 'OPEN') {
        const retired = !p.rows('select id from active_agents where id=?',canonical.member).length
        if (retired || c.actor === 'owner') {
          const member = retired ? c.member : canonical.member
          const destination = retired ? thread : canonical.thread
          p.run("update github_watches set member=?,thread=?,status='watching',generation=generation+1,checked=?,next_at=?,resources=?,snapshot=?,error=null where id=?",
            member,destination,now,now+watchPolicy(p,canonical.id).minutes*60000,JSON.stringify([...resources].filter(id=>id!=='github.issues')),JSON.stringify(state),canonical.id)
        }
      }
      const updated=p.one('select * from github_watches where id=?',canonical.id)
      if (a.care === true && c.actor === 'owner') setCare(p,updated,state,true,now)
      return {watches:[{...view(currentWatch(p,updated.id)),watchId:updated.id}],truncated:false}
    })
  }
  const status = state.state === 'OPEN' ? 'watching' : 'finished'
  return p.tx(() => {
  // Repeated starts keep the original comparison point, including changes waiting to be reported.
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,?,?,?,?,?,?,?,?)
    on conflict(member,repository,number) do update set thread=excluded.thread,url=excluded.url,resources=excluded.resources,snapshot=excluded.snapshot,status=excluded.status,checked=excluded.checked,next_at=excluded.checked+60000*coalesce((select minutes from watch_details where watch=github_watches.id),?),error=null,generation=generation+1 where github_watches.status!='watching' or excluded.status='finished'`,
    randomUUID(),
    member,
    thread,
    result.configuredRepository,
    ref.number,
    item.url,
    JSON.stringify([...resources].filter(id=>id!=='github.issues')),
    JSON.stringify(state),
    status,
    now,
    now + watchMinutes * 60000,
    watchMinutes,
  )
  const saved = p.one('select * from github_watches where member=? and repository=? and number=?',member,result.configuredRepository,ref.number)
  forgetAgentStop(p,saved.id)
  // Starting a notification watch again cannot downgrade an existing babysitter,
  // its cadence, or its merge consent. Explicit changes belong to configure.
  const alreadyManaged = !!careRecord(p,saved.id)
  if (!alreadyManaged || a.care === true) configureWatch(p,saved.id,a,now)
  if (a.care === true) setCare(p,saved,state,true,now)
  else if (status === 'finished') suspendCare(p,saved.id)
  if (a.care === false && !alreadyManaged) p.run('insert or ignore into watch_passive values(?)',saved.id)
  if(state.providerId)p.run('update watch_details set provider_id=?,repository_id=? where watch=?',state.providerId,state.repositoryId??null,saved.id)
  // Rereading an active watch answers with current evidence. The background
  // poll retains its comparison point so it can still report pending changes.
  return {watches:[{...view({...currentWatch(p,saved.id),snapshot:JSON.stringify(state),checked:now,error:null}),watchId:saved.id,watcher:p.one('select name from agents where id=?',member).name,care:!!careRecord(p,saved.id)}],truncated:false}
  })
}
// Returns when the next check can start, or nothing when one can start now.
// The Nth most recent dispatch leaves the rolling window exactly one hour later.
export function pollSlotOpensAt(p: Pack, now: number, priority: boolean): number | undefined {
  const [cutoff] = p.rows('select at from watch_attempts where at>? order by at desc limit 1 offset ?',
    now-3600000, hourlyPollBudget+(priority ? priorityPolls : 0)-1)
  return cutoff && cutoff.at+3600000
}
export function dispatchWatch(p: Pack, now = Date.now(), id?: string) {
  if (p.one('select paused from pack').paused) return
  for (const {id: orphan} of p.rows("select id from github_watches where status='watching' and member not in(select id from active_agents)")) {
    p.run("update github_watches set status='paused',generation=generation+1 where id=?",orphan)
    recordStop(p,orphan,{by:'wolfpack'},now)
  }
  const w = p.rows(
    `select w.*,h.root,${approvedMerge} merging from github_watches w join active_threads h on h.id=w.thread,pack
    where pack.paused=0 and w.status='watching' and ${id ? 'w.id=?' : 'w.next_at<=?'} and not exists
    (select 1 from github_watch_checks x join tasks t on t.id=x.task where x.watch=w.id and x.generation=w.generation and t.state in ('queued','running'))
    order by merging desc, w.next_at, w.checked, w.id limit 1`,
    id ?? now,
  )[0]
  if (!w) return
  const opens = pollSlotOpensAt(p, now, !!id || !!w.merging)
  if (opens) {
    if (w.next_at <= now) p.run('update github_watches set next_at=? where id=?', opens, w.id)
    return
  }
  return p.tx(() => {
    const root = randomUUID(),
      label = 'Check GitHub #' + w.number
    p.run(
      'insert into roots(id,objective,context_root) values(?,?,(select coalesce(context_root,id) from roots where id=?))',
      root,
      label,
      w.root,
    )
    const task = p.task(root, w.member, w.thread, label)
    p.run(
      'insert into github_watch_checks values(?,?,?)',
      task,
      w.id,
      w.generation,
    )
    p.run(
      'update github_watches set next_at=? where id=?',
      now + watchPolicy(p,w.id).minutes * 60000,
      w.id,
    )
    p.run('delete from watch_attempts where at<?',now-86400000)
    p.run('insert into watch_attempts values(?,?)',task,now)
    attachWakeSignals(p,w.id,task,now)
    prunePollTasks(p)
    return task
  })
}
const foreignKeys = new WeakMap<Pack, {version: number, refs: Row[]}>()
function referencing(p: Pack, table: string, own: string[]) {
  const version = p.one('pragma schema_version').schema_version
  const cached = foreignKeys.get(p)
  const refs = cached && cached.version === version ? cached.refs : p.rows(`select m.name tbl,f."from" col,f."table" parent from sqlite_master m
    join pragma_foreign_key_list(m.name) f where m.type='table' and f."table" in ('tasks','segments','roots')`)
  if (cached?.version !== version) foreignKeys.set(p, {version, refs})
  return refs.filter(r => r.parent === table && !own.includes(r.tbl))
}
function referenced(p: Pack, refs: Row[], ids: string[]) {
  const json = JSON.stringify(ids), used = new Set<string>()
  for (const r of refs)
    for (const row of p.rows(`select distinct "${r.col}" id from "${r.tbl}" where "${r.col}" in (select value from json_each(?))`, json))
      used.add(row.id)
  return used
}
// Where the last sweep stopped, so polls that must stay never hide the ones behind them.
const pollCursor = new WeakMap<Pack, number>()
// A running or paused watch keeps its latest checks for its own history. One that ended keeps the last.
// Signal receipts store a check's id as plain text. They stay, and nothing reads the check through them.
export function prunePollTasks(p: Pack, keep = 20, limit = 25) {
  const after = pollCursor.get(p) ?? 0
  const candidates = p.rows(`with ranked as (select rowid seq,task,watch,row_number() over (partition by watch order by rowid desc) n from github_watch_checks)
    select k.seq,t.id,t.root from ranked k join tasks t on t.id=k.task join github_watches w on w.id=k.watch
    where k.seq>? and k.n>case when w.status in ('watching','paused') then ? else 1 end and t.state in ('completed','failed','cancelled')
    order by k.seq limit ?`,after,keep,limit)
  if (candidates.length < limit) pollCursor.delete(p)
  else pollCursor.set(p, candidates.at(-1)!.seq)
  if (!candidates.length) return 0
  // What a poll read is recorded for the work it leads to. Its own copy goes with it. So does the note of which model ran it.
  const blocked = referenced(p, referencing(p,'tasks',['github_watch_checks','segments','outside_content','subscription_recovery_tasks']), candidates.map(t => t.id))
  const segments = p.rows('select id,task from segments where task in (select value from json_each(?))', JSON.stringify(candidates.map(t => t.id)))
  const usedSegments = referenced(p, referencing(p,'segments',[]), segments.map(s => s.id))
  for (const s of segments) if (usedSegments.has(s.id)) blocked.add(s.task)
  const stale = candidates.filter(t => !blocked.has(t.id))
  if (!stale.length) return 0
  const ids = JSON.stringify(stale.map(t => t.id))
  // Access lineage of a deleted run protects nothing. Lineage of its tool calls stays with those receipts.
  p.run(`delete from kit_exposure where context in (select value from json_each(?1) union all
    select id from segments where task in (select value from json_each(?1)))`, ids)
  for (const table of ['segments','github_watch_checks','watch_attempts','watch_wake_checks','outside_content'])
    p.run(`delete from ${table} where task in (select value from json_each(?))`, ids)
  p.run('delete from tasks where id in (select value from json_each(?))', ids)
  const roots = p.rows(`select r.id from roots r where r.id in (select value from json_each(?)) and r.objective like 'Check GitHub #%'
    and not exists(select 1 from tasks where root=r.id)`, JSON.stringify([...new Set(stale.map(t => t.root))])).map(r => r.id)
  const usedRoots = referenced(p, referencing(p,'roots',['tasks']), roots)
  for (const r of p.rows('select coalesce(context_root,id) v from roots where coalesce(context_root,id) in (select value from json_each(?)) and context_root is not null and context_root!=id', JSON.stringify(roots)))
    usedRoots.add(r.v)
  p.run('delete from roots where id in (select value from json_each(?))', JSON.stringify(roots.filter(r => !usedRoots.has(r))))
  return stale.length
}
const pollSweeps = new WeakMap<Pack, number>()
/** Clears finished polls even when no watch is running to do it. */
export function sweepPollTasks(p: Pack, now = Date.now()) {
  if (now - (pollSweeps.get(p) ?? 0) < 60000) return 0
  pollSweeps.set(p, now)
  return p.tx(() => prunePollTasks(p, 20, 100))
}
// Spread periodic reads over the hour if the Pack requests more than its shared budget.
// Approved merges share their own checks, so a Pack with many watches does not leave one waiting for hours.
function periodicPollDelay(p: Pack, watch: string, minutes: number, desired: number) {
  const merging = p.one(`select count(*) n,coalesce(sum(w.id=?),0) own from github_watches w where w.status='watching' and ${approvedMerge}`, watch)
  const {requested} = p.one(`select coalesce(sum(60.0/coalesce(d.minutes,?)),0) requested
    from github_watches w left join watch_details d on d.watch=w.id where w.status='watching'`, watchMinutes)
  if (requested <= hourlyPollBudget) return desired
  const spread = Math.ceil(minutes * 60000 * requested / hourlyPollBudget)
  return Math.max(desired, merging.own ? Math.min(spread, Math.ceil(3600000 * merging.n / priorityPolls)) : spread)
}
function reviewPollDelay(state: Snapshot | undefined, delay: number, now: number) {
  const pending = Object.values(state?.reviewers ?? {}).filter(r => r.pending)
  if (!pending.length) return delay
  // Slow down on long-running reviews. Failed provider reads retain their normal backoff.
  const recentlyStarted = pending.some(r => r.startedAt && Date.parse(r.startedAt) > now - 10 * 60000)
  return Math.min(delay, recentlyStarted ? 60000 : 5 * 60000)
}

export function resumeWatchReads(p: Pack, now = Date.now()) {
  // A connection failure during sleep may still have a backoff after wake.
  // Dispatch through the normal queue so rate limits and in-flight reads still apply.
  for (const w of p.rows(`select w.id,w.error from github_watches w join watch_details d on d.watch=w.id
    where w.status='watching' and w.error is not null and d.attempt<=? and w.next_at>?`,now-60000,now)) {
    if (temporaryGithubRead(w.error)) p.run('update github_watches set next_at=? where id=?',now,w.id)
  }
}

export function recoverWatches(p: Pack) {
  const now = Date.now()
  p.run(`update github_watches set resources=(select json_group_array(value) from json_each(resources)
    where value!='github.issues'), next_at=min(next_at,?) where exists(
      select 1 from json_each(resources) where value='github.issues')`,now)
  resumeWatchReads(p,now)
  recoverWakeSignals(p,now)
  p.run(`update github_watches set next_at=min(next_at,?) where status='watching' and checked>0
    and error like 'Could not resolve #%Check the number and gh access to this repository, then retry.'
    and id in (select d.watch from watch_details d join watch_care c using(watch)
      where d.errors>0 and d.attempt+max(d.minutes,5)*60000<=?)`, now, now)
  // Recheck an in-progress reviewer after a restart if its last snapshot is old.
  p.run(`update github_watches set next_at=min(next_at,?) where status='watching' and error is null and checked<? and
    (json_extract(snapshot,'$.reviewers.Sentry.pending')=1 or json_extract(snapshot,'$.reviewers.Sentinel.pending')=1)
    and id in (select watch from watch_care)`,Date.now(),Date.now()-60000)

  // Read GitHub again before resuming an interrupted repair. The provisional
  // backoff belongs to the abandoned attempt, not to the newly checked head.
  p.run(`update watch_care set next_work=0 where disposition is null and task in
    (select id from tasks where state='interrupted') and watch in
    (select id from github_watches where status='watching')`)
  p.run("update github_watches set next_at=min(next_at,?) where status='watching' and id in (select c.watch from watch_care c join tasks t on t.id=c.task where t.state='interrupted')",Date.now())
  p.run(`update tasks set state='queued' where state='interrupted' and id in
    (select x.task from github_watch_checks x join github_watches w on w.id=x.watch and x.generation=w.generation where w.status='watching')
    and owner in(select id from active_agents) and root in(select id from roots where cancelled=0)`)
}
export async function runWatchCheck(
  p: Pack,
  t: Row,
  signal: AbortSignal,
  read = invoke,
  inspectReviews = readMergeEvidence,
  approveRuns = approveHeldWorkflows,
  resolveRepo = repository,
  assessReady = assessReviewReady,
) {
  const watch = () =>
    p.rows(
      "select w.* from github_watches w join github_watch_checks x on x.watch=w.id and x.generation=w.generation where x.task=? and w.status='watching'",
      t.id,
    )[0]
  const w = watch()
  if (!w) {
    p.finish(t, 'completed')
    return
  }
  const mergeConsent = () => p.rows('select consent from watch_merge where watch=?',w.id)[0]?.consent
  const startingConsent = mergeConsent()
  const reviewReady = reviewReadyWatch(p,w.id)
  let readyResult: Awaited<ReturnType<typeof assessReviewReady>> | undefined
  const homebase = storedWorkspace(p).homebase
  const started = Date.now()
  const observationOnly = t.observationOnly === true
  const startingHead = JSON.parse(w.snapshot).head
  const deckObservation = observationOnly && typeof startingHead === 'string' && /^[a-f0-9]{40}$/i.test(startingHead)
    ? { head: startingHead, generation: w.generation } : undefined
  let observedMergeStatus: string | undefined
  const seg = randomUUID()
  p.run(
    'insert into segments values(?,?,?,?,NULL,NULL,NULL,?)',
    seg,
    t.thread,
    t.id,
    p.one('select binding from threads where id=?', t.thread).binding,
    JSON.stringify({ githubWatch: w.id, deckObservation }),
  )
  const c = agentPrincipal(p, t, seg)
  const resolvedFeedback = new Set<string>()
  let failure = '',
    halt = false,
    message = '',
    state: Snapshot | undefined,
    observationRead = '',
    becameReady = false,
    reads = 0,
    recorded: Snapshot | undefined
  try {
    access(p, c, 'github.watch')
    reads++
    const r = await read(
      p,
      c,
      'github.issues',
      { number: w.number, expectedRepository: w.repository },
      signal,
    )
    if (r.outcome !== 'ok') throw new KitError(r.outcome, r.summary === 'Call cancelled or timed out.' && !signal.aborted ? 'GitHub read timed out.' : r.summary)
    observationRead = r.id
    const result = r.data as Row
    const current = result.notModified===true && result.providerId && result.providerId===JSON.parse(w.snapshot).providerId ? {item:{url:w.url},state:JSON.parse(w.snapshot) as Snapshot} : snapshot(result, w.number)
    if (current.item.url !== w.url && (!current.state.providerId || current.state.providerId!==JSON.parse(w.snapshot).providerId))
      throw new KitError(
        'stale',
        'The repository or item moved. Start a new watch with its current link.',
      )
    state = current.state
    const previousSnapshot = JSON.parse(w.snapshot) as Snapshot
    keepConflictHistory(watchObservation(p,w).snapshot,state)
    state.sentinelHistory = previousSnapshot.sentinelHistory ?? []
    state.headObservedAt = previousSnapshot.head === state.head ? previousSnapshot.headObservedAt ?? started : started
    if (state.latestReview?.emptyReview) resolvedFeedback.add(state.latestReview.url.toLowerCase())
    let mergedByWatch=false
    if (c.privateAccess && careRecord(p,w.id) && state.kind==='pull_request' && state.state==='OPEN' && state.providerId && state.repositoryId) {
      state={...state,openThreads:undefined,reviewers:undefined,requiredChecks:requiredAtObservation(state)}
      access(p,c,'github.issues')
      const wasDraft = state.draft === true
      if (wasDraft && !observationOnly) {
        becameReady = await checkWatchMerge(p,c,w,state,signal) === 'ready_for_review'
        if (becameReady) state.draft = false
      }
      // Share the same GitHub snapshot between ordinary reviewer care and optional merge.
      reads++
      const evidence=await inspectReviews(w.repository,w.number,signal).catch(() => undefined)
      signal.throwIfAborted()
      c.guard()
      access(p,c,'github.issues')
      if (evidence && evidence.pr.id===state.providerId && evidence.repo.id===state.repositoryId && evidence.pr.headRefOid===state.head) {
        const checks=summarizeChecks(evidence.contexts,evidence.ci)
        state={...state,ci:checks.ci,checks:checks.checks,failed:checks.failed,coverage:
          [checks.coverage,state.coverage?.split(' · ')[1]].filter(Boolean).join(' · ')}
        if (evidence.pr.baseRefName === state.baseBranch) {
          state.requiredChecks = evidence.requiredChecks
          if (!observationOnly && !reviewOnlyWatch(p,w.id) && state.requiredChecks?.workflowApprovals?.runs.some(run=>run.approval && run.event==='pull_request')) {
            const guard=()=>guardReview(p,c,w,signal)
            const repo=await resolveRepo(p,c,{},signal,new Set())
            if (repo.toLowerCase()===w.repository.toLowerCase()) await approveRuns(p,w.id,
              {repository:repo,number:w.number,base:evidence.pr.baseRefName,head:evidence.pr.headRefOid},
              state.requiredChecks,signal,guard)
          }
        }
        state.reviewers=reviewersForHead(evidence)
        state.openThreads=openWatchThreads(p,w.id,w.url,state.head!,evidence.reviewThreads)
        state.threads=evidence.reviewThreads.filter(thread => !thread.isResolved).length
        const reportFindings = state.reviewers.Sentinel.findings ?? []
        state.recurringReviewFiles=recurringReviewFiles(evidence.reviewThreads,reportFindings,state.sentinelHistory)
        state.sentinelHistory=rememberReportFindings(state.sentinelHistory ?? [],reportFindings)
        for (const thread of evidence.reviewThreads) {
          if (thread.isResolved !== true) continue
          for (const comment of thread.comments?.nodes ?? []) {
            if (typeof comment.url === 'string') resolvedFeedback.add(comment.url.toLowerCase())
          }
        }
        const policy = startingConsent && p.rows('select base from watch_merge where watch=? and consent=?',w.id,startingConsent)[0]
        const request = sentinelRequest(p,w.id,evidence.pr.headRefOid)
        const blockedThread = state.openThreads.find(t=>t.reviewer || !t.disposition)
        if (blockedThread) {
          const { Sentinel, Sentry } = state.reviewers
          if (Sentinel.open === null && !Sentinel.pending && !request && state.requiredChecks?.sentinelRunMissing &&
              (Sentinel.previousFindingsAt || (Sentinel.previousReviewAt && (policy || Sentry.previousReviewAt))))
            Sentinel.deferredThread=blockedThread.url
        }
        const reviewsRequired = issueReviewsRequired(p,w.repository)
        const requiredBots = reviewsRequired ? repositoryReviewBots(p,w.repository) : []
        const blockers = policy ? mergeBlockers(evidence,policy.base,request,state.reviewers,requiredBots) : []
        blockers.push(...reviewSetupStep(p,w.repository,blockers,state.reviewers ?? {}))
        if (observationOnly && policy) observedMergeStatus = blockers.join(' · ') || (t.observationDuringWork
          ? 'Waiting for the watcher’s current task to finish'
          : 'Waiting for the current repair to finish')
        if (observationOnly && policy && !wasDraft &&
            await checkWatchMerge(p,c,w,state,signal,evidence,undefined,resolveRepo) === 'review_queued')
          observedMergeStatus = undefined
        const required = requiredEntries(state.requiredChecks)
        const reviewPolicy = reviewReady && !state.draft ? reviewReadyPolicy(p) : null
        const refreshes=observationOnly ? [] : await Promise.allSettled([
          requiredBots.includes('Sentinel') || reviewPolicy?.postChecks.includes('Review: Sentinel') || required.some(check=>/\bsentinel\b/i.test(check.name))
            ? requestSentinelReview(p,c,w,state,evidence.pr,signal) : undefined,
        ])
        signal.throwIfAborted()
        c.guard()
        if (refreshes[0]?.status==='rejected')
          p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',w.id,
            'Sentinel-delay:'+state.head,'Sentinel review request delayed · checking again on the next poll',Date.now())
      }
      if (reviewReady) {
        readyResult = await assessReady(p,c,w,reviewReady,state,evidence,signal,observationOnly,resolveRepo)
        if (readyResult.transitioned) {
          becameReady = true
          state.draft = false
        }
      }
      if (!state.openThreads && previousSnapshot.head===state.head && previousSnapshot.threads===state.threads &&
          previousSnapshot.latestInline?.id===state.latestInline?.id) state.openThreads=previousSnapshot.openThreads
      let shared = evidence
      if (!wasDraft && !observationOnly) mergedByWatch=await checkWatchMerge(p,c,w,state,signal,async(...target)=>{
        if (!evidence) throw Error('GitHub reviews unavailable.')
        // The first look shares this poll's snapshot. A second look, right before merging, has to be a new one.
        const seen = shared ?? await inspectReviews(...target)
        shared = undefined
        return seen
      },undefined,resolveRepo) === true
    }
    if (mergedByWatch) {
      state={...state,state:'MERGED'}
    }
    if (state.kind==='pull_request') state.requiredChecks = keepRequired(state.requiredChecks,previousSnapshot.requiredChecks,state)
    message = changes(JSON.parse(w.snapshot), state)
    if (mergedByWatch) message=['Babysitter merged into '+state.baseBranch+' · '+String(state.head).slice(0,7),checkedEarlier(p,w,state)].filter(Boolean).join(' · ')
    if (w.error)
      message = ['checks resumed', message].filter(Boolean).join(' · ')
    access(p, c, 'github.watch')
  } catch (err) {
    signal.throwIfAborted()
    halt =
      err instanceof KitError &&
      (err.outcome === 'stale' || err.outcome === 'denied')
    failure =
      err instanceof KitError ? err.message : 'GitHub could not be checked.'
    state = undefined
    message =
      w.error === failure && !halt
        ? ''
        : temporaryGithubRead(failure) ? 'GitHub refresh delayed. Showing the last successful check. Monitoring will retry.'
        : (halt ? 'watch stopped. ' : 'check failed. ') +
          failure +
          (halt ? '' : ' Monitoring will retry.')
  }
  p.tx(() => {
    c.guard()
    record()
    if (settleWakeSignals(p,w.id,t.id,recorded,reads,Date.now()) && recorded && recorded.state === 'OPEN')
      p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'",Date.now(),w.id)
  })
  function record() {
    const current = watch()
    if (current && current.checked===w.checked) {
      if (observationOnly && state && p.rows(`select 1 from watch_live where watch=? and generation=? and observed>?
          and json_extract(snapshot,'$.head')!=?`, w.id,w.generation,started,state.head ?? '').length) {
        p.run('update github_watches set next_at=min(next_at,?) where id=?',Date.now(),w.id)
        p.finish(t,'completed')
        return
      }
      const now=Date.now(),d=watchPolicy(p,w.id),previous=JSON.parse(w.snapshot)
      // GitHub can report UNKNOWN between two readings of one conflict.
      const wasConflicted = previous.mergeable === 'CONFLICTING' || !!previous.conflicted
      if (state && state.mergeable !== 'MERGEABLE' && wasConflicted) state.conflicted = true
      if (deckObservation && state?.head === deckObservation.head && !failure && observationRead) {
        p.run("update segments set manifest=json_set(manifest,'$.deckObservation.receipt',?) where id=?", observationRead, seg)
      }
      if (observedMergeStatus && state)
        p.run('update watch_merge set detail=?,checked=?,head=? where watch=? and consent=?',observedMergeStatus,now,state.head,w.id,startingConsent)
      if(state?.providerId){
        const existing=p.rows('select watch from watch_details where provider_id=? and watch!=?',state.providerId,w.id)[0]
        if(existing){
          p.run('insert or ignore into watch_subscribers values(?,?)',existing.watch,w.thread)
          p.run("update github_watches set status='consolidated',generation=generation+1 where id=?",w.id)
          p.finish(t,'completed');return
        }
        p.run('update watch_details set provider_id=?,repository_id=? where watch=?',state.providerId,state.repositoryId??null,w.id)
      }
      if (reviewReady) {
        const head = state?.head || previous.head || reviewReady.head
        const decision = failure ? 'Blocked: '+failure : state?.state === 'OPEN' ? readyResult?.decision ?? '' : ''
        const issues = readyResult?.issues ?? reviewReady.issues
        const changed = p.run(`update watch_review_ready set head=?,decision=?,issues=?,observed_at=?,
          decision_event=case when head!=? or (decision like 'Review requested:%' and ? like 'Review requested:%' and decision!=?) then null else decision_event end
          where watch=? and consent=? and exists(select 1 from review_ready_policy where consent=?)
          and (head!=? or decision!=? or issues!=?)`,head,decision,issues,now,head,decision,decision,w.id,reviewReady.consent,reviewReady.consent,head,decision,issues)
        if (changed.changes && decision.startsWith('Review requested:') && state && !state.draft) {
          const ready = reviewReadyWatch(p,w.id)
          const issueUrls = JSON.parse(issues) as string[]
          const policy = reviewReadyPolicy(p)
          const checks = [...new Set([...requiredEntries(state.requiredChecks).map(check=>check.name),...(policy?.preChecks ?? []),...(policy?.postChecks ?? [])])].sort()
          const advisories = readyResult?.advisories.map(check=>check.name+' '+check.state) ?? []
          const existingEvent=ready.decision_event && p.rows('select body from events where id=?',ready.decision_event)[0]
          const previous=existingEvent && JSON.parse(existingEvent.body)
          if (!previous || JSON.stringify([previous.reviewReadyChecks,previous.reviewReadyIssues,previous.reviewReadyAdvisories])!==JSON.stringify([checks,issueUrls,advisories])) {
            const linkedIssues = issueUrls.map(url => `[Issue #${url.split('/').at(-1)}](${url})`).join(', ')
            const advisorySummary = advisories.join(' · ')
            const event = p.event(w.thread,t.id,w.member,'text',{
              text:`Ready for review — [PR #${w.number}](${w.url}) · ${head.slice(0,12)}\nVerified checks: ${checks.join(', ')}. No unresolved review threads.${advisorySummary ? '\nAdvisory checks: '+advisorySummary : ''}${linkedIssues ? '\n'+linkedIssues : ''}`,
              watchPullRequest: {number:w.number,title:state.title},
              reviewReady: true, reviewReadyHead:head, reviewReadyIssues:issueUrls, reviewReadyChecks:checks,
              reviewReadyAdvisories:advisories, segment: seg,
            })
            p.run('update watch_review_ready set decision_event=? where watch=? and head=? and consent=?',event,w.id,head,ready.consent)
          }
        }
      }
      const errors=failure?d.errors+1:0
      const delay = pollDelay(d.minutes,errors,failure)
      const nextDelay = failure ? delay : periodicPollDelay(p,w.id,d.minutes,reviewPollDelay(state,delay,now))
      p.run('update watch_details set attempt=?,errors=? where watch=?',now,errors,w.id)
      const status = halt
        ? 'stopped'
        : state && state.state !== 'OPEN'
          ? 'finished'
          : 'watching'
      const scheduled = becameReady && !failure ? now + 15000 : now + nextDelay + Math.floor(Math.random()*Math.min(20000,nextDelay/20))
      // A completion or proof can make the watch due during the GitHub read.
      const due = status === 'watching' && current.next_at < w.next_at ? Math.min(current.next_at, scheduled) : scheduled
      p.run(
        'update github_watches set status=?,snapshot=?,checked=?,next_at=?,error=? where id=?',
        status,
        state ? JSON.stringify(state) : w.snapshot,
        state ? now : w.checked,
        due,
        failure || null,
        w.id,
      )
      recorded = state
      if (state) recordPushCi(p,w.url,state,now)
      chatMergeStatuses(p,w.id)
      // Preserve an immediate check requested by the owner during an in-flight poll.
      const consent = mergeConsent()
      if (consent && consent !== startingConsent && status === 'watching')
        p.run('update github_watches set next_at=? where id=?',now,w.id)
      // A routine conflict is the watching agent's repair, unless alerts were chosen explicitly.
      if (state && !failure && status === 'watching' && d.policy === 'milestones' && !careRecord(p,w.id) &&
          state.mergeable === 'CONFLICTING' && !wasConflicted &&
          !p.rows('select 1 from watch_passive where watch=?',w.id).length && canRepair(p,w.member))
        setCare(p,{...w,status,snapshot:JSON.stringify(state)},state,true,now)
      const managed = !!careRecord(p,w.id)
      if (managed && state && !failure) observePublication(p,w.id,state,started)
      const feedback = state && feedbackChanges(previous,state)
      if (managed && state) {
        const advisoryNames=new Set(readyResult?.advisories.map(check=>check.name) ?? [])
        const failures=state.failed.filter(name=>!advisoryNames.has(name))
        const deferred=new Set(readyResult?.deferredChecks ?? [])
        const checkPolicy=state.requiredChecks && deferred.size ? {...state.requiredChecks,
          checks:state.requiredChecks.checks.filter(check=>!deferred.has(check.name)),
          workflows:state.requiredChecks.workflows.filter(workflow=>!deferred.has(workflow.path))} : state.requiredChecks
        const careState=advisoryNames.size || deferred.size ? {...state,failed:failures,requiredChecks:checkPolicy,
          ci:state.failed.length && !failures.length ? (state.checks?.some(check=>pendingCheck(check.state) && !advisoryNames.has(check.name)) ? 'PENDING' : 'SUCCESS') : state.ci} : state
        observeCare(p,{...w,status},careState,feedback?.link || undefined,resolvedFeedback,state.requiredChecks)
      }
      if (managed && halt) suspendCare(p,w.id)
      if (managed) recordManagedPRWait(p,w.id,now)
      const seen = message
      const asked = state && !failure && !managed && status === 'watching' ? changesToReport(p,w,state.head) : []
      const newsFor = (reader?: string) => [seen,...asked.filter(r => r.member !== reader).map(r => r.reviewer+' asked for changes')].filter(Boolean).join(' · ')
      message = newsFor()
      noteChangeRequests(p,w.id,asked)
      if (message) {
        const stamp=createHash('sha256').update(JSON.stringify([w.generation,w.checked,state||failure,message])).digest('hex')
        const inserted=p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',w.id,stamp,message,now)
        if (inserted.changes && state) {
          observeTaskInbox(p,w,Number(inserted.lastInsertRowid),homebase,observationRead,state,previous)
          wakeWorkWatchesFromGitHub(p,w.id,now)
        }
        const blocker = state && (
          ['FAILURE','ERROR','CANCELLED'].includes(state.ci) && (previous.ci !== state.ci || previous.head !== state.head) ? 'checks' :
          state.review === 'CHANGES_REQUESTED' && previous.review !== state.review ? 'review' :
          state.mergeable === 'CONFLICTING' && !wasConflicted ? 'conflict' : undefined
        )
        const blocked = !!failure || !!blocker || asked.length > 0
        if(!managed && inserted.changes && blocker && state)assistBlocker(p,{...w,snapshot:JSON.stringify(state)},d,stamp,now)
        if (inserted.changes && feedback?.messages.length)
          p.run('insert into watch_feedback(watch,event,detail,url) values(?,?,?,?) on conflict(watch) do update set event=excluded.event,detail=excluded.detail,url=excluded.url',w.id,inserted.lastInsertRowid,feedback.messages.join(' · '),feedback.link||null)
        const notify=inserted.changes && (d.policy==='all'||blocked||d.policy!=='blocked'&&(status==='finished'||w.error||state?.kind==='issue'||!!feedback?.messages.length))
        if(!notify || managed){p.finish(t,'completed');return}

        const destinations=p.rows(`select h.id,h.owner from active_threads h where (h.id=? or exists(select 1 from watch_subscribers u where u.watch=? and u.thread=h.id)) and not exists(select 1 from kit_denials d where d.member=h.owner and (d.resource in ('github.watch','github.issues') or d.resource in(select value from json_each(?))))`,t.thread,w.id,w.resources)
        for(const h of destinations.length?destinations:halt?[{id:t.thread,owner:t.owner}]:[]) {
          const news = newsFor(h.owner)
          if (!news) continue
          const safeMessage = news
            .replace(/[\r\n]/g, ' ')
            .replace(/([\\`*_\[\]<>])/g, '\\$1')
          const link = asked.findLast(r => r.member !== h.owner)?.link ?? feedback?.link
          const watchNotice = halt ? 'stopped' : failure ? 'retry' : state?.state === 'MERGED' ? 'merged' : blocker ?? (asked.length ? 'review' : undefined)
          const pushStatus = watchNotice ?? (state?.state === 'CLOSED' ? 'closed' :
            state?.review === 'APPROVED' && previous.review !== state.review ? 'approved' :
            feedback?.messages.length ? 'feedback' :
            state?.ci === 'SUCCESS' && previous.ci !== state.ci ? 'passed' :
            state?.head && previous.head !== state.head ? 'new-commit' : undefined)
          p.event(h.id, h.id===t.thread?t.id:null, h.owner, 'text', {
            text:
              '[#' +
              w.number +
              '](' +
              w.url +
              ') · ' +
              safeMessage + (link ? ' · [View feedback]('+link+')' : '') +
              (status === 'finished' ? '. Watch complete.' : ''),
            ...((state?.kind ?? previous.kind)==='pull_request' && {watchPullRequest:{number:w.number,title:state?.title ?? previous.title,state:pushStatus}}),
            watchNotice,
            segment: seg,
          })
        }
      }
    }
    p.finish(t, 'completed')
  }
}
