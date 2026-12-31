import { trackConversationMerges, workForTask } from '../../conversation-work.ts'
import { runWorkflow } from '../workflow-runs.ts'
import { rememberAuthor } from '../../apps/pr-finish.ts'
import { finishOpened, finishRequested } from '../../apps/pr-finish-watch.ts'
import { projectContextTool } from './knowledge.ts'
import type { ToolHandler } from './index.ts'
import { createIssue } from '../create-issue.ts'
import { inspectRepository } from '../github-repository.ts'
import { pushBranch } from '../workspace-push.ts'
import { npmTrust } from '../npm-trust.ts'
import { reportBuildReview } from '../../issue-autonomy.ts'
import { retryReviewRun } from '../../apps/watch-review-retry.ts'
import { desktopPublication } from '../desktop-proof.ts'
import { rememberReviewTarget } from '../../pr-review-handoff.ts'
import { homeSource } from '../coding/local.ts'
import { manageWatches, mergedWatches, requestOwnerMerge, watchElsewhere } from '../../github-watches.ts'
import { updateIssue } from '../issue-update.ts'
import { connectSlackGithub } from '../../slack-github-app.ts'
import { repository } from '../github-repository.ts'
import { pullRequest } from '../pull-request.ts'
import { projectLookup } from '../project.ts'
import { noteAsked } from '../../apps/repair-restarts.ts'
import { buildOutput } from '../../issue-builder-view.ts'
import { noteIssueCheckpoint,recordBuildReviewCheck } from '../../issue-autonomy.ts'
import {
deny
} from '../contracts.ts'
import { access,running,type InvokeState } from '../host.ts'

