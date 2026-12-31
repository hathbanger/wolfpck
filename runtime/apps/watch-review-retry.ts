import type { Pack } from '../store.ts'
import { access } from '../toolkit/host.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import { githubRepositoryApi, GithubWriteRejected } from '../toolkit/github-repository.ts'
import { assertCiCapacity } from '../toolkit/ci-backlog.ts'
import { alreadyRestarted, rerunAsPusher } from './rerun-checks.ts'
import { reviewReadyPolicy, reviewReadyWatch } from './watch-review-ready.ts'
import { sideRepair } from '../side-repair.ts'
import { storedWorkspace } from '../pack-config.ts'

// The owner opts in to repair of their agent-published PRs. A worker can retry
// one failed Actions run on the exact enrolled head, after reading its failure.
const restarting = new Set<string>()

/** Restarts one run at a time, so two jobs never both see it as failed and send it twice. */
export async function retryReviewRun(...args:Parameters<typeof retryRun>) {
  const input=args[2], key=`${githubItemLink(input.target)?.repo}/${input.runId}`
  if(restarting.has(key))throw new KitError('stale','Another job is restarting these checks now. Use status to see where they stand.')
  restarting.add(key)
  try { return await retryRun(...args) } finally { restarting.delete(key) }
}

async function retryRun(p:Pack,c:Principal,input:Row,signal:AbortSignal,guard:()=>void,openApi=githubRepositoryApi,resources=new Set<string>(),repositoryOf?:Parameters<typeof rerunAsPusher>[7]) {
  const target=githubItemLink(input.target), side=target && sideRepair(p,c,target.url), assignment=c.care ?? side
  const revision=input.revision, runId=input.runId, attempt=input.attempt
  const note=scrub(String(input.note ?? '')).trim()
  if(!target || target.kind!=='PR' || c.care && target.url!==c.care.url.toLowerCase() || !/^[a-f0-9]{40}$/.test(revision ?? '') ||
    !Number.isSafeInteger(runId) || runId<1 || !Number.isSafeInteger(attempt) || attempt<1 || !note)
    throw new KitError('denied','Use the PR URL, its exact head, failed workflow run ID, attempt and verified failure reason.')
  const policy=reviewReadyPolicy(p), enrollment=assignment && reviewReadyWatch(p,assignment.watch)
  if(!assignment || !policy || !enrollment)
    return rerunAsPusher(p,c,{target:target.url,revision,runId,attempt},signal,guard,openApi,resources,repositoryOf)
  const authorized=()=>{
    guard(); access(p,c,'github.pull_request'); signal.throwIfAborted()
    const holds=!!side && sideRepair(p,c,side.url)?.task===side.task
    const w=p.rows(`select w.*,d.provider_id,d.repository_id from github_watches w join tasks worker on worker.id=?2
      join watch_details d on d.watch=w.id
      join watch_review_ready r on r.watch=w.id join review_ready_policy policy on policy.consent=r.consent
      where w.id=?1 and (?5 or exists(select 1 from watch_care where watch=w.id and task=worker.id)) and worker.owner=?3 and worker.state='running' and w.status='watching'
      and r.consent=?4 and (select paused from pack)=0
      and not exists(select 1 from json_each(w.resources) src where
        not exists(select 1 from kit_sources where id=src.value) or
        exists(select 1 from kit_denials where member in (w.member,?3) and resource=src.value))`,assignment.watch,assignment.task,c.member,policy?.consent ?? '',Number(holds))[0]
    if(!policy || !enrollment || policy.homebase!==storedWorkspace(p).homebase || !w || w.url!==target.url ||
      w.repository.toLowerCase()!==policy.repository.toLowerCase() || JSON.parse(w.snapshot).head!==revision || w.provider_id!==enrollment.provider_id || w.repository_id!==enrollment.repository_id)
      throw new KitError('denied','An active review-only Babysitter and matching owner policy are required to retry Actions.')
    return w
  }
  const w=authorized(), api=await openApi(w.repository,signal), endpoint='actions/runs/'+runId
  const run=await api(endpoint)
  const pr=await api('pulls/'+w.number)
  authorized()
  if(pr?.state!=='open' || pr.node_id!==enrollment.provider_id || pr.head?.sha!==revision ||
    pr.base?.repo?.node_id!==enrollment.repository_id || pr.base?.ref!==enrollment.base ||
    run?.id!==runId || run.head_sha!==revision || run.head_branch!==pr.head?.ref || run.event!=='pull_request' ||
    run.repository?.node_id!==enrollment.repository_id || run.status!=='completed' ||
    !['failure','timed_out','cancelled','startup_failure'].includes(run.conclusion) || run.run_attempt!==attempt ||
    !run.pull_requests?.some((link:Row)=>link.number===w.number && link.base?.repo?.id===pr.base.repo.id && link.base?.ref===pr.base.ref && link.head?.ref===pr.head.ref))
    throw new KitError('stale','GitHub did not confirm this failed Actions attempt belongs to the exact open PR head.')
  if(run.run_attempt>1)throw new KitError('stale',alreadyRestarted)
  // Before the record below, so a full queue doesn't use up the one restart.
  if(c.actor==='agent')await assertCiCapacity(api,w.repository,'rerun')
  const stamp=`retry-actions:${revision}:${runId}`
  const saved=p.run('insert or ignore into watch_events(watch,stamp,detail,at,task) values(?,?,?,?,?)',w.id,stamp,
    `Actions rerun attempt recorded for run ${runId}, ${revision.slice(0,12)}. ${note.slice(0,240)}`,Date.now(),assignment.task)
  if(!saved.changes)throw new KitError('stale','A rerun is already recorded for this workflow and PR head. Inspect the current attempt instead of repeating it.')
  try {
    authorized()
    await api(endpoint+'/rerun-failed-jobs','POST')
    authorized()
    const current=await api(endpoint)
    const confirmed=current?.id===runId && current.head_sha===revision && current.run_attempt>attempt
    const status=confirmed?'confirmed':'submitted'
    const confirmation=confirmed?`Actions confirmed attempt ${current.run_attempt} on ${revision.slice(0,12)}.`:
      `GitHub accepted the failed-job rerun for ${revision.slice(0,12)}. Waiting for the new attempt.`
    p.run('update watch_events set detail=? where watch=? and stamp=?',confirmation,w.id,stamp)
    p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'",Date.now(),w.id)
    return {watches:[],truncated:false,confirmation,retry:{runId,head:revision,previousAttempt:attempt,status,url:`https://github.com/${w.repository}/actions/runs/${runId}`}}
  } catch (error) {
    p.run('update watch_events set detail=? where watch=? and stamp=?',error instanceof GithubWriteRejected
      ? scrub(error.message) : 'Actions rerun outcome unconfirmed. Re-read GitHub before any further action.',w.id,stamp)
    signal.throwIfAborted()
    if(error instanceof KitError)throw error
    throw new KitError('failed','Actions rerun receipt unavailable. Re-read the run; Wolfpack will not submit it twice for this head.')
  }
}
