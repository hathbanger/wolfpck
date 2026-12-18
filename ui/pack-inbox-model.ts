import { githubItemLink } from '../runtime/toolkit/evidence-url.ts'
import { githubRoutine } from '../runtime/routine-kinds.ts'
import { githubHeadline, triageDigest } from './triage-digest.ts'
import type { Row } from './cards'

export type InboxItem = {
  event: string
  thread: string
  member: string
  at: number
  category: 'decision' | 'update' | 'reviewed'
  source: 'Question' | 'Approval' | 'Review' | 'Sentry' | 'GitHub' | 'Workshop' | 'Pack'
  title: string
  detail?: string
  url?: string
  issues?: {number:number;url:string}[]
}
export async function reviewInboxBatches(ids: string[], write: (batch: string[]) => Promise<unknown>) {
  for (let i = 0; i < ids.length; i += 25) await write(ids.slice(i, i + 25))
}

function byId(rows: Row[]): Map<string, Row> {
  return new Map(rows.map((row) => [row.id, row]))
}
export function packInbox(data: Row | null): InboxItem[] {
  if (!data) return []
  const cards = byId(data.cards),
    operations = byId(data.operations),
    reports = byId(data.reports),
    tasks = byId(data.tasks)
  const updates = byId(data.inboxUpdates ?? [])
  const items: InboxItem[] = []
  for (const e of data.events) {
    if (e.hidden) continue
    const task = tasks.get(e.task)
    const update = updates.get(e.id)
    if (e.kind === 'text' && update?.source === 'workshop.release') {
      items.push({event:e.id,thread:e.thread,member:e.author,at:e.at,category:update.reviewed ? 'reviewed' : 'update',
        source:'Workshop',title:update.title,detail:e.body.releaseDetail ?? e.body.text})
      continue
    }
    if (e.kind==='text' && update?.source==='pack.win') {
      items.push({event:e.id,thread:e.thread,member:e.author,at:e.at,category:update.reviewed?'reviewed':'update',
        source:'Pack',title:'Verified win',detail:e.body.text})
      continue
    }
    if (e.kind==='text' && update?.source==='github.review-ready') {
      items.push({event:e.id,thread:e.thread,member:e.author,at:e.at,category:'decision',source:'GitHub',
        title:`Ready for review · PR #${update.number}${update.title ? ' · '+update.title : ''}`,
        url:update.url,detail:`Commit ${String(e.body.reviewReadyHead ?? '').slice(0,12)} · ${e.body.reviewReadyChecks?.join(', ') || 'Current-head CI'} passed. No unresolved review threads.${e.body.reviewReadyAdvisories?.length ? ' Advisory checks: '+e.body.reviewReadyAdvisories.join(' · ') : ''}`,
        issues:(e.body.reviewReadyIssues ?? []).map((url:string)=>githubItemLink(url)).filter((issue:Row)=>issue?.kind==='Issue').map((issue:Row)=>({number:issue.number,url:issue.url}))})
      continue
    }
    if (!task) continue
    const base = { event: e.id, thread: e.thread, member: task.owner, at: e.at }
    if (e.kind === 'card' && task.state === 'waiting_for_input') {
      const c = cards.get(e.body.id)
      if (c?.state === 'pending' && !(c.scope.assignmentQuestion && (c.scope.originThread ? e.thread !== c.scope.originThread : task.parent && task.thread===e.thread)))
        items.push({
          ...base,
          category: 'decision',
          source: 'Question',
          title:
            c.kind === 'secret'
              ? 'Provide a credential'
              : c.scope.question || 'Choose an option',
        })
    } else if (e.kind === 'approval' && (task.state === 'waiting_for_approval'||operations.get(e.body.id)?.kind==='coding.edit')) {
      const o = operations.get(e.body.id)
      if (o?.state === 'pending')
        items.push({
          ...base,
          category: 'decision',
          source: 'Approval',
          title:
            o.kind==='team.assignment'?'Approve background assignment':o.kind==='coding.edit'?'Review patch to '+o.args.path:o.kind === 'grant.use'
              ? 'Review credential access'
              : o.kind === 'note.edit'
                ? 'Review edits to ' + o.args.name
                : 'Approve shared note “' + o.args.title + '”',
        })
    } else if (e.kind === 'report' && task.state === 'review_pending') {
      if (reports.get(e.body.id)?.status === 'proposed')
        items.push({
          ...base,
          category: 'decision',
          source: 'Review',
          title: 'Review a teammate’s contribution',
        })
    } else if (e.kind === 'text') {
      if (!update) continue
      const category = update.reviewed ? 'reviewed' : 'update'
      if (update.source === 'github.watch') {
        const prefix = '[#' + update.number + '](' + update.url + ') · '
        const text = String(e.body.text ?? '')
        items.push({
          ...base,
          category,
          source: 'GitHub',
          title:
            '#' + update.number + (update.title ? ' · ' + update.title : ''),
          url: update.url,
          detail: (text.startsWith(prefix)
            ? text.slice(prefix.length)
            : text
          ).replace(/\\([\\`*_\[\]<>])/g, '$1'),
        })
      } else {
        const notice = data.routineChat?.notices[e.task]
        if (!notice || notice.recoveredAt) continue
        if (update.source === githubRoutine) {
          const digest = e.body.githubDigest
          items.push({
            ...base,
            category,
            source: 'GitHub',
            title: digest ? githubHeadline(digest) : 'GitHub issue triage failed',
            detail: digest
              ? 'Checked ' +
                digest.checked +
                ' of ' +
                digest.total +
                ' open issues in ' +
                digest.repository +
                '.'
              : 'Open the check for the error and retry options.',
          })
          continue
        }
        const { count, pulls } = triageDigest(e.body) ?? {}
        items.push({
          ...base,
          category,
          source: 'Sentry',
          title:
            notice.outcome === 'failed'
              ? 'Sentry triage check failed'
              : count
                ? count +
                  ' Sentry ' +
                  (count === 1 ? 'issue' : 'issues') +
                  ' to review'
                : 'New Sentry findings',
          detail:
            notice.outcome === 'failed'
              ? 'Open the check for the error and retry options.'
              : typeof pulls === 'number'
                ? 'No explicit reference found in ' +
                  pulls +
                  ' open ' +
                  (pulls === 1 ? 'PR.' : 'PRs.')
                : undefined,
        })
      }
    }
  }
  return items.reverse().sort((a, b) => b.at - a.at)
}
