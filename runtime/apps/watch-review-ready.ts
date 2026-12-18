import { randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { storedWorkspace } from '../pack-config.ts'
import { checkoutRemotes, githubSlug } from '../team-evidence.ts'
import { access, ownerPrincipal } from '../toolkit/host.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import { githubRepositoryApi, markPullRequestReady, repository } from '../toolkit/github-repository.ts'
import { setCare } from './watch-care.ts'
import { summarizeChecks } from './pr-observation.ts'
import { pendingCheck, requiredEntries, requirementMet } from './required-checks.ts'
import type { readMergeEvidence } from './watch-merge.ts'

const oid = /^[a-f0-9]{40}$/
export type ReviewReadyInput = {repository: string; preChecks: string[]; postChecks: string[]; advisoryChecks?: string[]}
type Policy = ReviewReadyInput & {consent: string; homebase: string}
type Evidence = Awaited<ReturnType<typeof readMergeEvidence>>

export const reviewReadySchema = `
  create table if not exists review_ready_policy (
    id integer primary key check(id=1), consent text not null, config text not null
  );
  create table if not exists watch_review_ready (
    watch text primary key references github_watches(id) on delete cascade,
    consent text not null, publisher text not null references agents(id),
    published_thread text not null references threads(id), published_run text not null,
    repository text collate nocase not null, number integer not null,
    provider_id text not null unique, repository_id text not null, base text not null,
    published_head text not null, head text not null, decision text not null default '',
    issues text not null default '[]', observed_at integer not null default 0,
    attempted_head text, transition text, ready_seen integer not null default 0,
    decision_event text references events(id) on delete set null,
    unique(repository,number)
  );`

export function reviewReadyPolicy(p: Pack): Policy | null {
  const row = p.rows('select consent,config from review_ready_policy where id=1')[0]
  return row ? {...JSON.parse(row.config),consent: row.consent} : null
}

// Authenticated local owner control only, never an agent tool.
export async function setReviewReadyPolicy(p: Pack, input: ReviewReadyInput | null, signal: AbortSignal) {
  if (input === null) {
    p.tx(() => {
      p.run('delete from review_ready_policy')
      p.run("update watch_review_ready set decision='' where decision!=''")
    })
    return null
  }
  const names = (checks: unknown): checks is string[] => Array.isArray(checks) && checks.length <= 30 &&
    checks.every(name => typeof name === 'string' && name.trim() === name && /^[^\p{Cc}]{1,120}$/u.test(name)) && new Set(checks).size === checks.length
  const advisoryChecks = input?.advisoryChecks ?? []
  if (typeof input?.repository !== 'string' || githubSlug('https://github.com/'+input.repository) !== input.repository ||
      !names(input.preChecks) || !input.preChecks.length || !names(input.postChecks) || !names(advisoryChecks) ||
      input.preChecks.some(name => input.postChecks.includes(name)) || advisoryChecks.some(name=>input.preChecks.includes(name)||input.postChecks.includes(name)))
    throw new KitError('failed','Specify the configured owner/repository, at least one exact pre-review CI check, and a distinct post-review check list (which may be empty).')
  const homebase = storedWorkspace(p).homebase
  if (!homebase) throw new KitError('setup_required','Choose a Pack homebase with the configured repository.')
  const remotes = await checkoutRemotes(homebase, signal)
  const repo = (remotes.find(r => r.name === 'origin') ?? remotes[0])?.github
  signal.throwIfAborted()
  if (storedWorkspace(p).homebase !== homebase || !repo || repo.toLowerCase() !== input.repository.toLowerCase())
    throw new KitError('stale','The configured Pack GitHub repository does not match this policy.')
  const config = {repository: repo, homebase, preChecks: input.preChecks, postChecks: input.postChecks,advisoryChecks}
  const current = reviewReadyPolicy(p)
  if (current && current.homebase === homebase && current.repository === repo &&
      JSON.stringify(current.preChecks) === JSON.stringify(input.preChecks) &&
      JSON.stringify(current.postChecks) === JSON.stringify(input.postChecks) &&
      JSON.stringify(current.advisoryChecks ?? []) === JSON.stringify(advisoryChecks)) return current
  return p.tx(() => {
    const consent = randomUUID()
    p.run('insert or replace into review_ready_policy values(1,?,?)',consent,JSON.stringify(config))
    const watches = 'select watch from watch_review_ready where repository=? collate nocase'
    p.run(`delete from watch_merge where watch in (${watches})`,repo)
    if (current?.repository.toLowerCase() === repo.toLowerCase() && current.homebase === homebase)
      p.run("update watch_review_ready set consent=?,decision='',decision_event=null where repository=? and consent=?",consent,repo,current.consent)
    p.run(`update github_watches set next_at=min(next_at,?) where status='watching' and id in (${watches})`,Date.now(),repo)
    p.run("update watch_review_ready set decision='' where consent!=? and decision!=''",consent)
    return {...config,consent}
  })
}

export function reviewOnlyWatch(p: Pack, watch: string) {
  return !!p.rows(`select 1 from github_watches w join watch_review_ready r
    on r.repository=w.repository and r.number=w.number where w.id=?`,watch).length
}

export function policyForPublication(p: Pack, c: Principal, repo: string) {
  const policy = reviewReadyPolicy(p)
  if (c.actor !== 'agent' || !policy || repo.toLowerCase() !== policy.repository.toLowerCase()) return
  if (policy.homebase !== storedWorkspace(p).homebase || (!c.privateAccess && !c.workHandoff) || c.readOnlyTask)
    throw new KitError('denied','Review-only PR publication requires the opted-in Pack homebase and a private agent assignment.')
  // Enrollment is a host effect of the owner's policy. Issue-build agents
  // cannot invoke github.watch themselves; all original grant checks still apply.
  const watcher = {...c, issueBuild:undefined}
  access(p,watcher,'github.watch')
  access(p,watcher,'github.issues')
  return policy
}

// `pr` is the provider's read-back of the exact task branch, not model input.
export function enrollPublishedReview(p: Pack, c: Principal, repo: string, base: string, branch: string,
  head: string, pr: Row, resources: Set<string>, policy: Policy, now = Date.now()) {
  const url = `https://github.com/${repo}/pull/${pr.number}`
  if (pr.html_url?.toLowerCase() !== url.toLowerCase() || pr.state !== 'open' || !Number.isSafeInteger(pr.number) || pr.number < 1 ||
      !oid.test(head) || pr.head?.sha !== head || pr.head?.ref !== branch || pr.base?.ref !== base ||
      pr.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() || pr.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
      typeof pr.node_id !== 'string' || !pr.node_id || typeof pr.base?.repo?.node_id !== 'string' || !pr.base.repo.node_id || typeof pr.draft !== 'boolean')
    throw new KitError('stale','GitHub did not confirm the exact identity required to enroll '+url+' in Babysitting.')
  return p.tx(() => {
    const prior = p.rows('select * from watch_review_ready where repository=? and number=?',repo,pr.number)[0]
    if (prior) {
      if (prior.provider_id !== pr.node_id || prior.repository_id !== pr.base.repo.node_id || prior.publisher !== c.member)
        throw new KitError('stale','The existing ready-only enrollment belongs to a different PR or publishing agent.')
      const existing = p.one('select * from github_watches where id=?',prior.watch)
      if (existing.status !== 'watching' || !p.rows('select 1 from watch_care where watch=?',prior.watch).length)
        throw new KitError('denied','The existing Babysitter is paused or stopped. Resume its care in the Pack instead of republishing.')
      return {id: prior.watch, url: existing.url, care: true as const}
    }
    const member = c.member
    const thread = p.one(`select id from active_threads where owner=? and peer is null
      and id not in(select id from groups) order by (id=?) desc limit 1`,member,c.session).id
    const candidates = p.rows(`select w.*,d.provider_id,d.repository_id from github_watches w
      left join watch_details d on d.watch=w.id where status!='consolidated' and
      ((w.repository=? and w.number=?) or d.provider_id=?)`,repo,pr.number,pr.node_id)
    if (candidates.length > 1 || candidates.some(w =>
      w.repository.toLowerCase() !== repo.toLowerCase() || w.number !== pr.number ||
      w.status !== 'watching' || (w.member !== member && !w.provider_id) ||
      (w.provider_id && w.provider_id !== pr.node_id) || (w.repository_id && w.repository_id !== pr.base.repo.node_id)))
      throw new KitError('conflict','The existing watch for '+url+' needs owner reconciliation; no notify-only watch was created.')
    const existing = candidates[0]
    const state = {kind:'pull_request',state:'OPEN',draft:pr.draft,head,baseBranch:base,providerId:pr.node_id,
      repositoryId:pr.base.repo.node_id,title:scrub(String(pr.title || 'Pull request')).slice(0,200),labels:[],assignees:[],linked:[],
      comments:0,reviews:0,review:'',mergeable:'UNKNOWN',ci:'',failed:[]}
    const id = existing?.id ?? randomUUID()
    // Never lend the publishing agent's source grant to another watcher.
    if (existing && existing.member !== member && [...resources].some(source => !JSON.parse(existing.resources).includes(source)))
      throw new KitError('denied','The existing watcher does not have the publishing source in its watch scope.')
    const lineage = JSON.stringify([...new Set<string>([...resources,...(existing ? JSON.parse(existing.resources) : [])])])
    if (!existing) p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,?,?,?,?,'watching',?,?)`,id,member,thread,repo,pr.number,url,lineage,JSON.stringify(state),now,now)
    else {
      p.run('insert or ignore into watch_subscribers values(?,?)',id,thread)
      p.run('update github_watches set next_at=min(next_at,?),resources=? where id=?',now,lineage,id)
    }
    p.run('delete from watch_merge where watch=?',id)
    p.run('insert or ignore into watch_details(watch) values(?)',id)
    p.run('update watch_details set provider_id=?,repository_id=? where watch=?',pr.node_id,pr.base.repo.node_id,id)
    const issue = githubItemLink(c.issueBuild?.url)
    const mentionedIssues=Array.from(String(pr.body ?? '').matchAll(/https:\/\/github\.com\/[a-z0-9._-]+\/[a-z0-9._-]+\/issues\/[1-9]\d*/gi),match=>githubItemLink(match[0]))
    const issues=[...new Set([issue,...mentionedIssues].flatMap(link=>link?.kind==='Issue' && link.repo===repo.toLowerCase() ? [link.url] : []))]
    p.run(`insert into watch_review_ready(watch,consent,publisher,published_thread,published_run,repository,number,provider_id,
      repository_id,base,published_head,head,issues,ready_seen) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,policy.consent,member,thread,c.run,repo,pr.number,pr.node_id,pr.base.repo.node_id,base,head,head,JSON.stringify(issues),pr.draft ? 0 : 1)
    const saved = p.one('select * from github_watches where id=?',id)
    setCare(p,saved,state,true,now)
    return {id,url:saved.url,care:true as const}
  })
}

