import { claimsSetupChange } from '../../reply-actions.ts'
import {
  KitError,
  type ToolId,
} from '../contracts.ts'
import { agentPageAccess, packPageAccess, publishPage } from '../../pages.ts'
import { describeAccess, effectiveAccess } from '../../page-access.ts'
import { requestedWolfpage } from '../../wolfpage.ts'
import { ownerReportDelivery } from '../../owner-report-page.ts'
import { type InvokeState } from '../host.ts'

export async function pagesPublishTool(inv: InvokeState, t: ToolId): Promise<void> {
      try {
        const page = inv.p.tx(() => {
          inv.c.guard()
          const task = inv.p.rows("select t.id,t.root,t.thread,t.owner from tasks t join segments s on s.task=t.id where s.id=?", inv.c.run)[0]
          const report = task && !inv.c.externalConversation
            ? ownerReportDelivery(inv.p,{ id:task.id,root:task.root,thread:task.thread,owner:task.owner }) : undefined
          if (task && requestedWolfpage(inv.p,{id:task.id,root:task.root,thread:task.thread,owner:task.owner}))
            throw new KitError('denied','Return the requested Wolfpage as final Markdown. The host saves it privately.')
          const { audience, ...body } = inv.a
          const requested = agentPageAccess(inv.p, audience)
          const access = report && report.format !== 'public' && effectiveAccess(requested, packPageAccess(inv.p)).mode === 'link'
            ? { mode: 'signed-in' as const, allow: [] } : requested
          return publishPage(inv.p, inv.c.member, task?.id ?? null, body, access)
        })
        inv.result.data = page
        const leadershipDelivery = inv.p.rows(`select 1 from segments s join chat_routine_ticks x on x.task=s.task
          join routine_leadership_reports r on r.routine=x.routine and r.enabled=1
          where s.id=? and x.slot>=r.first_slot`,inv.c.run).length
        inv.result.summary = 'Page published: ' + page.url + ' · ' + describeAccess(page.access) + (leadershipDelivery
          ? ' · Wolfpack will deliver this report to the Pack Alpha and Chief automatically. No additional handoff is needed.' : '')
        inv.result.provenance = [page.url]
      } catch (e) {
        if (e instanceof KitError) throw e
        throw new KitError('failed', e instanceof Error ? e.message : 'The page could not be published.')
      }
    }

export async function chatSuggestActionsTool(inv: InvokeState, t: ToolId): Promise<void> {
      const options = [...new Set<string>(inv.a.options)]
      if (inv.a.blocked && options.some(claimsSetupChange))
        throw new KitError('failed','Offer a request you can perform or verify. A reply button sends text and cannot confirm that the owner changed the setup.')
      if (inv.a.labels && inv.a.labels.length !== inv.a.options.length)
        throw new KitError('failed', 'Supply one label for each option.')
      const labels = inv.a.labels
        ? Object.fromEntries(inv.a.options.map((option: string, index: number) => [option, inv.a.labels[index]]))
        : null
      inv.p.run("update segments set manifest=json_set(manifest,'$.replyOptions',json(?),'$.replyBlocked',json(?),'$.replyLabels',json(?)) where id=? and thread=?",
        JSON.stringify(options),JSON.stringify(inv.a.blocked === true),JSON.stringify(labels),inv.c.run,inv.c.session)
      inv.result.data = {options}
      inv.result.summary = 'Next actions ready for this reply'
    }