export async function githubWatchTool(inv: InvokeState): Promise<'settled' | void> {
      const t = inv.tool as "github.watch" | import("../contracts.ts").ExtensionToolId
      const guard = () => {
        access(inv.p,inv.c,t,inv.a)
        if (inv.a.action!=='stop') access(inv.p,inv.c,'github.issues')
        inv.signal.throwIfAborted()
      }
      if (inv.a.action==='rerun_failed') {
        const data=await retryReviewRun(inv.p,inv.c,inv.a,inv.signal,guard,undefined,inv.projectResources)
        inv.projectResources.add('github.issues')
        inv.result.data=data
        inv.result.provenance=[data.retry.url]
        inv.result.summary=data.confirmation
      } else {
        const finish = () => finishRequested(inv.p,inv.c,inv.a.target,inv.signal)
        const merge = inv.a.action !== 'merge_when_ready' || !inv.a.target ? undefined
          : inv.c.ownerMerge && !inv.c.readOnlyTask && !inv.c.externalConversation && !inv.c.telegramGuestLevel
            ? await requestOwnerMerge(inv.p,inv.c,{target:inv.a.target,note:inv.a.note},inv.signal,projectLookup,finish)
            : await finish()
        if (merge && 'card' in merge) {
          inv.result.data = {watches:[],truncated:false,question:merge.card}
          inv.result.summary = merge.text
          // The job is paused now, so it no longer counts as a running one.
          return 'settled'
        }
        const task = merge && inv.p.rows('select t.* from tasks t join segments s on s.task=t.id where s.id=?',inv.c.run)[0]
        if (merge && task && workForTask(inv.p,task.id)) trackConversationMerges(inv.p,task.id,merge.ids,'expectedHead' in merge && typeof merge.expectedHead==='string' ? merge.expectedHead : undefined)
        const data = merge ? {...mergedWatches(inv.p,merge.ids),confirmation:String(merge.text)} : await manageWatches(inv.p,inv.c,inv.a,(number,expectedRepository) =>
          projectLookup(inv.p,inv.c,'github.issues',{number,expectedRepository},inv.signal,undefined,inv.projectResources),guard,Date.now(),inv.projectResources)
        // Automatic watches use the owner's rights too, but never come through a tool call.
        if (inv.c.actor==='owner' && inv.a.care===true) for (const w of data.watches) noteAsked(inv.p,w.url)
        if (inv.a.action!=='stop') inv.projectResources.add('github.issues')
        inv.result.data=data
        inv.result.provenance=data.watches.map(w=>w.url)
        const watch = data.watches[0]
        if (inv.a.action === 'merge_when_ready' && 'confirmation' in data) inv.result.summary = String(data.confirmation)
        else if (inv.a.action === 'list') inv.result.summary = data.watches.length + ' active watches'
        else if (!watch) inv.result.summary = (inv.a.target && watchElsewhere(inv.p,inv.c,inv.a.target)) || 'No watch matched'
        else if (inv.a.action === 'report') inv.result.summary = 'confirmation' in data ? String(data.confirmation) : 'Babysitting outcome recorded.'
        else if (watch.status === 'watching') {
          const next = new Date(watch.next!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          inv.result.summary = 'Watch active. Next check at ' + next + ' while Wolfpack is running.'
        } else if (watch.status === 'finished') inv.result.summary = 'Watch complete · ' + watch.summary
        else inv.result.summary = (inv.a.action === 'start' && inv.a.target && watchElsewhere(inv.p,inv.c,inv.a.target)) || 'Watch ' + watch.status
      }
    }

export async function githubIssueUpdateTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "github.issue_update" | import("../contracts.ts").ExtensionToolId
      const app = inv.c.slackOperator?.github?.app
      const connect = app && !['inspect','diff'].includes(inv.a.action ?? 'inspect')
        ? (repo:string, signal:AbortSignal) => connectSlackGithub(inv.p,repo,app,signal) : inv.repositoryProvider?.connect
      const data = await updateIssue(inv.p,inv.c,inv.a,inv.signal,inv.projectResources,()=>access(inv.p,inv.c,t,inv.a),connect,undefined,inv.key)
      inv.result.data = data
      if (!inv.c.batchReview && !inv.c.slackOperator && (inv.a.action ?? 'inspect') === 'inspect' && data.status === 'open')
        rememberReviewTarget(inv.p,inv.c,data.url,('revision' in data ? data.revision : null),false,/^#/.test(inv.a.target ?? ''))
      inv.result.provenance = data.comment ? [data.comment,data.url] : [data.url]
      inv.result.summary = data.comment ? 'Comment posted · '+data.comment : 'GitHub · '+data.status+' · '+data.url
    }

export async function githubPullRequestTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "github.pull_request" | import("../contracts.ts").ExtensionToolId
      if ((inv.c.connectorOperator || inv.c.connectorPublisher) && (inv.a.action ?? 'inspect')!=='inspect') {
        if ((await repository(inv.p,inv.c,inv.a,inv.signal,inv.projectResources)).toLowerCase()!==inv.c.telegramOwnerRepository) deny()
        access(inv.p,inv.c,t)
      }
      const check = () => {
        access(inv.p,inv.c,t,inv.a)
        if (inv.a.desktopProof) {
          access(inv.p,inv.c,'desktop.verify')
          access(inv.p,inv.c,'source.read')
        }
      }
      check()
      const source = inv.a.desktopProof ? homeSource(inv.p,inv.c) : undefined
      if (source) {
        running.get(inv.key)!.source=source.id
        inv.projectResources.add(source.id)
        inv.projectResources.add('source.read')
        inv.projectResources.add('desktop.verify')
      }
      const proof = source ? desktopPublication(inv.p,inv.c,inv.a.desktopProof,source.id) : undefined
      const data=await pullRequest(inv.p,inv.c,inv.a,inv.signal,check,undefined,inv.projectResources,proof,
        (inv.a.action ?? 'inspect')==='inspect' ? undefined : buildOutput(inv.p,inv.c.run),checkpoint=>noteIssueCheckpoint(inv.p,inv.c,checkpoint))
      if (inv.c.batchReview) recordBuildReviewCheck(inv.p,inv.c,inv.a,data)
      inv.result.data=data
      if (['open','inspect','update'].includes(inv.a.action ?? 'inspect') && data.url)
        rememberReviewTarget(inv.p,inv.c,data.url,data.revision,inv.a.action==='open',true)
      if ((inv.a.action==='open' || inv.a.action==='update') && data.url) rememberAuthor(inv.p,data.url,inv.c.member)
      inv.result.provenance=[data.url || 'https://github.com/'+data.repository+'/tree/'+data.revision]
      inv.result.summary=data.url?'Pull request · '+data.url:'Inspected '+data.repository+' at '+data.base
      if (inv.a.action==='open' && data.url && !('babysitting' in data)) {
        const followed = await finishOpened(inv.p,inv.c,data.url,inv.signal,inv.projectResources).catch(error=>{
          inv.signal.throwIfAborted()
          console.error('Could not follow '+data.url+':',error instanceof Error ? error.message : error)
        })
        if (followed) inv.result.summary += followed.merging ? ' · Babysitting it, and it merges when its checks pass' : ' · Babysitting it'
      }
      if ('babysitting' in data && data.babysitting) {
        inv.result.summary += data.babysitting.care ? ' · Review-only Babysitting active' : ' · Babysitting blocked: '+data.babysitting.blocker
        if (!data.babysitting.care) inv.result.outcome = 'failed'
      }
    }

