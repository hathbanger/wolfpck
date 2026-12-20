import type { TaskFeedHistoryItem, TaskFeedItem } from '../runtime/task-trace.ts'

const phrases: Record<string, [string, string, string]> = {
  'browser.verify': ['Checking the website', 'Checked the website', 'Website check'],
  'github.issues': ['Checking GitHub issues', 'Checked GitHub issues', 'GitHub issue check'],
  'github.repository': ['Checking GitHub', 'Checked GitHub', 'GitHub check'],
  'github.pull_request': ['Working on the pull request', 'Finished the pull request step', 'Pull request step'],
  'computer.run': ['Running a local command', 'Ran a local command', 'Local command'],
  'workspace.edit': ['Editing workspace files', 'Edited workspace files', 'Workspace edit'],
  'desktop.verify': ['Checking the desktop app', 'Checked the desktop app', 'Desktop check'],
  'source.read': ['Reading project files', 'Read project files', 'Project file read'],
  'knowledge.search': ['Searching the project library', 'Searched the project library', 'Project library search'],
  'team.consult': ['Contacting a teammate', 'Contacted a teammate', 'Teammate consultation'],
  'code.inspect': ['Inspecting the code', 'Inspected the code', 'Code inspection'],
  'pages.publish': ['Publishing the report', 'Published the report', 'Report publication'],
  'pages.list': ['Finding published reports', 'Found published reports', 'Report lookup'],
  'slack.dm': ['Sending a Slack message', 'Sent a Slack message', 'Slack message'],
  'slack.channel': ['Posting to Slack', 'Posted to Slack', 'Slack post'],
  'team.leave_message': ['Sending a teammate a message', 'Sent a teammate a message', 'Teammate message'],
  'work.swarm_read': ['Reading shared findings', 'Read shared findings', 'Shared findings read'],
  'work.swarm_post': ['Sharing a finding', 'Shared a finding', 'Shared finding'],
  'computer.chrome': ['Using Chrome', 'Used Chrome', 'Chrome action'],
}

const status: Record<string, string> = {
  queued: 'queued', waiting_for_authorization: 'awaiting authorization', failed: 'failed', denied: 'not allowed', limited: 'budget reached',
  cancelled: 'cancelled', interrupted: 'interrupted', unknown: 'unconfirmed',
  conflict: 'conflict', partial: 'partial', setup_required: 'needs setup', stale: 'superseded',
}

export function taskFeedLabel(item: TaskFeedItem): string {
  if (item.kind === 'update') return item.text
  const [active, completed, neutral] = Object.hasOwn(phrases, item.tool) ? phrases[item.tool] :
    [`Using ${item.tool}`, `Used ${item.tool}`, item.tool]
  if (item.outcome === 'running') return active + '…'
  if (item.outcome === 'ok') return completed
  return `${neutral} · ${Object.hasOwn(status, item.outcome) ? status[item.outcome] : 'unconfirmed'}`
}

export function publicReplyProgress(items: TaskFeedItem[], showCurrent = true) {
  const updates = items.flatMap(item => {
    if (item.kind !== 'update') return []
    const text = item.text.replace(/\s+/g, ' ').trim()
    return text ? [{ id: item.id, text }] : []
  })
  const latest = updates.at(-1)?.text
  // Use only the public wording. Never infer a stage, success, or outcome.
  const oneLine = latest?.replace(/^I[’']m\s+/, '').replace(/^I[’']ll\s+/, 'Next: ')
  const summary = oneLine ? oneLine[0].toUpperCase() + oneLine.slice(1) : undefined
  const max = 64
  const prefix = summary?.slice(0, max - 1) ?? ''
  const boundary = prefix.lastIndexOf(' ')
  const label = summary && summary.length > max
    ? (boundary >= max / 2 ? prefix.slice(0, boundary) : prefix).trimEnd() + '…'
    : summary
  return { updates, recent: (showCurrent ? updates.filter(item => item.text !== latest) : updates).slice(-2), label }
}

const crumbLimit = 5
const crumbLength = 90

export function breadcrumbText(text: string): string {
  const sentence = text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text
  return sentence.length > crumbLength ? sentence.slice(0, crumbLength - 1).trimEnd() + '…' : sentence
}

export function taskBreadcrumbs(items: TaskFeedItem[]): { id: string; text: string }[] {
  return items.flatMap(item => item.kind === 'update' ? [{ id: item.id, text: breadcrumbText(item.text) }] : []).slice(-crumbLimit)
}

export function orderTaskFeedHistory(items: Iterable<TaskFeedHistoryItem>) {
  return [...items].sort((a, b) => a.at - b.at || (a.kind === b.kind ? a.seq - b.seq : a.kind === 'update' ? -1 : 1))
}
