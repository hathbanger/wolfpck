import type { PackHistoryPage, PackSnapshotView } from '../../runtime/pack-snapshot'
import { olderHistoryCursor, type PackHistory } from '../snapshot-history.ts'

type HistoryWindow = { pack: string; thread: string; before: string }
export type HistoryRead = HistoryWindow & { limit: number }
type BufferedPage = { query: HistoryRead; page?: PackHistoryPage; pending: Promise<PackHistoryPage | undefined> }
const key = ({ pack, thread, before }: HistoryWindow) => `${pack}:${thread}:${before}`

export function recentChatThreads(snapshot: PackSnapshotView) {
  const threads = new Set(snapshot.threads.map((thread) => thread.id))
  const latest = new Map<string, number>()
  for (const event of snapshot.events ?? []) {
    if (event.kind !== 'text' || event.hidden || !threads.has(event.thread)) continue
    latest.set(event.thread, Math.max(event.at, latest.get(event.thread) ?? 0))
  }
  return [...latest]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([thread]) => thread)
}

// The live snapshot already supplies the newest 60 events. Complete the initial 80-row
// window for likely destinations without loading a full extra page for each of them.
export const historyWarmSize = 20

export function historyPreloadReads(
  snapshot: PackSnapshotView,
  pack: string,
  recent: string[],
  history: PackHistory,
  open?: { thread: string; before: string; limit: number },
) {
  const reads: HistoryRead[] = []
  for (const thread of recent) {
    const before = olderHistoryCursor(snapshot, history, thread)
    if (before && (history.get(thread)?.events.length ?? 0) < historyWarmSize)
      reads.push({ pack, thread, before, limit: historyWarmSize })
  }
  if (open && !reads.some((query) => query.thread === open.thread)) reads.unshift({ pack, ...open })
  return reads
}

// A speculative result belongs only to the exact Pack, thread and history boundary it was read for.
export class HistoryPreload {
  private buffered = new Map<string, BufferedPage>()

  get(query: HistoryWindow) {
    return this.buffered.get(key(query))
  }

  retain(
    reads: HistoryRead[],
    fetch: (query: HistoryRead) => Promise<PackHistoryPage | undefined>,
    ready: (query: HistoryRead) => void,
  ) {
    const wanted = new Set(reads.map(key))
    for (const id of this.buffered.keys()) if (!wanted.has(id)) this.buffered.delete(id)
    for (const query of reads) {
      const id = key(query)
      if (this.buffered.has(id)) continue
      const entry: BufferedPage = {
        query,
        pending: fetch(query).then(
          (page) => {
            if (!page || this.buffered.get(id) !== entry || page.thread !== query.thread) return
            entry.page = page
            ready(query)
            return page
          },
          () => undefined,
        ),
      }
      this.buffered.set(id, entry)
    }
  }
}

export function shouldRevealEarlier(
  viewport: Pick<HTMLElement, 'scrollTop' | 'clientHeight'>,
  reading: boolean,
  jumping: boolean,
) {
  return reading && !jumping && viewport.scrollTop <= Math.min(480, viewport.clientHeight)
}
