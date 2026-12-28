import { ownerSetsMerge } from './apps/pr-finish.ts'
import { assessReviewReady, reviewOnlyWatch, reviewReadyPolicy, reviewReadyWatch } from './apps/watch-review-ready.ts'
import { projectLookup } from './toolkit/project.ts'
import { recordManagedPRWait } from './apps/managed-pr-wait.ts'
import { storedWorkspace } from './pack-config.ts'
import { pendingCheck, requiredAtObservation, requiredEntries, requirementMet, type RequiredChecks } from './apps/required-checks.ts'
import { failedCheck, summarizeChecks } from './apps/pr-observation.ts'
import { externalEvidenceUrl, githubItemLink } from './toolkit/evidence-url.ts'
import { asksDecision, carePresentation, careRecord, observeCare, setCare, suspendCare } from './apps/watch-care.ts'
import { checkWatchMerge, enableWatchMerge, recordMergeRequest, mergeBlockers, readMergeEvidence, recurringReviewFiles, rememberReportFindings, reviewersForHead, type ReportFinding, type WatchReviewers } from './apps/watch-merge.ts'
import { archiveIssueBatchReviews,authorizesExistingIssuePR,endedBatchMerge,issueBatchHasOtherWork,issueReviewsRequired,repositoryReviewBots, reviewSetupStep } from './issue-autonomy.ts'
import { temporaryGithubRead } from './apps/github-read.ts'
import { approveHeldWorkflows } from './apps/workflow-approval.ts'
import { repository } from './toolkit/github-repository.ts'
import { guardReview, requestSentinelReview, sentinelRequest } from './apps/watch-rereview.ts'
import { openWatchThreads, recordThreadDecision, type WatchThread } from './apps/watch-threads.ts'
import { watchPolicy, configureWatch, assistBlocker, pollDelay, watchMinutes } from './apps/watch-policy.ts'
import { createHash, randomUUID } from 'node:crypto'
import { allowedSources } from './toolkit/sources.ts'
import { agentPrincipal, invoke, access, ownerPrincipal } from './toolkit/host.ts'
import { commaAfterNo, mergeHeldBy, mergeTarget, ownerMerge } from './toolkit/owner-merge.ts'
import { mergeDecidedAfter, recordMergeDecision, saveMergeApproval, savedMergeApproval, savedMergeApprovalHold, type SavedMergeSource } from './apps/saved-merge-approval.ts'
import type { Pack } from './store.ts'
import { KitError, scrub, type Principal, type Row } from './toolkit/contracts.ts'
import { observeTaskInbox } from './task-inbox.ts'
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
  p.run(`insert into watch_live values(?,?,?,?) on conflict(watch) do update set generation=excluded.generation,
    observed=excluded.observed,snapshot=excluded.snapshot where excluded.observed>=watch_live.observed`,
    w.id,w.generation,checked,JSON.stringify(state))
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
      "select w.*,a.name,d.minutes from github_watches w left join watch_details d on d.watch=w.id join active_agents a on a.id=w.member order by (w.status='watching') desc,w.checked desc limit ?",
      limit,
    )
    .map((row) => ({
      ...view(row),
      id: row.id,
      name: row.name,
      thread: row.thread,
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

function watchControlRevision(watch: Row) {
  const approval = watch.consent ? '.'+createHash('sha256').update(watch.consent).digest('hex').slice(0,16) : ''
  return String(watch.generation)+approval
}

function pullRequestMergeRevision(watch: Row, snapshot: Snapshot) {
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

export function packPullRequestWatches(p: Pack, expanded?: string) {
  const paused = !!p.one('select paused from pack').paused
  const watches = p.rows(`select w.*,a.name owner,m.consent,m.base merge_base,m.detail merge_detail,m.head merge_head,
      (select t.state from github_watch_checks x join tasks t on t.id=x.task
       where x.watch=w.id and x.generation=w.generation and t.state in ('queued','running') limit 1) pollState
    from github_watches w join active_agents a on a.id=w.member
    left join watch_merge m on m.watch=w.id
    where w.status!='consolidated' and json_extract(w.snapshot,'$.kind')='pull_request'
    order by w.checked desc`).map(w => {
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
    const merge = w.merge_base ? {
      enabled:true, target:w.merge_base,
      detail:paused || w.error ? null :
        s.baseBranch && s.baseBranch!==w.merge_base ? 'The pull request now targets '+s.baseBranch+'.' :
        w.merge_head && w.merge_head===s.head ? w.merge_detail : null,
    } : {enabled:false}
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
    if (observed.kind !== 'pull_request' || observed.state !== 'OPEN') return false
    changeWatchPause(p,id,paused,now)
    return true
  })
}

export function stopWatch(p: Pack, id: string) {
  p.tx(() => {
    suspendCare(p,id)
    p.run("update github_watches set status='stopped',generation=generation+1,error=null where id=? and status in ('watching','paused')",id)
  })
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

// Resolve a short, affirmative owner instruction against an actual watched PR.
// Quoted source text, background tasks and other chats cannot supply consent.
export function parseChatMergeIntent(text: string) {
  const [first, ...more] = commaAfterNo(text.trim()).split(/(?<=[.!?])\s+/)
  if (more.length && /\b(?:do not|don['’]?t|never|hold off(?: on)?)\s+(?:merg|land)|\bonly (?:after|if|when|once)\b|\bunless\b|\buntil\b|\bnot yet\b|\bwait (?:for|until)\b|\bafter (?:i|we) (?:approve|confirm|say|check|review)/i.test(more.join(' '))) return
  const pinned = /\s+at\s+([a-f0-9]{40})(?=[\s.!?]|$)/i.exec(first)
  const instruction = first.replace(pinned?.[0] ?? /$^/,'').replace(/^(?:yo|hey|okay|ok|son)[ ,]+/i,'')
    .replace(/^(?:no|nope|nah)\s*,\s*(?=merge\b)/i,'')
    .replace(/^(?:(?:can|could|would|will) you |i(?:'d like| want) you to )?(?:please )?(?:go ahead and )?(?:review and )?/i,'')
    .replace(/^merge when (?:it['’]s )?ready\s+([^\s.!?]+(?:\.[^\s.!?]+)*)((?:\s+(?:into|to)\s+[\w/-]+(?:\.[\w/-]+)*)?)/i,'merge $1$2 when ready')
    .replace(/^(merge \S+(?:\s+\S+)?\s+)to(\s+[\w/-]+(?:\.[\w/-]+)*)/i,'$1into$2')
    .replace(/^merge (?:pr|pull request)\s+(?=https:\/\/github\.com\/)/i,'merge ')
  const command = /^merge (it|(?:this|that)(?: pr| pull request| one)?|(?:pr\s*)?#?[1-9]\d{0,8}|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d{0,8}\/?)(?: into ([\w/-]+(?:\.[\w/-]+)*))?(?: for me)?(?: (?:now|rn|when (?:it['’]s )?ready))?(?: please)?[?!.]*$/i.exec(instruction)
  const batch = /^merge all (?:of )?(?:the |these )?(?:prs|pull requests)(?: (?:now|rn|when ready))?(?: please)?[.!]*$/i.test(instruction)
  const list = !command && !batch && /^merge (?:prs? )?(.+?)(?: (?:now|rn|when ready))?(?: please)?[.!]*$/i.exec(instruction)
  const names = list ? list[1].split(/,\s*(?:and\s+)?|\s+(?:and|&)\s+/i).map(name=>name.replace(/^pr\s+/i,'')) : []
  const explicit = names.length > 1 && names.every(name=>/^#?[1-9]\d{0,8}$/.test(name) || githubItemLink(name)?.kind === 'PR')
  if (!command && !batch && !explicit) return
  if (pinned && !command) return
  return {command,batch,explicit,names,head:pinned?.[1].toLowerCase()}
}

function chatMergeInstruction(p: Pack, task: Row) {
  if (task.parent) return
  // An assignment question resumes the original task without changing task.input.
  // Bind consent to the latest authenticated owner text, never the question or a prior answer.
  const ownerEvent = p.rows(`select e.id,e.body from events e join active_threads h on e.thread=h.id
    where e.thread=? and e.task=? and e.author='owner' and e.kind='text'
    and h.owner=? and h.peer is null and h.id not in(select id from groups)
    and not context_expired(e.task) order by e.rowid desc limit 1`,
    task.thread,task.id,task.owner)[0]
  if (!ownerEvent) return
  const {text,request,appContext:selected} = JSON.parse(ownerEvent.body)
  if (typeof text !== 'string') return
  if (request) {
    if (!p.rows(`select 1 from cards where id=? and task=? and kind='input' and state='submitted'
      and json_extract(scope,'$.assignmentQuestion')=1 and json_extract(scope,'$.originThread')=?
      and json_extract(answer,'$.answer')=?`,request,task.id,task.thread,text).length) return
  } else if (text !== task.input) return
  const approval = ownerMerge(p,task)
  if (!approval?.saved || approval.saved.event !== ownerEvent.id) return
  const names = approval.scope.refs.flatMap(ref=>mergeTarget(approval.scope,ref) ?? [])
  const batch = approval.scope.open && !!parseChatMergeIntent(text)?.batch
  if (!names.length && !batch) return
  const command = names.length === 1 ? ['merge '+names[0],names[0],approval.scope.base] as unknown as RegExpExecArray : undefined
  const saved = {...approval.saved,task:String(task.id)}
  const attached = selected?.source === 'GitHub' ? githubItemLink(selected.url) : undefined
  return {ownerEvent:ownerEvent.id,command,batch,explicit:names.length>1,names,base:approval.scope.base,head:approval.scope.head,selected,attached,saved}
}

type ChatMergeInstruction = NonNullable<ReturnType<typeof chatMergeInstruction>>

function singleChatMergeTarget(instruction: ChatMergeInstruction) {
  const {command,attached} = instruction
  if (!command) return
  const ref = githubItemLink(command[1])
  const number = ref?.number ?? Number(command[1].match(/\d+$/)?.[0] ?? attached?.number)
  if (!number || (attached && (attached.kind !== 'PR' || attached.number !== number || (ref && ref.repo !== attached.repo)))) return
  return {number,repo:ref?.repo ?? attached?.repo ?? null,base:command[2]}
}

// An agent that stopped its own watch, and so its merge, may turn both back on for the same request.
// A stop by the owner, or one another request asked for, is final. Any later change to the watch ends this.
function agentStopped(p: Pack, w: Row, root: string) {
  return w.status==='stopped' && p.rows('select 1 from watch_agent_stops where watch=? and generation=? and root=?',w.id,w.generation,root).length>0
}

function personalMergeWatches(p: Pack, task: Row, number: number, repo: string | null) {
  return p.rows(`select * from github_watches w where ((thread=? and member=?) or (status='watching' and exists(select 1 from watch_subscribers u where u.watch=w.id and u.thread=?))) and number=?
    and (? is null or repository=? collate nocase) and status!='consolidated'`,task.thread,task.owner,task.thread,number,repo,repo)
}

export function requestChatWatchMerge(p: Pack, task: Row, expectedTarget?: string) {
  const request = chatMergeInstruction(p,task)
  if (request) return confirmWatchedChatMerge(p,task,request,expectedTarget)
}

function confirmWatchedChatMerge(p: Pack, task: Row, request: ChatMergeInstruction, expectedTarget?: string) {
  const {ownerEvent,batch,explicit,names,selected,attached} = request
  if (batch || explicit) {
    const watched = p.rows(`select * from github_watches w where ((thread=? and member=?) or exists(select 1 from watch_subscribers u where u.watch=w.id and u.thread=?)) and status='watching'
      and json_extract(snapshot,'$.kind')='pull_request' and json_extract(snapshot,'$.state')='OPEN'
      and json_extract(snapshot,'$.baseBranch') is not null order by number`,task.thread,task.owner,task.thread)
    const selectedWatches = explicit
      ? names.map(name=>watched.filter(w=>matchesWatch(w,target(name))))
      : watched.map(w=>[w])
    if (!selectedWatches.length || selectedWatches.some(w=>w.length!==1) ||
        (batch && new Set(watched.map(w=>w.repository.toLowerCase())).size !== 1)) return
    const resolved = [...new Map(selectedWatches.map(([w])=>[w.id,w])).values()]
    if (attached && (attached.kind !== 'PR' || resolved.every(w=>w.url.toLowerCase()!==attached.url))) return
    const expected = expectedTarget ? target(expectedTarget) : undefined
    const matches = expected ? resolved.filter(w=>matchesWatch(w,expected)) : resolved
    if (!matches.length || (expected && matches.length !== 1)) return
    if (request.base && matches.some(w => JSON.parse(w.snapshot).baseBranch !== request.base)) return
    const confirmed = p.tx(() => matches.map(w => confirmChatWatchMerge(p,task,w,ownerEvent,undefined,undefined,request.saved)))
    return {id:confirmed[0].id,ids:confirmed.map(r=>r.id),text:confirmed.map(r=>r.text).join('\n\n')}
  }
  const ref = singleChatMergeTarget(request)
  if (!ref) return
  const {number,repo,base} = ref
  const watches = personalMergeWatches(p,task,number,repo)
  if (watches.length !== 1) return
  const w = watches[0]
  const state = request.head ? watchObservation(p,w).snapshot : JSON.parse(w.snapshot)
  if (expectedTarget) {
    const expected = target(expectedTarget)
    if (expected.number !== number || (expected.repository && expected.repository.toLowerCase() !== w.repository.toLowerCase())) return
  }
  if (base && base !== state.baseBranch) return
  if (request.head && state.head?.toLowerCase() !== request.head)
    throw new KitError('stale','PR #'+number+(state.state === 'MERGED' ? ' was merged at ' : ' is at ')+String(state.head ?? 'an unknown head').slice(0,12)+', not '+request.head.slice(0,12)+' from the merge instruction. Recheck the PR and ask the owner to confirm the current head.')
  if (state.kind !== 'pull_request' || (attached && selected.id !== 'github:'+state.providerId && selected.id !== 'watch:'+w.id)) return
  if (state.state !== 'MERGED' && (w.status !== 'watching' || state.state !== 'OPEN' || !state.baseBranch)) return
  return p.tx(() => confirmChatWatchMerge(p,task,w,ownerEvent,request.head,state,request.saved))
}

// The same owner instruction can register a missing watch and enable its merge policy.
// The poller still owns all review, check and GitHub write decisions.
export async function requestOwnerWatchMerge(p: Pack, task: Row, signal: AbortSignal, lookupProject = projectLookup,
  read: () => ChatMergeInstruction | undefined = () => chatMergeInstruction(p,task), alive = () => p.guard(task)) {
  const request = read()
  if (!request) return
  const watched = confirmWatchedChatMerge(p,task,request)
  if (watched) return watched
  const ref = singleChatMergeTarget(request)
  if (!ref) return
  const own = personalMergeWatches(p,task,ref.number,ref.repo)
  const restart = own.length===1 && own[0].member===task.owner && agentStopped(p,own[0],task.root) ? own[0] : undefined
  if (!restart && own.length===1 && ['stopped','paused'].includes(own[0].status))
    throw new KitError('failed','The owner did approve this merge, but the watch on PR #'+ref.number+' is '+own[0].status+
      ', so merging is off. Ask the owner whether to turn it back on.')
  if (own.length && !restart) return

  const homebase = storedWorkspace(p).homebase
  const c = ownerPrincipal(p,task.owner)
  const guard = () => {
    signal.throwIfAborted()
    alive()
    const latest = read()
    if (storedWorkspace(p).homebase !== homebase || latest?.ownerEvent !== request.ownerEvent || latest?.saved?.event !== request.saved?.event)
      throw new KitError('stale','The Pack or merge instruction changed while GitHub was checked.')
    access(p,c,'github.issues')
    access(p,c,'github.watch')
    access(p,c,'github.pull_request')
  }
  guard()
  const resources = new Set<string>()
  const url = ref.repo ? 'https://github.com/'+ref.repo+'/pull/'+ref.number : '#'+ref.number
  let transferred: ReturnType<typeof confirmChatWatchMerge> | undefined
  await manageWatches(p,c,{action:'start',target:url,watcher:task.owner,care:false},async number=>{
    const current = await lookupProject(p,c,'github.issues',{number,expectedRepository:ref.repo ?? undefined},signal,undefined,resources)
    guard()
    if (!('issues' in current) || !current.configuredRepository) throw new KitError('failed','GitHub did not return PR evidence.')
    const {item,state} = snapshot(current,number)
    const verified = githubItemLink(item.url)
    if (state.kind !== 'pull_request' || verified?.kind !== 'PR' || verified.number !== number ||
        verified.repo !== current.configuredRepository.toLowerCase() || (ref.repo && ref.repo !== verified.repo))
      throw new KitError('failed','GitHub did not verify the requested pull request in the Pack repository.')
    if (!state.baseBranch || (ref.base && state.baseBranch !== ref.base))
      throw new KitError('stale','The pull request targets '+(state.baseBranch ?? 'an unverified branch')+
        '. Verify the target branch before requesting a merge.')
    if (request.attached && request.selected.id !== 'github:'+state.providerId)
      throw new KitError('stale','The selected pull request changed. Select it again before merging.')
    if (state.state !== 'OPEN' && state.state !== 'MERGED')
      throw new KitError('failed','This pull request is closed. Reopen it on GitHub before requesting a merge.')
    if (!state.providerId || !state.repositoryId || !/^[a-f0-9]{40}$/.test(state.head))
      throw new KitError('failed','GitHub did not verify the identity and revision of this pull request.')
    if (request.head && state.head.toLowerCase() !== request.head)
      throw new KitError('stale','PR #'+number+(state.state === 'MERGED' ? ' was merged at ' : ' is at ')+state.head.slice(0,12)+', not '+request.head.slice(0,12)+' from the merge instruction. Recheck the PR and ask the owner to confirm the current head.')
    if (personalMergeWatches(p,task,number,verified.repo).some(w=>w.id!==restart?.id || !agentStopped(p,w,task.root)))
      throw new KitError('stale','A watch was configured while GitHub was checked. Recheck its current merge setting.')
    return current
  },guard,Date.now(),resources,(watch, state) => p.tx(() => {
    guard()
    if (request.head && String(state.head).toLowerCase() !== request.head)
      throw new KitError('stale','The pull request moved while GitHub was checked. Recheck it against the approved head.')
    if (state.state === 'MERGED') {
      transferred = {id:watch.id,ids:[watch.id],text:'[PR #'+watch.number+']('+watch.url+') is already merged.',...(request.head && {expectedHead:request.head})}
    } else {
      const isNotification = watch.status === 'watching' && !careRecord(p,watch.id) &&
        !watchPolicy(p,watch.id).assist && !p.rows('select 1 from watch_merge where watch=?',watch.id).length
      if (!isNotification) {
        // A teammate already looks after this PR. The owner's approval turns on merging in that watch, which keeps
        // its holder, repairs and checks. A paused watch or an existing merge setting is never changed here.
        if (watch.status !== 'watching')
          throw new KitError('failed','This PR’s watch is paused. Resume it before requesting a merge.')
        if (p.rows('select 1 from watch_merge where watch=?',watch.id).length)
          throw new KitError('failed','Merge when ready is already set on this PR’s watch. Use its existing merge workflow.')
        if (JSON.parse(watch.snapshot).providerId !== state.providerId)
          throw new KitError('stale','The watched pull request changed. Recheck it before requesting a merge.')
        p.run('insert or ignore into watch_subscribers values(?,?)',watch.id,task.thread)
        transferred = confirmChatWatchMerge(p,task,watch,request.ownerEvent,request.head,state,request.saved)
        return {watches:[view(currentWatch(p,watch.id))],truncated:false}
      }
      const now = Date.now()
      p.run('insert or ignore into watch_subscribers values(?,?)',watch.id,watch.thread)
      p.run('delete from watch_subscribers where watch=? and thread=?',watch.id,task.thread)
      p.run(`update github_watches set member=?,thread=?,snapshot=?,checked=?,next_at=?,error=null,
        generation=generation+1 where id=?`,task.owner,task.thread,JSON.stringify(state),now,now,watch.id)
      const moved = p.one('select * from github_watches where id=?',watch.id)
      transferred = confirmChatWatchMerge(p,task,moved,request.ownerEvent,request.head,undefined,request.saved)
    }
    return {watches:[view(currentWatch(p,watch.id))],truncated:false}
  }))
  guard()
  if (transferred) return transferred
  // The old receipt says merging was turned off since. This request turns it back on.
  if (restart) p.run('delete from watch_events where watch=? and stamp=?',restart.id,'owner-merge:'+request.ownerEvent)
  const confirmation = confirmWatchedChatMerge(p,task,request)
  if (!confirmation) throw new KitError('stale','The PR watch changed before merge when ready could be enabled.')
  return confirmation
}

export function mergedWatches(p: Pack, ids: string[]) {
  return {watches:ids.map(id=>view(currentWatch(p,id))),truncated:false}
}

// A lead or any teammate down the handoff chain can land what the owner asked to land.
// The merge is registered in the owner's original chat, where its receipts belong.
export async function requestDelegatedMerge(p: Pack, c: Principal, wanted: string, signal: AbortSignal, lookupProject = projectLookup) {
  const running = p.one('select t.* from segments s join tasks t on s.task=t.id where s.id=? and s.thread=? and t.owner=?',c.run,c.session,c.member)
  const ref = target(wanted)
  const covered = () => {
    const approval = ownerMerge(p,running)
    if (!approval?.saved) return
    const url = mergeTarget(approval.scope,{repo:ref.repository?.toLowerCase(),number:ref.number})
    const configured = (storedWorkspace(p).repository ?? '').toLowerCase()
    if (configured && ref.repository && ref.repository.toLowerCase() !== configured) return
    return url ? {approval,url,saved:approval.saved} : undefined
  }
  const first = covered()
  if (!first) return
  return requestOwnerWatchMerge(p,first.approval.lead,signal,lookupProject,() => {
    const current = covered()
    return current && {ownerEvent:current.saved.event,command:['merge '+current.url,current.url,current.approval.scope.base] as unknown as RegExpExecArray,
      batch:false,explicit:false,names:[],base:current.approval.scope.base,head:current.approval.scope.head,selected:undefined,attached:undefined,
      saved:{...current.saved,task:String(running.id)}}
  },() => p.guard(running))
}

const mergeNotCovered = 'The owner’s request does not cover merging this PR. This check uses the current task, not earlier chat turns. It neither confirms nor cancels a previous merge request. Check the existing watch and PR state before retrying. If a new merge request is needed, ask the owner to confirm the exact PR and base.'

function mergeRefusal(p: Pack, task: Row | undefined, wanted: string) {
  const ref = target(wanted)
  const held = task && mergeHeldBy(p,task,{repo:ref.repository?.toLowerCase(),number:ref.number})
  return held ? 'The owner’s request does not cover merging this PR. It names #'+ref.number+', but “'+held+'” reads as a reason not to merge it yet. If that sentence means something else, ask the owner one question naming the PR instead of retrying.' : mergeNotCovered
}

// Lets toolkit.check give the refusal merge_when_ready would give, without starting a watch or reading GitHub.
export function mergeRequestRefusal(p: Pack, c: Principal, wanted: string) {
  const ref = target(wanted)
  const task = p.rows('select t.* from segments s join tasks t on s.task=t.id where s.id=? and s.thread=? and t.owner=?',c.run,c.session,c.member)[0]
  const live = task && c.ownerMerge && ownerMerge(p,task)?.scope
  if (live && mergeTarget(live,{repo:ref.repository?.toLowerCase(),number:ref.number})) return
  const request = task && chatMergeInstruction(p,task)
  if (!request) return mergeRefusal(p,task,wanted)
  if (request.batch) return
  const named = request.explicit ? request.names.map(name=>target(name)) : [singleChatMergeTarget(request)].flatMap(one=>
    one ? [{number:one.number,repository:one.repo}] : [])
  return named.some(one=>one.number===ref.number && (!one.repository || !ref.repository || one.repository.toLowerCase()===ref.repository.toLowerCase()))
    ? undefined : mergeRefusal(p,task,wanted)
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
  if (a.action === 'merge_when_ready') {
    if (!a.target || c.actor !== 'agent' || !c.privateAccess || c.care || c.scheduled || c.monitorAssist || c.appDraft || c.goalRecipient)
      throw new KitError('denied','Merge requests belong to the owner’s personal chat.')
    access(p,c,'github.pull_request')
    const task = p.one('select t.* from segments s join tasks t on s.task=t.id where s.id=? and s.thread=? and t.owner=?',c.run,c.session,c.member)
    const confirmation = requestChatWatchMerge(p,task,a.target)
    if (!confirmation) throw new KitError('failed',mergeRefusal(p,task,a.target))
    return {watches:confirmation.ids.map(id=>view(currentWatch(p,id))),truncated:false,confirmation:confirmation.text,
      ...('expectedHead' in confirmation && confirmation.expectedHead ? {expectedHead:confirmation.expectedHead} : {})}
  }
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
  if (a.action === 'report') {
    if (!c.care || !a.note || !['handled','waiting','critical','needs_decision'].includes(a.disposition)) throw new KitError('denied','Only the assigned babysitter can report this task’s outcome.')
    const assignment = c.care
    const w = p.rows(`select w.* from github_watches w join watch_care j on j.watch=w.id
      join tasks worker on worker.id=j.task
      where w.id=? and worker.id=? and worker.owner=? and w.status='watching'`,
      assignment.watch,assignment.task,c.member)[0]
    if (!w) throw new KitError('stale','The assignment has changed.')
    const note = scrub(a.note).trim()
    if (!note) throw new KitError('failed', 'Supply a short factual outcome.')
    guard()
    if (a.disposition === 'handled') {
      if (careRecord(p,w.id)?.task !== assignment.task) throw new KitError('stale','The assignment has changed.')
      const observed = await lookup(w.number,w.repository)
      guard()
      const {item,state} = snapshot(observed,w.number)
      if (item.url?.toLowerCase() !== w.url.toLowerCase() || state.kind !== 'pull_request' ||
          !/^[a-f0-9]{40}$/.test(state.head ?? '') || !Number.isInteger(state.threads) || !state.coverage?.split(' · ').includes('Threads complete'))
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
      p.run('update watch_repair_rounds set note=?,dependency=? where task=?',note,dependency,assignment.task)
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
        const merging = c.actor==='agent' && p.rows('select 1 from watch_merge where watch=?',row.id).length>0
        stopWatch(p,row.id)
        if (merging) p.run('insert or replace into watch_agent_stops select id,generation,? from github_watches where id=?',c.root,row.id)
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
        const merging = c.actor==='agent' && p.rows('select 1 from watch_merge where watch=?',row.id).length>0
        stopWatch(p,row.id)
        if (merging) p.run('insert or replace into watch_agent_stops select id,generation,? from github_watches where id=?',c.root,row.id)
      }
      else if(a.action==='pause'||a.action==='resume'){
        if(!['MERGED','CLOSED'].includes(JSON.parse(row.snapshot).state))
          p.tx(() => changeWatchPause(p,row.id,a.action==='pause',now))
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
      return {watches:[view(currentWatch(p,updated.id))],truncated:false}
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
  p.run("update github_watches set status='paused',generation=generation+1 where status='watching' and member not in(select id from active_agents)")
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
      if (!wasDraft && !observationOnly) mergedByWatch=await checkWatchMerge(p,c,w,state,signal,async()=>{
        if (!evidence) throw Error('GitHub reviews unavailable.')
        return evidence
      }) === true
    }
    if (mergedByWatch) {
      state={...state,state:'MERGED'}
    }
    message = changes(JSON.parse(w.snapshot), state)
    if (mergedByWatch) message='Babysitter merged into '+state.baseBranch+' · '+String(state.head).slice(0,7)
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
        observeCare(p,{...w,status},careState,feedback?.link || undefined,resolvedFeedback)
      }
      if (managed && halt) suspendCare(p,w.id)
      if (managed) recordManagedPRWait(p,w.id,now)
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
        const blocked = !!failure || !!blocker
        if(!managed && inserted.changes && blocked && state)assistBlocker(p,{...w,snapshot:JSON.stringify(state)},d,stamp,now)
        if (inserted.changes && feedback?.messages.length)
          p.run('insert into watch_feedback(watch,event,detail,url) values(?,?,?,?) on conflict(watch) do update set event=excluded.event,detail=excluded.detail,url=excluded.url',w.id,inserted.lastInsertRowid,feedback.messages.join(' · '),feedback.link||null)
        const notify=inserted.changes && (d.policy==='all'||blocked||d.policy!=='blocked'&&(status==='finished'||w.error||state?.kind==='issue'||!!feedback?.messages.length))
        if(!notify || managed){p.finish(t,'completed');return}

        const safeMessage = message
          .replace(/[\r\n]/g, ' ')
          .replace(/([\\`*_\[\]<>])/g, '\\$1')
        const destinations=p.rows(`select h.id,h.owner from active_threads h where (h.id=? or exists(select 1 from watch_subscribers u where u.watch=? and u.thread=h.id)) and not exists(select 1 from kit_denials d where d.member=h.owner and (d.resource in ('github.watch','github.issues') or d.resource in(select value from json_each(?))))`,t.thread,w.id,w.resources)
        for(const h of destinations.length?destinations:halt?[{id:t.thread,owner:t.owner}]:[])
        p.event(h.id, h.id===t.thread?t.id:null, h.owner, 'text', {
          text:
            '[#' +
            w.number +
            '](' +
            w.url +
            ') · ' +
            safeMessage + (feedback?.link ? ' · [View feedback]('+feedback.link+')' : '') +
            (status === 'finished' ? '. Watch complete.' : ''),
          watchNotice: halt ? 'stopped' : failure ? 'retry' : state?.state === 'MERGED' ? 'merged' : blocker,
          segment: seg,
        })
      }
    }
    p.finish(t, 'completed')
  }
}
