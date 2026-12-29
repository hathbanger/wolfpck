import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { githubItemLink } from '../runtime/toolkit/evidence-url.ts'
import { githubRoutine } from '../runtime/routine-kinds.ts'
import { githubHeadline, triageDigest } from './triage-digest.ts'
import type { Row } from './cards'
import type { PackNotificationItem } from '../runtime/pack-inbox.ts'

type Notification = { tone: 'win' | 'blocker' | 'retry'; nextStep?: string }
const routineBlocker: Notification = { tone: 'blocker', nextStep: 'Open the update in chat for the error and retry options.' }

function watchNotification(notice: unknown): Notification | undefined {
  switch (notice) {
    case 'merged': return { tone: 'win' }
    case 'retry': return { tone: 'retry' }
    case 'checks': return { tone: 'blocker', nextStep: 'Open the PR to see which checks failed and what to fix.' }
    case 'review': return { tone: 'blocker', nextStep: 'Open the PR to review the requested changes.' }
    case 'conflict': return { tone: 'blocker', nextStep: 'Open the PR to see which conflicts need resolving.' }
    case 'stopped': return { tone: 'blocker', nextStep: 'Open the update in chat to see why monitoring stopped.' }
  }
}

export function desktopNotificationUpdates(unread: readonly PackNotificationItem[], details: ReadonlyMap<string, InboxItem>) {
  const rank = { win: 0, blocker: 1, update: 2, retry: 3 }
  const priority = (item: PackNotificationItem) => rank[details.get(item.id)?.notification?.tone ?? 'update']
  return [...unread].sort((a, b) => priority(a) - priority(b))
}

export type InboxQuestion = { id: string; version: number; choices: { label: string; answer: string }[] }

export type InboxItem = {
  event: string
  thread: string
  member: string
  at: number
  category: 'decision' | 'update' | 'reviewed'
  source: 'Question' | 'Approval' | 'Review' | 'Sentry' | 'GitHub' | 'Workshop' | 'Pack'
  title: string
  detail?: string
  question?: InboxQuestion
  notification?: Notification
  url?: string
  issues?: {number:number;url:string}[]
}
export async function reviewInboxBatches(ids: string[], write: (batch: string[]) => Promise<unknown>) {
  for (let i = 0; i < ids.length; i += 25) await write(ids.slice(i, i + 25))
}

function inlineQuestion(card: Row): InboxQuestion | undefined {
  const { answers, answerLabels } = card.scope
  if (card.kind !== 'input' || !Number.isInteger(card.version) || !Array.isArray(answers) ||
      answers.length < 1 || answers.length > 3 || !answers.every(answer => typeof answer === 'string' && answer.trim()) ||
      new Set(answers).size !== answers.length) return undefined
  const labeled = Array.isArray(answerLabels) && answerLabels.length === answers.length &&
    answerLabels.every(label => typeof label === 'string' && label.trim()) && new Set(answerLabels).size === answerLabels.length
  return { id: card.id, version: card.version, choices: answers.map((answer, index) => ({
    answer, label: labeled ? answerLabels[index] : answer,
  })) }
}

function byId(rows: Row[]): Map<string, Row> {
  return new Map(rows.map((row) => [row.id, row]))
}
export function packInbox(data: PackSnapshotView | null): InboxItem[] {
  if (!data) return []
  const cards = byId(data.cards),
    operations = byId(data.operations),
    reports = byId(data.reports),
    tasks = byId(data.tasks)
  const updates = byId(data.inboxUpdates ?? [])
  const items: InboxItem[] = []
  for (const e of data.events) {
    if (e.hidden) continue
    const task = tasks.get(e.task!)
    const update = updates.get(e.id)
    if (e.kind === 'text' && update?.source === 'workshop.release') {
      items.push({event:e.id,thread:e.thread,member:e.author,at:e.at,category:update.reviewed ? 'reviewed' : 'update',
        source:'Workshop',title:update.title,detail:e.body.releaseDetail ?? e.body.text})
      continue
    }
    if (e.kind==='text' && update?.source==='pack.win') {
      items.push({event:e.id,thread:e.thread,member:e.author,at:e.at,category:update.reviewed?'reviewed':'update',
        source:'Pack',title:'Verified win',detail:e.body.text,notification:{tone:'win'}})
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
    const base = { event: e.id, thread: e.thread, member: e.body.routedBuildQuestion ? e.author : task.owner, at: e.at }
    if (e.kind === 'card') {
      const c = cards.get(e.body.id)
      const open = task.state === 'waiting_for_input' || c?.scope.assignmentQuestion && !['completed','cancelled','failed'].includes(task.state)
      if (open && c?.state === 'pending' && !(c.scope.assignmentQuestion && (c.scope.originThread ? e.thread !== c.scope.originThread : task.parent && task.thread===e.thread))) {
        const question = inlineQuestion(c)
        items.push({
          ...base,
          category: 'decision',
          source: 'Question',
          title:
            c.kind === 'secret'
              ? 'Provide a credential'
              : c.scope.question || 'Choose an option',
          ...(question && { question, detail: c.scope.context }),
        })
      }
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
          notification: watchNotification(e.body.watchNotice),
          detail: (text.startsWith(prefix)
            ? text.slice(prefix.length)
            : text
          ).replace(/\\([\\`*_\[\]<>])/g, '$1'),
        })
      } else {
        const notice = data.routineChat?.notices[e.task!]
        if (!notice || notice.recoveredAt) continue
        if (update.source === githubRoutine) {
          const digest = e.body.githubDigest
          items.push({
            ...base,
            category,
            source: 'GitHub',
            title: digest ? githubHeadline(digest) : 'GitHub issue triage failed',
            notification: notice.outcome === 'failed' ? routineBlocker : undefined,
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
          notification: notice.outcome === 'failed' ? routineBlocker : undefined,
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
