import type { ToolHandler } from './index.ts'
import { agentLiveMessage } from '../../live-messages.ts'
import { manageChatRoutines } from '../../chat-routines.ts'
import { listPages } from '../../pages.ts'
import { claimsSetupChange } from '../../reply-actions.ts'
import {
KitError
} from '../contracts.ts'
import { agentPageAccess,packPageAccess,publishPage } from '../../pages.ts'
import { describeAccess,effectiveAccess } from '../../page-access.ts'
import { requestedWolfpage } from '../../wolfpage.ts'
import { ownerReportDelivery } from '../../owner-report-page.ts'
import { type InvokeState } from '../host.ts'

export async function pagesPublishTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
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
        inv.result.summary = 'Page published: ' + page.url + ' · ' + describeAccess(page.access, page.members) + (leadershipDelivery
          ? ' · Wolfpack will deliver this report to the Pack Alpha and Chief automatically. No additional handoff is needed.' : '')
        inv.result.provenance = [page.url]
      } catch (e) {
        if (e instanceof KitError) throw e
        throw new KitError('failed', e instanceof Error ? e.message : 'The page could not be published.')
      }
    }

export async function chatSuggestActionsTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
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

async function chatLiveMessageTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      const task = p.rows(`select t.id from segments s join tasks t on t.id=s.task
        where s.id=? and s.thread=? and t.thread=? and t.owner=? and t.root=?`,c.run,c.session,c.session,c.member,c.root)[0]?.id
      result.data = agentLiveMessage(p, c.session, c.member, a, c.audience,task)
      result.summary = 'Live message operation completed.'
}

async function pagesListTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      const pages = listPages(p, a.mine ? c.member : undefined, a.limit ?? 20)
      result.data = { pages }
      result.summary = pages.length + ' published pages'
}

async function routineChatTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      const data=manageChatRoutines(p,c,a)
      result.data=data
      const r=data.routines[0]
      result.summary=a.action==='list' ? data.routines.length+' chat routines' : a.action==='stop' ? 'Routine stopped' :
        r.status==='scheduled' ? 'Scheduled every '+r.everyMinutes+' minutes'+(r.occurrences?' for '+r.occurrences+' occurrences':'')+'. Next due '+new Date(r.nextAt).toISOString()+'. Wolfpack must be running.' : 'This routine has already '+r.status+'.'
}

export const chatHandlers = {
  'chat.live_message': chatLiveMessageTool,
  'pages.publish': pagesPublishTool,
  'pages.list': pagesListTool,
  'chat.suggest_actions': chatSuggestActionsTool,
  'routine.chat': routineChatTool,
} satisfies Record<string, ToolHandler>
