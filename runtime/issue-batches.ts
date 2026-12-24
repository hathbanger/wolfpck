import type { PackSnapshot } from './pack-snapshot.ts'
import { legacyQueueActivity, type Change } from './github-activity.ts'
import {publishNativeLiveMessage,type LiveMessageBody} from './live-messages.ts'
import { randomUUID } from 'node:crypto'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { access, ownerPrincipal } from './toolkit/host.ts'
import { KitError, scrub, type Row } from './toolkit/contracts.ts'
import { projectLookup } from './toolkit/project.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { githubRepositoryApi, inspectPath } from './toolkit/github-repository.ts'
import { authorizeIssueBatchMerge } from './github-watches.ts'
import { assessGithubIssue } from './github-triage.ts'
import { defaultIssueBuildSlots,issueBatchHasOtherWork,issueBatchRequest,issueBuildLimit,issueReviewsRequired,reconcileIssueBranch,repositoryReviewBots,type IssueBatchRequest } from './issue-autonomy.ts'
import { accountTurnBusy } from './account-errors.ts'
import { recoverBuilderQuestions } from './issue-builder-view.ts'
import { issueBuildScope, issueBuildsConflict } from './issue-build-scope.ts'

export { issueBatchRequest, issueBuildLimit } from './issue-autonomy.ts'

export const issueBatchMigration = `
  CREATE TABLE IF NOT EXISTS issue_batches (
    task TEXT PRIMARY KEY REFERENCES tasks,
    homebase TEXT NOT NULL,
    repository TEXT NOT NULL,
    finish TEXT NOT NULL,
    base TEXT,
    next_check INTEGER NOT NULL,
    progress TEXT
  );
  CREATE TABLE IF NOT EXISTS issue_batch_items (
    batch TEXT NOT NULL REFERENCES issue_batches(task),
    url TEXT NOT NULL,
    worker TEXT REFERENCES tasks,
    closed_at INTEGER,
    retries INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(batch,url)
  );
  CREATE INDEX IF NOT EXISTS issue_batch_worker ON issue_batch_items(worker);
  PRAGMA user_version=69;`

export const prJobDraftSchema = `
  CREATE TABLE IF NOT EXISTS pr_job_drafts (
    task TEXT NOT NULL REFERENCES tasks, repository TEXT NOT NULL, target TEXT NOT NULL,
    branch TEXT NOT NULL, revision TEXT NOT NULL, base_revision TEXT NOT NULL, edits TEXT NOT NULL,
    PRIMARY KEY(task,repository,target,branch,revision,base_revision)
  );
`

export const serialIssueBatchSchema = `
  CREATE TABLE IF NOT EXISTS repository_review_opt_out (repository TEXT PRIMARY KEY COLLATE NOCASE);
  CREATE TABLE IF NOT EXISTS serial_issue_batches (
    batch TEXT PRIMARY KEY REFERENCES issue_batches(task), builder TEXT NOT NULL REFERENCES agents
  );
  CREATE TABLE IF NOT EXISTS issue_queue_rows (
    batch TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
    state TEXT NOT NULL, detail TEXT NOT NULL, observed INTEGER NOT NULL,
    PRIMARY KEY(batch,url), FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_parallel (
    batch TEXT PRIMARY KEY REFERENCES serial_issue_batches(batch), slots INTEGER NOT NULL CHECK(slots BETWEEN 2 AND ${issueBuildLimit})
  );
  CREATE TABLE IF NOT EXISTS issue_build_members (
    builder TEXT NOT NULL REFERENCES agents, slot INTEGER NOT NULL, member TEXT NOT NULL UNIQUE REFERENCES agents,
    PRIMARY KEY(builder,slot)
  );
  CREATE TABLE IF NOT EXISTS issue_build_tasks (task TEXT PRIMARY KEY REFERENCES tasks);
  CREATE VIEW IF NOT EXISTS roster_agents AS
    SELECT a.* FROM active_agents a WHERE NOT EXISTS(SELECT 1 FROM issue_build_members b WHERE b.member=a.id);
  CREATE TABLE IF NOT EXISTS issue_build_attempts (
    batch TEXT NOT NULL, url TEXT NOT NULL, task TEXT NOT NULL REFERENCES tasks, PRIMARY KEY(batch,url,task),
    FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS serial_issue_batch_watches (
    batch TEXT NOT NULL REFERENCES serial_issue_batches(batch),
    watch TEXT NOT NULL, consent TEXT NOT NULL, PRIMARY KEY(batch,watch)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_existing_prs (
    batch TEXT NOT NULL, watch TEXT NOT NULL, consent TEXT NOT NULL, issue TEXT NOT NULL,
    PRIMARY KEY(batch,watch,consent),
    FOREIGN KEY(batch,watch) REFERENCES serial_issue_batch_watches(batch,watch) ON DELETE CASCADE,
    FOREIGN KEY(batch,issue) REFERENCES issue_batch_items(batch,url) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS issue_batch_assists (
    batch TEXT NOT NULL, url TEXT NOT NULL, task TEXT NOT NULL REFERENCES tasks,
    PRIMARY KEY(batch,url), FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_build_retry_notes (
    batch TEXT NOT NULL, url TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(batch,url),
    FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_holds (
    batch TEXT NOT NULL, url TEXT NOT NULL, detail TEXT NOT NULL,
    PRIMARY KEY(batch,url), FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_preflight (
    batch TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL,
    PRIMARY KEY(batch,url), FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_queue_readiness (
    batch TEXT NOT NULL, url TEXT NOT NULL, lane TEXT NOT NULL, reason TEXT NOT NULL,
    PRIMARY KEY(batch,url), FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_recovered_defects (
    batch TEXT NOT NULL, url TEXT NOT NULL, defect TEXT NOT NULL,
    PRIMARY KEY(batch,url,defect), FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );
  CREATE TABLE IF NOT EXISTS issue_build_prerequisite_checks (
    task TEXT PRIMARY KEY REFERENCES tasks, path TEXT NOT NULL, head TEXT NOT NULL,
    present INTEGER NOT NULL, resumed INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS issue_build_handoff_resumes (
    task TEXT NOT NULL REFERENCES tasks, answer TEXT NOT NULL REFERENCES events,
    PRIMARY KEY(task,answer)
  );
  CREATE TABLE IF NOT EXISTS issue_build_checkpoints (
    task TEXT PRIMARY KEY REFERENCES tasks, repository TEXT NOT NULL, base TEXT NOT NULL,
    revision TEXT NOT NULL, branch TEXT NOT NULL, stage TEXT NOT NULL, head TEXT, at INTEGER NOT NULL
  );
  ${prJobDraftSchema}
  CREATE TABLE IF NOT EXISTS issue_batch_reviews (
    watch TEXT NOT NULL REFERENCES github_watches, head TEXT NOT NULL, task TEXT NOT NULL UNIQUE REFERENCES tasks,
    checked TEXT, verdict TEXT, detail TEXT, PRIMARY KEY(watch,head)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_review_scopes (
    task TEXT PRIMARY KEY REFERENCES tasks, consent TEXT NOT NULL, issue TEXT
  );
  CREATE TABLE IF NOT EXISTS issue_batch_review_rechecks (
    task TEXT PRIMARY KEY REFERENCES tasks, watch TEXT NOT NULL REFERENCES github_watches,
    consent TEXT NOT NULL, head TEXT NOT NULL, phase TEXT NOT NULL, receipt TEXT NOT NULL,
    checked TEXT, detail TEXT, UNIQUE(watch,consent,head,phase,receipt)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_review_tool_retries (
    watch TEXT NOT NULL REFERENCES github_watches, consent TEXT NOT NULL, head TEXT NOT NULL,
    phase TEXT NOT NULL, task TEXT NOT NULL REFERENCES tasks, reason TEXT NOT NULL,
    checked TEXT, detail TEXT, PRIMARY KEY(watch,consent,head,phase)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_native_proofs (
    id TEXT PRIMARY KEY, watch TEXT NOT NULL REFERENCES github_watches ON DELETE CASCADE,
    head TEXT NOT NULL, command TEXT NOT NULL, checks TEXT NOT NULL,
    result TEXT NOT NULL CHECK(result IN ('passed','failed')), recorded_at INTEGER NOT NULL,
    UNIQUE(watch,head,command,checks,result)
  );
  CREATE TABLE IF NOT EXISTS issue_batch_review_native_inputs (
    task TEXT PRIMARY KEY REFERENCES tasks ON DELETE CASCADE,
    proof TEXT NOT NULL REFERENCES issue_batch_native_proofs ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS issue_batch_previous_reviews (
    watch TEXT NOT NULL REFERENCES github_watches, consent TEXT NOT NULL, head TEXT NOT NULL,
    phase TEXT NOT NULL, task TEXT NOT NULL REFERENCES tasks, checked TEXT, verdict TEXT, detail TEXT,
    PRIMARY KEY(watch,consent,head,phase)
  );
  CREATE TABLE IF NOT EXISTS repository_merge_reviewers (
    repository TEXT PRIMARY KEY COLLATE NOCASE, reviewers TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS issue_batch_repairs (
    watch TEXT NOT NULL REFERENCES github_watches, head TEXT NOT NULL, task TEXT NOT NULL UNIQUE REFERENCES tasks,
    PRIMARY KEY(watch,head)
  );
  CREATE TABLE IF NOT EXISTS toolkit_failures (
    invocation TEXT PRIMARY KEY REFERENCES kit_activity, kind TEXT NOT NULL, detail TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS toolkit_failure_inputs (
    invocation TEXT PRIMARY KEY REFERENCES kit_activity, input TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS issue_build_routes (
    batch TEXT NOT NULL, url TEXT NOT NULL, builder TEXT NOT NULL REFERENCES agents, PRIMARY KEY(batch,url),
    FOREIGN KEY(batch,url) REFERENCES issue_batch_items(batch,url)
  );`

type Prerequisites = {total:number|null; open?:number; totalReported?:number; items:Array<{url:string;state:string}>}

type Issue = { url: string; title: string; state?: string; labels?: string[]; excerpt?: string;
  assessment?: {needsPerson:boolean;summary:string};
  dependencies?: Prerequisites;
  subIssues?: Prerequisites;
  triage?: {assignees?:number|null;closingPRs?:number|null;closingPulls?:Array<{url:string;base:string;state:string}>}
}
type IssuePage = { repository: string; configuredRepository: string; total: number | null; next: string | null; issues: Issue[] }
type ReadPage = (cursor: string | undefined, repository: string | undefined, signal: AbortSignal, number?: number) => Promise<IssuePage>
const interval = 60_000
const finishedBuild = ['completed','cancelled','blocked','interrupted']
export const heldRetryLimit = 2
export const heldRetryCooldownMs = 600_000
const retryableHold = (detail:string) => detail.startsWith('Correct team.consult input (') || detail===duplicateHandoff ||
  detail==='Bolt finished without a verified closing PR.' || missingPrerequisite.test(detail) || detail.startsWith('Provider unavailable.') || detail.startsWith('The owner sent new instructions') || detail.startsWith('This run was stopped')

