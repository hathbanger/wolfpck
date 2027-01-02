import { notificationAuthor } from './notification-author.ts'
import type { Pack } from './store.ts'
import { pendingDecisions, type PackNotificationItem } from './pack-inbox.ts'
import { answerNotice, directAnswer, replyNeedsNeutralPush } from './answer-notifications.ts'

// Read the pending card prompt, never the serialized choices or operation scope.
function decisionContext(p: Pack, item: PackNotificationItem) {
  const row = p.rows(`select t.display_title topic,a.name agent,c.kind cardKind,
    case when c.kind='input' and json_type(c.scope,'$.question')='text' then json_extract(c.scope,'$.question') end prompt,
    json_extract(e.body,'$.watchPullRequest.number') prNumber,json_extract(e.body,'$.watchPullRequest.title') prTitle,
    json_extract(e.body,'$.segment') segment
    from events e join tasks t on t.id=e.task left join active_agents a on a.id=e.author
    left join cards c on e.kind='card' and c.id=json_extract(e.body,'$.id') and c.task=t.id
    where e.id=? and e.thread=? and not expired_task(t.id)
      and not context_expired(json_extract(e.body,'$.segment'))`, item.id, item.thread)[0]
  if (!row) return
  if (item.kind==='review') return {kind:'pull-request',number:row.prNumber,topic:row.prTitle,state:'ready'}
  const kind = item.kind==='approval' ? 'approval' : item.kind==='report' ? 'review' : row.cardKind==='input' ? 'question' : 'decision'
  return {kind,topic:row.topic,agent:row.agent,prompt:row.prompt}
}

