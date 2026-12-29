import { checkAccessPolicy } from '../host.ts'
import { packTools, toolAudience } from '../contracts.ts'
import { toolGrantDenial } from '../access.ts'
import { readPlugins } from '../../workshop/permission-routes.ts'
import { broker } from '../host.ts'
import type { ToolHandler } from './index.ts'
import { improveMiniapp } from '../../workshop/miniapps.ts'
import { operationalActivity } from '../../workshop/operational-feed.ts'
import { permissionCaseTool } from '../../workshop/permissions-cases.ts'
import { recordModelEvaluation } from '../../workshop/model-evaluations.ts'
import { workshopModelMetrics } from '../../workshop/model-advisor.ts'
import { wolfHealth } from '../../workshop/steward.ts'
import { toolkitCommand } from '../host.ts'
import { clipSummary } from '../../extensions/registry.ts'
import { workshopPack } from '../../workshop/workspace.ts'
import { githubItemLink } from '../evidence-url.ts'
import { listBuilders } from '../../issue-builder-view.ts'
import { retryIssueBuild } from '../../issue-batches.ts'
import {
scrub,
KitError,
type Row
} from '../contracts.ts'
import { outsideReaders } from '../outside-readers.ts'
import { workshopAgents } from '../../workshop/every-pack.ts'
import { access,therapyAsk,type InvokeState } from '../host.ts'

export async function workshopOnboardTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const { inspectExisting, onboardBuild, onboardHomebase } = await import('../../workshop/onboarding.ts')
      const { recordWorkshopBuild } = await import('../../workshop/alpha.ts')
      if (inv.a.action === 'homebase') {
        if (!inv.a.prd) throw new KitError('failed','Include the approved PRD.')
        const made = onboardHomebase(inv.a.product,inv.a.prd)
        inv.result.data = made
        inv.result.summary = (made.created ? 'Created ' : 'Already created ') + made.homebase + ' with PRD.md.'
      } else if (inv.a.action === 'existing') {
        if (!inv.a.homebase) throw new KitError('failed','Include the project folder’s absolute path.')
        try { inv.result.data = inspectExisting(inv.a.homebase) }
        catch (e) { throw new KitError('failed',(e as Error).message) }
        inv.result.summary = 'Read the existing project at ' + inv.a.homebase + '.'
      } else {
        if (!inv.a.homebase || !inv.a.crew) throw new KitError('failed','Include the homebase and the approved crew.')
        const binding = JSON.parse(inv.p.one('select t.binding from workshop_alpha a join threads t on t.id=a.thread').binding)
        const { portableRecoveryPolicy } = await import('../../subscription-recovery.ts')
        const recovery = portableRecoveryPolicy(inv.p, inv.c.member, binding)
        const built = await onboardBuild({product:inv.a.product,homebase:inv.a.homebase,crew:inv.a.crew,binding,brief:inv.a.prd,recovery})
        recordWorkshopBuild(inv.p, built.pack, built.group)
        inv.result.data = built
        inv.result.summary = 'Created the '+inv.a.product+' Pack with '+inv.a.crew.length+' agents and started their Build group chat.'
      }
    }

export async function buildersRetryTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const issue = githubItemLink(inv.a.issue)
      if (issue?.kind !== 'Issue') throw new KitError('failed','Use a full GitHub issue URL.')
      const accepted = retryIssueBuild(inv.p,inv.a.batch,issue.url,{
        lead:inv.c.member, thread:inv.c.session, previousBuild:inv.a.build, guidance:scrub(inv.a.guidance), resumeDraft:inv.a.resumeDraft,
      })
      if (!accepted) throw new KitError('stale','This is no longer the held build. Read the current Builders row.')
      inv.result.data={issue:issue.url,batch:inv.a.batch,previousBuild:inv.a.build,...(inv.a.resumeDraft && {resumedBuild:inv.a.build})}
      inv.result.summary=inv.a.resumeDraft ? 'Queued the original build with its saved PR draft and recovery guidance.'
        : 'Queued a fresh GitHub preflight for the held build and saved the recovery guidance.'
    }

export async function buildersListTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      let source = inv.p
      if (inv.a.pack && inv.a.pack !== inv.p.id && inv.a.pack.toLowerCase() !== inv.p.one('select name from pack').name.toLowerCase()) {
        access(inv.p,inv.c,'workshop.activity')
        const matches = inv.p.rows('select pack from dexter_sources').map(({pack})=>workshopPack(inv.p,pack))
          .filter(connected=>connected && (connected.id===inv.a.pack || connected.one('select name from pack').name.toLowerCase()===inv.a.pack.toLowerCase()))
        if (matches.length!==1)
          throw new KitError('denied','Choose one connected Pack subscribed to Workshop. Use its Pack ID if names are duplicated.')
        source = matches[0]!
        if (source.rows("select 1 from kit_disabled where tool='builders.list'").length)
          throw new KitError('denied','Builders access is disabled in the source Pack.')
      }
      const issue = inv.a.issue && githubItemLink(inv.a.issue)
      if (inv.a.issue && issue?.kind !== 'Issue') throw new KitError('failed','Use a full GitHub issue URL.')
      const view = listBuilders(source,{state:inv.a.state,offset:inv.a.offset,limit:inv.a.limit,issue:issue?.url})
      inv.result.data=view
      inv.result.next=view.next
      inv.result.summary='Read '+view.rows.length+' of '+view.total+' Builders rows in '+view.pack.name+'.'
    }

