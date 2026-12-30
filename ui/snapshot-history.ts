import type { PackHistoryPage, PackSnapshotView, SnapshotConversationWork, SnapshotEvent, SnapshotLiveMessage, SnapshotRoot, SnapshotTask } from '../runtime/pack-snapshot'

export type ThreadHistory = { events: SnapshotEvent[]; tasks: SnapshotTask[]; roots: SnapshotRoot[]; conversationWork: SnapshotConversationWork[]; liveMessages: SnapshotLiveMessage[]; before: string | null }
export type PackHistory = Map<string, ThreadHistory>

function threadEvents(snapshot: PackSnapshotView, thread: string) {
  return (snapshot.events ?? []).filter((event) => event.thread === thread)
}

function windowStart(events: SnapshotEvent[], cursor: string | undefined) {
  if (!cursor) return 0
  const index = events.findIndex(event => event.id === cursor)
  return index < 0 ? 0 : index
}

function unite<T extends { id: string }>(older: T[], newer: T[]) {
  const rows = new Map<string, T>()
  for (const row of older) rows.set(row.id, row)
  for (const row of newer) {
    rows.delete(row.id)
    rows.set(row.id, row)
  }
  return [...rows.values()]
}

function related(snapshot: PackSnapshotView, events: SnapshotEvent[]) {
  const ids = new Set(events.map(event => event.id))
  const taskIds = new Set(events.map(event => event.task).filter(Boolean))
  const tasks = (snapshot.tasks ?? []).filter((task) => taskIds.has(task.id))
  const rootIds = new Set(tasks.map((task) => task.root))
  return {
    tasks,
    roots: (snapshot.roots ?? []).filter((root) => rootIds.has(root.id)),
    conversationWork: (snapshot.conversationWork ?? []).filter((work) => taskIds.has(work.id) || (!!work.origin && ids.has(work.origin))),
    liveMessages: (snapshot.liveMessages ?? []).filter((view) => ids.has(view.id)),
  }
}

export function retainSnapshotHistory(history: PackHistory, previous: PackSnapshotView | undefined, next: PackSnapshotView) {
  if (!previous || previous.pack?.id !== next.pack?.id) return
  const kept = new Set((next.events ?? []).map((event) => event.id))
  const threads = new Set<string>((previous.events ?? []).map((event) => event.thread))
  for (const thread of threads) {
    const cursor = next.eventHistory?.[thread]
    if (!cursor) continue
    const before = threadEvents(previous, thread)
    const shown = before.slice(windowStart(before, previous.eventHistory?.[thread]))
    const boundary = shown.findIndex(event => event.id === cursor)
    const dropped = (boundary < 0 ? shown : shown.slice(0, boundary)).filter(event => !kept.has(event.id))
    if (!dropped.length) continue
    const current = history.get(thread) ?? { events: [], tasks: [], roots: [], conversationWork: [], liveMessages: [], before: previous.eventHistory?.[thread] ?? null }
    const extra = related(previous, dropped)
    history.set(thread, {
      before: current.before,
      events: unite(current.events, dropped),
      tasks: unite(current.tasks, extra.tasks),
      roots: unite(current.roots, extra.roots),
      conversationWork: unite(current.conversationWork, extra.conversationWork),
      liveMessages: unite(current.liveMessages, extra.liveMessages),
    })
  }
}

export function olderHistoryCursor(snapshot: PackSnapshotView | null | undefined, history: PackHistory, thread: string): string | undefined {
  const loaded = history.get(thread)
  if (loaded) return loaded.before ?? undefined
  return snapshot?.eventHistory?.[thread] ?? undefined
}

export function addHistoryPage(history: PackHistory, cursor: string, page: PackHistoryPage) {
  const thread = page.thread
  const current = history.get(thread)
  if (current && current.before !== cursor) return false
  history.set(thread, {
    before: page.historyBefore ?? null,
    events: unite(page.events ?? [], current?.events ?? []),
    tasks: unite(page.tasks ?? [], current?.tasks ?? []),
    roots: unite(page.roots ?? [], current?.roots ?? []),
    conversationWork: unite(page.conversationWork ?? [], current?.conversationWork ?? []),
    liveMessages: unite(page.liveMessages ?? [], current?.liveMessages ?? []),
  })
  return true
}

export function mergeSnapshotHistory(snapshot: PackSnapshotView, history: PackHistory): PackSnapshotView {
  const live = new Set((snapshot.events ?? []).map((event) => event.thread))
  for (const thread of history.keys()) if (!live.has(thread)) history.delete(thread)
  if (!history.size && !Object.keys(snapshot.eventHistory ?? {}).length) return snapshot
  const fresh = new Map<string, SnapshotEvent>((snapshot.events ?? []).map((event) => [event.id, event]))
  const hidden = Array.isArray(snapshot.hiddenEvents) ? new Set<string>(snapshot.hiddenEvents) : undefined
  const loaded = new Set<string>()
  const older: SnapshotEvent[] = []
  const tasks: SnapshotTask[] = [], roots: SnapshotRoot[] = [], liveMessages: SnapshotLiveMessage[] = []
  const conversationWork: SnapshotConversationWork[] = []
  for (const entry of history.values()) {
    for (const event of entry.events) {
      loaded.add(event.id)
      const current = fresh.get(event.id) ?? event
      older.push(!hidden || !!current.hidden === hidden.has(current.id) ? current : { ...current, hidden: hidden.has(current.id) ? 1 : 0 })
    }
    tasks.push(...entry.tasks)
    roots.push(...entry.roots)
    conversationWork.push(...entry.conversationWork)
    liveMessages.push(...entry.liveMessages)
  }
  const pinnedEvents = new Set<string>()
  for (const [thread, cursor] of Object.entries(snapshot.eventHistory ?? {})) {
    const events = threadEvents(snapshot, thread)
    for (const event of events.slice(0, windowStart(events, cursor as string)))
      if (!loaded.has(event.id)) pinnedEvents.add(event.id)
  }
  return {
    ...snapshot,
    events: [...older, ...(snapshot.events ?? []).filter((event) => !loaded.has(event.id))],
    tasks: unite(tasks, snapshot.tasks ?? []),
    roots: unite(roots, snapshot.roots ?? []),
    conversationWork: unite(conversationWork, snapshot.conversationWork ?? []),
    liveMessages: unite(liveMessages, snapshot.liveMessages ?? []),
    pinnedEvents,
  }
}