// Start at the current end of each Pack's log. Opening an existing Pack or
// restarting the desktop should never announce its chat history.
export function desktopMessages() {
  const cursors = new WeakMap<Pack, number>()
  const latest = (p: Pack) => Number(p.one('select coalesce(max(rowid),0) n from events').n)
  function watch(p: Pack) {
    if (!cursors.has(p)) cursors.set(p, latest(p))
  }
  function collect(p: Pack, reportEvents = new Set<string>()) {
    const after = cursors.get(p)
    const end = latest(p)
    if (after === undefined || after === end) return []
    const rows = p.rows(
      `select e.id event,e.thread,e.task,e.author,h.peer,a.name agent,a.portrait_index,a.color,a.pattern,a.glasses,a.avatar,(select name from pack) packName,
              json_extract(e.body,'$.text') text, json_extract(e.body,'$.acknowledgment') acknowledgment,
              json_extract(e.body,'$.pageReportNotification') pageReport, json_extract(e.body,'$.routinePageReport.token') routineReport,
              json_extract(e.body,'$.ownerPage') ownerPage, json_extract(e.body,'$.pageAccessRequest') accessRequest,
              json_extract(e.body,'$.watchPullRequest.number') prNumber,json_extract(e.body,'$.watchPullRequest.title') prTitle,
              json_extract(e.body,'$.watchPullRequest.state') prState,t.display_title taskTitle,
              e.rowid,w.origin,json_extract(e.body,'$.conversationTurn') turn,
              case when e.kind='text' and t.state in ('completed','blocked') and not exists (
                select 1 from events later where later.task=e.task and later.thread=e.thread and later.author=e.author
                  and later.kind='text' and later.rowid>e.rowid and json_extract(later.body,'$.acknowledgment') is not 1
                  and not exists(select 1 from hidden_messages x where x.event=later.id)
              ) then t.state end taskOutcome,
              not expired_task(e.task) and not context_expired(json_extract(e.body,'$.segment')) copyAllowed
       from events e join app_threads h on h.id=e.thread
       join active_agents a on a.id=e.author
       left join tasks t on t.id=e.task and t.thread=e.thread and t.owner=e.author and t.parent is null
       left join conversation_work w on w.task=t.id and w.thread=e.thread
       where e.rowid>? and e.rowid<=? and (
           (e.kind='text' and h.peer is null and (a.id=h.owner or exists(select 1 from groups g,json_each(g.members) m where g.id=h.id and m.value=a.id)))
           or e.kind='taught_catch'
           or (e.kind='card' and coalesce(json_extract(e.body,'$.notifyOwner'), json_extract(e.body,'$.ownerQuestion')=1 and h.peer is null)=1))
         and json_type(e.body,'$.text')='text'
         and json_extract(e.body,'$.forwardedFrom') is null
         and json_extract(e.body,'$.heldReceipt') is null
         and json_extract(e.body,'$.appBuild') is null
         and (e.kind!='text' or (json_extract(e.body,'$.skillRelease') is null and json_extract(e.body,'$.auditReport') is null)
           or json_extract(e.body,'$.requestedAuditChange')=1
           or json_extract(e.body,'$.workshopWin') is not null or json_extract(e.body,'$.pageAccessRequest') is not null)
         and coalesce(json_extract(e.body,'$.lane'),'')<>'operator'
         and not exists(select 1 from issue_build_chat b where b.task=e.task)
         and (e.kind!='text' or json_extract(e.body,'$.issueBatchWin')=1 or not exists(
           select 1 from serial_issue_batches serial join issue_batch_items item on item.batch=serial.batch
           left join issue_batch_assists assist on assist.batch=item.batch and assist.url=item.url
           where e.task in (serial.batch,item.worker,assist.task)
           union all select 1 from issue_batch_reviews where task=e.task
           union all select 1 from issue_batch_repairs where task=e.task))
         and not exists(select 1 from hidden_messages m where m.event=e.id)
       order by e.rowid`,
      after, end,
    )
    const attention = new Map(pendingDecisions(p, { after, end }).map(item => [item.id, item]))
    const reportReceipts = p.rows("select 1 from sqlite_master where type='table' and name='report_push_notified'").length>0
    const notices: (Record<string, unknown> & { title: string; body: string })[] = rows.flatMap(r => {
      const preview = r.text.replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
        .replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim()
      if (!preview) return []
      const chars = Array.from(preview)
      const decision = attention.get(r.event)
      const needsAttention = attention.delete(r.event) || !!r.accessRequest
      const containsPublication = reportReceipts && [...r.text.matchAll(/\/p\/([a-f0-9]{48})(?![a-f0-9])/g)].some(([,token]) =>
        p.rows('select 1 from pages join report_push_notified using(token) where token=? and member=? and task is ? and revoked is null',token,r.author,r.task).length>0)
      const ownerPage = reportReceipts && r.ownerPage && p.rows('select 1 from report_push_notified where token=?',r.ownerPage).length>0
      const report = reportEvents.has(r.event) || !!r.pageReport || !!r.routineReport || containsPublication || ownerPage
      const direct = !report && !needsAttention ? directAnswer(p,r.thread,r.event) : undefined
      const answer = direct && answerNotice(direct)
      const iosPushContext = !r.copyAllowed || r.acknowledgment === 1 || r.peer != null || report && !needsAttention ? undefined : decision ? decisionContext(p,decision) :
        r.accessRequest ? {kind:'page-access'} : r.prNumber ? {kind:'pull-request',number:r.prNumber,topic:r.prTitle,state:r.prState} :
        (!r.task && !r.turn && !r.origin || !replyNeedsNeutralPush(p,r.thread,r))
          ? r.taskOutcome ? {kind:r.taskOutcome,topic:r.taskTitle} : {kind:'reply',agent:r.agent}
          : undefined
      return [{ pack: p.id, thread: r.thread, event: r.event, title: r.agent + ' · ' + r.packName,
        ...(needsAttention ? { attention: true } : {}),
        ...(iosPushContext && {iosPushContext}),
        ...(answer && {answer:answer.answer,answerMode:answer.answerMode}),
        ...(r.acknowledgment === 1 || r.peer != null || report && !needsAttention ? { push: false } : {}),
        sender: { member: r.author, name: r.agent, portrait_index: r.portrait_index, color: r.color, pattern: r.pattern, glasses: r.glasses, avatar: r.avatar },
        body: chars.length > 160 ? chars.slice(0, 159).join('').trimEnd() + '…' : preview }]
    })
    for (const decision of attention.values()) {
      const {id,thread} = decision
      const iosPushContext = decisionContext(p,decision)
      notices.push({ pack: p.id, thread, event: id, attention: true, pushOnly: true,
        ...(iosPushContext && {iosPushContext}),
        sender: notificationAuthor(p,thread,id),
        title: 'Wolfpack', body: 'A decision needs your attention.' })
    }
    cursors.set(p, end)
    return notices
  }
  return { watch, collect }
}