export async function appsTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const {agentApps}=await import('../../apps/runtime.ts')
      try{inv.result.data=await agentApps(inv.p,inv.c,t,inv.a,inv.signal)}catch(e){if(e instanceof KitError)throw e;throw new KitError('failed',scrub(String((e as Error).message)).slice(0,1500))}
      inv.result.summary='Pack apps · '+(inv.a.action||inv.a.tool||'Catalog')
      if (t === 'apps.invoke' && inv.a.app === 'babysitting' && inv.a.tool === 'babysit') {
        const {value} = inv.result.data as Row
        const item = githubItemLink(value.url)
        if (item) {
          const status = value.managed && value.status === 'watching' ? 'babysitting' : value.status
          inv.result.summary = value.watcher+' · '+status+' · '+item.kind+' #'+item.number
          inv.result.provenance = [value.url]
        }
      }
    }

async function workshopActivityTool(inv: InvokeState) {
  const { p, a, result } = inv
      if (a.after!==undefined && !a.pack) throw new KitError('failed','Choose a Pack to resume its sequence.')
      result.data=operationalActivity(p,a.pack,a.after)
      result.summary='Read subscribed Pack activity.'
}

async function workshopModelEvaluationTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      const task=p.one('select task from segments where id=? and thread=?',c.run,c.session).task
      result.data=recordModelEvaluation(p,task,a,undefined,c.run)
      result.summary='Recorded matching model acceptance and cost observations for Command Center.'
}

// A guest can join after this run's access was worked out.
function insideOnly({ p, c }: InvokeState) {
  if (outsideReaders(p, c.root))
    throw new KitError('denied', 'People outside the Pack can read this work, so other Packs stay out of it.', 'context')
}

async function workshopModelMetricsTool(inv: InvokeState) {
  const { p, a, result } = inv
      insideOnly(inv)
      result.data = workshopModelMetrics(p,a)
      result.summary = 'Read aggregate model performance cohorts from authorized Packs.'
}

async function workshopAgentsTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = await workshopAgents(p, c, a, therapyAsk)
  result.summary =
    a.action === 'ask'
      ? `Sent to ${(result.data as Row).agent} in ${(result.data as Row).pack}. You get the reply in your chat when it settles; do not poll.`
      : a.action === 'tune_submit'
        ? 'Applied. The change passed every rehearsal, is being watched, and can be undone with action=undo.'
        : 'Read or updated agents across Packs.'
}

async function wolfHealthTool(inv: InvokeState) {
  const { p, a, result } = inv
      insideOnly(inv)
      result.data = await wolfHealth(p,a)
      result.summary = 'Read agent health from authorized Packs.'
}

async function workshopPermissionsTool(inv: InvokeState) {
  const { p, c, a, signal, result } = inv
  if (c.permissionsRole==='observer' && a.action==='inspect') {
    const resource=packTools(p).find(([id])=>id===a.resource)?.[0]
    if (!resource || Object.keys(a).some(key=>key!=='action' && key!=='resource'))
      throw new KitError('denied','To check your own access, send only action=inspect and resource=<exact tool ID from this Pack>. Omit pack, member and request. No access changed.','context')
    // Check the actual invocation policy locally. No brief, participants or case leave this Pack.
    try {
      checkAccessPolicy(p,c,resource)
      result.data={resource,enabled:true}
    } catch (error) {
      if (!(error instanceof KitError) || error.outcome!=='denied') throw error
      result.data={resource,enabled:false,reason:toolGrantDenial(p,resource,toolAudience(c,resource)) ?? error.reason ?? 'context'}
    }
    result.summary='Checked the tool grant for this assignment. No permission changed.'
    return
  }
  result.data=await permissionCaseTool(p,c,a,(target,input)=>toolkitCommand(target,'toolkitAccess',input),broker,signal)
  const text=(result.data as Row)?.text
  result.summary=clipSummary(typeof text==='string' ? text : 'Read or updated the tracked Workshop permission case. Check the returned repair and delivery evidence.')
}

async function appsImproveTool(inv: InvokeState) {
  const { p, c, a, signal, result } = inv
      result.data=await improveMiniapp(p,c,a,signal)
      result.summary=a.action==='inspect'?'Read the reviewed miniapp.':'Published the verified miniapp update.'
}

async function pluginReadTool(inv: InvokeState) {
  const { p, c, signal, result } = inv,
    t = inv.tool as Parameters<typeof readPlugins>[1]
  const grant = (inv.pluginGrant = c.pluginRead?.(t))
  if (!grant) throw new KitError('denied', 'Ask Latch to check the selected read permission.', 'grant')
  const data = await readPlugins(p, t)
  signal.throwIfAborted()
  access(p, c, t)
  if (c.pluginRead?.(t) !== grant)
    throw new KitError('stale', 'The owner replaced this permission. Retry the read.')
  result.data = data
  result.summary = 'Read ' + data.plugins.length + ' live entries from ' + t + '.'
}

export const workshopHandlers = {
  'workshop.onboard': workshopOnboardTool,
  'workshop.activity': workshopActivityTool,
  'workshop.model_evaluation': workshopModelEvaluationTool,
  'workshop.model_metrics': workshopModelMetricsTool,
  'workshop.wolf_health': wolfHealthTool,
  'workshop.agents': workshopAgentsTool,
  'workshop.plugin_catalog': pluginReadTool,
  'workshop.plugin_inventory': pluginReadTool,
  'workshop.permissions': workshopPermissionsTool,
  'builders.list': buildersListTool,
  'builders.retry': buildersRetryTool,
  'apps.improve': appsImproveTool,
  'apps.list': appsTool,
  'apps.author': appsTool,
  'apps.invoke': appsTool,
} satisfies Record<string, ToolHandler>
