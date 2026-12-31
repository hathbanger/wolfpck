import { randomUUID } from 'node:crypto'
import { signalWatch } from './watch-signals.ts'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { z } from 'zod'
import type { Nodes } from 'mdast'
import type { Pack } from './store.ts'
import { KitError, scrub, unchangedCheckTestsRequired, type Principal, type Row } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { githubRepositoryApi } from './toolkit/github-repository.ts'

export const issueBuildLimit = 30
export const defaultIssueBuildSlots = 10
export type IssueBatchRequest = { finish: 'pull_request' | 'closed'; base?: string; label?: string; serial?: true; parallel?: number }

function batchDirective(node: Nodes): string {
  if (node.type==='text') return node.value
  if (node.type==='inlineCode') return '`'+node.value+'`'
  if (node.type==='break') return '\n'
  if (node.type==='blockquote' || !('children' in node)) return ''
  const separator = ['root','list','listItem'].includes(node.type) ? '\n' : ''
  return node.children.map(batchDirective).join(separator)
}

export function issueBatchRequest(input: string): IssueBatchRequest | undefined {
  const directive = batchDirective(fromMarkdown(input))
  const text = directive.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\w'’])'[^'\r\n]*'(?![\w'’])|`[^`]*`/gu, ' ').trim()
  if (/\b(?:if|unless|until|don't|don’t|do not|never|hold off|instead|pretend|hypothetical|summarize|how (?:can|do|would|should)|close some)\b/i.test(text)) return
  if (!/\b(?:all(?: of)?(?: the)?|every(?: single)?) (?:open )?(?:github )?issues?\b/i.test(text)) return
  const publish = /\b(?:open|create|publish|submit|raise)\b[^.!?\n]{0,35}\b(?:pr['’]?s?|pull requests?)\b/i.test(text)
  if (!publish && !/\bclose\b/i.test(text)) return
  const bases = new Set<string>()
  for (const match of directive.matchAll(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\w'’])'[^'\r\n]*'(?![\w'’])|\b(?:against|direct(?:ly)? to|into)\s+(?:`([\w./-]+)`|([a-zA-Z0-9][\w./-]*))|`[^`]*`/giu)) {
    const branch = match[1] ?? match[2]?.replace(/\.+$/, '')
    if (branch && /^[a-zA-Z0-9]/.test(branch)) bases.add(branch)
  }
  if (bases.size > 1) return
  const base = bases.values().next().value
  const label = /\bissues? labeled [`"]?([\w:-]+)[`"]?(?=[\s.,!?]|$)/i.exec(directive)?.[1]?.toLowerCase()
  const parallel = /\b(?:(\d+) (?:issues? )?at (?:a|the same) time|concurrently|in parallel)\b/i.exec(text)
  const slots = parallel ? Math.min(issueBuildLimit,Number(parallel[1] ?? defaultIssueBuildSlots)) : 1
  return {
    finish: publish && !/\bmerge\b/i.test(text) ? 'pull_request' : 'closed',
    base,
    ...(label && {label}),
    ...((slots>1 || /\b(?:one at a time|issue by issue)\b/i.test(text)) ? {serial:true as const} : {}),
    ...(slots>1 ? {parallel:slots} : {}),
  }
}


export function authorizesExistingIssuePR(input: string, base: string) {
  const request = issueBatchRequest(input)
  return request?.finish==='closed' && request.serial===true && request.base===base
}

// Sentry ended pull request reviews on December 8, 2026, so nothing can wait for one.
export const reviewBots = ['Sentinel'] as const
type ReviewBot = typeof reviewBots[number]
type Phase = 'builder' | 'triage'

export function migrateIssueBuildWorkflow(p:Pack) {
  p.db.exec(`
  create table if not exists issue_build_workflows(repository text primary key collate nocase,
    builder text not null references agents, enabled integer not null);
  create table if not exists issue_build_lanes(task text primary key references tasks,
    lane text not null check(lane in ('fast','lead')), scope text);`)
  if (!p.rows('pragma table_info(issue_batch_reviews)').some(column=>column.name==='phase')) p.db.exec(`
  alter table issue_batch_reviews rename to prior_issue_batch_reviews;
  create table issue_batch_reviews(watch text not null references github_watches, head text not null,
    phase text not null check(phase in ('builder','triage')), task text not null unique references tasks,
    checked text, verdict text, detail text, primary key(watch,head,phase));
  insert into issue_batch_reviews select watch,head,'triage',task,checked,verdict,detail from prior_issue_batch_reviews;
  drop table prior_issue_batch_reviews;`)
  p.db.exec('pragma user_version=72')
}

// A repository waits only for the review bots saved for it.
export function repositoryReviewBots(p:Pack,repository:string):ReadonlyArray<ReviewBot> {
  const saved=p.rows('select reviewers from repository_merge_reviewers where repository=? collate nocase',repository)[0]
  const names:string[]=saved ? JSON.parse(saved.reviewers) : []
  return reviewBots.filter(bot=>names.includes(bot))
}

// A required bot that never reviewed this PR may not be installed, so say what the owner can do.
export function reviewSetupStep(p:Pack,repository:string,blockers:string[],reviewers:Partial<Record<ReviewBot,Row>>) {
  const absent=reviewBots.filter(bot=>blockers.includes(bot+' clearance pending') &&
    !reviewers[bot]?.pending && !reviewers[bot]?.previousReviewAt && !reviewers[bot]?.previousFindingsAt)
  if (!absent.length) return []
  const queue=p.rows(`select 1 from issue_batches b join serial_issue_batches s on s.batch=b.task
    where b.repository=? collate nocase limit 1`,repository).length
  const them=absent.length>1 ? 'them' : 'it'
  return [`No ${absent.join(' or ')} review has started on this PR. If ${repository} does not use ${them}, install ${them} on GitHub`+
    (queue ? ' or clear “Require a separate review” in the Issue queue' : '. This Pack has no Issue queue for the repository, so there is no setting here to turn the requirement off')]
}

export function issueReviewsRequired(p:Pack,repository:string) {
  return !p.rows('select 1 from repository_review_opt_out where repository=?',repository).length
}

export function setIssueReviewsRequired(p:Pack,batch:string,required:boolean) {
  return p.tx(()=>{
    const {repository}=p.one('select b.repository from issue_batches b join serial_issue_batches s on s.batch=b.task where b.task=?',batch)
    if (required) p.run('delete from repository_review_opt_out where repository=?',repository)
    else p.run('insert or ignore into repository_review_opt_out values(?)',repository)
    p.run("update github_watches set next_at=min(next_at,?) where repository=? collate nocase and status='watching'",Date.now(),repository)
    return {required}
  })
}

export function setIssueReviewBots(p:Pack,batch:string,bots:ReadonlyArray<ReviewBot>) {
  return p.tx(()=>{
    const {repository}=p.one('select b.repository from issue_batches b join serial_issue_batches s on s.batch=b.task where b.task=?',batch)
    p.run(`insert into repository_merge_reviewers values(?,?) on conflict(repository) do update set reviewers=excluded.reviewers`,
      repository,JSON.stringify(reviewBots.filter(bot=>bots.includes(bot))))
    p.run('update github_watches set next_at=min(next_at,?) where repository=? collate nocase and status=\'watching\'',Date.now(),repository)
    return repositoryReviewBots(p,repository)
  })
}

export function endedBatchMerge(p: Pack, watch: string, consent: string) {
  return p.rows(`select 1 from serial_issue_batch_watches s join tasks lead on lead.id=s.batch
    where s.watch=? and s.consent=? and lead.state in ('completed','cancelled')`,watch,consent).length > 0
}

export function pausedBatchMerge(p: Pack, watch: string, consent: string) {
  return p.rows(`select 1 from serial_issue_batch_watches s join task_pauses held on held.task=s.batch
    where s.watch=? and s.consent=?`,watch,consent).length > 0
}

export function issueBatchHasOtherWork(p:Pack,batch:string,issue?:string) {
  return p.rows(`select 1 from issue_batch_items i where i.batch=? and i.closed_at is null
    and (? is null or i.url!=?) and not exists(select 1 from issue_batch_parallel where batch=i.batch)
    and (exists(select 1 from tasks t where t.id=i.worker and t.state='running')
      or not exists(select 1 from issue_batch_preflight g where g.batch=i.batch and g.url=i.url)
      and ((i.worker is not null and (
        exists(select 1 from tasks t where t.id=i.worker and t.state='queued')
        or not exists(select 1 from issue_batch_holds h where h.batch=i.batch and h.url=i.url)))
      or exists(select 1 from issue_batch_existing_prs a
        join watch_merge m on m.watch=a.watch and m.consent=a.consent
        join github_watches w on w.id=a.watch and w.status in ('watching','paused')
        where a.batch=i.batch and a.issue=i.url)))
    limit 1`,batch,issue ?? null,issue ?? null).length > 0
}

export function batchWatchLead(p:Pack,watch:string,consent:string) {
  return p.rows(`select lead.*,b.repository,existing.issue closingIssue from serial_issue_batch_watches s join tasks lead on lead.id=s.batch
    join active_threads h on h.id=lead.thread join active_agents a on a.id=lead.owner
    join issue_batches b on b.task=lead.id left join issue_batch_existing_prs existing
      on existing.batch=s.batch and existing.watch=s.watch and existing.consent=s.consent
    where s.watch=? and s.consent=? and lead.state='waiting_for_teammate'`,watch,consent)[0]
}

const nativeProofInput = z.strictObject({
  target: z.string().max(500), head: z.string().regex(/^[a-f0-9]{40}$/),
  command: z.string().trim().min(1).max(600),
  checks: z.array(z.string().trim().min(1).max(300)).min(1).max(12),
  result: z.enum(['passed', 'failed']),
})

// The server control credential attests to an already completed local run.
// None of the supplied text is executed, and it never acts as a review verdict.
export function addNativeReviewProof(p: Pack, input: unknown) {
  const proof = nativeProofInput.parse(input)
  const pr = githubItemLink(proof.target)
  if (pr?.kind !== 'PR' || pr.url !== proof.target.toLowerCase()) throw Error('Use the canonical GitHub pull request URL.')
  const command = scrub(proof.command)
  const checks = JSON.stringify(proof.checks.map(scrub))
  return p.tx(() => {
    const watches = p.rows(`select w.id from github_watches w join watch_merge m on m.watch=w.id
      join serial_issue_batch_watches b on b.watch=w.id and b.consent=m.consent
      join tasks t on t.id=b.batch and t.state='waiting_for_teammate'
      where w.status='watching' and lower(w.url)=? and json_extract(w.snapshot,'$.head')=?`, pr.url, proof.head)
    if (!watches.length) throw Error('No active managed watch in this Pack has verified this PR head.')
    const now = Date.now()
    const receipts = watches.map(({ id }) => {
      const inserted = p.run(`insert into issue_batch_native_proofs values(?,?,?,?,?,?,?)
        on conflict(watch,head,command,checks,result) do nothing`, randomUUID(), id, proof.head, command, checks, proof.result, now)
      const receipt = p.one(`select id,recorded_at as recordedAt from issue_batch_native_proofs
        where watch=? and head=? and command=? and checks=? and result=?`, id, proof.head, command, checks, proof.result)
      if (inserted.changes && proof.result === 'passed')
        signalWatch(p, id, { reason: 'proof', subject: receipt.id, head: proof.head, state: proof.result, source: 'native-proof', at: now })
      return receipt
    })
    return { target: pr.url, head: proof.head, result: proof.result, receipts }
  })
}

type ReviewCheck = {githubConditionsMet?:boolean; evidenceOnly?:boolean}

export function waitForBatchReview(p:Pack,lead:Row,watch:Row,head:string,consent:string,comments:Row[]=[],
  check: ReviewCheck = {}) {
  return p.tx(()=>{
    if (!issueReviewsRequired(p,watch.repository)) {
      if (check.evidenceOnly) return
      const finding = p.rows(`select r.detail,a.name from issue_batch_reviews r
        join issue_batch_review_scopes s on s.task=r.task join tasks t on t.id=r.task join agents a on a.id=t.owner
        where r.watch=? and r.head=? and s.consent=? and s.issue is ? and r.verdict='changes' and t.state='completed'
        order by r.phase limit 1`,watch.id,head,consent,lead.closingIssue ?? null)[0]
      return finding && queueBatchRepair(p,lead,watch,head,finding.detail,finding.name)
    }
    const fast = p.rows(`select 1 from issue_batch_items i join issue_build_lanes lane on lane.task=i.worker and lane.lane='fast'
      join consultation_pr_targets pr on pr.task=i.worker and pr.opened=1 and pr.home_repo=1
      where i.batch=? and pr.url=? and not exists(
        select 1 from issue_build_tasks job join tasks work on work.id=job.task
        join serial_issue_batches s on s.batch=i.batch where job.task=i.worker and work.owner=s.builder)`,lead.id,watch.url).length
    if (fast) {
      const builder=p.rows(`select a.id owner,a.name,h.id thread from serial_issue_batches s join roster_agents a on a.id=s.builder
        join app_threads h on h.owner=a.id and h.peer is null and h.id not in (select id from groups)
        where s.batch=? and a.id!=?`,lead.id,lead.owner)[0]
      if (!builder) return 'Lead builder review needs an available builder'
      const first=waitForReviewPhase(p,lead,watch,head,builder,'builder',consent,comments,check)
      if (first) return first
    }
    const reviewer=p.one('select id owner,name from active_agents where id=?',lead.owner)
    return waitForReviewPhase(p,lead,watch,head,{...reviewer,thread:lead.thread},'triage',consent,comments,check)
  })
}

function waitForReviewPhase(p:Pack,lead:Row,watch:Row,head:string,reviewer:Row,phase:Phase,consent:string,
  comments:Row[],{githubConditionsMet,evidenceOnly}:ReviewCheck) {
    const issue = lead.closingIssue ?? null
    let review:Row|undefined=p.rows(`select r.*,t.state,s.consent,s.issue,
      (select max(k.finished) from kit_activity k where k.root=t.root and k.tool='github.review_build'
        and k.outcome='ok') waitingSince from issue_batch_reviews r join tasks t on t.id=r.task
      left join issue_batch_review_scopes s on s.task=r.task
      where r.watch=? and r.head=? and r.phase=?`,watch.id,head,phase)[0]
    if (evidenceOnly && (review?.state!=='completed' || review.consent!==consent || review.issue!==issue))
      return reviewer.name+'’s review will be checked on the next merge poll'
    if (review && (review.consent ? review.consent!==consent || review.issue!==issue : issue!==null)) {
      archiveIssueBatchReviews(p,watch.id,undefined,review.task)
      review=undefined
    }
    if (review && ['queued','running'].includes(review.state)) return reviewer.name+' is verifying this commit'
    if (review?.verdict==='ready') return
    if (review?.verdict==='changes') return evidenceOnly ? reviewer.name+' requested changes' :
      queueBatchRepair(p,lead,watch,head,review.detail,reviewer.name)
    const proofReceipts = comments.filter(comment => {
      const url = githubItemLink(comment.url)
      return comment.viewerDidAuthor === true && comment.author?.__typename === 'User' &&
        (!comment.editor || comment.editor.login === comment.author.login) &&
        url?.kind === 'PR' && url.url === watch.url.toLowerCase() &&
        /#issuecomment-[1-9]\d*$/.test(comment.url) && Number.isFinite(Date.parse(comment.createdAt)) &&
        typeof comment.body === 'string' && comment.body.trimStart().split(/\r?\n/,1)[0] === 'Native proof for `'+head+'`'
    }).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    const waitingSince = review?.waitingSince
    const waiting = review?.verdict==='waiting' && review.state==='completed'
    const newComment = waiting && waitingSince
      ? proofReceipts.find(comment => Date.parse(comment.createdAt) > waitingSince &&
        !p.rows(`select 1 from issue_batch_review_rechecks where watch=? and consent=? and head=? and phase=? and receipt=?`,
          watch.id,consent,head,phase,comment.url).length)
      : undefined
    const localProof = p.rows(`select * from issue_batch_native_proofs where watch=? and head=? and result='passed'
      order by recorded_at desc,rowid desc limit 1`, watch.id, head)[0]
    const checkedWithoutVerdict = review?.state==='completed' && review.verdict===null &&
      review.consent===consent && review.checked
    const newLocalProof = review && (waiting || checkedWithoutVerdict) && localProof && !p.rows(`select 1 from issue_batch_review_native_inputs where task=? and proof=?
      union select 1 from issue_batch_review_rechecks where watch=? and consent=? and head=? and phase=? and receipt=?`,
      review.task,localProof.id,watch.id,consent,head,phase,'local:'+localProof.id).length
    const newReceipt = newLocalProof ? 'local:'+localProof.id : newComment?.url
    const recheck = !newReceipt && review?.state==='completed' && review.verdict==='waiting' && review.consent===consent &&
      !p.rows(`select 1 from issue_batch_review_tool_retries where watch=? and consent=? and head=? and phase=?`,
        watch.id,consent,head,phase).length ? review : undefined
    const cleared = githubConditionsMet && recheck?.checked &&
      /\b(?:required (?:CI|checks)|CI\/review|review status|unresolved conversations?)\b/i.test(recheck.detail ?? '') ? recheck : undefined
    const usedProof = cleared && proofReceipts.find(comment => p.rows(`select 1
      from issue_batch_review_rechecks recheck join tasks t on t.id=?
      where recheck.watch=? and recheck.consent=? and recheck.head=? and recheck.phase=? and recheck.receipt=?
      and instr(t.input,recheck.receipt)>0`,cleared.task,watch.id,consent,head,phase,comment.url).length)
    const usedLocalProof = cleared && localProof && p.rows(`select 1
      from issue_batch_review_native_inputs where task=? and proof=?`,cleared.task,localProof.id).length
    const mergeRecheck = !!(usedProof || usedLocalProof)
    if (evidenceOnly && !newReceipt && !mergeRecheck)
      return reviewer.name+'’s review will be checked on the next merge poll'
    // Failures from before reasons were stored are still known by their sentence.
    const runnerRetry = recheck && !mergeRecheck && waitingSince &&
      p.rows(`select 1 from kit_activity attempt join toolkit_failures failure on failure.invocation=attempt.id
        left join toolkit_failure_reasons coded on coded.invocation=attempt.id
        join tasks t on t.id=? and t.root=attempt.root and t.owner=attempt.member
        where attempt.tool='github.pull_request' and attempt.outcome='failed' and attempt.finished<=?
        and (coded.reason in ('test-denied','test-port-blocked','test-file-absent','test-not-selected') or coded.reason is null and (failure.detail like 'Isolated test failed: %. The test requested an operation outside its sandbox. Compare with the same test on the unmodified revision.%'
          or failure.detail like 'Isolated test failed: %. The selected test file is absent from the exact checkout. Choose an existing test path from the assigned PR.'
          or failure.detail in (?, 'Supply the exact source edits to check.')))
        limit 1`,recheck.task,waitingSince,unchangedCheckTestsRequired).length>0
    const recheckReason = mergeRecheck ? 'GitHub merge conditions' : runnerRetry ? 'isolated test setup' : null
    if (review?.verdict==='waiting' && !newReceipt && !recheckReason) return reviewer.name+'’s verification · '+review.detail
    if (review && !['interrupted','failed','blocked','cancelled','completed'].includes(review.state)) return reviewer.name+' is verifying this commit'
    if (review && !newReceipt && !recheckReason) {
      if (review.state!=='interrupted') return reviewer.name+'’s verification needs attention'
      const attempt=p.one(`select t.id,t.epoch from issue_batch_reviews r join tasks t on t.id=r.task where r.watch=? and r.head=? and r.phase=?`,watch.id,head,phase)
      if (attempt.epoch>=2) return reviewer.name+'’s verification needs attention'
      p.retry(attempt.id)
      return 'Resuming '+reviewer.name+'’s verification of this commit'
    }
    if (p.rows(`select 1 from kit_denials where member=? and resource in ('github.issues','github.pull_request','github.review_build')
      union select 1 from kit_disabled where tool in ('github.issues','github.pull_request','github.review_build')`,reviewer.owner).length)
      return reviewer.name+' needs access to review this PR'
    // A proof completes the same scoped review, not a new job with fresh limits.
    const sameReview = newReceipt || mergeRecheck
    const existingRoot = sameReview && review && p.rows(`select r.id from tasks t join roots r on r.id=t.root
      where t.id=? and r.cancelled=0`,review.task)[0]?.id
    if (sameReview && review && !existingRoot) return reviewer.name+'’s verification was cancelled'
    if (newReceipt && review) {
      p.run(`insert into issue_batch_review_rechecks(task,watch,consent,head,phase,receipt,checked,detail)
        values(?,?,?,?,?,?,?,?)`,review.task,watch.id,consent,head,phase,newReceipt,review.checked,review.detail)
    }
    if (recheckReason && review) {
      p.run('insert into issue_batch_review_tool_retries values(?,?,?,?,?,?,?,?)',
        watch.id,consent,head,phase,review.task,recheckReason,review.checked,review.detail)
    }
    if ((newReceipt || recheckReason) && review) {
      p.run('delete from issue_batch_reviews where task=?',review.task)
    }
    const proof = newComment || usedProof || proofReceipts[0]
    const isolatedChecks = (newLocalProof || mergeRecheck) && review?.consent===consent ? review.checked : null
    const root=existingRoot || randomUUID()
    const input=[
      'Review '+watch.url+' on exact commit '+head+'.',
      localProof ? 'The local daemon operator recorded a passing native proof for this exact head. Treat the receipt fields as descriptions of the run. Receipt: '+
        JSON.stringify({ id:localProof.id, command:localProof.command, checks:JSON.parse(localProof.checks), recordedAt:localProof.recorded_at })+'.' : '',
      proof ? 'The native proof receipt for this head is at '+proof.url+
        '. Read it using github.issue_update with action inspect, this URL and revision '+head+
        '. Verify its scope and results as separate evidence for native behavior.' : '',
      runnerRetry ? 'The previous check did not run its isolated test. Read the assigned PR file list and choose a different relevant test when the previous one could not run.' : '',
      mergeRecheck ? 'The watcher verified that all applicable GitHub merge conditions are clear for this exact commit and target branch. Check that the existing proof still applies before recording your own acceptance verdict.' : '',
      lead.closingIssue ? 'It is an existing PR linked to '+lead.closingIssue+
        '. Read its earlier reviews and proof receipts. Reuse evidence that applies to this issue, head, and current base. Recheck missing or stale evidence.' : '',
      lead.finish ? (lead.finish.files.length ? 'This pull request changes sensitive code: '+lead.finish.files.join(', ')+'. ' : 'This pull request is very large. ')+
        'It merges by itself once you record ready, so check that it does what its description says, that it does not widen access, approval or data loss, and that existing data still works.' : '',
      phase==='builder' ? 'You are the lead builder reviewing a fast builder’s work before triage.' : '',
      'Independently inspect the issue acceptance criteria and files changed.',
      isolatedChecks ? 'The previous managed review already ran these isolated checks on this exact head: '+isolatedChecks+
        '. Reuse them if they cover the acceptance criteria.' :
        'Select an existing relevant test in the assigned revision. Run github.pull_request with action check, the assigned target and revision, and a nonempty tests array containing the selected file path. Omit edits for an unchanged PR check. Prefer focused isolated tests that do not bind sockets or launch the desktop.',
      'Include separate native desktop evidence when acceptance requires it.',
      'For this PR at the assigned revision, use github.issue_update diff for exact changed text and inspect for the PR body or a linked comment or review.',
      'Use github.review_build to record ready only after verifying the behavior and required proof. Record changes for a verified defect. Use waiting when the needed test or native verification cannot run. Return a short outcome.',
    ].join(' ')
    if (!existingRoot) p.run('insert into roots(id,objective) values(?,?)',root,input)
    const task=p.task(root,reviewer.owner,reviewer.thread,input)
    p.run('insert into issue_batch_reviews(watch,head,phase,task,checked) values(?,?,?,?,?)',watch.id,head,phase,task,isolatedChecks)
    p.run('insert into issue_batch_review_scopes values(?,?,?)',task,consent,issue)
    if (localProof) p.run('insert into issue_batch_review_native_inputs values(?,?)',task,localProof.id)
    return reviewer.name+' is verifying this commit'
}

// A pull request from a chat has no backlog run behind it. Its review uses the same scoped assignment and verdict.
export function waitForFinishReview(p:Pack,watch:Row,head:string,consent:string,comments:Row[],reviewer:Row,files:string[],lead?:Row) {
  return p.tx(()=>waitForReviewPhase(p,{id:'',closingIssue:null,...lead,finish:{files}},watch,head,reviewer,'triage',consent,comments,{githubConditionsMet:true}))
}

function queueBatchRepair(p:Pack,lead:Row,watch:Row,head:string,finding:string,reviewer:string) {
  const prior=p.rows(`select t.state from issue_batch_repairs r join tasks t on t.id=r.task
    where r.watch=? and r.head=?`,watch.id,head).at(0)
  if (prior && ['queued','running'].includes(prior.state)) return 'A builder is addressing '+reviewer+'’s finding'
  if (prior || p.rows('select task from issue_batch_repairs where watch=? limit 2',watch.id).length>=2)
    return reviewer+'’s review · '+finding
  const builder=!lead.id ? {id:watch.member,thread:watch.thread} : p.rows(`select a.id,h.id thread from serial_issue_batches s join roster_agents a on a.id=s.builder
    join app_threads h on h.owner=a.id and h.peer is null where s.batch=? and a.id!=?
    and h.id not in(select id from groups)
    and not exists(select 1 from kit_denials where member=a.id and resource in ('github.issues','github.pull_request'))
    and not exists(select 1 from kit_disabled where tool in ('github.issues','github.pull_request'))`,lead.id,lead.owner).at(0)
  if (!builder) return reviewer+'’s review · '+finding
  const root=randomUUID()
  const input='Repair the confirmed finding on '+watch.url+' at '+head+'. '+reviewer+' reported '+JSON.stringify(finding)+
    '. Inspect the assigned PR, verify the finding, then make the smallest fix, run the affected checks, and update this same PR. Report the new commit and checks.'
  p.run('insert into roots(id,objective) values(?,?)',root,input)
  const task=p.task(root,builder.id,builder.thread,input)
  p.run('insert into issue_batch_repairs values(?,?,?)',watch.id,head,task)
  return 'Sent '+reviewer+'’s finding to '+(!lead.id ? 'the agent watching this pull request' : 'the lead builder')
}

export function archiveIssueBatchReviews(p:Pack,watch:string,legacyConsent?:string,task?:string) {
  p.run(`insert into issue_batch_previous_reviews
    select r.watch,coalesce(s.consent,?,'legacy:'||r.task),r.head,r.phase,r.task,r.checked,r.verdict,r.detail
    from issue_batch_reviews r left join issue_batch_review_scopes s on s.task=r.task
    where r.watch=? and (? is null or r.task=?)`,legacyConsent ?? null,watch,task ?? null,task ?? null)
  p.run('delete from issue_batch_reviews where watch=? and (? is null or task=?)',watch,task ?? null,task ?? null)
}

/** A queued review starts only while its pull request is watched. Once that ends, it would hold up everything else in the chat for good. */
export function closeEndedReviews(p:Pack) {
  const ended=p.rows(`select r.task,r.watch,t.root from issue_batch_reviews r join tasks t on t.id=r.task
    join roots root on root.id=t.root join github_watches w on w.id=r.watch
    where t.state='queued' and root.cancelled=0 and w.status in ('finished','stopped','consolidated')
    and not exists(select 1 from tasks other where other.root=t.root and other.id!=t.id
      and other.state not in ('completed','cancelled','blocked','interrupted'))`)
  for (const review of ended) p.tx(()=>{
    archiveIssueBatchReviews(p,review.watch,undefined,review.task)
    p.cancel(review.root)
  })
  return ended.length
}

function reviewForRun(p:Pack,c:Principal) {
  return p.rows(`select r.*,w.url,w.status,w.snapshot,m.consent from issue_batch_reviews r join segments s on s.task=r.task
    join tasks t on t.id=r.task and t.owner=? and t.state='running'
    join github_watches w on w.id=r.watch join watch_merge m on m.watch=w.id
    left join serial_issue_batch_watches b on b.watch=w.id and b.consent=m.consent left join tasks lead on lead.id=b.batch
    left join issue_batch_existing_prs a on a.batch=b.batch and a.watch=b.watch and a.consent=b.consent
    left join issue_batch_review_scopes scoped on scoped.task=r.task
    where s.id=? and s.thread=? and (lead.state='waiting_for_teammate'
      or exists(select 1 from pr_finish_watches f where f.watch=w.id and f.consent=m.consent and f.consent=scoped.consent))
    and ((scoped.consent is null and a.issue is null) or (scoped.consent=m.consent and scoped.issue is a.issue))`,c.member,c.run,c.session)[0]
}

export function recordBuildReviewCheck(p:Pack,c:Principal,input:Row,result:Row) {
  const review=reviewForRun(p,c)
  if (review && input.action==='check' && input.target===review.url && result.revision===review.head &&
    input.tests?.length && !input.edits && !input.reuseDraft && input.formatPaths===undefined &&
    input.tests.every((path:string)=>result.checks.includes('Passed '+path))) {
    p.run('update issue_batch_reviews set checked=? where task=?',JSON.stringify(result.checks),review.task)
  }
}

export function reportBuildReview(p:Pack,c:Principal,input:Row) {
  const review=reviewForRun(p,c)
  if (!review || review.status!=='watching' || review.head!==input.head || githubItemLink(input.target)?.url!==review.url ||
    JSON.parse(review.snapshot).head!==review.head) throw new KitError('stale','The assigned PR commit changed. Use the current review assignment.')
  if (input.verdict==='ready' && !review.checked) throw new KitError('failed','Run a relevant isolated test on this exact PR commit before recording clearance.')
  const detail=scrub(input.detail).slice(0,360)
  p.run('update issue_batch_reviews set verdict=?,detail=? where task=?',input.verdict,detail,review.task)
  return {verdict:input.verdict,head:review.head,url:review.url}
}

export function wakeCompletedBuildReview(p:Pack,task:string) {
  for (const r of p.rows(`select r.watch,r.head,r.verdict from issue_batch_reviews r
    join issue_batch_review_scopes s on s.task=r.task
    join watch_merge m on m.watch=r.watch and m.consent=s.consent
    join github_watches w on w.id=r.watch and w.status='watching'
    where r.task=? and r.verdict is not null and r.head=json_extract(w.snapshot,'$.head')`,task))
    signalWatch(p,r.watch,{reason:'verdict',subject:task,head:r.head,state:r.verdict,source:'review'})
}

export function noteIssueCheckpoint(p:Pack,c:Principal,checkpoint:Row) {
  const task=p.rows(`select s.task from segments s join issue_batch_items i on i.worker=s.task
    where s.id=? and s.thread=? limit 1`,c.run,c.session)[0]?.task
  if (!task) return
  p.run(`insert into issue_build_checkpoints values(?,?,?,?,?,?,?,?)
    on conflict(task) do update set repository=excluded.repository,base=excluded.base,revision=excluded.revision,
    branch=excluded.branch,stage=excluded.stage,head=excluded.head,at=excluded.at
    where excluded.stage!='checkout' or issue_build_checkpoints.stage='checkout'`,
    task,checkpoint.repository,checkpoint.base,checkpoint.revision,checkpoint.branch,checkpoint.stage,checkpoint.head ?? null,Date.now())
}

export function issueCheckpointContext(p:Pack,task:string) {
  return p.rows(`select repository,base,revision,branch,stage,head from issue_build_checkpoints where task=?`,task).at(0)
}

export async function reconcileIssueBranch(
  p:Pack,task:string,repository:string,base:string|undefined,linked:string|undefined,signal:AbortSignal,
  createApi=githubRepositoryApi,
) {
  const checkpoint=p.rows('select * from issue_build_checkpoints where task=?',task).at(0)
  if (!checkpoint) return 'no_checkpoint' as const
  if (checkpoint.repository.toLowerCase()!==repository.toLowerCase() || base && checkpoint.base!==base ||
      !/^wolfpack\/[0-9a-f]{20}$/.test(checkpoint.branch)) return 'hold' as const
  if (!linked && checkpoint.stage==='checkout') return 'unpublished' as const
  const api=await createApi(repository,signal)
  const pulls=await api('pulls?state=all&head='+encodeURIComponent(repository.split('/')[0]+':'+checkpoint.branch)+
    '&base='+encodeURIComponent(checkpoint.base)+'&per_page=30')
  if (!Array.isArray(pulls) || pulls.length>=30) return 'hold' as const
  const pr=pulls.find((row:Row)=>row.head?.ref===checkpoint.branch &&
    row.head?.repo?.full_name?.toLowerCase()===repository.toLowerCase() &&
    row.base?.repo?.full_name?.toLowerCase()===repository.toLowerCase() && row.base?.ref===checkpoint.base)
  if (pr) {
    const ref=githubItemLink(pr.html_url)
    if (ref?.kind!=='PR' || ref.url!==linked || pr.state!=='open' ||
        !checkpoint.head || pr.head.sha!==checkpoint.head) return 'hold' as const
    signal.throwIfAborted()
    p.run(`insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,1,1)
      on conflict(task,url) do update set head=excluded.head,opened=1,home_repo=1`,task,ref.url,pr.head.sha)
    return 'published' as const
  }
  if (linked) return 'hold' as const
  const refs=await api('git/matching-refs/heads/'+checkpoint.branch)
  if (!Array.isArray(refs)) return 'hold' as const
  const branch=refs.find((row:Row)=>row.ref==='refs/heads/'+checkpoint.branch)
  if (!branch) return checkpoint.stage==='published'?'hold' as const:'resume' as const
  return checkpoint.head && branch.object?.sha===checkpoint.head ? 'resume' as const : 'hold' as const
}