async function workspacePushTool(inv: InvokeState) {
  const { p, c, a, signal, result, projectResources, repositoryProvider, tool: t } = inv
      access(p,c,'source.read')
      const data = await pushBranch(p,c,a,signal,() => { access(p,c,t); access(p,c,'source.read'); signal.throwIfAborted() },projectResources,repositoryProvider)
      result.data = data
      result.provenance = [data.pullRequest ?? data.url]
      result.summary = (data.unchanged ? data.remoteBranch+' already points at '+data.sha.slice(0,12)+'.' : (data.created ? 'Created ' : data.forced ? 'Force-updated ' : 'Updated ')+data.repo+':'+data.remoteBranch+' at '+data.sha.slice(0,12)+'.')+(data.types ? ' '+data.types : '')+(data.pullRequest ? ' PR: '+data.pullRequest : '')
}

async function githubRunWorkflowTool(inv: InvokeState): Promise<'settled'> {
  const { p, c, a, signal, result, projectResources, repositoryProvider, tool: t } = inv
  const data = await runWorkflow(p, c, a, signal, () => { access(p,c,t); c.guard(); signal.throwIfAborted() }, projectResources, repositoryProvider)
  result.data = data
  result.provenance = data.url ? [data.url] : []
  result.summary = data.state === 'asked'
    ? 'Nothing has started. The owner sees this exact run on a card. After a yes, call again with approval=' + data.card + '.'
    : data.run
      ? 'Started run ' + data.run + '. Starting is not finishing: read its jobs before you report the result.'
      : 'GitHub accepted the start but has not listed the run yet. Find it in the workflow’s runs. Do not start it again.'
  return 'settled'
}

async function githubRepositoryTool(inv: InvokeState) {
  const { p, c, a, signal, result, projectResources, repositoryProvider } = inv
      const data = await inspectRepository(p,c,a,signal,projectResources,repositoryProvider)
      result.data = data
      result.next = data.next
      result.provenance = [data.url]
      result.summary = 'Read '+data.action+' from '+data.repository
}

async function npmTrustTool(inv: InvokeState) {
  const { p, c, a, signal, result, projectResources } = inv
      const data = await npmTrust(p,c,a,signal,projectResources)
      result.data=data
      result.summary='Read npm trusted publishers for '+data.package
      result.provenance=['https://www.npmjs.com/package/'+data.package]
}

async function githubCreateIssueTool(inv: InvokeState) {
  const { p, c, a, signal, result, projectResources, tool: t } = inv
      const data = await createIssue(p,c,a,signal,projectResources,()=>access(p,c,t,a),inv.repositoryProvider?.connect,undefined,inv.key)
      result.data = data
      result.provenance = [data.url]
      result.summary = data.number ? 'GitHub issue #' + data.number + ' · ' + data.status : 'GitHub tracker available'
}

async function githubReviewBuildTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      result.data=reportBuildReview(p,c,a)
      result.summary=a.verdict==='ready'?'Review recorded for this commit.':a.verdict==='changes'?'Changes required on this commit.':'Verification dependency recorded.'
}

export const githubHandlers = {
  'workspace.push': workspacePushTool,
  'github.repository': githubRepositoryTool,
  'github.run_workflow': githubRunWorkflowTool,
  'npm.trust': npmTrustTool,
  'github.create_issue': githubCreateIssueTool,
  'github.issue_update': githubIssueUpdateTool,
  'github.watch': githubWatchTool,
  'github.pull_request': githubPullRequestTool,
  'github.review_build': githubReviewBuildTool,
  'github.issues': projectContextTool,
} satisfies Record<string, ToolHandler>
