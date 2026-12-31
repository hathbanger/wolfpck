import { cli } from '../ceremony-services.ts'
import { externalEvidenceUrl } from '../toolkit/evidence-url.ts'
import { scrub, type Row } from '../toolkit/contracts.ts'

export type RequiredCheck = { name: string; appId?: number; state: string; url?: string; failedSteps?: string[] }
type RequiredWorkflow = {
  path: string
  source: number
  repository?: string
  location?: 'local' | 'external' | 'unknown'
  ref: string
  state: string
  url?: string
}
export type RequiredChecks = {
  head: string
  base: string
  checkedAt: number
  complete: boolean
  // The rules could not be read, so this has the requirements of the last complete reading as well.
  kept?: boolean
  checks: RequiredCheck[]
  workflows: RequiredWorkflow[]
  // Branch protections are enforced by GitHub independently of required CI.
  protections?: { name: string; report?: string }[]
  // Actions can hold a workflow before it creates any check runs.
  actionsIncident?: { name: string; url: string; checkedAt: number }
  // Only set after reading all Actions runs for the observed head.
  sentinelRunMissing?: boolean
  workflowApprovals?: { complete: boolean; runs: { name: string; url: string; approval: boolean; sentinelReview?: boolean; attempt?: number; event?:string; path?:string; status?:'accepted'|'admin-needed'|'unconfirmed' }[] }
}

export function pendingSentinelApproval(policy: RequiredChecks | undefined, head: string, base: string,
  reviewer: { open: number | null; pending?: boolean } | undefined) {
  if (!policy || policy.head !== head || policy.base !== base || !reviewer || reviewer.open !== null || reviewer.pending) return
  return policy.workflowApprovals?.runs.find(run => run.sentinelReview && run.approval)
}

// A ruleset's repository_id identifies the definition even when the caller
// cannot read that repository. GraphQL's opaque node id is a different ID.
export async function locateWorkflows(workflows: RequiredWorkflow[], slug: string, databaseId: number | undefined,
  lookup: (id: number) => Promise<string | undefined>) {
  const known = typeof databaseId === 'number' && Number.isSafeInteger(databaseId) && databaseId > 0
  await Promise.all(workflows.map(async workflow => {
    if (known && workflow.source === databaseId) {
      workflow.location = 'local'
      return
    }
    const repository = await lookup(workflow.source)
    if (repository && repository.toLowerCase() !== slug.toLowerCase()) {
      workflow.repository = repository
      workflow.location = 'external'
    } else {
      workflow.location = known ? 'external' : repository ? 'local' : 'unknown'
    }
  }))
}

// Older snapshots only stored names for resolved external repositories.
export function workflowSource(w: RequiredWorkflow) {
  return { name: w.path, location: w.location ?? (w.repository ? 'external' : 'unknown'),
    source: w.source, ...(w.repository && { definedIn: w.repository }), ref: w.ref }
}

export function workflowGuidance(entries: {location?: RequiredWorkflow['location']}[]) {
  const locations = new Set(entries.map(entry => entry.location))
  return [
    locations.has('external') && 'External workflows live in another repository. Do not look for their files on the PR, base or default branch. Use the run and job evidence for this head. If a required run has not reported, keep it outstanding.',
    locations.has('unknown') && 'For unknown workflow sources, verify the source repository before reading a file. Avoid guessing branches or filenames.',
    locations.has('local') && 'For local workflows, confirm the filename by listing .github/workflows at the rule ref. Use base without refs/heads/ for a branch or revision for a commit.',
  ].filter(Boolean).join(' ')
}

export type RequiredEntry = RequiredCheck & {workflow?: boolean; definedIn?: string; location?: RequiredWorkflow['location']; source?: number; ref?: string}
export function requiredEntries(policy?: RequiredChecks): RequiredEntry[] {
  return [...(policy?.checks ?? []), ...(policy?.workflows ?? []).map(w => ({
    ...workflowSource(w), state: w.state, workflow: true, ...(w.url && { url: w.url }),
  }))]
}