function retryHeldIssues(p:Pack,batch:Row,now=Date.now()) {
  const held = p.rows(`select i.url,i.worker,h.detail,
      (select max(at) from events e where e.task=i.worker) last,
      (select count(*) from issue_build_attempts a where a.batch=i.batch and a.url=i.url) attempts
    from issue_batch_items i join issue_batch_holds h on h.batch=i.batch and h.url=i.url
    join tasks t on t.id=i.worker
    where i.batch=? and i.closed_at is null and t.state in ('completed','blocked','interrupted')
      and not exists(select 1 from issue_batch_preflight g where g.batch=i.batch and g.url=i.url)`,batch.task)
  for (const item of held) {
    if (!retryableHold(item.detail) || item.attempts>=heldRetryLimit || now-(item.last ?? 0)<heldRetryCooldownMs) continue
    p.run('insert or ignore into issue_build_attempts values(?,?,?)',batch.task,item.url,item.worker)
    p.run('insert or replace into issue_build_retry_notes values(?,?,?)',batch.task,item.url,item.detail)
    p.run('delete from issue_batch_holds where batch=? and url=?',batch.task,item.url)
    p.run('update issue_batch_items set worker=null where batch=? and url=? and worker=?',batch.task,item.url,item.worker)
  }
}
const missingPrerequisite = /^File ([\w.\/-]+) is absent on ([\w.\/-]+) at ([a-f0-9]{7,40})\. Verify its prerequisite or correct the path\.$/
const duplicateHandoff = 'That handoff was already sent. Use its result, or quote the next step and attach the relevant reply.'

function readGithub(p: Pack, task: Row): ReadPage {
  const principal = ownerPrincipal(p, task.owner)
  return async (cursor, expectedRepository, signal, number) => {
    access(p, principal, 'github.issues')
    const data = await projectLookup(p, principal, 'github.issues', {
      cursor, expectedRepository, number, triage: true, closingPulls: true,
    }, signal, undefined, new Set())
    access(p, principal, 'github.issues')
    return data as IssuePage
  }
}

