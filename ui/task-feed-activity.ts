import type { TaskFeedHistoryItem, TaskFeedItem } from '../runtime/task-trace.ts'
import { toolLabels } from '../runtime/tool-labels.ts'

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
  'pages.access': ['Checking Page access', 'Checked Page access', 'Page access'],
  'pages.list': ['Finding published reports', 'Found published reports', 'Report lookup'],
  'slack.dm': ['Sending a Slack message', 'Sent a Slack message', 'Slack message'],
  'slack.post': ['Posting to Slack', 'Posted to Slack', 'Slack post'],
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
    Object.hasOwn(toolLabels, item.tool) ? Array<string>(3).fill(toolLabels[item.tool]) :
    [`Using ${item.tool}`, `Used ${item.tool}`, item.tool]
  if (item.outcome === 'running') return active + '…'
  if (item.outcome === 'ok') return completed
  return `${neutral} · ${Object.hasOwn(status, item.outcome) ? status[item.outcome] : 'unconfirmed'}`
}

// A statement of intent and a tool receipt describe separate evidence. Never
// turn a generic receipt into a claim that a particular planned target was checked.
const actions: Record<string, [present: string, past: string]> = {
  check: ['checking', 'checked'], inspect: ['inspecting', 'inspected'], review: ['reviewing', 'reviewed'],
  read: ['reading', 'read'], examine: ['examining', 'examined'], investigate: ['investigating', 'investigated'],
  compare: ['comparing', 'compared'], trace: ['tracing', 'traced'], search: ['searching', 'searched'],
  look: ['looking', 'looked'], find: ['finding', 'found'], identify: ['identifying', 'identified'],
  analyze: ['analyzing', 'analyzed'], analyse: ['analysing', 'analysed'], audit: ['auditing', 'audited'],
  run: ['running', 'ran'], test: ['testing', 'tested'], verify: ['verifying', 'verified'],
  validate: ['validating', 'validated'], open: ['opening', 'opened'], build: ['building', 'built'],
  edit: ['editing', 'edited'], update: ['updating', 'updated'], fix: ['fixing', 'fixed'],
  write: ['writing', 'wrote'], add: ['adding', 'added'], create: ['creating', 'created'],
  publish: ['publishing', 'published'], send: ['sending', 'sent'], merge: ['merging', 'merged'],
  deploy: ['deploying', 'deployed'], ask: ['asking', 'asked'], contact: ['contacting', 'contacted'],
  retry: ['retrying', 'retried'], wait: ['waiting', 'waited'], work: ['working', 'worked'], gather: ['gathering', 'gathered'],
  assess: ['assessing', 'assessed'], prepare: ['preparing', 'prepared'], confirm: ['confirming', 'confirmed'],
  match: ['matching', 'matched'], resolve: ['resolving', 'resolved'],
}
const pastVerbs = new Set(Object.values(actions).map(([, past]) => past))
const crumbLimit = 6
const crumbLength = 90
const capitalize = (text: string) => text ? text[0].toUpperCase() + text.slice(1) : text
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()
const sentences = (text: string) => normalize(text).match(/.+?(?:[.!?](?=\s|$)|$)/g)?.map(normalize).filter(Boolean) ?? []

function intent(text: string) {
  const future = text.match(/^(?:I[’']ll|I will|We[’']ll|We will|Next:)\s+(\w+)(.*)$/i)
  const progressive = text.match(/^(?:(?:I[’']m|I am|We[’']re|We are)\s+)?(\w+ing)\b(.*)$/i)
  const base = future?.[1].toLowerCase() ?? Object.entries(actions).find(([, [present]]) => present === progressive?.[1].toLowerCase())?.[0]
  if (!base && !progressive) return undefined
  if (!base && progressive) {
    if (!/^(?:I[’']m|I am|We[’']re|We are)\s/i.test(text)) return undefined
    const present = capitalize(progressive[1] + progressive[2])
    return { base: '', present, planned: 'Started ' + progressive[1].toLowerCase() + progressive[2], past: present }
  }
  const tail = (future ?? progressive)?.[2] ?? ''
  const wording = actions[base!]
  const present = wording ? capitalize(wording[0] + tail) : 'Preparing to ' + base + tail
  const planned = progressive && !future ? 'Started ' + (wording?.[0] ?? progressive[1].toLowerCase()) + tail : 'Planned to ' + base + tail
  return { base: base!, present, planned, past: wording ? capitalize(wording[1] + tail) : planned }
}