export function requirementMet(check: {state: string; workflow?: boolean}) {
  return check.state === 'SUCCESS' || (!check.workflow && ['SKIPPED','NEUTRAL'].includes(check.state))
}

// 15368 is GitHub Actions' publishing app. An unspecified publisher could be external.
export function missingActionsCheck(check: {state:string; workflow?:boolean; appId?:number}) {
  return check.state==='EXPECTED' && (check.workflow===true || check.appId===15368)
}

export function pendingCheck(state: string) {
  return ['QUEUED', 'IN_PROGRESS', 'PENDING', 'REQUESTED', 'WAITING'].includes(state)
}

// A name can belong to multiple apps. A green result from another publisher
// must never satisfy a protection rule that pins the check to a specific app.
export function assessRequiredChecks(pr: Row, contexts: Row[], rules: Row[] | null): RequiredChecks {
  const classic = pr.baseRef?.branchProtectionRule
  const result: RequiredChecks = {
    base: pr.baseRefName, head: pr.headRefOid, checkedAt: Date.now(),
    complete: rules !== null && pr.baseRef?.name === pr.baseRefName && classic !== undefined,
    checks: [], workflows: [],
  }
  const requirements = new Map<string, { name: string; appId?: number }>()
  function requireCheck(name: unknown, app: unknown) {
    if (typeof name !== 'string' || !name || (app != null && !Number.isSafeInteger(app))) {
      result.complete = false
      return
    }
    const appId = typeof app === 'number' && app > 0 ? app : undefined
    requirements.set(JSON.stringify([name, appId]), { name, ...(appId && { appId }) })
  }
  if (classic && typeof classic.requiresStatusChecks !== 'boolean') result.complete = false
  if (classic?.requiresStatusChecks) {
    if (!Array.isArray(classic.requiredStatusChecks)) result.complete = false
    for (const c of classic.requiredStatusChecks ?? []) requireCheck(c?.context, c?.app?.databaseId)
  }
  for (const rule of rules ?? []) {
    const params = rule?.parameters
    if (rule?.type === 'code_scanning' || rule?.type === 'code_quality' || rule?.type === 'require_secret_scanning_alert_resolution') {
      const protections = result.protections ??= []
      if (rule.type === 'code_scanning') {
        for (const scan of params?.code_scanning_tools ?? []) {
          if (typeof scan?.tool !== 'string') continue
          const name = scrub(scan.tool).slice(0,80)
          if (protections.some(p => p.name === name)) continue
          const run = contexts.find(c => c.__typename === 'CheckRun' && c.name === scan.tool && c.checkSuite?.app?.slug === 'github-advanced-security')
          const report = run && (run.status !== 'COMPLETED' ? 'Analysis in progress' :
            run.conclusion !== 'SUCCESS' && typeof run.title === 'string' ? scrub(run.title).replace(/\s+/g,' ').slice(0,140) : '')
          protections.push({name,...(report && {report})})
        }
      } else {
        const name = rule.type === 'code_quality' ? 'Code quality' : 'Secret scanning'
        if (!protections.some(p => p.name === name)) protections.push({name})
      }
    } else if (rule?.type === 'required_status_checks') {
      if (!Array.isArray(params?.required_status_checks)) result.complete = false
      else for (const c of params.required_status_checks) requireCheck(c?.context, c?.integration_id)
    } else if (rule?.type === 'workflows') {
      if (!Array.isArray(params?.workflows)) result.complete = false
      else for (const w of params.workflows) {
        const source = w?.repository_id
        if (!w?.path || !Number.isSafeInteger(source) || source <= 0) { result.complete = false; continue }
        const workflow = { path: String(w.path), source, ref: String(w.sha || w.ref || ''), state: 'UNKNOWN' }
        if (!result.workflows.some(v => v.path === workflow.path && v.source === workflow.source && v.ref === workflow.ref))
          result.workflows.push(workflow)
      }
    }
  }
  const reported = contexts.filter(c => c.isRequired === true)
  const nameOf = (c: Row) => c.name ?? c.context
  const appOf = (c: Row) => c.checkSuite?.app?.databaseId
  const matches = (c: Row, req: { name: string; appId?: number }) =>
    nameOf(c) === req.name && (!req.appId || appOf(c) === req.appId)
  for (const c of reported) {
    if (![...requirements.values()].some(req => matches(c, req))) requireCheck(nameOf(c), appOf(c))
  }
  for (const req of requirements.values()) {
    const runs = reported.filter(c => matches(c, req))
    const states = runs.map(c => {
      const state = c.__typename === 'CheckRun' ? (c.status === 'COMPLETED' ? c.conclusion : c.status) : c.state
      const url = c.detailsUrl ?? c.targetUrl
      return { ...req, state: String(state || 'UNKNOWN'), ...(externalEvidenceUrl(url) && { url }) }
    })
    // GitHub can require both a check run and a legacy commit status of the same name.
    // A skipped or neutral check satisfies branch protection; a pending sibling still matters.
    result.checks.push(states.find(c => !requirementMet(c) && !pendingCheck(c.state)) ??
      states.find(c => pendingCheck(c.state)) ?? states[0] ?? { ...req, state: 'EXPECTED' })
  }
  result.checks.sort((a, b) => a.name.localeCompare(b.name) || (a.appId ?? 0) - (b.appId ?? 0))
  return result
}

