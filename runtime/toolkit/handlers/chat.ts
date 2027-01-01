import { mainChat, openedBy, ownerSinceFork, sideOfJob, signedMessages } from '../../side-origin.ts'
import type { ToolHandler } from './index.ts'
import { agentLiveMessage } from '../../live-messages.ts'
import { manageChatRoutines } from '../../chat-routines.ts'
import { listPages, pageAccessFor, pageLinks, revokePage } from '../../pages.ts'
import { slackChannelTask, slackPairedOwner } from '../../slack-channel.ts'
import { currentSlackOwnerDM } from '../../slack-dm.ts'
import { claimsSetupChange } from '../../reply-actions.ts'
import {
KitError
} from '../contracts.ts'
import { agentPageAccess,packPageAccess,publishPage } from '../../pages.ts'
import { describeAccess,effectiveAccess,openToMembers } from '../../page-access.ts'
import { requestedWolfpage } from '../../wolfpage.ts'
import { ownerReportDelivery } from '../../owner-report-page.ts'
import { broker,type InvokeState } from '../host.ts'

export async function pagesPublishTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      try {
        const page = inv.p.tx(() => {
          inv.c.guard()
          const task = inv.p.rows("select t.id,t.root,t.thread,t.owner from tasks t join segments s on s.task=t.id where s.id=?", inv.c.run)[0]
          const side = task && sideOfJob(inv.p, task)
          const reportSource = side?.kind === 'work' ? openedBy(inv.p, task) : task
          const report = reportSource && !inv.c.externalConversation
            ? ownerReportDelivery(inv.p,{ id:reportSource.id,root:reportSource.root,thread:reportSource.thread,owner:reportSource.owner }) : undefined
          if (task && requestedWolfpage(inv.p,{id:task.id,root:task.root,thread:task.thread,owner:task.owner}))
            throw new KitError('denied','Return the requested Wolfpage as final Markdown. The host saves it privately.')
          const { audience, ...body } = inv.a
          const requested = agentPageAccess(inv.p, audience)
          const privateQuest = side?.kind === 'work' && inv.p.rows(mainChat, side.parent, side.member).length > 0
          const access = (report || privateQuest) && report?.format !== 'public' && effectiveAccess(requested, packPageAccess(inv.p)).mode === 'link'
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
      const pages = listPages(p, a.mine ? c.member : undefined, a.limit ?? 20, a.before)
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

async function pagesAccessTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  const task = p.rows('select t.* from tasks t join segments s on s.task=t.id where s.id=?', c.run)[0]
  if (c.slackOwnerDM && !currentSlackOwnerDM(p, c.slackOwnerDM)) throw new KitError('denied', 'The Slack owner pairing changed. Ask again.')
  if (!task || task.parent) throw new KitError('denied', 'Only the agent the owner asked can use Page access.')
  const channel = c.externalConversation && !c.slackOwnerDM ? slackChannelTask(p, task.root) : undefined
  const messages: string[] = channel ? (channel.task === task.id && slackPairedOwner(p, channel.scope) ? [channel.text] : [])
    : signedMessages(p, task, true).map(({ body }) => String(JSON.parse(body).text ?? ''))
  // In a side session, whatever the owner wrote in either chat since can take the request back.
  const side = messages.length ? sideOfJob(p, task) : undefined
  if (side) messages.push(...ownerSinceFork(p, side).filter((text) => !messages.includes(text)))
  if (!messages.length) throw new KitError('denied', 'Page access needs a direct request from the owner.')
  if (!broker) throw new KitError('setup_required', 'Page sign-in is unavailable.')
  const token = String(a.page).match(/[a-f0-9]{48}(?![a-f0-9])/)![0]
  const page = p.rows("select title,json_extract(body,'$.confidential') confidential from pages where token=? and revoked is null", token)[0]
  if (!page) throw new KitError('failed', 'This Pack did not publish that Page, or it was taken down. The Pack that published it can check it.')
  if (a.action === 'approve' && !a.request) throw new KitError('failed', 'Check the Page first, then approve with the request it lists.')
  const said = messages.map((text) => text.replace(/^\s*(?:>>>|&gt;&gt;&gt;)[\s\S]*/m, '').replace(/^\s*(?:>|&gt;).*$/gm, '')).join('\n').slice(0, 40_000)
  c.guard()
  const answer = await broker('pageAccess', { pack: p.id, page: token, action: a.action, request: a.request, said, shared: !!channel }, inv.signal)
  if (answer.failure) throw new KitError('failed', answer.failure)
  const current = pageAccessFor(p, token)
  const opensFor = current.mode === 'link' ? 'Public: anyone with the link.' :
    page.confidential ? 'Confidential: only people added by name. Being in the Pack is not enough.' :
    openToMembers(current, page.confidential) ? 'Everyone in the Pack, plus anyone added by name.' : 'Only people added by name.'
  result.data = { url: pageLinks(token).url, opensFor, waiting: answer.waiting, ...(answer.approved && { approved: answer.approved }) }
  result.summary = answer.approved ? `${answer.approved} can open the Page now.` :
    `${opensFor} ${answer.waiting.length ? `Waiting: ${answer.waiting.map((r: { who: string }) => r.who).join(', ')}.` : 'Nobody is waiting.'}`
}

export const chatHandlers = {
  'chat.live_message': chatLiveMessageTool,
  'pages.publish': pagesPublishTool,
  'pages.list': pagesListTool,
  'pages.unpublish': async ({p,c,a,result}) => {
    p.tx(() => {
      c.guard()
      const message = p.rows(`select json_extract(e.body,'$.text') text,json_extract(e.body,'$.peopleOwner') signed from segments s
        join tasks t on t.id=s.task join events e on e.task=t.id and e.thread=t.thread
        where s.id=? and t.thread=? and t.owner=? and t.parent is null and e.author='owner' and e.kind='text' order by e.rowid desc limit 1`,c.run,c.session,c.member)[0]
      if(message?.signed !== 1 || String(message.text).trim().toLowerCase() !== 'unpublish page '+a.token)
        throw new KitError('denied','The owner must request this exact Page in a direct message: Unpublish Page TOKEN.')
      if(!revokePage(p,a.token)) throw new KitError('failed','This Pack has no active Page with that token.')
      result.data={token:a.token,unpublished:true};result.summary='Page unpublished.'
    })
  },
  'pages.access': pagesAccessTool,
  'chat.suggest_actions': chatSuggestActionsTool,
  'routine.chat': routineChatTool,
} satisfies Record<string, ToolHandler>