export async function adoptReviewReadyWatch(p:Pack,target:string,signal:AbortSignal,openApi=githubRepositoryApi) {
  const policy=reviewReadyPolicy(p), link=githubItemLink(target)
  if(!policy || policy.homebase!==storedWorkspace(p).homebase || link?.kind!=='PR' || link.repo!==policy.repository.toLowerCase())
    throw new KitError('denied','Enable the review workflow for the Pack repository and supply its exact PR URL.')
  const matches=p.rows(`select w.*,d.provider_id,d.repository_id from github_watches w join watch_care c on c.watch=w.id
    join watch_details d on d.watch=w.id where lower(w.url)=? and w.status='watching'`,link.url.toLowerCase())
  if(matches.length!==1)throw new KitError('denied','Start or resume one managed Babysitter for this PR before adopting it.')
  const watch=matches[0], principal=ownerPrincipal(p,watch.member)
  access(p,principal,'github.watch');access(p,principal,'github.issues');access(p,principal,'github.pull_request')
  const api=await openApi(policy.repository,signal), pr=await api('pulls/'+link.number)
  signal.throwIfAborted(); principal.guard()
  if(reviewReadyPolicy(p)?.consent!==policy.consent || !p.rows(`select 1 from github_watches w join watch_care c on c.watch=w.id
    where w.id=? and w.generation=? and w.status='watching' and w.member=?`,watch.id,watch.generation,watch.member).length ||
    pr.node_id!==watch.provider_id || pr.base?.repo?.node_id!==watch.repository_id)
    throw new KitError('stale','The managed PR or review policy changed. Refresh the watch before adopting it.')
  return enrollPublishedReview(p,principal,policy.repository,pr.base.ref,pr.head.ref,pr.head.sha,pr,new Set(JSON.parse(watch.resources)),policy)
}