/**
 * When the branch rules can't be read, the list only has checks that have reported. Keep the rest of the last complete list
 * for the same commit and branch, as it was. What reported now counts. The list stays incomplete, so nothing merges on it.
 */
export function keepRequired(policy: RequiredChecks | undefined, last: RequiredChecks | undefined, s: Row): RequiredChecks | undefined {
  if (policy?.complete || !last || !(last.complete || last.kept) || last.head !== s.head || last.base !== s.baseBranch) return policy
  const now = policy ?? {...last,checks:[],workflows:[]}
  const known = (check: RequiredCheck) => last.checks.find(c => c.name === check.name && (!c.appId || c.appId === check.appId))
  const reported = now.checks.map(check => {
    const before = known(check)
    if (!before) return check
    // A rule can name a check without its app, and the steps of a failed job are a separate read.
    const { appId: _app, ...rest } = check
    return { ...rest, ...(before.appId && {appId:before.appId}),
      ...(!check.failedSteps && before.failedSteps && before.state === check.state && before.url === check.url && {failedSteps:before.failedSteps}) }
  })
  const seen = new Set(now.checks.map(known))
  const checks = [...reported,...last.checks.filter(c => !seen.has(c))]
    .sort((a, b) => a.name.localeCompare(b.name) || (a.appId ?? 0) - (b.appId ?? 0))
  const workflows = [...now.workflows,...last.workflows.filter(w => !now.workflows.some(n => n.path === w.path && n.source === w.source))]
  const approvals = now.workflowApprovals
  return { ...now, complete:false, kept:true, checks, workflows,
    ...(!approvals?.complete && !approvals?.runs.length && {workflowApprovals:last.workflowApprovals}),
    ...(!now.actionsIncident && last.actionsIncident && {actionsIncident:last.actionsIncident}) }
}