async function openIssues(read: ReadPage, signal: AbortSignal, expected?: string) {
  const issues = new Map<string, Issue>()
  const cursors = new Set<string>()
  let cursor: string | undefined, repository = '', configuredRepository = expected, total: number | null
  do {
    const page = await read(cursor,configuredRepository,signal)
    if (repository && repository !== page.repository) throw new KitError('stale','The repository changed during the issue inventory.')
    repository = page.repository
    configuredRepository = page.configuredRepository
    total = page.total
    for (const issue of page.issues) {
      const item = githubItemLink(issue.url)
      if (item?.kind !== 'Issue' || item.repo.toLowerCase() !== repository.toLowerCase())
        throw new KitError('stale','GitHub returned an issue outside the current repository.')
      issues.set(item.url,issue)
    }
    cursor = page.next ?? undefined
    if (signal.aborted) signal.throwIfAborted()
    if (cursor && cursors.has(cursor)) throw new KitError('stale','GitHub returned the same issue page twice. Retry the inventory.')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  if (issues.size !== total) throw new KitError('stale','The open issue count changed during pagination. Retry the inventory.')
  return { issues, repository, configuredRepository: configuredRepository! }
}

function linked(issue: Issue | undefined, base: string | undefined) {
  return issue?.triage?.closingPulls?.find(pr => pr.state === 'OPEN' && (!base || pr.base === base))
}

function existingClosingPR(issue: Issue, base: string | undefined, repository: string) {
  const pulls = issue.triage?.closingPulls
  if (!base || !pulls || pulls.length !== issue.triage?.closingPRs) return
  const matching = pulls.filter(pull => pull.state === 'OPEN' && pull.base === base)
  if (matching.length === 1 && githubItemLink(matching[0].url)?.repo === repository.toLowerCase())
    return matching[0]
}

function queueIssue(p: Pack, lead: Row, owner: Row, issue: Issue, request: IssueBatchRequest, fast=false, isolated=false, recovery?:string) {
  const root = randomUUID()
  const input = [
    'Implement GitHub issue ' + issue.url + '. Read its current acceptance criteria and check for an existing closing PR first.',
    'Use the GitHub PR runner’s isolated checkout. Open a verified PR' + (request.base ? ' against ' + request.base : '') +
      ' with a closing link to this issue. Return the verified PR URL and remaining requirements.',
    'Keep working through routine failures. If you reach a dependency you cannot resolve, record the specific blocker for this issue.',
    ...(fast ? ['Keep the patch to the small independent fix. If the acceptance criteria require broader work, report the scope so the lead builder can take over. The lead builder reviews and tests your exact PR commit before triage.'] : []),
    ...(isolated
      ? ['Use team.ask_owner only after exhausting available recovery steps. In this isolated build it records a blocker for your backlog lead, who handles escalation.'] : []),
    ...(request.serial ? [
      'Ask your backlog lead about dependencies with team.consult. Supply member, the assigned issue URL as topic, and focus=constraint for a scope question. Leave success out: the assignment already supplies the acceptance criteria. If the tool reports a field error, correct the named field and retry before asking the owner.',
      'Send each handoff once. When a teammate has already answered, continue from that reply instead of sending the same request again.',
      'Read the full issue and inspect current main before changing anything. Confirm the reported gap, then implement and verify the smallest change that satisfies the acceptance checks.',
      'Use Closes #'+githubItemLink(issue.url)!.number+' in the PR. Restrict this assignment to that issue. Escalate security-sensitive work, permissions changes, or an unresolved product decision to the lead.',
    ] : []),
    ...(recovery ? ['Backlog recovery context for the previous attempt. Follow the existing issue scope and verify this evidence: '+JSON.stringify(recovery)] : []),
  ].join(' ')
  p.run('insert into roots(id,objective,request_limit) values(?,?,null)',root,input)
  const task = p.task(root,owner.id,owner.thread,input)
  if (isolated) p.run('insert into issue_build_tasks values(?)',task)
  p.run('update tasks set criteria=? where id=?','Return a verified closing PR or a confirmed closed issue.',task)
  p.event(owner.thread,task,'system','text',{text:input,issueBatch:lead.id,issue:issue.url})
  return task
}

type Preflight = {kind:'scope'|'branch'|'dependency'|'triage';detail:string}

function matchesLabel(issue:Issue,label?:string) {
  return !label || (issue.labels ?? []).some(value=>value.toLowerCase()===label)
}

function issuePreflight(issue:Issue,base?:string,label?:string):Preflight|undefined {
  const labels = issue.labels ?? []
  if (!matchesLabel(issue,label))
    return {kind:'scope',detail:'Outside this backlog’s '+label+' label scope.'}
  const routes = new Set(labels.flatMap(value=>/^base:([a-zA-Z0-9][\w./-]{0,199})$/i.exec(value.trim())?.[1] ?? []))
  if (routes.size>1) return {kind:'triage',detail:'Conflicting PR base labels need triage.'}
  const required = routes.values().next().value
  if (required && !base) return {kind:'triage',detail:'Verify the backlog base before starting work targeting '+required+'.'}
  if (required && required!==base) return {kind:'branch',detail:'Targets '+required+' · this backlog is for '+base+'.'}
  if (/^\s*(?:#{1,6}\s+Scope\s*)?Tracking issue for\b/i.test(issue.excerpt ?? '') ||
      labels.some(value=>/^(tracking|epic)$/i.test(value)))
    return {kind:'triage',detail:'Tracking issue. Build the individually scoped work items.'}

  return prerequisiteGate(issue.url, issue.dependencies, 'prerequisites') ??
    (requiresClosedSubIssues(issue)
      ? prerequisiteGate(issue.url, issue.subIssues, 'sub-issues') ?? (!issue.subIssues
        ? {kind:'dependency',detail:'GitHub could not verify the required sub-issues.'} : undefined)
      : undefined)
}

function requiresClosedSubIssues(issue: Issue) {
  return /^[ \t]*(?:[-*][ \t]+)?(?:\[[ x]\][ \t]+)?(?:all|every)[ \t]+sub[- ]?issues?[ \t]+(?:(?:are|is|have been|has been)[ \t]+)?closed\b/im.test(issue.excerpt ?? '')
}

function prerequisiteGate(url:string, dependencies:Prerequisites|undefined, label:'prerequisites'|'sub-issues'): Preflight|undefined {
  if (!dependencies) return
  const items = new Map(dependencies.items.flatMap(item=>{
    const link = githubItemLink(item.url)
    return link?.kind==='Issue' && ['OPEN','CLOSED'].includes(item.state) ? [[link.url,{link,state:item.state}] as const] : []
  }))
  const repo = githubItemLink(url)?.repo
  const blockers = [...items.values()].filter(item=>item.state==='OPEN').map(({link})=>
    (link.repo===repo ? '' : link.repo)+'#'+link.number)
  if (blockers.length) return {kind:'dependency',detail:'Waiting for '+(label==='sub-issues'?'sub-issues ':'')+blockers.slice(0,4).join(', ')+(blockers.length>4?' and '+(blockers.length-4)+' more.':'.')}
  const {open,total,totalReported} = dependencies
  if (typeof open==='number' && Number.isSafeInteger(open) && typeof total==='number' && total===totalReported && open>=0 && open<=total) {
    if (open===0) return
    return {kind:'dependency',detail:'GitHub reports open '+label+' outside this result.'}
  }
  if (dependencies.total!==items.size || dependencies.items.length!==items.size)
    return {kind:'dependency',detail:label==='sub-issues'?'GitHub could not verify every required sub-issue.':'GitHub could not verify every prerequisite.'}
}

function saveIssuePreflight(p:Pack,batch:string,url:string,gate:Preflight|undefined) {
  if (gate) p.run(`insert into issue_batch_preflight values(?,?,?,?) on conflict(batch,url) do update set
    kind=excluded.kind,detail=excluded.detail where kind!=excluded.kind or detail!=excluded.detail`,batch,url,gate.kind,gate.detail)
  else p.run('delete from issue_batch_preflight where batch=? and url=?',batch,url)
}

function readiness(issue: Issue, base?: string, label?:string) {
  const labels = issue.labels ?? []
  const assessment = assessGithubIssue({
    number:githubItemLink(issue.url)!.number,title:issue.title,url:issue.url,labels,
    updated:'',assessment:issue.assessment,
    triage:{assignees:issue.triage?.assignees ?? null,closingPRs:issue.triage?.closingPRs ?? null},
  })
  const sensitive = /\b(?:vulnerabilit(?:y|ies)|exploit(?:ation)?|security|secrets?|credentials?|auth(?:entication|orization)?)\b/i
  const detail = issuePreflight(issue,base,label)?.detail ?? (sensitive.test([issue.title,...labels].join(' ')) ? 'Needs a security or permissions review'
    : issue.assessment?.needsPerson || labels.some(label=>/\b(?:blocked|needs[ _-]+(?:human|decision|context|triage)|untriaged)\b/i.test(label))
      ? 'Needs triage or a decision'
      : linked(issue,base) || linked(issue,undefined) ? 'A closing PR is already open'
        : issue.triage?.assignees===null || issue.triage?.closingPRs===null ? 'GitHub could not verify assignment or PR coverage'
          : (issue.triage?.assignees ?? 0)>0 ? 'Already assigned on GitHub'
            : '')
  return {detail,rank:assessment.rank || 7}
}

function smallIndependentFix(issue:Issue) {
  const scope = [issue.title,issue.excerpt ?? '',...(issue.labels ?? [])].join(' ')
  if (/\b(?:migration|permissions?|security|exploit|authentication|authorization|architecture|refactor|redesign|rewrite|runtime|database|depends on|blocked by|breaking change|native notification|concurrency)\b/i.test(scope)) return false
  const paths=new Set((issue.excerpt ?? '').match(/`[\w.-]+(?:\/[\w.-]+)+\.[a-z]+`/gi) ?? [])
  if (paths.size>1) return false
  return issue.labels?.some(label=>/^(?:(?:size|effort)\s*[:/_-]?\s*(?:xs|s|small)|good first issue|typo)$/i.test(label.trim())) ||
    /\btype:\s*polish\b/i.test(issue.excerpt ?? '') && /^make .+ (?:recognizable|clearer|easier to see)\b/i.test(issue.title) ||
    /^(?:(?:fix|correct) (?:a |the )?(?:typo|(?:button |menu )?label)\b|(?:rename|reword) (?:the )?(?:button|label|menu item)\b|(?:move|reposition) (?:the )?[^;]+ (?:arrow|button|icon) (?:above|below|under|beside)\b|adjust (?:the )?[^;]+ (?:padding|spacing|margin)\b)/i.test(issue.title)
}

function issueBuildWorkflowRequest(text:string) {
  text=text.trim()
  const simple=/^\/?(enable|disable) fast builders[.!]?$/i.exec(text)
  const authorized=/^(?:let(?:['’]s)? make that happen|please (?:enable|set up)|i(?: would|['’]d) like you)\b/i.test(text) &&
    /\b(?:small|easy|minor)\b/i.test(text) && /\b(?:fast|quick)(?:er)? (?:sub[- ]?agents?|builders?|workers?)\b/i.test(text) &&
    /\breview\b/i.test(text) && !/\b(?:if|unless|don['’]t|do not|never)\b/i.test(text)
  if (simple || authorized) return simple?.[1]?.toLowerCase()!=='disable'
}

export function configureIssueBuildWorkflow(p:Pack,task:Row,recover=false) {
  const enabled=issueBuildWorkflowRequest(task.input)
  if (enabled===undefined || task.parent || recover && task.state!=='completed') return false
  const ownerRequest=p.rows(`select 1 from events e join active_threads h on h.id=e.thread
    where e.task=? and e.author='owner' and e.kind='text' and e.thread=? and h.owner=? and h.peer is null
    and json_extract(e.body,'$.workingRequest') is null
    and h.id not in(select id from groups) and json_extract(e.body,'$.text')=?`,task.id,task.thread,task.owner,task.input).length
  if (!ownerRequest) return false
  const active=p.rows(`select s.batch,b.repository from serial_issue_batches s join issue_batches b on b.task=s.batch
    join tasks lead on lead.id=s.batch where s.builder=? and lead.state='waiting_for_teammate'`,task.owner)
  if (active.length!==1) return false
  p.tx(()=>{
    const {repository,batch}=active[0]
    if (recover) {
      if (p.rows('select 1 from issue_build_workflows where repository=?',repository).length) return
    } else p.guard(task)
    p.run(`insert into issue_build_workflows values(?,?,?) on conflict(repository) do update set builder=excluded.builder,enabled=excluded.enabled`,repository,task.owner,Number(enabled))
    if (enabled) p.run('insert or ignore into issue_batch_parallel values(?,?)',batch,defaultIssueBuildSlots)
    p.run('update issue_batches set next_check=? where task=?',Date.now(),batch)
    p.event(task.thread,task.id,task.owner,'text',{text:enabled ?
      'Fast builders are on for '+repository+'. I’ll take complex work and verify fast PRs before triage. Review fixes come back to me.' :
      'Fast builders are off for future assignments in '+repository+'.'})
    if (!recover) p.finish(task,'completed')
    syncIssueBatchLiveMessage(p,batch)
  })
  return true
}

export function recoverIssueBuildWorkflow(p:Pack) {
  for (const {builder,started} of p.rows(`select s.builder,lead.rowid started from serial_issue_batches s
    join tasks lead on lead.id=s.batch join issue_batches b on b.task=lead.id
    where lead.state='waiting_for_teammate' and not exists(select 1 from issue_build_workflows f where f.repository=b.repository)`)) {
    for (const task of p.rows(`select t.* from tasks t join events e on e.task=t.id and e.author='owner' and e.kind='text'
      where t.owner=? and t.state='completed' and t.parent is null and t.rowid>? order by t.rowid desc limit 32`,builder,started)) {
      if (configureIssueBuildWorkflow(p,task,true)) break
    }
  }
}

export function retireLegacyIssueBuilders(p:Pack) {
  p.tx(()=>{
    for (const {member} of p.rows(`select m.member from issue_build_members m join agents a on a.id=m.member
      where instr(a.name,' · build session ')=0
      and not exists(select 1 from tasks t where t.owner=m.member and t.state in
        ('queued','running','waiting_for_input','waiting_for_approval','waiting_for_teammate','review_pending'))
      and not exists(select 1 from github_watches w where w.member=m.member and w.status='watching')`)) {
      p.removeMember(member)
      p.run('delete from issue_build_members where member=?',member)
    }
    p.run(`insert or ignore into issue_build_tasks select i.worker from issue_batch_items i
      join tasks t on t.id=i.worker join issue_build_members m on m.member=t.owner
      where i.closed_at is null and t.state!='cancelled'`)
  })
}

function dispatchNextSerialIssue(p:Pack,lead:Row,batch:Row,snapshot:Map<string,Issue>) {
  const builder = p.rows(`select a.id,a.name,a.role,a.avatar,h.binding,h.id thread from serial_issue_batches s
    join active_agents a on a.id=s.builder join app_threads h on h.owner=a.id and h.peer is null
    where s.batch=? and not exists(select 1 from groups where id=h.id)`,batch.task)[0]
  if (!builder) return
  retryHeldIssues(p,batch)
  const slots = p.rows('select slots from issue_batch_parallel where batch=?',batch.task)[0]?.slots ?? 1
  if (slots>1) p.run(`insert or ignore into issue_build_tasks
    select t.id from issue_batch_items i join tasks t on t.id=i.worker
    where i.batch=? and i.closed_at is null and t.owner=? and t.thread=?
      and (t.state in ('queued','blocked','interrupted','waiting_for_teammate') or
        t.state='completed' and exists(select 1 from issue_batch_holds hold where hold.batch=i.batch and hold.url=i.url))`,
  batch.task,builder.id,builder.thread)
  const managed=!!p.rows('select 1 from issue_build_workflows where repository=? and builder=? and enabled=1',batch.repository,builder.id).length
  const remaining = p.rows(`select i.*,hold.detail held,t.state,route.builder alternate,lane.lane,lane.scope,g.kind gate from issue_batch_items i
    left join tasks t on t.id=i.worker
    left join issue_build_lanes lane on lane.task=i.worker
    left join issue_batch_holds hold on hold.batch=i.batch and hold.url=i.url
    left join issue_build_routes route on route.batch=i.batch and route.url=i.url
    left join issue_batch_preflight g on g.batch=i.batch and g.url=i.url
    where i.batch=? and i.closed_at is null order by i.rowid`,batch.task)
  if (slots===1 && issueBatchHasOtherWork(p,batch.task)) return
  const busy = remaining.filter(item=>item.worker && (item.state==='running' || item.state==='queued' && !item.gate))
  // Capacity follows the configured builder across queues, not the issue/PR scope.
  // Keep the serial closure check batch-local for merge authorization; use it here
  // only to avoid dispatching another build while that builder has a serial reservation.
  const siblings=p.rows(`select s.batch,q.slots from serial_issue_batches s
    join tasks t on t.id=s.batch join roots r on r.id=t.root
    left join issue_batch_parallel q on q.batch=s.batch
    where s.builder=? and s.batch!=? and t.state='waiting_for_teammate' and r.cancelled=0`,builder.id,batch.task)
  if (siblings.some(queue=>!queue.slots && issueBatchHasOtherWork(p,queue.batch))) return
  const occupied=new Set(busy.map(item=>item.worker))
  let capacity=slots
  for (const queue of siblings) {
    const workers=p.rows(`select distinct i.worker from issue_batch_items i join tasks t on t.id=i.worker
      left join issue_batch_preflight g on g.batch=i.batch and g.url=i.url
      where i.batch=? and i.closed_at is null and (t.state='running' or t.state='queued' and g.kind is null)`,queue.batch)
    if (!workers.length) continue
    capacity=Math.min(capacity,queue.slots ?? 1)
    for (const worker of workers) occupied.add(worker.worker)
  }
  let available=Math.max(0,capacity-occupied.size)
  const dependents = new Map<string,Set<string>>()
  for (const item of remaining) {
    if (item.gate!=='dependency') continue
    const issue = snapshot.get(item.url)
    if (!issue) continue
    const prerequisites = [...(issue.dependencies?.items ?? []), ...(requiresClosedSubIssues(issue) ? issue.subIssues?.items ?? [] : [])]
    for (const dep of prerequisites) {
      const prereq = githubItemLink(dep.url)
      if (dep.state!=='OPEN' || prereq?.kind!=='Issue') continue
      const waiting = dependents.get(prereq.url) ?? new Set<string>()
      waiting.add(item.url)
      dependents.set(prereq.url,waiting)
    }
  }
  const ready = remaining.flatMap(item=>{
    const issue = snapshot.get(item.url)
    if (!issue || item.worker || item.held || item.gate) return []
    const verdict = readiness(issue,batch.base)
    const alternate = item.alternate ? eligibleIssueBuilder(p,item.alternate) : undefined
    const selected=alternate ?? eligibleIssueBuilder(p,builder.id) ??
      availableIssueBackup(p,lead.owner,builder.id)
    const fast=managed && !item.alternate && selected?.id===builder.id && !!smallIndependentFix(issue)
    const record = (lane:string, reason:string) => p.run(`insert into issue_queue_readiness values(?,?,?,?)
      on conflict(batch,url) do update set lane=excluded.lane,reason=excluded.reason
      where lane!=excluded.lane or reason!=excluded.reason`,batch.task,item.url,lane,reason)
    if (verdict.detail || !selected) {
      record('blocked',verdict.detail || 'No eligible builder')
      return []
    }
    const seen = new Set<string>([item.url])
    for (const current of seen) for (const next of dependents.get(current) ?? []) seen.add(next)
    const waiting = seen.size-1
    const lane = fast ? 'fast' : 'lead'
    const route = fast ? 'Ready for a fast builder' : 'Ready for the lead builder'
    record(lane,waiting ? 'Prerequisite for '+waiting+(waiting===1 ? ' waiting issue' : ' waiting issues')+' · '+route : route)
    return [{item,issue,rank:verdict.rank,builder:selected,lane,waiting,scope:managed ? issueBuildScope(issue.excerpt ?? '') : null}]
  }).sort((a,b)=>Math.min(a.rank,3)-Math.min(b.rank,3) || b.waiting-a.waiting || a.rank-b.rank ||
    githubItemLink(a.issue.url)!.number-githubItemLink(b.issue.url)!.number)
  const dispatch=(next:typeof ready[number])=>{
    const note=p.rows('select detail from issue_build_retry_notes where batch=? and url=?',batch.task,next.item.url)[0]?.detail
    const worker=queueIssue(p,lead,next.builder,next.issue,{finish:batch.finish,base:batch.base ?? undefined,serial:true},next.lane==='fast',slots>1,note)
    if (managed) {
      p.run('insert into issue_build_lanes values(?,?,?)',worker,next.lane,next.scope)
      busy.push({lane:next.lane,scope:next.scope})
    }
    available--
    p.run('update issue_batch_items set worker=? where batch=? and url=? and worker is null',worker,batch.task,next.item.url)
    if (note) p.run('delete from issue_build_retry_notes where batch=? and url=?',batch.task,next.item.url)
  }
  const fits = (next:typeof ready[number]) => !busy.some(active=>issueBuildsConflict(next.lane,next.scope,active.lane,active.scope))
  if (managed && available && !busy.some(item=>item.lane==='lead')) {
    const index=ready.findIndex(next=>next.lane==='lead' && fits(next))
    if (index>=0) dispatch(ready.splice(index,1)[0])
  }
  while (available && ready.length) {
    let index=managed ? ready.findIndex(next=>next.lane==='fast' && fits(next)) : 0
    if (index<0) index=ready.findIndex(fits)
    if (index<0) break
    const [next]=ready.splice(index,1)
    dispatch(next)
  }
}

function eligibleIssueBuilder(p:Pack,id:string) {
  return p.rows(`select a.id,a.name,a.role,a.avatar,h.binding,h.id thread from roster_agents a
    join app_threads h on h.owner=a.id and h.peer is null where a.id=? and h.id not in(select id from groups)
    and not exists(select 1 from kit_denials where member=a.id and resource in ('github.issues','github.pull_request'))
    and not exists(select 1 from kit_disabled where tool in ('github.issues','github.pull_request'))`,id).at(0)
}

function availableIssueBackup(p:Pack,lead:string,primary:string) {
  for (const {id} of p.rows(`select a.id from roster_agents a
    where a.id not in (?,?) and not exists(select 1 from pack_resident where member=a.id)
    order by a.portrait_index`,lead,primary)) {
    const member=eligibleIssueBuilder(p,id)
    if (member && /\b(?:engineer|builder|developer|coder|code fixes)\b/i.test(member.role)) return member
  }
}

function issueBatchOwners(p:Pack,task:Row,serial?:boolean) {
  const roster = p.rows(`select a.id,a.name,h.id thread,
    not exists(select 1 from kit_denials d where d.member=a.id and d.resource in ('github.issues','github.pull_request'))
    and not exists(select 1 from kit_disabled where tool in ('github.issues','github.pull_request')) eligible
    from roster_agents a join active_threads h on h.owner=a.id
    where h.peer is null and not exists(select 1 from groups where id=h.id)
    order by a.portrait_index`)
  // Personal requests stay with the addressed engineer unless the owner names builders.
  const named = roster.filter(a => {
    const name = String(a.name).replace(/[.*+?^$${}()|[\]\\]/g,'\\$&')
    return new RegExp('(?:\\b(?:with|to|have|assign|ask|give)\\s+|[, ](?:and|&)\\s+)@?'+name+'(?:\\s|[.!?,]|$)','i').test(task.input)
  })
  const chosen = named.length ? named : roster.filter(a => a.id === task.owner)
  return serial ? chosen : chosen.filter(a=>a.eligible)
}

export async function startIssueBatch(p: Pack, task: Row, signal: AbortSignal, read?: ReadPage) {
  if (p.rows('select 1 from issue_batches where task=?',task.id).length) {
    p.finish(task,'waiting_for_teammate')
    return true
  }
  const scope = issueBatchRequest(task.input)
  if (!scope || task.parent) return false
  const ownerEvent = p.rows(`select 1 from events e join active_threads h on h.id=e.thread
    where e.task=? and e.author='owner' and e.kind='text' and json_extract(e.body,'$.text')=?
    and h.id=? and h.owner=? and h.peer is null and json_extract(e.body,'$.workingRequest') is null
    and not exists(select 1 from groups where id=h.id)`,task.id,task.input,task.thread,task.owner)[0]
  if (!ownerEvent) return false
  const homebase = storedWorkspace(p).homebase
  const snapshot = await openIssues(read ?? readGithub(p,task),signal)
  for (const [url,issue] of snapshot.issues) {
    if (!matchesLabel(issue,scope.label)) snapshot.issues.delete(url)
  }
  signal.throwIfAborted()
  p.tx(() => {
    p.guard(task)
    if (storedWorkspace(p).homebase !== homebase) throw new KitError('stale','The Pack homebase changed during the issue inventory.')
    if (!snapshot.issues.size) {
      p.event(task.thread,task.id,task.owner,'text',{text:'I checked GitHub. '+snapshot.repository+' has zero open issues'+
        (scope.label ? ' labeled '+scope.label+'.' : '.')})
      p.finish(task,'completed')
      return
    }
    const owners = issueBatchOwners(p,task,scope.serial)
    if (scope.serial && owners.length!==1)
      throw new KitError('setup_required','Name one lead builder with GitHub issue and PR access for this backlog.')
    if (scope.serial && p.rows(`select 1 from serial_issue_batches s join issue_batches b on b.task=s.batch
      join tasks t on t.id=b.task where b.repository=? collate nocase and t.state='waiting_for_teammate'`,snapshot.configuredRepository).length)
      throw new KitError('failed','An active backlog already owns this repository queue.')
    p.run('insert into issue_batches values(?,?,?,?,?,?,null)',task.id,homebase,snapshot.configuredRepository,scope.finish,scope.base ?? null,Date.now()+interval)
    if (scope.serial) p.run('insert into serial_issue_batches values(?,?)',task.id,owners[0].id)
    if (scope.parallel) p.run('insert into issue_batch_parallel values(?,?)',task.id,scope.parallel)
    let assigned = 0
    for (const [url,issue] of snapshot.issues) {
      const gate = issuePreflight(issue,scope.base,scope.label)
      const existing = p.rows(`select t.id from issue_batch_items i join issue_batches b on b.task=i.batch
        join tasks t on t.id=i.worker where i.url=? and b.homebase=? and t.state in
        ('queued','running','waiting_for_input','waiting_for_approval','waiting_for_teammate','review_pending') limit 1`,url,homebase)[0]
      const worker = existing?.id ?? (scope.serial || gate || linked(issue,scope.base) || !owners.length ? null :
        queueIssue(p,task,owners[assigned++ % owners.length],issue,scope))
      p.run('insert into issue_batch_items(batch,url,worker) values(?,?,?)',task.id,url,worker)
      saveIssuePreflight(p,task.id,url,gate)
    }
    if (scope.serial) {
      p.event(task.thread,task.id,task.owner,'text',{text:'I’ve inventoried '+snapshot.issues.size+
        ' open issues in '+snapshot.repository+'. I’ll triage the queue and '+(scope.parallel
          ? 'keep up to '+scope.parallel+' builds in flight.' : 'send '+owners[0].name+' one issue at a time.')})
      const batch = p.one('select * from issue_batches where task=?',task.id)
      const reviewExistingFirst = scope.finish==='closed' && !scope.parallel &&
        [...snapshot.issues.values()].some(issue=>!issuePreflight(issue,batch.base,scope.label) && existingClosingPR(issue,batch.base,batch.repository))
      if (reviewExistingFirst) p.run('update issue_batches set next_check=? where task=?',Date.now(),task.id)
      else dispatchNextSerialIssue(p,task,batch,snapshot.issues)
    } else {
      p.event(task.thread,task.id,task.owner,'text',{text:'Tracking '+snapshot.issues.size+' open issues in '+snapshot.repository+
        '. Queued '+assigned+' assignments.'+(owners.length?'':' No selected builder has GitHub read and PR access.')+' I’ll check GitHub for '+(scope.finish==='closed'?'closure':'closing PRs')+' before completing the batch.'})
    }
    p.finish(task,'waiting_for_teammate')
    if (scope.serial) {
      observeIssueQueue(p,task,snapshot.issues,scope.base)
      syncIssueBatchLiveMessage(p,task.id)
    }
  })
  return true
}

export function enableParallelIssueBuilds(p:Pack,batch:string,slots=defaultIssueBuildSlots) {
  if (!Number.isInteger(slots) || slots<2 || slots>issueBuildLimit) throw Error('Choose 2 to '+issueBuildLimit+' parallel builds.')
  return p.tx(()=>{
    p.one(`select s.batch from serial_issue_batches s join tasks t on t.id=s.batch
      join active_threads h on h.id=t.thread where s.batch=? and t.state='waiting_for_teammate'`,batch)
    p.run(`insert into issue_batch_parallel values(?,?) on conflict(batch) do update set slots=excluded.slots`,batch,slots)
    p.run('update issue_batches set next_check=? where task=?',Date.now(),batch)
    syncIssueBatchLiveMessage(p,batch)
    return {slots}
  })
}

export function cancelIssueWorkers(p: Pack, batch: Row) {
  const owners = p.rows(`select distinct w.root from issue_batch_items i join tasks w on i.worker=w.id
    where i.batch=? and not exists (select 1 from issue_batch_items copy join tasks lead on lead.id=copy.batch
      where copy.worker=w.id and copy.batch!=i.batch and lead.state='waiting_for_teammate')`,batch.task)
  for (const worker of owners) p.cancel(worker.root)
  p.run(`delete from watch_merge where exists(select 1 from serial_issue_batch_watches s
    where s.batch=? and s.watch=watch_merge.watch and s.consent=watch_merge.consent)`,batch.task)
}

function settleClosedIssueWorkers(p:Pack,batch:string) {
  const idle = p.rows(`select distinct worker.root from issue_batch_items i join tasks worker on worker.id=i.worker
    join issue_build_tasks build on build.task=worker.id join roots r on r.id=worker.root
    where i.batch=? and i.closed_at is not null and r.cancelled=0
    and worker.state in ('queued','interrupted','blocked','waiting_for_teammate','waiting_for_input','waiting_for_approval')
    and not exists(select 1 from issue_batch_items other join tasks task on task.id=other.worker
      where task.root=worker.root and other.closed_at is null)
    and not exists(select 1 from tasks active where active.root=worker.root and active.state='running')
    and not exists(select 1 from operations o join tasks task on task.id=o.task
      where task.root=worker.root and o.state in ('pending','executing','unknown'))
    and not exists(select 1 from kit_activity k where k.root=worker.root and k.outcome in ('running','unknown'))
    and not exists(select 1 from outbox where json_extract(body,'$.root')=worker.root
      and state in ('attempting','awaiting_receipt','unknown'))`,batch)
  for (const worker of idle) p.cancel(worker.root)
}

export async function refreshIssueBatch(
  p: Pack, batch: Row, signal: AbortSignal, read?: ReadPage,
  authorizeMerge = authorizeIssueBatchMerge, repositoryApi = githubRepositoryApi,
) {
  const lead = p.one('select * from tasks where id=?',batch.task)
  if (lead.state !== 'waiting_for_teammate') return
  p.run('update issue_batches set next_check=? where task=?',Date.now()+interval,batch.task)
  let snapshot
  const lookup = read ?? readGithub(p,lead)
  try {
    if (storedWorkspace(p).homebase !== batch.homebase) throw new KitError('stale','Restore the original Pack homebase to verify this batch.')
    snapshot = await openIssues(lookup,signal,batch.repository)
  } catch (error) {
    if (signal.aborted) return
    const detail = error instanceof KitError ? error.message : 'GitHub did not return a complete issue inventory. I’ll retry.'
    if (detail !== batch.progress) {
      p.run('update issue_batches set progress=? where task=?',detail,batch.task)
      p.event(lead.thread,lead.id,'system','error',{text:detail})
    }
    return
  }
  const items = p.rows(`select i.url,i.worker,i.closed_at,i.retries,t.state,t.root,t.epoch,lane.lane,hold.detail hold,
    exists(select 1 from issue_build_tasks job where job.task=t.id) isolatedBuild,
    exists(select 1 from events e where e.task=t.id and e.kind='text' and e.author='system'
      and json_extract(e.body,'$.isolatedCodexResume')=1) resumedAfterAccountLock,
    case when prerequisite.resumed=1 then prerequisite.path end restored,
    (select json_object('kind',f.kind,'detail',f.detail,'member',k.member,'config',k.config)
      from kit_activity k left join toolkit_failures f on f.invocation=k.id
      where k.root=t.root and k.tool in ('github.issues','github.pull_request') order by k.rowid desc limit 1) failure,
    (select e.body from events e where e.task=t.id and e.kind='error' order by e.rowid desc limit 1) error
    from issue_batch_items i left join tasks t on t.id=i.worker left join issue_build_lanes lane on lane.task=t.id
    left join issue_batch_holds hold on hold.batch=i.batch and hold.url=i.url
    left join issue_build_prerequisite_checks prerequisite on prerequisite.task=t.id
    where i.batch=? order by i.rowid`,batch.task)
  for (const item of items) {
    if (!item.restored || !item.error) continue
    const message = JSON.parse(item.error).text ?? ''
    const old = missingPrerequisite.exec(message)
    if (old?.[1]===item.restored && old?.[2]===batch.base) {
      item.restoredError=message
      item.error=null
    }
  }
  const reason = new Map<string,string>()
  const serial = p.rows('select 1 from serial_issue_batches where batch=?',batch.task).length>0
  const request = issueBatchRequest(lead.input)
  const label = request?.label
  const preflight = new Map<string,Preflight | undefined>()
  for (const [url,issue] of snapshot.issues) preflight.set(url,issuePreflight(issue,batch.base,label))
  p.tx(()=>{
    if (p.one('select state from tasks where id=?',lead.id).state !== 'waiting_for_teammate') return
    for (const item of items) if (preflight.has(item.url)) saveIssuePreflight(p,batch.task,item.url,preflight.get(item.url))
  })
  const adoptionBase = request?.base === batch.base ? request?.base : undefined
  const managed = serial && p.rows(`select 1 from serial_issue_batches s join issue_build_workflows f
    on f.repository=? and f.builder=s.builder and f.enabled=1 where s.batch=?`,batch.repository,batch.task).length>0
  const readBase = async () => {
    access(p,ownerPrincipal(p,lead.owner),'github.repository')
    const api = await repositoryApi(batch.repository,signal)
    const head = (await api('branches/'+encodeURIComponent(batch.base))).commit?.sha
    if (/^[a-f0-9]{40}$/.test(head)) return {api,head}
  }
  let currentBase: ReturnType<typeof readBase> | undefined
  const paths = new Map<string,Promise<boolean | undefined>>()
  async function restoredPrerequisite(item:Row) {
    const missing = missingPrerequisite.exec(item.hold ?? '')
    if (!missing || missing[2]!==batch.base) return
    const [,path,,oldHead] = missing
    const prior = p.rows('select * from issue_build_prerequisite_checks where task=?',item.worker)[0]
    if (prior?.resumed) return
    currentBase ??= readBase().catch(()=>undefined)
    const base = await currentBase
    if (!base || base.head.startsWith(oldHead)) return
    let present = prior?.head===base.head && prior.path===path ? Boolean(prior.present) : undefined
    if (present===undefined) {
      let check = paths.get(path)
      if (!check) {
        check = inspectPath(base.api,base.head,path,0,signal).then(()=>true,error=>
          error instanceof KitError && error.message==='This path does not exist at the selected revision.' ? false : undefined)
        paths.set(path,check)
      }
      present = await check
      signal.throwIfAborted()
      if (present!==undefined) p.run(`insert into issue_build_prerequisite_checks(task,path,head,present) values(?,?,?,?)
        on conflict(task) do update set path=excluded.path,head=excluded.head,present=excluded.present where resumed=0`,
        item.worker,path,base.head,Number(present))
    }
    if (present) return {path,head:base.head}
  }
  for (const item of items) {
    const issue = snapshot.issues.get(item.url)
    if (item.closed_at) {
      if (issue?.state !== 'OPEN') continue
      p.tx(() => {
        if (p.one('select state from tasks where id=?',lead.id).state !== 'waiting_for_teammate') return
        if (!p.run('update issue_batch_items set closed_at=null where batch=? and url=? and closed_at=?',
          batch.task,item.url,item.closed_at).changes) return
        item.closed_at = null
        const prior = item.worker && p.rows(`select t.id from tasks t where t.id=? and t.state in ('completed','cancelled')
          and not exists(select 1 from operations o where o.task=t.id and o.state in ('pending','executing','unknown'))
          and not exists(select 1 from kit_activity k where k.root=t.root and k.outcome in ('unknown','running'))`,item.worker)[0]
        if (!prior) return
        p.run('insert or ignore into issue_build_attempts values(?,?,?)',batch.task,item.url,item.worker)
        p.run('update issue_batch_items set worker=null,retries=0 where batch=? and url=?',batch.task,item.url)
        p.run('delete from issue_batch_holds where batch=? and url=?',batch.task,item.url)
        item.worker = null
        item.state = null
        item.error = null
      })
      if (item.closed_at) continue
      reason.set(item.url,'GitHub reopened the issue')
      if (!item.worker) continue
    }
    if (!issue) {
      try {
        const detail = await lookup(undefined,batch.repository,signal,githubItemLink(item.url)!.number)
        if (detail.issues.some(issue=>githubItemLink(issue.url)?.url===item.url && issue.state==='CLOSED')) {
          if (p.one('select state from tasks where id=?',lead.id).state !== 'waiting_for_teammate') return
          p.run('update issue_batch_items set closed_at=? where batch=? and url=?',Date.now(),batch.task,item.url)
          item.closed_at = Date.now()
        } else reason.set(item.url,'GitHub has not confirmed closure')
      } catch {
        reason.set(item.url,'GitHub could not verify the issue state')
      }
    } else {
      const gate = preflight.get(item.url)
      if (gate) {
        reason.set(item.url,gate.detail)
        continue
      }
      const pr = linked(issue,batch.base)
      const failure=item.failure && JSON.parse(item.failure)
      const transient = failure?.kind==='transient' || item.hold==='Call cancelled or timed out.' || (item.error && (() => {
        const err=JSON.parse(item.error)
        return err.budgetLimit || /account\/read timed out|finishing a previous turn/i.test(err.text)
      })())
      const returnToLead = item.lane==='fast' && item.state==='completed'
      const tryFast = managed && !item.lane && item.state==='completed' && !!smallIndependentFix(issue)
      const receipt = item.worker && p.rows("select 1 from consultation_pr_targets where task=? and opened=1 and home_repo=1",item.worker).length
      const canResume = serial && item.worker && !pr && !receipt && ['completed','blocked','interrupted'].includes(item.state) &&
        !readiness(issue,batch.base,label).detail
      const recoverHandoff = canResume && ['completed','blocked'].includes(item.state) && !!p.rows(`select 1
        from kit_activity a join toolkit_failures f on f.invocation=a.id
        where a.root=? and a.tool='team.consult' and a.outcome in ('denied','failed') and (
          f.detail like 'Choose one teammate and request a dependency from the shared assignment.%'
          or f.detail='This handoff needs the original owner request and any current teammate reply must arrive first.'
          or f.detail='Check the input fields for team.consult.'
          or f.detail like 'Correct team.consult input (%')
        and not exists(select 1 from kit_activity sent where sent.root=a.root and sent.tool='team.consult' and sent.outcome='ok')
        and not exists(select 1 from issue_batch_recovered_defects used
          where used.batch=? and used.url=? and used.defect='handoff-context') limit 1`,item.root,batch.task,item.url).length
      const prerequisite = canResume ? await restoredPrerequisite(item) : undefined
      const handoff = canResume && item.hold===duplicateHandoff && p.rows(`select c.answer from consultations c
        join events e on e.id=c.answer and e.kind='text' join tasks child on child.id=c.child
        join active_agents a on a.id=child.owner join active_threads h on h.id=e.thread
        where c.continuation=? and c.unavailable is null and child.state='completed'
          and not exists(select 1 from issue_build_handoff_resumes used where used.task=c.continuation and used.answer=c.answer)
        order by e.rowid desc limit 1`,item.worker)[0]?.answer
      // A restored parallel worker may have exhausted its retry budget on the old member-wide lock.
      const accountLock = canResume && item.isolatedBuild && item.state === 'blocked' &&
        !item.resumedAfterAccountLock && item.error && JSON.parse(item.error).text === accountTurnBusy
      const recovered = prerequisite || handoff || accountLock
      const recoverable = serial && item.worker && (recovered || recoverHandoff || !item.retries &&
        (returnToLead || tryFast || item.state==='interrupted' || (item.state==='blocked' || item.state==='completed') && (transient || failure?.kind==='grant')))
      let branch:Awaited<ReturnType<typeof reconcileIssueBranch>>='no_checkpoint'
      if (item.worker && !receipt && (pr || recoverable)) {
        try {
          access(p, ownerPrincipal(p,lead.owner),'github.pull_request')
          branch=await reconcileIssueBranch(p,item.worker,batch.repository,batch.base,pr?.url,signal)
        } catch { branch='hold' }
      }
      const existing = serial && existingClosingPR(issue,adoptionBase,batch.repository)
      if (batch.finish==='closed' && pr && (item.worker || existing)) {
        const adopted = existing && !receipt && branch !== 'published'
        if (adopted && issueBatchHasOtherWork(p,lead.id,item.url)) {
          reason.set(item.url,'Waiting for the current issue to close')
          continue
        }
        try {
          const detail = await authorizeMerge(p,lead,item.worker,pr,batch.repository,signal,
            adopted ? item.url : undefined)
          reason.set(item.url,detail ?? 'Waiting for '+pr.url+' to merge')
        } catch (error) {
          if (!(error instanceof KitError)) console.error('Could not queue '+pr.url+' for merge:',error)
          reason.set(item.url,error instanceof KitError ? error.message
            : 'Could not queue '+pr.url+' for merge: '+scrub(error instanceof Error ? error.message : String(error)).slice(0,200))
        }
      } else if (pr) reason.set(item.url,'Waiting for '+pr.url+' to merge')
      else if (serial && !item.worker) {
        const detail=readiness(issue,batch.base,label).detail
        reason.set(item.url,detail || 'Ready in the queue')
        if (!detail) p.run('delete from issue_batch_holds where batch=? and url=?',batch.task,item.url)
      }
      else if (recoverable && !receipt) {
        const unsafe=p.rows(`select 1 from kit_activity where root=? and (
            outcome in ('unknown','running') or outcome='interrupted' and (tool!='github.pull_request' or ?='no_checkpoint')
            or outcome='cancelled' and (tool in ('github.create_issue','github.issue_update','workspace.edit')
              or ?=1 and tool='github.pull_request'))
          union all select 1 from operations where task=? and state in ('pending','executing','unknown')
          union all select 1 from outbox where json_extract(body,'$.root')=? and state in ('attempting','awaiting_receipt','unknown')
          union all select 1 from consultations where continuation=? and answer is null and unavailable is null limit 1`,
          item.root,branch,Number(tryFast),item.worker,item.root,item.worker).length
        if (!unsafe && ['resume','unpublished','no_checkpoint'].includes(branch) && !readiness(issue,batch.base,label).detail) p.tx(()=>{
          const active=p.rows(`select t.owner,t.state,t.epoch,s.builder from issue_batch_items i join tasks t on t.id=i.worker
            join serial_issue_batches s on s.batch=i.batch join tasks lead on lead.id=i.batch
            where i.batch=? and i.url=? and i.worker=? and (i.retries=0 or ?=1) and lead.state='waiting_for_teammate'`,
            batch.task,item.url,item.worker,Number(Boolean(recovered || recoverHandoff))).at(0)
          if (!active || active.state!==item.state || active.epoch!==item.epoch) return
          const builderEligible = eligibleIssueBuilder(p,active.owner)
          const grantRestored = failure?.kind==='grant' && failure.member===active.owner &&
            typeof failure.config==='number' && failure.config<p.one('select revision from kit_settings').revision &&
            builderEligible && eligibleIssueBuilder(p,lead.owner)
          const preserveHandoff = recoverHandoff && !recovered && (branch!=='no_checkpoint' ||
            p.rows('select 1 from pr_job_drafts where task=? limit 1',item.worker).length>0)
          const claimHandoffRecovery = () => p.run("insert or ignore into issue_batch_recovered_defects values(?,?,'handoff-context')",
            batch.task,item.url).changes
          if (recovered || preserveHandoff) {
            const slots = p.rows('select slots from issue_batch_parallel where batch=?',batch.task)[0]?.slots ?? 1
            const busy = p.rows(`select l.lane,l.scope from issue_batch_items i join tasks t on t.id=i.worker
              left join issue_build_lanes l on l.task=t.id where i.batch=? and i.closed_at is null
              and t.state in ('queued','running')`,batch.task)
            const saved = p.rows('select lane,scope from issue_build_lanes where task=?',item.worker)[0]
            if (busy.length>=slots || busy.some(task=>issueBuildsConflict(saved?.lane,saved?.scope,task.lane,task.scope))) return
            const claimed = prerequisite ? p.run(`update issue_build_prerequisite_checks set resumed=1
              where task=? and head=? and path=? and present=1 and resumed=0`,item.worker,prerequisite.head,prerequisite.path).changes
              : handoff ? p.run('insert or ignore into issue_build_handoff_resumes values(?,?)',item.worker,handoff).changes
                : preserveHandoff ? claimHandoffRecovery()
                : !p.rows(`select 1 from events where task=? and kind='text' and author='system'
                  and json_extract(body,'$.isolatedCodexResume')=1`,item.worker).length
            if (!claimed) return
            if (active.state==='completed') p.run("update tasks set state='interrupted' where id=?",item.worker)
            p.retry(item.worker)
            p.run('update issue_batch_items set retries=1 where batch=? and url=?',batch.task,item.url)
            const thread = p.one('select thread from tasks where id=?',item.worker).thread
            const text = prerequisite
              ? 'GitHub verified '+prerequisite.path+' on '+batch.base+' at '+prerequisite.head+'. Resume the original issue using the current branch.'
              : handoff ? 'Your existing teammate reply is available. Use that answer to continue the original issue.'
                : preserveHandoff ? 'Resume the saved build. For a dependency, call team.consult with the backlog lead, the assigned issue URL as topic and an appropriate focus. Leave success out and use any existing teammate reply.'
                : 'This build now has its own Codex session lock. Resume the original issue from the saved work.'
            p.event(thread,item.worker,'system','text',{text,...(accountLock && !prerequisite && !handoff ? {isolatedCodexResume:true} : {})})
            reason.set(item.url,text)
          } else if (recoverHandoff) {
            if (!claimHandoffRecovery()) return
            p.run('insert or ignore into issue_build_attempts values(?,?,?)',batch.task,item.url,item.worker)
            p.run('update issue_batch_items set worker=null,retries=1 where batch=? and url=?',batch.task,item.url)
            item.worker=null
            reason.set(item.url,'Recovering the rejected handoff with the assigned backlog lead')
          } else if (!grantRestored && tryFast && branch!=='resume') {
            p.run('insert or ignore into issue_build_attempts values(?,?,?)',batch.task,item.url,item.worker)
            p.run('update issue_batch_items set worker=null where batch=? and url=?',batch.task,item.url)
            item.worker=null
            reason.set(item.url,'Ready for a fast builder')
          } else if (!grantRestored && (returnToLead || failure?.kind==='grant' || !eligibleIssueBuilder(p,active.builder))) {
            if (branch==='resume') {
              reason.set(item.url,'The original builder needs repository access to resume the recorded PR branch.')
              return
            }
            const backup=(returnToLead ? eligibleIssueBuilder(p,active.builder) : undefined) ?? availableIssueBackup(p,lead.owner,active.builder)
            if (!backup) {
              reason.set(item.url,(failure?.detail ? failure.detail+' ' : '')+'No eligible backup builder is available.')
              return
            }
            p.run('insert or ignore into issue_build_attempts values(?,?,?)',batch.task,item.url,item.worker)
            p.run('insert or replace into issue_build_routes values(?,?,?)',batch.task,item.url,backup.id)
            p.run('update issue_batch_items set worker=null,retries=1 where batch=? and url=?',batch.task,item.url)
            item.worker=null
            reason.set(item.url,'Reassigned to '+backup.name+' with repository access')
          } else {
            if (active.state==='completed' && !transient && !grantRestored) return
            if (active.state==='completed') {
              p.run("update tasks set state='interrupted' where id=?",item.worker)
            }
            p.retry(item.worker)
            p.run('update issue_batch_items set retries=1 where batch=? and url=?',batch.task,item.url)
            reason.set(item.url,grantRestored ? 'Resuming the same build after repository access was restored' : 'Resuming the same build after verifying GitHub')
          }
          p.run('delete from issue_batch_holds where batch=? and url=?',batch.task,item.url)
        })
        else if (unsafe || branch==='hold') reason.set(item.url,'Reconcile the prior build’s changes before retrying')
      }
      else if (item.worker && !item.retries && item.error && item.state==='blocked') {
        const error = JSON.parse(item.error)
        if (error.budgetLimit || /^account\/read timed out$/i.test(error.text)) {
          p.tx(() => {
            if (p.one('select state from tasks where id=?',lead.id).state!=='waiting_for_teammate') return
            const unresolved = p.rows(`select 1 from kit_activity where root=? and outcome in ('unknown','running')
              union all select 1 from consultation_pr_targets where task=? and opened=1
              union all select 1 from operations where task=? and state='unknown'
              union all select 1 from consultations where continuation=? and answer is null and unavailable is null
              limit 1`,item.root,item.worker,item.worker,item.worker)
            if (unresolved.length) return
            p.retry(item.worker)
            p.run('update issue_batch_items set retries=1 where worker=?',item.worker)
            reason.set(item.url,'Resuming the same assignment after '+(error.budgetLimit?'an execution limit':'an account timeout'))
          })
        }
      }
    }
    if (signal.aborted) return
  }
  p.tx(() => {
    if (p.one('select state from tasks where id=?',lead.id).state !== 'waiting_for_teammate') return
    settleClosedIssueWorkers(p,batch.task)
    if (p.rows('select 1 from issue_batch_parallel where batch=?',batch.task).length) {
      const known = new Set(items.map(item=>item.url))
      for (const [url,issue] of snapshot.issues) {
        if (known.has(url) || !matchesLabel(issue,label)) continue
        p.run('insert or ignore into issue_batch_items(batch,url) values(?,?)',batch.task,url)
        saveIssuePreflight(p,batch.task,url,preflight.get(url))
        items.push({url,worker:null,closed_at:null})
        reason.set(url,readiness(issue,batch.base,label).detail || 'Ready in the queue')
      }
    }
    if (serial) {
      for (const item of items) {
        if (!item.worker || item.closed_at || preflight.get(item.url) || linked(snapshot.issues.get(item.url),batch.base) ||
          p.rows('select 1 from consultation_pr_targets where task=? and opened=1 and home_repo=1',item.worker).length) continue
        const current = p.one('select state from tasks where id=?',item.worker).state
        if (!finishedBuild.includes(current)) continue
        const detail = reason.get(item.url) || (item.error && JSON.parse(item.error).text) ||
          (current==='completed' ? 'Bolt finished without a verified closing PR.' : 'Bolt’s assignment '+current+'.')
        p.run(`insert into issue_batch_holds values(?,?,?) on conflict(batch,url) do update set detail=excluded.detail
          where issue_batch_holds.detail=?`,batch.task,item.url,detail,item.restoredError ?? null)
        reason.set(item.url,detail)
      }
      dispatchNextSerialIssue(p,lead,batch,snapshot.issues)
    } else {
      const owners = issueBatchOwners(p,lead)
      let assigned = items.filter(item=>item.worker).length
      for (const item of items) {
        const issue = snapshot.issues.get(item.url)
        if (!owners.length || item.closed_at || item.worker || !issue || preflight.get(item.url) || linked(issue,batch.base)) continue
        const worker = queueIssue(p,lead,owners[assigned++ % owners.length],issue,{finish:batch.finish,base:batch.base})
        p.run('update issue_batch_items set worker=? where batch=? and url=? and worker is null',worker,batch.task,item.url)
        item.worker = worker
        reason.set(item.url,'Ready in the queue')
      }
    }
    const outside = items.filter(item=>!item.closed_at && preflight.get(item.url)?.kind==='scope').length
    const inScope = items.filter(item=>item.closed_at || preflight.get(item.url)?.kind!=='scope')
    const outstanding = inScope.filter(item=>!item.closed_at &&
      (batch.finish==='closed'||!linked(snapshot.issues.get(item.url),batch.base)))
    const progress = (inScope.length-outstanding.length)+' of '+inScope.length+' issues verified'+
      (batch.finish==='closed'?' closed.':' closed or linked to an open closing PR.')+
      (outside ? ' '+outside+(outside===1 ? ' is' : ' are')+' outside the backlog label scope.' : '')+
      (outstanding.length ? ' Waiting on '+outstanding.length+' issues.\n\n'+outstanding.map(item=>
        '- '+item.url+' · '+(reason.get(item.url) || (!['queued','running'].includes(item.state) && item.error && JSON.parse(item.error).text) ||
          (item.state==='completed' ? 'No closing PR verified' : item.state?.replaceAll('_',' ') || 'No builder assigned'))).join('\n') : '')
    if (progress !== batch.progress) {
      p.run('update issue_batches set progress=? where task=?',progress,batch.task)
      if (!serial) p.event(lead.thread,lead.id,lead.owner,'text',{text:progress})
    }
    if (!outstanding.length) p.run("update tasks set state='completed' where id=? and state='waiting_for_teammate'",lead.id)
    if (serial) {
      observeIssueQueue(p,lead,snapshot.issues,batch.base)
      syncIssueBatchLiveMessage(p,lead.id)
    }
  })
}


// Store semantic changes, not poll times. A PR is evidence of a PR, not closure.
function observeIssueQueue(p:Pack,lead:Row,issues:Map<string,Issue>,base:string|undefined) {
  const changes: Change[] = []
  for (const item of serialIssueBatchView(p).filter(item=>item.batch===lead.id)) {
    const issue = issues.get(item.url)
    if (!issue && !item.closedAt) continue // Inconclusive lookup is not a new observation.
    const title = issue?.title || item.queueTitle || 'Issue #'+item.url.split('/').at(-1)
    const pr = linked(issue,base)?.url
    const decision = issue?.labels?.some(label=>/^needs[ _-]+decision$/i.test(label.trim())) ||
      [item.workerState,item.reviewState].some(state=>state==='waiting_for_input' || state==='waiting_for_approval')
    const hold = item.blocker || (!item.worker && issue ? readiness(issue,base).detail : '')
    const [state,detail] = item.closedAt ? ['Closed','GitHub confirmed closure'] :
      item.preflight ? ['Held',item.blocker] :
      decision ? ['Needs decision','Waiting for a decision or approval'] :
      pr ? ['Waiting',item.mergeStatus || 'Closing PR open: '+pr] :
      hold ? ['Held',hold] :
      item.workerState==='running' ? ['Running','Builder running'] :
      item.workerState && item.workerState!=='queued' ? ['Waiting',item.workerState.replaceAll('_',' ')] :
      ['Queued','Open in GitHub']
    if (item.queueTitle===title && item.queueState===state && item.queueDetail===detail) continue
    p.run(`insert into issue_queue_rows values(?,?,?,?,?,?) on conflict(batch,url) do update set
      title=excluded.title,state=excluded.state,detail=excluded.detail,observed=excluded.observed`,
      lead.id,item.url,title,state,detail,Date.now())
    if (item.queueState !== state || item.queueDetail !== detail) {
      changes.push({url: item.url, state, detail: detail ?? ''})
    }
  }
  if (changes.length) p.event(lead.thread,lead.id,lead.owner,'github_activity',{
    category: 'issue_queue', group: lead.id, changes,
    text: 'Issue queue: ' + changes.map(change => '#' + githubItemLink(change.url)?.number + ' ' + change.state).join(' · '),
  })
}

export function serialIssueBatchView(p:Pack):PackSnapshot['serialIssues'] {
  return p.rows(`select s.batch,lead.thread leadThread,lead.state batchState,a.name lead,s.builder,b.repository,
    coalesce(parallel.slots,1) slots,i.url,i.closed_at closedAt,i.worker,w.thread workerThread,w.state workerState,
    g.kind preflight,coalesce(g.detail,case when existing.watch is null and (w.state is null or w.state not in ('queued','running')) then h.detail end) blocker,
    assistant.task reviewTask,review.state reviewState,
    q.title queueTitle,q.state queueState,q.detail queueDetail,q.observed queueObserved,
    (select json_group_array(task) from (
      select assigned.task from issue_batch_reviews assigned join github_watches watched on watched.id=assigned.watch
        where assigned.watch=existing.watch or exists(select 1 from consultation_pr_targets target
          where target.url=watched.url and target.task=i.worker and target.opened=1)
      union select assigned.task from issue_batch_repairs assigned join github_watches watched on watched.id=assigned.watch
        where assigned.watch=existing.watch or exists(select 1 from consultation_pr_targets target
          where target.url=watched.url and target.task=i.worker and target.opened=1)
    )) quietTasks,
    (select substr(json_extract(e.body,'$.text'),1,4000) from events e where e.task=w.id and e.author=w.owner and e.kind='text'
      and not exists(select 1 from hidden_messages hm where hm.event=e.id) order by e.rowid desc limit 1) workerReply,
    coalesce(existingMerge.detail,(select m.detail from consultation_pr_targets pr join github_watches watched on watched.url=pr.url
      join watch_merge m on m.watch=watched.id where pr.task=i.worker and pr.opened=1 and pr.home_repo=1
      order by m.checked desc limit 1)) mergeStatus,
    coalesce(existingWatch.url,(select pr.url from consultation_pr_targets pr where pr.task=i.worker and pr.opened=1
      and pr.home_repo=1 order by pr.rowid desc limit 1)) pr
    from serial_issue_batches s join issue_batches b on b.task=s.batch join tasks lead on lead.id=s.batch join active_threads lt on lt.id=lead.thread
    join agents a on a.id=lead.owner join issue_batch_items i on i.batch=s.batch
    left join issue_batch_parallel parallel on parallel.batch=s.batch
    left join issue_batch_existing_prs existing on existing.rowid=(
      select x.rowid from issue_batch_existing_prs x join watch_merge m on m.watch=x.watch and m.consent=x.consent
      join github_watches g on g.id=x.watch and g.status='watching'
      where x.batch=i.batch and x.issue=i.url order by x.rowid desc limit 1)
    left join github_watches existingWatch on existingWatch.id=existing.watch
    left join watch_merge existingMerge on existingMerge.watch=existing.watch and existingMerge.consent=existing.consent
    left join issue_queue_rows q on q.batch=i.batch and q.url=i.url
    left join tasks w on w.id=i.worker left join issue_batch_holds h on h.batch=s.batch and h.url=i.url
    left join issue_batch_preflight g on g.batch=s.batch and g.url=i.url
    left join issue_batch_assists assistant on assistant.batch=s.batch and assistant.url=i.url left join tasks review on review.id=assistant.task
    order by s.rowid desc,i.rowid`).map(item=>({...item,quietTasks:JSON.parse(item.quietTasks),
      reviewsRequired:issueReviewsRequired(p,item.repository),reviewBots:repositoryReviewBots(p,item.repository,true)}) as PackSnapshot['serialIssues'][number])
}

export function retryIssueBuild(p:Pack,batch:string,url:string,recovery?: {
  lead:string; thread:string; previousBuild:string; guidance:string; resumeDraft?:boolean
} | { previousBuild:string; ownerResume:true }) {
  const reference=githubItemLink(url)
  if (reference?.kind!=='Issue') throw Error('Choose an issue from the build card.')
  const ownerResume = recovery && 'ownerResume' in recovery
  const agentRecovery = recovery && 'lead' in recovery ? recovery : undefined
  const resumeOriginal = ownerResume || agentRecovery?.resumeDraft
  return p.tx(()=>{
    const gate = p.rows('select detail from issue_batch_preflight where batch=? and url=?',batch,reference.url)[0]
    if (gate) throw new KitError('conflict',gate.detail)
    if (agentRecovery && !p.rows(`select 1 from tasks lead join active_threads h on h.id=lead.thread
      where lead.id=? and lead.owner=? and lead.thread=?`,batch,agentRecovery.lead,agentRecovery.thread).length)
      throw new KitError('denied','Only the lead of this backlog can retry its builds.')
    const item=p.rows(`select i.worker,w.owner,w.state,w.root,w.thread,b.repository,b.base,h.detail,q.slots
      from issue_batch_items i join issue_batch_parallel q on q.batch=i.batch join issue_batches b on b.task=i.batch
      join tasks lead on lead.id=i.batch join roots r on r.id=lead.root
      join tasks w on w.id=i.worker join issue_batch_holds h on h.batch=i.batch and h.url=i.url
      where i.batch=? and i.url=? and i.closed_at is null and lead.state in ('waiting_for_teammate','completed') and r.cancelled=0`,batch,reference.url)[0]
    if (!item) return false
    if (!finishedBuild.includes(item.state) || recovery && item.worker!==recovery.previousBuild) return false
    const drafts = p.rows('select repository,target,branch,revision,base_revision from pr_job_drafts where task=? and json_array_length(edits)>0',item.worker)
    if (drafts.length && !resumeOriginal)
      throw new KitError('conflict','This build has a saved PR draft. Use resumeDraft to preserve the original build.')
    if (p.rows(`select 1 from consultation_pr_targets where task=? and opened=1
      union all select 1 from kit_activity where root=? and tool='github.pull_request' and outcome in ('unknown','running','interrupted')
      union all select 1 from operations where task=? and state in ('pending','executing','unknown')`,item.worker,item.root,item.worker).length)
      throw new KitError('conflict','Check GitHub and reconcile the previous attempt before retrying.')
    if (p.rows(`select 1 from issue_batches b join tasks t on t.id=b.task
      where b.task!=? and b.repository=? collate nocase and t.state='waiting_for_teammate'`,batch,item.repository).length)
      throw Error('The repository already has an active backlog.')
    if (resumeOriginal) {
      const draft = drafts[0]
      if (item.state==='cancelled' || agentRecovery?.resumeDraft && !draft || drafts.length>1 ||
          draft && (draft.repository.toLowerCase()!==item.repository.toLowerCase() || draft.target || draft.base_revision ||
            item.base && draft.branch!==item.base))
        throw new KitError('conflict','Reconcile the saved draft with the current repository and base before resuming.')
      if (!eligibleIssueBuilder(p,item.owner)) throw new KitError('denied','Restore the original builder’s repository access before resuming.')
      const lane = p.rows('select lane,scope from issue_build_lanes where task=?',item.worker)[0]
      const active = p.rows(`select l.lane,l.scope from issue_batch_items i join tasks t on t.id=i.worker
        left join issue_build_lanes l on l.task=t.id where i.batch=? and i.closed_at is null and t.state in ('queued','running')`,batch)
      if (active.length>=item.slots || active.some(job=>issueBuildsConflict(lane?.lane,lane?.scope,job.lane,job.scope)))
        throw new KitError('conflict','Wait for the current build slot before resuming this assignment.')
      if (item.state==='completed') p.run("update tasks set state='interrupted' where id=?",item.worker)
      p.retry(item.worker)
      p.event(item.thread,item.worker,'system','text',{builderDraftRecovery:true,text:[
        'The '+(ownerResume ? 'owner' : 'backlog lead')+' resumed this original build. Check GitHub for a closing PR and inspect the current base before publishing.',
        ...(draft ? ['Saved base: '+draft.branch+' at '+draft.revision+'.',
          'Use github.pull_request with action=check and reuseDraft=true. If the base advanced, supply draftRevision with the saved commit and revision with the current base to recheck the edits.'] : []),
        'Previous blocker: '+item.detail,
        ...(agentRecovery ? ['Backlog lead guidance: '+agentRecovery.guidance] : []),
      ].join('\n')})
    } else {
      if (agentRecovery) p.run('insert or replace into issue_build_retry_notes values(?,?,?)',
        batch,reference.url,'Previous blocker: '+item.detail+'\nBacklog lead guidance: '+agentRecovery.guidance)
      p.run('insert or ignore into issue_build_attempts values(?,?,?)',batch,reference.url,item.worker)
      p.run('update issue_batch_items set worker=null,retries=0 where batch=? and url=?',batch,reference.url)
    }
    p.run('delete from issue_batch_holds where batch=? and url=?',batch,reference.url)
    p.run("update tasks set state='waiting_for_teammate' where id=?",batch)
    p.run('update issue_batches set next_check=? where task=?',Date.now(),batch)
    syncIssueBatchLiveMessage(p,batch)
    return true
  })
}

export function askLeadToRecoverIssue(p:Pack,batch:string,issue:string) {
  const ref = githubItemLink(issue)
  if (ref?.kind!=='Issue') throw Error('Choose a GitHub issue from this backlog.')
  const gate = p.rows('select detail from issue_batch_preflight where batch=? and url=?',batch,ref.url)[0]
  if (gate) throw new KitError('conflict',gate.detail)
  const item = p.one(`select lead.thread,w.id worker,w.state,prior.task,review.state reviewState
    from serial_issue_batches s join tasks lead on lead.id=s.batch join active_threads thread on thread.id=lead.thread
    join issue_batch_items i on i.batch=s.batch join issue_batch_holds h on h.batch=i.batch and h.url=i.url
    left join tasks w on w.id=i.worker
    left join issue_batch_assists prior on prior.batch=s.batch and prior.url=i.url
    left join tasks review on review.id=prior.task
    where s.batch=? and i.url=? and i.closed_at is null and lead.state!='cancelled'`,batch,ref.url)
  if (item.task && !['completed','blocked','interrupted','cancelled'].includes(item.reviewState))
    return {task:item.task,thread:item.thread}
  // The clicked owner action authorizes one issue review in the original lead's
  // chat, where the ordinary authenticated teammate handoff is available.
  const savedDraft = p.rows('select 1 from pr_job_drafts where task=? and json_array_length(edits)>0 limit 1',item.worker).length>0
  const task = p.message(item.thread,[
    '/goal Unblock the stalled work for '+ref.url+'. Verify the issue and linked PR on GitHub.',
    'Review the recorded blocker in this Pack. Take the next permitted step, or coordinate a verified recovery with the wolf who owns the fix.',
    ...(savedDraft ? ['Call builders.list with the full issue URL. If publication is reconciled, use builders.retry with resumeDraft=true for the current held build and preserve its saved edits.'] : []),
    'Lead with what changed. Send details only when asked. If a decision is still needed, offer the specific next actions as buttons.',
  ].join(' '),true)
  p.run("update events set body=json_set(body,'$.batchRecoveryRequest',1) where task=? and author='owner' and kind='text'",task)
  p.run(`insert into issue_batch_assists values(?,?,?) on conflict(batch,url) do update set task=excluded.task`,batch,ref.url,task)
  return {task,thread:item.thread}
}


export function syncIssueBatchLiveMessage(p:Pack,batch:string) {
  const lead = p.rows(`select t.*,w.origin from serial_issue_batches b join tasks t on t.id=b.batch
    join active_threads h on h.id=t.thread left join conversation_work w on w.task=t.id where b.batch=?`,batch)[0]
  if (!lead) return
  const source = lead.origin ?? p.rows("select id from events where task=? and author='owner' and kind='text' order by rowid limit 1",batch)[0]?.id
  const items = serialIssueBatchView(p).filter(item=>item.batch===batch)
  const closed = items.filter(item=>item.closedAt)
  const held = items.filter(item=>item.blocker && !item.closedAt)
  const opened = items.filter(item=>item.pr && !item.closedAt)
  const running = items.filter(item=>item.workerState==='running').length
  const status:LiveMessageBody['status'] = lead.state==='completed' ? 'succeeded' : lead.state==='cancelled' || lead.state==='interrupted' ? 'stopped'
    : lead.state==='blocked' || held.length+closed.length===items.length ? 'blocked' : 'working'
  publishNativeLiveMessage(p,'task/'+batch,lead.thread,lead.owner,'Issue backlog',{
    title:'Issue backlog',status,
    summary:[
      closed.length ? closed.length+' of '+items.length+' issues verified closed.' : opened.length
        ? opened.length+' verified '+(opened.length===1?'PR opened.':'PRs opened.') : items.length+' issues tracked.',
      ...(running ? [running+' '+(running===1?'build':'builds')+' running.'] : []),
    ].join(' '),
    rows:items.slice(0,20).map(item=>({
      label:'#'+item.url.split('/').at(-1),
      value:item.closedAt?'Closed in GitHub':item.pr?item.mergeStatus?.slice(0,360) ?? 'PR opened':item.blocker?'Needs triage':item.workerState?.replaceAll('_',' ') ?? 'Queued',
    })),
  },source)
  const builder=items[0]?.builder
  if (builder) syncIssueBuildSupervisor(p,builder)
}

export function issueBuildSupervisorState(p:Pack,member:string,thread?:string) {
  const batch=p.rows(`select s.batch,q.slots,h.id thread,t.state
    from issue_batch_parallel q join serial_issue_batches s on s.batch=q.batch
    join tasks t on t.id=s.batch join roster_agents a on a.id=s.builder
    join app_threads h on h.owner=a.id and h.peer is null and h.id not in(select id from groups)
    where a.id=? and (? is null or h.id=?) order by (t.state='waiting_for_teammate') desc,s.rowid desc limit 1`,
    member,thread ?? null,thread ?? null)[0]
  if (!batch) return
  const items=serialIssueBatchView(p).filter(item=>item.batch===batch.batch)
  return {batch:batch.batch,thread:batch.thread,slots:batch.slots,state:batch.state,items}
}

export function issueBuildSupervisorContext(p:Pack,member:string,thread:string) {
  const pool=issueBuildSupervisorState(p,member,thread)
  if (!pool) return
  return {slots:pool.slots,state:pool.state,issues:pool.items.slice(0,20).map(row=>({
    issue:row.url,state:row.closedAt?'closed':row.pr?'awaiting merge':row.blocker?'held':row.workerState ?? 'queued',
    ...(row.pr && {pr:row.pr}), ...(row.blocker && {blocker:row.blocker}),
  }))}
}

export function issueQueueReplyContext(p: Pack, member: string, thread: string) {
  const queue = p.rows(`select s.batch,b.repository from serial_issue_batches s
    join issue_batches b on b.task=s.batch join tasks lead on lead.id=s.batch
    join app_threads h on h.id=lead.thread and h.owner=lead.owner
    where lead.owner=? and lead.thread=? and lead.state!='cancelled'
    order by (lead.state='waiting_for_teammate') desc,s.rowid desc limit 1`,member,thread)[0]
  if (!queue) return
  const items = p.rows(`select i.url,q.title,q.detail,coalesce(i.closed_at,q.observed) observed,
    case when i.closed_at is not null then 'Closed' else coalesce(q.state,'Not yet verified') end state
    from issue_batch_items i left join issue_queue_rows q on q.batch=i.batch and q.url=i.url
    where i.batch=? order by observed desc,i.rowid`,queue.batch)
  const counts: Record<string,number> = {}
  for (const {state} of items) counts[state] = (counts[state] ?? 0) + 1
  const detail = ({url,title,state,detail,observed}: Row) => ({
    url, title: title?.slice(0,140), state, evidence: detail?.slice(0,300),
    observedAt: observed ? new Date(observed).toISOString() : undefined,
  })
  const notices = p.rows(`select e.* from events e where e.task=? and e.thread=? and e.author=?
    and (e.kind='github_activity' or e.kind='text' and json_extract(e.body,'$.issueQueueUpdate')=1)
    and not exists(select 1 from hidden_messages hidden where hidden.event=e.id)
    order by e.rowid desc limit 10`,queue.batch,thread,member)
  const recentChanges = notices.flatMap(event => {
    const body = legacyQueueActivity({...event,body:JSON.parse(event.body)}).body
    return body.category === 'issue_queue' && Array.isArray(body.changes) ? body.changes.map((change: Change) => ({
      issue:change.url, state:change.state, evidence:change.detail?.slice(0,240), observedAt:new Date(event.at).toISOString(),
    })) : []
  }).slice(0,12)
  return {
    repository:queue.repository, counts,
    needsAttention:['Needs decision','Held'].flatMap(state=>items.filter(item=>item.state===state)).slice(0,6).map(detail),
    inProgress:['Running','Waiting','Queued'].flatMap(state=>items.filter(item=>item.state===state)).slice(0,6).map(detail),
    recentChanges,
  }
}

export const issueQueueReplyGuidance = 'For an issue queue check-in, give your assessment first. Group related changes, explain what changed the plan, and link the evidence. Distinguish a decision the owner can make from work you or a teammate are already handling. When a decision is needed, give one recommendation and what would change it. Date recent observations and say when the evidence cannot establish what changed since a previous check-in.'

function syncIssueBuildSupervisor(p:Pack,member:string) {
  const pool=issueBuildSupervisorState(p,member)
  if (!pool) return
  const closed=pool.items.filter(item=>item.closedAt).length
  const opened=pool.items.filter(item=>item.pr && !item.closedAt).length
  const running=pool.items.filter(item=>item.workerState==='running').length
  const held=pool.items.filter(item=>item.blocker && !item.closedAt).length
  publishNativeLiveMessage(p,'build-pool/'+member,pool.thread,member,'Builds',{
    title:'Builds',
    status:pool.state==='cancelled'?'stopped':held && !running?'blocked':
      pool.state==='completed' && closed===pool.items.length?'succeeded':'working',
    summary:[
      ...(closed?[closed+' verified closed.']:[]),...(opened?[opened+' awaiting merge.']:[]),
      running+' of '+pool.slots+' build slots running.',...(held?[held+' held.']:[]),
    ].join(' '),
    rows:pool.items.slice(0,20).map(item=>({
      label:'#'+item.url.split('/').at(-1),
      value:item.closedAt?'Closed in GitHub':item.pr?'PR opened':item.blocker?'Needs attention':item.workerState?.replaceAll('_',' ') ?? 'Queued',
    })),
  })
}

export function syncExistingIssueBatchLiveMessages(p:Pack) {
  recoverBuilderQuestions(p)
  for (const {batch} of p.rows('select batch from serial_issue_batches')) syncIssueBatchLiveMessage(p,batch)
}