export function reviewReadyWatch(p: Pack, id: string) {
  return p.rows('select * from watch_review_ready where watch=?',id)[0]
}

export function reviewReadyAdvisories(e:Evidence,policy:ReviewReadyInput) {
  const required=e.requiredChecks
  if(!required?.complete || required.head!==e.pr.headRefOid || required.base!==e.pr.baseRefName) return []
  const protectedNames=new Set([...requiredEntries(required).map(check=>check.name),...policy.preChecks,...policy.postChecks])
  return summarizeChecks(e.contexts,e.ci).checks.filter(check=>!requirementMet(check) && check.required!==true &&
    policy.advisoryChecks?.includes(check.name) && !protectedNames.has(check.name)).sort((a,b)=>a.name.localeCompare(b.name) || a.state.localeCompare(b.state))
}

export function reviewReadyBlockers(e: Evidence, policy: ReviewReadyInput, draft: boolean) {
  const blockers: string[] = []
  const checks = summarizeChecks(e.contexts,e.ci).checks
  const required = e.requiredChecks
  const advisoryNames = new Set(reviewReadyAdvisories(e,policy).map(check=>check.name))
  if (!required?.complete || required.head !== e.pr.headRefOid || required.base !== e.pr.baseRefName ||
      required.workflowApprovals?.complete === false) blockers.push('Required checks or workflow approvals unverified')
  const deferred = (name: string, state: string) => draft && policy.postChecks.includes(name) &&
    (state === 'EXPECTED' || pendingCheck(state))
  for (const check of requiredEntries(required))
    if (!requirementMet(check) && !deferred(check.name,check.state)) blockers.push(`${check.name}: ${check.state}`)
  for (const check of checks)
    if (!requirementMet(check) && !deferred(check.name,check.state) && !advisoryNames.has(check.name)) blockers.push(`${check.name}: ${check.state}`)
  for (const name of [...policy.preChecks,...(draft ? [] : policy.postChecks)]) {
    const evidence = [...checks.filter(check => check.name === name),...requiredEntries(required).filter(check => check.workflow && check.name === name)]
    if (evidence.length !== 1 || evidence[0].state !== 'SUCCESS') blockers.push(`${name}: ${evidence.length === 1 ? evidence[0].state : evidence.length ? 'ambiguous' : 'missing'}`)
  }
  for (const run of required?.workflowApprovals?.runs ?? [])
    if (run.approval) blockers.push(`${run.name}: workflow approval required`)
  if (e.pr.mergeable !== 'MERGEABLE') blockers.push(e.pr.mergeable === 'CONFLICTING' ? 'Merge conflicts' : 'Mergeability not yet verified')
  if (e.reviewThreads.some(thread => thread.isResolved !== true)) blockers.push('Unresolved review threads')
  if (e.pr.reviewDecision === 'CHANGES_REQUESTED' || e.latestReviews.some(review => review.state === 'CHANGES_REQUESTED')) blockers.push('Changes requested')
  if (/(?:^|\n)\s*(?:[-*]\s+)?(?:\*\*)?(?:do not|don['’]t)\s+(?:mark (?:this )?ready|review)\b/i.test(e.pr.body ?? '')) blockers.push('PR description asks to hold review')
  return [...new Set(blockers)]
}

function exact(e: Evidence, w: Row, r: Row, state: Row) {
  return e.repo?.id === r.repository_id && e.repo.nameWithOwner?.toLowerCase() === w.repository.toLowerCase() &&
    e.pr.id === r.provider_id && e.pr.number === w.number && e.pr.state === 'OPEN' &&
    e.pr.headRefOid === state.head && oid.test(state.head) && e.pr.baseRefName === r.base &&
    state.baseBranch === r.base && e.pr.isDraft === state.draft
}

// Unknown mutation outcomes are fenced before the call. A restart can accept
// a fresh non-draft read, but cannot replay an uncertain write while still draft.
export async function assessReviewReady(p: Pack, c: Principal, w: Row, r: Row, state: Row, e: Evidence | undefined,
  signal: AbortSignal, observationOnly: boolean, resolve = repository, openApi = githubRepositoryApi, promote = markPullRequestReady) {
  const policy = reviewReadyPolicy(p)
  let advisories:ReturnType<typeof reviewReadyAdvisories>=[]
  let deferredChecks:string[]=[]
  const result = (decision: string, transitioned = false, issue?: string) => ({
    consent: r.consent, head: state.head, decision: scrub(decision).slice(0,1000), transitioned, advisories, deferredChecks,
    issues: JSON.stringify([...new Set<string>([...JSON.parse(r.issues),...(issue ? [issue] : [])])]),
  })
  const blocked = (why: string) => result('Blocked: '+why)
  if (!policy || r.consent !== policy.consent || policy.homebase !== storedWorkspace(p).homebase) return result('')
  if (!e || !exact(e,w,r,state)) return blocked('Fresh CI and review evidence for the exact PR head and target is unavailable.')
  const relevantIssue = githubItemLink(e.pr.closingIssuesReferences?.nodes?.[0]?.url)
  const issue = relevantIssue?.kind === 'Issue' && relevantIssue.repo === w.repository.toLowerCase() ? relevantIssue.url : undefined
  advisories=reviewReadyAdvisories(e,policy)
  if (state.draft && e.requiredChecks?.complete) deferredChecks=requiredEntries(e.requiredChecks)
    .filter(check=>policy.postChecks.includes(check.name) && (pendingCheck(check.state)||check.state==='EXPECTED')).map(check=>check.name)
  const blockers = reviewReadyBlockers(e,policy,state.draft)
  for (const [name,reviewer] of Object.entries(state.reviewers ?? {}) as [string,{open:number|null;pending?:boolean}][]) {
    const configured = policy.postChecks.includes(name==='Sentinel'?'Review: Sentinel':'Seer Code Review')
    if (reviewer.open !== null && reviewer.open>0) blockers.push(`${name} has ${reviewer.open} unresolved findings`)
    else if (!state.draft && (reviewer.pending || configured && reviewer.open!==0)) blockers.push(`${name} clearance pending`)
  }
  if (blockers.length) return result('Blocked: '+blockers.join(' · '),false,issue)
  if (state.draft && (r.ready_seen || r.attempted_head)) return result('Blocked: PR is draft after a previous ready transition or an unconfirmed attempt; verify GitHub and mark it ready manually.',false,issue)
  if (p.rows(`select 1 from watch_care c join tasks t on t.id=c.task where c.watch=?
      and t.state not in ('completed','failed','cancelled')`,w.id).length)
    return result('Blocked: Babysitting repair is still in progress.',false,issue)
  if ((await resolve(p,c,{},signal,new Set())).toLowerCase() !== w.repository.toLowerCase()) return blocked('The Pack repository changed.')
  if (!state.draft) {
    p.run('update watch_review_ready set ready_seen=1 where watch=? and consent=?',w.id,r.consent)
    const verified=[...new Set([...requiredEntries(e.requiredChecks).map(check=>check.name),...policy.preChecks,...policy.postChecks])].sort()
    return result('Review requested: current-head required and configured checks passed ('+verified.join(', ')+'). No unresolved review threads.'+(advisories.length?' Advisory checks: '+advisories.map(check=>check.name+' '+check.state).join(' · '):''),false,issue)
  }
  if (observationOnly) return result('Blocked: waiting for the active task before marking ready.',false,issue)
  const guard = () => {
    signal.throwIfAborted()
    c.guard()
    access(p,c,'github.watch')
    access(p,c,'github.issues')
    access(p,c,'github.pull_request')
    if (!c.privateAccess || policy.homebase !== storedWorkspace(p).homebase || !p.rows(`select 1 from github_watches w
      join watch_care j on j.watch=w.id join watch_review_ready r on r.watch=w.id
      join review_ready_policy policy on policy.consent=r.consent
      where w.id=? and w.member=? and w.generation=? and w.status='watching' and r.consent=?
      and (select paused from pack)=0
      and not exists(select 1 from json_each(w.resources) src where
        not exists(select 1 from kit_sources where id=src.value) or
        exists(select 1 from kit_denials where member=w.member and resource=src.value))`,w.id,c.member,w.generation,r.consent).length)
      throw Error('Review-ready authorization changed.')
  }
  const api = await openApi(w.repository,signal)
  const current = await api('pulls/'+w.number)
  if (current?.number !== w.number || current.node_id !== r.provider_id || current.base?.repo?.node_id !== r.repository_id ||
      current.base?.ref !== r.base || current.head?.sha !== state.head || current.state !== 'open' || current.draft !== true ||
      (current.body ?? '') !== (e.pr.body ?? '')) return blocked('GitHub changed since the checks were read; rechecking.')
  if ((await resolve(p,c,{},signal,new Set())).toLowerCase() !== w.repository.toLowerCase()) return blocked('The Pack repository changed.')
  guard()
  if (!p.run('update watch_review_ready set attempted_head=? where watch=? and consent=? and attempted_head is null',state.head,w.id,r.consent).changes)
    return blocked('A GitHub ready-for-review attempt is already recorded.')
  try {
    const receipt = await promote(r.provider_id,signal,guard)
    guard()
    if (!receipt || receipt.id !== r.provider_id || receipt.number !== w.number || receipt.repository?.id !== r.repository_id ||
        receipt.state !== 'OPEN' || receipt.isDraft !== false || receipt.headRefOid !== state.head || receipt.baseRefName !== r.base)
      return blocked('GitHub did not confirm the exact ready-for-review transition; rechecking without resubmitting.')
    p.run('update watch_review_ready set transition=?,ready_seen=1 where watch=? and consent=?',JSON.stringify(receipt),w.id,r.consent)
    return result('Blocked: GitHub marked the PR ready; awaiting a fresh post-ready CI and review read.',true,issue)
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof KitError) return blocked(e.message+' Verify the draft state in GitHub before taking action.')
    return blocked('Ready-for-review receipt unavailable; rechecking without resubmitting.')
  }
}