// Replay a newer check observation against policy last read for this base and head.
export function requiredAtObservation(snapshot: Row, previous?: RequiredChecks, observedAt = Date.now()): RequiredChecks | undefined {
  const known = previous?.base === snapshot.baseBranch && previous?.head === snapshot.head ? previous : undefined
  const runs = snapshot.checks as Row[] | undefined
  if (!Array.isArray(runs) || !runs.every(r => typeof r.required === 'boolean') || (!runs.length && !known))
    return undefined
  const rows = runs.map(r => ({ __typename: 'StatusContext', context: r.name, state: r.state,
    isRequired: r.required, targetUrl: r.url, checkSuite: { app: { databaseId: r.appId } } }))
  const rules = known?.checks.map(c => ({ context: c.name, integration_id: c.appId }))
  const assessed = assessRequiredChecks({ baseRefName: snapshot.baseBranch || '', headRefOid: snapshot.head,
    baseRef: { name: snapshot.baseBranch, branchProtectionRule: null } }, rows,
    rules ? [{ type: 'required_status_checks', parameters: { required_status_checks: rules } }] : null)
  for (const check of assessed.checks) {
    const old = known?.checks.find(c => c.name === check.name && c.appId === check.appId && c.url && c.url === check.url && c.state === check.state)
    if (old?.failedSteps) check.failedSteps = old.failedSteps
  }
  assessed.checkedAt = observedAt
  assessed.complete = !!known?.complete && snapshot.coverage?.startsWith('Check details complete') === true
  assessed.workflows = known?.workflows ?? []
  if (known?.protections) assessed.protections = known.protections.map(({name}) => ({name}))
  if (known?.actionsIncident && observedAt-known.actionsIncident.checkedAt < 5*60000) assessed.actionsIncident=known.actionsIncident
  assessed.workflowApprovals = known?.workflowApprovals
  return assessed
}