function reportedPast(text: string): string | undefined {
  const plain = text.replace(/^(?:I[’']ve|I have|We[’']ve|We have|I|We)\s+/i, '')
  const first = plain.match(/^\w+/)?.[0].toLowerCase()
  if (first && pastVerbs.has(first)) return capitalize(plain)
  // Already-past public result fragments, including “Branch checked.”
  if (!/\b(?:is|are|will|should|can|needs?)\b/i.test(plain) && /\b(?:was|were|had|did|completed|checked|finished|published|delivered|failed|timed out|cancelled|canceled|interrupted|aborted|denied|rejected|blocked|stopped|recorded|confirmed|found|passed)\b/i.test(plain)) return capitalize(plain)
  return undefined
}

function shorten(text: string, max: number) {
  if (text.length <= max) return text
  const prefix = text.slice(0, max - 1)
  const boundary = prefix.lastIndexOf(' ')
  return (boundary >= max / 2 ? prefix.slice(0, boundary) : prefix).trimEnd() + '…'
}

export function breadcrumbText(text: string): string {
  return shorten(sentences(text)[0] ?? normalize(text), crumbLength)
}

type Crumb = { id: string; text: string }
const wordSignature = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(word => !['a', 'an', 'the'].includes(word)).sort().join(' ')

function activitySentences(text: string) {
  const lines = sentences(text)
  if (lines.length < 2) return lines
  // Keep each meaningful action or outcome, including a failure between steps.
  const meaningful = lines.filter(line => intent(line) || reportedPast(line))
  return meaningful.length ? meaningful : lines.slice(0, 1)
}

export function publicReplyProgress(items: TaskFeedItem[], showCurrent = true) {
  const updates = items.flatMap(item => {
    if (item.kind !== 'update') return []
    const text = normalize(item.text)
    return text ? [{ id: item.id, text }] : []
  })
  const parts = items.flatMap((item, index) => item.kind === 'update'
    ? activitySentences(item.text).map((text, part) => ({ id: item.id + (part ? ':' + part : ''), index, text })) : [])
  const last = parts.at(-1)
  const activeIntent = last && intent(last.text)
  const lastAt = last ? items[last.index].at : -Infinity
  const subsequentTools = items.filter((item): item is Extract<TaskFeedItem, { kind: 'tool' }> =>
    item.kind === 'tool' && Math.max(item.at, item.finished ?? item.at) >= lastAt)
  const activeTool = subsequentTools.findLast(item => item.outcome === 'running' && Object.hasOwn(phrases, item.tool))
  // A later tool receipt replaces an announced plan as the current evidence.
  // Finished or failed tools become breadcrumbs; only running tools stay active.
  const current = showCurrent && last && activeIntent && !subsequentTools.length ? last : undefined
  const label = !showCurrent ? undefined : current ? shorten(activeIntent!.present, 64)
    : activeTool && activeTool.kind === 'tool' ? shorten(taskFeedLabel(activeTool), 64)
    : last && !subsequentTools.length && !reportedPast(last.text) && !intent(last.text) ? shorten(last.text, 64) : undefined
  const currentId = current?.id ?? (showCurrent && label && !activeTool ? last?.id : undefined)
  const crumbs: (Crumb & { at: number; index: number })[] = []
  for (const [partIndex, part] of parts.entries()) {
    if (part.id === currentId || (current && normalize(part.text) === normalize(current.text))) continue
    const plan = intent(part.text)
    let text = reportedPast(part.text) ?? ('Reported: ' + part.text)
    if (plan) {
      const following = parts[partIndex + 1]
      // An explicit result for the same action supersedes its earlier intent.
      const followingResult = following && reportedPast(following.text)
      const superseded = followingResult && wordSignature(plan.past) === wordSignature(followingResult)
      if (superseded) continue
      text = plan.planned
    }
    crumbs.push({ id: part.id, at: items[part.index].at, index: part.index, text: breadcrumbText(text) })
  }
  for (const [index, item] of items.entries()) {
    if (item.kind !== 'tool' || !Object.hasOwn(phrases, item.tool) ||
      ['queued', 'running', 'waiting_for_authorization'].includes(item.outcome)) continue
    crumbs.push({ id: item.id, at: item.finished ?? item.at, index, text: shorten(taskFeedLabel(item), crumbLength) })
  }
  const recent = crumbs.sort((a, b) => a.at - b.at || a.index - b.index).filter((crumb, index, list) => index === 0 || wordSignature(crumb.text) !== wordSignature(list[index - 1].text))
    .slice(-crumbLimit).map(({ id, text }) => ({ id, text }))
  return { updates, recent, label }
}

export function orderTaskFeedHistory(items: Iterable<TaskFeedHistoryItem>) {
  return [...items].sort((a, b) => a.at - b.at || (a.kind === b.kind ? a.seq - b.seq : a.kind === 'update' ? -1 : 1))
}
