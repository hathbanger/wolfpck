import type { SnapshotEvent } from './pack-snapshot.ts'
import type { ChatMergeRow } from './github-watches.ts'
import type { Row } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

export type Change = { url: string; state: string; detail: string; feedback?: string }
export type ActivityRow = Change & { id: string; at: number; label: string }

const legacyQueueStates: Record<string, string> = {
  closed: 'Closed', held: 'Held', queued: 'Queued', running: 'Running', waiting: 'Waiting', 'needs decision': 'Needs decision',
}

// Old issue-batch pollers wrote Markdown receipts. Recover their links and states
// for the activity card without rewriting the original transcript.
export function legacyQueueActivity(event: Row): Row {
  const { text, issueQueueUpdate } = event.body
  if (event.hidden || event.kind !== 'text' || event.author === 'owner' || issueQueueUpdate !== true ||
      typeof event.task !== 'string' || typeof text !== 'string' || !text.startsWith('Issue queue: ')) return event
  const entries = text.slice('Issue queue: '.length).replace(/\.$/, '').split(' · ')
  const remainder = /^[1-9]\d* more in View queue$/.test(entries.at(-1) ?? '') ? entries.pop() : undefined
  const changes: Change[] = []
  for (const entry of entries) {
    const match = /^\[#([1-9]\d*)\]\(([^)]+)\) (closed|held|queued|running|waiting|needs decision)$/.exec(entry)
    const issue = githubItemLink(match?.[2])
    if (!match || issue?.kind !== 'Issue' || issue.number !== Number(match[1])) return event
    changes.push({ url: issue.url, state: legacyQueueStates[match[3]], detail: '' })
  }
  if (!changes.length) return event
  if (remainder) changes[changes.length - 1].detail = remainder + '.'
  return { ...event, kind: 'github_activity', body: { category: 'issue_queue', group: event.task, text, changes } }
}

export function withGithubActivity<T extends { events: SnapshotEvent[]; chatMergeStatuses: Record<string, ChatMergeRow[]>; threads: Row[] }>(snapshot: T) {
  return { ...snapshot, githubActivityVersion: 1,
    events: activityTranscript(snapshot.events, snapshot.chatMergeStatuses, snapshot.threads) }
}

export function activityTranscript(events: Row[], merges: Record<string, ChatMergeRow[]>, threads: Row[]): SnapshotEvent[] {
  const cards = new Map<string, { anchor: Row; latest: Map<string, ActivityRow> }>()
  const managed: Row[] = []
  const owners = new Map(threads.map(thread => [thread.id, thread.owner]))
  // Project authorized merge descriptions from the snapshot, not the durable chat log.
  for (const [thread, rows] of Object.entries(merges)) {
    const author = owners.get(thread)
    if (!author) continue
    for (const row of rows) {
      const item = githubItemLink(row.url)
      if (!item) continue
      for (const description of row.descriptions) {
        const latest = description === row.descriptions.at(-1)
        const state = !latest ? '' : row.state === 'open' ? row.monitoring : row.state.charAt(0).toUpperCase() + row.state.slice(1)
        managed.push({ id: `github-merge-${description.id}`, thread, author, task: null, at: description.at, kind: 'github_activity',
          body: { category: 'merge_watch', group: item.repo, changes: [{ url: item.url, state, detail: description.text }], text: description.text } })
      }
    }
  }
  managed.sort((a, b) => a.at - b.at)
  const output: Row[] = []
  function collect(event: Row) {
    const { category, group, changes, text } = event.body
    if (event.kind !== 'github_activity' || event.hidden || !Array.isArray(changes) || typeof group !== 'string' ||
        (category !== 'issue_queue' && category !== 'merge_watch')) { output.push(event); return }
    const key = JSON.stringify([event.thread, category, group])
    let card = cards.get(key)
    let valid = false
    for (const change of changes as Change[]) {
      const item = githubItemLink(change?.url)
      if (!item || typeof change.state !== 'string' || typeof change.detail !== 'string') continue
      valid = true
      if (!card) {
        const anchor = { ...event, body: { category, text, rows: [] as ActivityRow[], history: [] as ActivityRow[] } }
        card = { anchor, latest: new Map() }
        cards.set(key, card)
        output.push(anchor)
      }
      // Waiting → Running → Waiting is real history; compare only to the last row for that item.
      const last = card.latest.get(item.url)
      if (last?.state === change.state && last.detail === change.detail && last.feedback === change.feedback) continue
      const row = { ...change, url: item.url, id: `${event.id}:${item.url}`, at: event.at,
        label: (item.kind === 'PR' ? 'PR #' : '#') + item.number }
      card.latest.set(item.url, row)
      card.anchor.body.history.push(row)
    }
    if (!valid) output.push(event)
  }
  let index = 0
  for (const event of events) {
    while (index < managed.length && managed[index].at < event.at) collect(managed[index++])
    collect(legacyQueueActivity(event))
  }
  while (index < managed.length) collect(managed[index++])
  for (const card of cards.values()) card.anchor.body.rows = [...card.latest.values()]
  return output as SnapshotEvent[]
}