// GitHub marks organization-required workflow runs in workflow_url. The jobs
// inside one of those workflows can individually report isRequired=false.
export function applyWorkflowRuns(policy: RequiredChecks, runs: Row[], slug: string, number: number) {
  const endpoint = 'https://api.github.com/repos/' + slug.toLowerCase() + '/actions/required_workflows/'
  for (const w of policy.workflows) {
    if (policy.workflows.filter(v => v.path === w.path).length !== 1) continue
    const matches = runs.filter(r => r.path === w.path && r.head_sha === policy.head &&
      r.repository?.full_name?.toLowerCase() === slug.toLowerCase() && r.workflow_id > 0 &&
      r.workflow_url?.toLowerCase() === endpoint + r.workflow_id &&
      r.pull_requests?.some((p: Row) => p.number === number && p.head?.sha === policy.head &&
        p.base?.ref === policy.base && p.base?.repo?.id === r.repository.id))
    if (!matches.length) { w.state = 'EXPECTED'; continue }
    if (new Set(matches.map(r => r.workflow_id)).size !== 1) continue
    const latest = matches.sort((a,b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0]
    w.state = String(latest.status === 'completed' ? latest.conclusion ?? 'UNKNOWN' : latest.status ?? 'UNKNOWN').toUpperCase()
    if (externalEvidenceUrl(latest.html_url)) w.url = latest.html_url
  }
}

// A commit can be shared by several PRs. Restrict Actions evidence to the
// PR's base, head and repository before using it to explain merge readiness.
export function workflowActions(runs: Row[], slug: string, pr: Row) {
  const current = new Map<number,Row>()
  let unverified = false
  let sentinelRunMissing = true
  for (const run of runs) {
    if (run.head_sha !== pr.headRefOid || run.repository?.full_name?.toLowerCase() !== slug.toLowerCase() ||
      !['pull_request','pull_request_target','pull_request_review','pull_request_review_comment'].includes(run.event)) continue
    if (run.event === 'pull_request' && run.path === '.github/workflows/review-sentinel.yml' &&
        (!run.pull_requests?.length || run.pull_requests.some((p:Row) => p.number === pr.number)))
      sentinelRunMissing = false
    if (!run.pull_requests?.length) {
      if (run.conclusion === 'action_required') unverified = true
      continue
    }
    if (!run.pull_requests.some((p:Row) => p.number === pr.number && p.head?.sha === pr.headRefOid &&
      p.base?.ref === pr.baseRefName && p.base?.repo?.id === run.repository.id)) continue
    // GitHub approves an individual run. A separate successful run of the
    // same workflow can coexist with a still-outstanding approval.
    const prior = current.get(run.id)
    if (!prior || run.run_attempt > prior.run_attempt) current.set(run.id,run)
  }
  const held = [...current.values()].filter(r=>r.conclusion==='action_required')
  // A comment can trigger a separate Sentinel run. Its approval cannot stand
  // in for the pull_request workflow that reviews the labeled revision.
  const sentinel = [...current.values()].filter(r=>r.event==='pull_request' &&
    r.path==='.github/workflows/review-sentinel.yml').sort((a,b)=>b.id-a.id)[0]
  return {complete:!unverified,runs:held,sentinelRunMissing,...(sentinel?.conclusion==='action_required' && {sentinelRun:sentinel.id})}
}

export function reportedActionsIncident(summary: Row, checkedAt: number): RequiredChecks['actionsIncident'] {
  const incident = Array.isArray(summary?.incidents) && summary.incidents.find((i:Row) =>
    /^[a-z0-9]+$/i.test(i?.id ?? '') && ['investigating','identified','monitoring'].includes(i.status) &&
    i.components?.some((c:Row) => c.name==='Actions' && ['major_outage','partial_outage','degraded_performance'].includes(c.status)))
  if (incident) return {name:scrub(String(incident.name)).slice(0,160),url:'https://www.githubstatus.com/incidents/'+incident.id,checkedAt}
}

let statusLookup: {until:number; result:Promise<RequiredChecks['actionsIncident']>} | undefined
function currentActionsIncident() {
  if (!statusLookup || Date.now()>=statusLookup.until) {
    const now=Date.now()
    // All watches share one public status read. No Pack or repository information is sent.
    const result=fetch('https://www.githubstatus.com/api/v2/summary.json',{signal:AbortSignal.timeout(3500)})
      .then(async response => response.ok ? reportedActionsIncident(await response.json(),now) : undefined)
      .catch(()=>undefined)
    statusLookup={until:now+5*60000,result}
  }
  return statusLookup.result
}

// Many watches can share one inaccessible policy repository. Only cache
// display names and brief 404s, never the rule, its result or read authority.
export function repositoryNameLookup(read: (id: number, signal: AbortSignal) => Promise<Row>, now = Date.now) {
  const names = new Map<number, {until:number; value:Promise<string | undefined>}>()
  return (id: number, signal: AbortSignal) => {
    const time = now()
    const known = names.get(id)
    if (known && known.until > time) return known.value
    for (const [key, entry] of names) if (entry.until <= time) names.delete(key)
    const value: Promise<string | undefined> = read(id, signal)
      .then(repo => {
        if (/^[\w.-]+\/[\w.-]+$/.test(repo?.full_name ?? '')) return String(repo.full_name)
        if (names.get(id)?.value === value) names.delete(id)
        return undefined
      })
      .catch(error => {
        const entry = names.get(id)
        if (entry?.value !== value) return undefined
        if (!signal.aborted && /\bHTTP 404\b/.test(error?.stderr ?? '')) entry.until = now() + 5*60000
        else names.delete(id)
        return undefined
      })
    names.set(id, {until:time + 60*60000, value})
    return value
  }
}

const repositoryName = repositoryNameLookup((id, signal) =>
  cli('gh', ['api', '--hostname', 'github.com', 'repositories/' + id], '/', signal))

/** All pages of a list. Nearly always one, and read by itself that page is free while nothing changed. */
async function listPages(path: string, whole: (page: any) => boolean, signal: AbortSignal) {
  const first = await cli('gh', ['api', '--hostname', 'github.com', path], '/', signal)
  return whole(first) ? [first] : cli('gh', ['api', '--hostname', 'github.com', '--paginate', '--slurp', path], '/', signal)
}

export async function readRequiredChecks(slug: string, pr: Row, contexts: Row[], signal: AbortSignal, databaseId?: number) {
  // Classic branch protection may be unreadable even when the PR, its checks,
  // and applied rulesets are available to this user.
  const [owner, repo] = slug.split('/')
  const path = 'repos/' + slug + '/rules/branches/' + encodeURIComponent(pr.baseRefName) + '?per_page=100'
  const classicQuery = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){headRefOid baseRef{name branchProtectionRule{requiresStatusChecks requiredStatusChecks{context app{databaseId}}}}}}}'
  const [rules, classic] = await Promise.allSettled([
    listPages(path, page => !Array.isArray(page) || page.length < 100, signal),
    cli('gh', ['api', '--hostname', 'github.com', 'graphql', '-f','query='+classicQuery,
      '-f','o='+owner,'-f','r='+repo,'-F','n='+pr.number], '/', signal),
  ])
  signal.throwIfAborted()
  const pages = rules.status === 'fulfilled' ? rules.value : undefined
  const classicPR = classic.status === 'fulfilled' && !classic.value.errors?.length ? classic.value.data?.repository?.pullRequest : undefined
  const baseRef = classicPR?.headRefOid === pr.headRefOid ? classicPR?.baseRef : undefined
  const result = assessRequiredChecks({ ...pr, baseRef }, contexts,
    Array.isArray(pages) && pages.length && pages.every(Array.isArray) ? pages.flat() : null)
  await locateWorkflows(result.workflows, slug, databaseId, id => repositoryName(id, signal))
  signal.throwIfAborted()
  result.workflowApprovals = {complete:false,runs:[]}
  if (/^[a-f0-9]{40}$/.test(result.head)) {
    try {
      const path = 'repos/' + slug + '/actions/runs?head_sha=' + result.head + '&per_page=100'
      const pages = await listPages(path, page => !Array.isArray(page?.workflow_runs) || page.workflow_runs.length >= page.total_count, signal)
      if (Array.isArray(pages) && pages.length && pages.every(p => Array.isArray(p.workflow_runs))) {
        const runs = pages.flatMap(p => p.workflow_runs)
        if (runs.length >= pages[0].total_count) {
          applyWorkflowRuns(result, runs, slug, pr.number)
          const held = workflowActions(runs,slug,pr)
          result.sentinelRunMissing = held.sentinelRunMissing
          const actions = await Promise.all(held.runs.map(async run => {
            if (!Number.isSafeInteger(run.id) || run.id <= 0) throw Error('Invalid workflow run.')
            const url = 'https://github.com/'+slug+'/actions/runs/'+run.id
            const jobs = await cli('gh',['api','--hostname','github.com','repos/'+slug+'/actions/runs/'+run.id+'/jobs?per_page=1'],'/',signal).catch(() => undefined)
            signal.throwIfAborted()
            return {name:scrub(String(run.name || run.path)).slice(0,160),url,approval:jobs?.total_count === 0,
              attempt:run.run_attempt,path:run.path,event:run.event,
              ...(run.id===held.sentinelRun && {sentinelReview:true})}
          }))
          result.workflowApprovals = {complete:held.complete,runs:actions}
        }
      }
    } catch {
      signal.throwIfAborted()
    }
  }
  const failures = result.checks.filter(c => c.state === 'FAILURE' && c.url).slice(0, 4)
  await Promise.all(failures.map(async check => {
    const url = new URL(check.url!)
    const job = url.pathname.match(/^\/([^/]+\/[^/]+)\/actions\/runs\/\d+\/job\/(\d+)$/)
    if (url.origin !== 'https://github.com' || !job || job[1].toLowerCase() !== slug.toLowerCase()) return
    try {
      const data = await cli('gh', ['api', '--hostname', 'github.com', 'repos/' + slug + '/actions/jobs/' + job[2]], '/', signal)
      if (data.html_url?.toLowerCase() === check.url!.toLowerCase() && Array.isArray(data.steps))
        check.failedSteps = data.steps.filter((step: Row) => step?.conclusion === 'failure' && typeof step.name === 'string')
          .slice(0, 4).map((step: Row) => scrub(step.name).slice(0, 160))
    } catch {
      signal.throwIfAborted()
    }
  }))
  if (requiredEntries(result).some(missingActionsCheck)) {
    result.actionsIncident = await currentActionsIncident()
    signal.throwIfAborted()
  }
  return result
}
