import { workshopPack } from '../../workshop/workspace.ts'
import { githubItemLink } from '../evidence-url.ts'
import { listBuilders } from '../../issue-builder-view.ts'
import { retryIssueBuild } from '../../issue-batches.ts'
import {
  scrub,
  KitError,
  type Row,
  type ToolId,
} from '../contracts.ts'
import { access, type InvokeState } from '../host.ts'

export async function workshopOnboardTool(inv: InvokeState, t: ToolId): Promise<void> {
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
        const built = await onboardBuild({product:inv.a.product,homebase:inv.a.homebase,crew:inv.a.crew,binding,brief:inv.a.prd})
        recordWorkshopBuild(inv.p, built.pack, built.group)
        inv.result.data = built
        inv.result.summary = 'Created the '+inv.a.product+' Pack with '+inv.a.crew.length+' agents and started their Build group chat.'
      }
    }

export async function buildersRetryTool(inv: InvokeState, t: ToolId): Promise<void> {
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

export async function buildersListTool(inv: InvokeState, t: ToolId): Promise<void> {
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

export async function appsTool(inv: InvokeState, t: ToolId): Promise<void> {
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
