import type { Pack } from '../store.ts'
import type { RequiredChecks } from './required-checks.ts'
import { GithubWriteRejected, githubRepositoryApi } from '../toolkit/github-repository.ts'
import type { Row } from '../toolkit/contracts.ts'

export type WorkflowTarget = {repository:string; number:number; base:string; head:string; url:string; attempt:number}

export function approvalStamp(url:string, attempt:number) {
  return 'sentinel-approval:'+url+'#'+attempt
}

// The privileged operation takes its repository and run from the owner's selected watch.
// A comment-triggered review can have the same name and head as the full PR review.
export async function approveWorkflowRun(target:WorkflowTarget & {path:string}, signal:AbortSignal, guard:()=>void, createApi=githubRepositoryApi) {
  const {repository,number,head,base,url,attempt}=target
  const runId=url.match(/\/(\d+)$/)?.[1]
  if (!runId || url!=='https://github.com/'+repository+'/actions/runs/'+runId || !/^[\da-f]{40}$/.test(head) ||
      !Number.isSafeInteger(attempt) || attempt<1) throw Error('Select the current workflow run.')
  guard()
  const api=await createApi(repository,signal)
  const path='actions/runs/'+runId
  const [pr,run,jobs]=await Promise.all([api('pulls/'+number),api(path),api(path+'/jobs?per_page=1')])
  const repo=repository.toLowerCase()
  if (pr.state!=='open' || pr.number!==number || pr.base?.ref!==base || pr.head?.sha!==head ||
      pr.base.repo?.full_name?.toLowerCase()!==repo || !pr.base.repo.id ||
      run.repository?.id!==pr.base.repo.id || run.repository?.full_name?.toLowerCase()!==repo ||
      String(run.id)!==runId || run.run_attempt!==attempt || run.head_sha!==head ||
      run.event!=='pull_request' || run.path!==target.path ||
      !run.pull_requests?.some((p:Row)=>p.number===number && p.head?.sha===head && p.base?.ref===base && p.base?.repo?.id===pr.base.repo.id))
    throw Error('The PR or workflow run changed. Check the watch again to see the current run.')
  if (run.conclusion!=='action_required') return 'This workflow run no longer needs approval.'
  if (jobs.total_count!==0) throw Error('This workflow run has jobs already. Open it on GitHub to review the action it needs.')
  guard()
  await api(path+'/approve','POST')
  return 'GitHub accepted approval for workflow run #'+runId+'.'
}

export function approveSentinelRun(target:WorkflowTarget,signal:AbortSignal,guard:()=>void,api=githubRepositoryApi) {
  return approveWorkflowRun({...target,path:'.github/workflows/review-sentinel.yml'},signal,guard,api)
}

export const approvingRuns = new Set<string>()

// Persist confirmed and declined attempts across restarts. A new run attempt
// gets a new receipt. A later poll can recover after access changes.
export async function approveHeldWorkflows(p:Pack, watch:string, target:Pick<WorkflowTarget,'repository'|'number'|'base'|'head'>,
  policy:RequiredChecks, signal:AbortSignal, guard:()=>void, api=githubRepositoryApi) {
  if (policy.head!==target.head || policy.base!==target.base) return
  for (const run of policy.workflowApprovals?.runs ?? []) {
    if (!run.approval || !run.attempt || !run.path || run.event!=='pull_request') continue
    const stamp=approvalStamp(run.url,run.attempt)
    const key=target.repository.toLowerCase()+'/'+stamp
    if (approvingRuns.has(key)) continue
    const prior=p.rows('select stamp,detail,at from watch_events where watch=? and stamp in (?,?,?) order by at desc limit 1',
      watch,stamp,'declined:'+stamp,'unconfirmed:'+stamp)[0]
    if (prior?.stamp===stamp) { run.status='accepted'; continue }
    if (prior && Date.now()-prior.at < (prior.stamp.startsWith('declined:') ? 30 : 5)*60000) {
      run.status=prior.stamp.startsWith('declined:')?'admin-needed':'unconfirmed'
      continue
    }
    approvingRuns.add(key)
    let receipt=stamp, detail:string
    try {
      detail=await approveWorkflowRun({...target,url:run.url,attempt:run.attempt,path:run.path},signal,guard,api)
      if (!detail.startsWith('GitHub accepted')) continue
      run.status='accepted'
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof GithubWriteRejected && error.status==='403') {
        run.status='admin-needed'
        receipt='declined:'+stamp
        detail='Admin needed · GitHub denied workflow approval for '+run.name+'. Grant Actions write access or approve this run on GitHub.'
      } else {
        run.status='unconfirmed'
        receipt='unconfirmed:'+stamp
        detail=run.name+' · '+(error instanceof Error ? error.message : 'Workflow approval unconfirmed.')
      }
    } finally { approvingRuns.delete(key) }
    p.run('insert into watch_events(watch,stamp,detail,at) values(?,?,?,?) on conflict(watch,stamp) do update set detail=excluded.detail,at=excluded.at',
      watch,receipt,detail,Date.now())
  }
}
