import { olderHistoryCursor } from '../snapshot-history'
import type { FoldHandoffsState } from './foldHandoffs'
import type { TranscriptViewState } from './useTranscriptView'
import type { ShellState } from './useShell'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ChatEventsState } from './chatEvents'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { OperatorLanesState } from './operatorLanes'

export function historyWindow({
  shell,
  view,
  feed,
  talk,
  lineup,
  folding,
  lanes,
}: {
  shell: ShellState
  view: TranscriptViewState
  feed: PackSnapshotState
  talk: ChatEventsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
}) {
  const { data, pack, thread } = shell
  const { historyStarts, historyKey, chatJump } = view
  const { histories } = feed
  const { liveMessages, liveWork } = talk
  const { ownerChat } = lineup
  const { chatTimeline, receiptGroups, handoffBatches, councilSearches } = folding
  const { operatorRuns } = lanes
  const historyPageSize = 80
  // A busy Watering Hole should not consume the personal message window.
  let recentStart = chatTimeline.length
  for (let count = 0; recentStart > 0 && count < historyPageSize;) {
    if (!lanes.watering?.byEvent.has(chatTimeline[--recentStart].id)) count++
  }
  const pinnedStart =
    historyStarts[historyKey] === ''
      ? 0
      : historyStarts[historyKey]
        ? chatTimeline.findIndex((entry) => entry.id === historyStarts[historyKey])
        : -1
  const olderHistory = olderHistoryCursor(data, histories.current.get(pack) ?? new Map(), thread)
  const jumpEvent = chatJump?.key === historyKey ? chatJump.event : undefined
  const jumpIndex = jumpEvent
    ? chatTimeline.findIndex((entry) => {
        if (
          entry.id === jumpEvent ||
          receiptGroups.get(entry.id)?.some((receipt) => receipt.id === jumpEvent) ||
          handoffBatches.get(entry.id)?.events.some((event) => event.id === jumpEvent) ||
          councilSearches.get(entry.id)?.some((event) => event.id === jumpEvent)
        )
          return true
        const source = liveMessages.get(entry.id)?.source
        return source?.startsWith('task/') && liveWork.get(source.slice(5))?.result === jumpEvent
      })
    : -1
  const historyStart = Math.min(recentStart, pinnedStart < 0 ? recentStart : pinnedStart)
  const requestedStart = jumpIndex < 0 ? historyStart : Math.min(historyStart, jumpIndex)
  const firstRun = ownerChat && operatorRuns.get(chatTimeline[requestedStart]?.id)
  const visibleStart =
    firstRun && firstRun.head !== chatTimeline[requestedStart]?.id
      ? chatTimeline.findIndex((entry) => entry.id === firstRun.head)
      : requestedStart
  return { visibleStart, historyPageSize, olderHistory, jumpEvent, jumpIndex, historyStart }
}

export type HistoryWindowState = ReturnType<typeof historyWindow>
