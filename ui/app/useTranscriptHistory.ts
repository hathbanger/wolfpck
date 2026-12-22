import { atTranscriptEnd, captureReadingPosition } from '../transcript-scroll'
import { addHistoryPage, mergeSnapshotHistory, olderHistoryCursor } from '../snapshot-history'
import { type Row, api } from '../cards'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { FoldHandoffsState } from './foldHandoffs'
import type { HistoryWindowState } from './historyWindow'
import type { TranscriptViewState } from './useTranscriptView'
import type { ShellState } from './useShell'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ChatEventsState } from './chatEvents'
import type { ChatTimelineEntriesState } from './chatTimeline'

export function useTranscriptHistory({
  shell,
  view,
  feed,
  talk,
  lineup,
  folding,
  pages,
}: {
  shell: ShellState
  view: TranscriptViewState
  feed: PackSnapshotState
  talk: ChatEventsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  pages: HistoryWindowState
}) {
  const { pack, active, D, thread, E, page } = shell
  const {
    historyStarts,
    historyKey,
    setHistoryStarts,
    jumpPending,
    clearTranscriptJump,
    scroll,
    setTranscriptFollow,
    setJumpingToLatest,
    transcriptMotion,
    displayed,
    prependReading,
  } = view
  const { rawSnapshot, packHistory, historyLoads, histories } = feed
  const { events } = talk
  const { orchestration } = lineup
  const { chatTimeline } = folding
  const { visibleStart, historyPageSize, olderHistory } = pages
  function pinHistory() {
    const first = chatTimeline[visibleStart]
    if (first && !historyStarts[historyKey]) setHistoryStarts((starts) => ({ ...starts, [historyKey]: first.id }))
  }
  function finishTranscriptJump() {
    if (!jumpPending.current) return
    clearTranscriptJump()
    setHistoryStarts((starts) => {
      if (!starts[historyKey]) return starts
      const next = { ...starts }
      delete next[historyKey]
      return next
    })
  }
  function jumpToLatest() {
    const viewport = scroll.current
    if (!viewport || jumpPending.current) return
    setTranscriptFollow(true)
    jumpPending.current = true
    setJumpingToLatest(true)
    // Keep older rows mounted until the move reaches the end.
    transcriptMotion.follow(viewport)
    if (atTranscriptEnd(viewport)) finishTranscriptJump()
  }
  async function loadHistory(target: string, o: { through?: string; reveal?: boolean } = {}) {
    const id = pack
    const snapshot = rawSnapshot.current
    const history = packHistory(id)
    const cursor = olderHistoryCursor(snapshot, history, target)
    const key = id + ':' + target
    if (!snapshot || !cursor || historyLoads.current.has(key)) return false
    historyLoads.current.add(key)
    try {
      const page = await api.command('history', {
        pack: id,
        thread: target,
        before: cursor,
        through: o.through,
        limit: historyPageSize,
      })
      if (active.current !== id || histories.current.get(id) !== history || !addHistoryPage(history, cursor, page))
        return false
      const viewport = scroll.current
      if (viewport && displayed.current === target) prependReading.current = captureReadingPosition(viewport)
      if (o.reveal) setHistoryStarts((starts) => ({ ...starts, [id + ':' + target]: '' }))
      D(mergeSnapshotHistory(rawSnapshot.current ?? snapshot, history))
      return true
    } finally {
      historyLoads.current.delete(key)
    }
  }
  function loadEarlierMessages() {
    const viewport = scroll.current
    if (viewport && !visibleStart && olderHistory) {
      setTranscriptFollow(false)
      void loadHistory(thread, { reveal: true }).catch((error) => E(error.message))
      return
    }
    if (!viewport || !visibleStart) return
    setTranscriptFollow(false)
    prependReading.current = captureReadingPosition(viewport)
    const earlier = chatTimeline[Math.max(0, visibleStart - historyPageSize)]
    setHistoryStarts((starts) => ({ ...starts, [historyKey]: earlier.id }))
  }
  useEffect(() => {
    if (page !== 'Chats' || !thread || !olderHistory || visibleStart > 0 || chatTimeline.length >= historyPageSize)
      return
    void loadHistory(thread).catch(() => {})
  }, [pack, thread, page, olderHistory, visibleStart, chatTimeline.length])
  const previousTimeline = useRef({ thread: '', ids: new Set<string>() })
  useLayoutEffect(() => {
    previousTimeline.current = {
      thread,
      ids: new Set([...events.map((e) => e.id), ...(orchestration?.receipts ?? []).map((receipt: Row) => receipt.id)]),
    }
  }, [thread, events, orchestration])
  return { loadHistory, jumpToLatest, pinHistory, finishTranscriptJump, loadEarlierMessages, previousTimeline }
}

export type TranscriptHistoryState = ReturnType<typeof useTranscriptHistory>
