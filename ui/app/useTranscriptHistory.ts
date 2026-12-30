import { atTranscriptEnd, captureReadingPosition } from '../transcript-scroll'
import { addHistoryPage, mergeSnapshotHistory, olderHistoryCursor } from '../snapshot-history'
import { type Row, api } from '../cards'
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import type { PackHistoryPage } from '../../runtime/pack-snapshot'
import {
  HistoryPreload,
  historyPreloadReads,
  historyWarmSize,
  recentChatThreads,
  shouldRevealEarlier,
} from './historyPreload'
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
  const { pack, active, data, D, thread, E, page } = shell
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
    follow,
    chatJump,
    prependReading,
  } = view
  const { rawSnapshot, packHistory, historyLoads, histories } = feed
  const { events } = talk
  const { orchestration } = lineup
  const { chatTimeline } = folding
  const { visibleStart, historyPageSize, olderHistory } = pages
  const preload = useRef(new HistoryPreload()).current
  const [, pageReady] = useReducer((generation: number) => generation + 1, 0)
  const snapshot = rawSnapshot.current?.pack?.id === pack ? rawSnapshot.current : undefined
  const recent = useMemo(() => (snapshot ? recentChatThreads(snapshot) : []), [snapshot])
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
  function applyHistory(target: string, cursor: string, response: PackHistoryPage, reveal = false) {
    const current = rawSnapshot.current
    if (!current || current.pack?.id !== pack || active.current !== pack || response.thread !== target) return false
    const history = packHistory(pack)
    if (olderHistoryCursor(current, history, target) !== cursor || !addHistoryPage(history, cursor, response))
      return false
    const viewport = scroll.current
    if (viewport && displayed.current === target && !follow.current)
      prependReading.current = captureReadingPosition(viewport)
    if (reveal) setHistoryStarts((starts) => ({ ...starts, [pack + ':' + target]: '' }))
    // The newest messages always come from the live snapshot, not the speculative page.
    D(mergeSnapshotHistory(current, history))
    return true
  }
  async function loadHistory(target: string, o: { through?: string; reveal?: boolean } = {}) {
    const history = packHistory(pack)
    const cursor = olderHistoryCursor(rawSnapshot.current, history, target)
    const key = pack + ':' + target
    if (rawSnapshot.current?.pack?.id !== pack || !cursor || historyLoads.current.has(key)) return false
    const query = { pack, thread: target, before: cursor, limit: historyPageSize }
    historyLoads.current.add(key)
    try {
      const buffered = o.through ? undefined : preload.get(query)
      let response = buffered?.page
      if (!response && buffered) response = await buffered.pending
      if (
        active.current !== pack ||
        histories.current.get(pack) !== history ||
        olderHistoryCursor(rawSnapshot.current, history, target) !== cursor
      )
        return false
      response ??= await api.command('history', { ...query, through: o.through })
      if (!response || histories.current.get(pack) !== history) return false
      return applyHistory(target, cursor, response, o.reveal)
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
  function revealEarlierNearStart(viewport: HTMLElement) {
    if (shouldRevealEarlier(viewport, !follow.current, jumpPending.current || chatJump?.key === historyKey))
      loadEarlierMessages()
  }
  useEffect(() => {
    const open =
      page === 'Chats' && thread && olderHistory ? { thread, before: olderHistory, limit: historyPageSize } : undefined
    const queries =
      snapshot && active.current === pack ? historyPreloadReads(snapshot, pack, recent, packHistory(pack), open) : []
    preload.retain(
      queries,
      (query) => api.command('history', query),
      (query) => {
        // Inactive chats consume warmed pages on navigation. Wake the open chat to apply its initial fill.
        if (query.limit === historyWarmSize && active.current === query.pack && displayed.current === query.thread)
          pageReady()
      },
    )
  }, [data, snapshot, recent, pack, thread, page, olderHistory, historyPageSize, preload])
  useLayoutEffect(() => {
    if (
      page !== 'Chats' ||
      !thread ||
      !olderHistory ||
      chatJump?.key === historyKey ||
      historyLoads.current.has(historyKey)
    )
      return
    const buffered = preload.get({ pack, thread, before: olderHistory })
    if (buffered?.query.limit === historyWarmSize && buffered.page) applyHistory(thread, olderHistory, buffered.page)
  })
  const previousTimeline = useRef({ thread: '', ids: new Set<string>() })
  useLayoutEffect(() => {
    previousTimeline.current = {
      thread,
      ids: new Set([...events.map((e) => e.id), ...(orchestration?.receipts ?? []).map((receipt: Row) => receipt.id)]),
    }
  }, [thread, events, orchestration])
  return {
    loadHistory,
    jumpToLatest,
    pinHistory,
    finishTranscriptJump,
    loadEarlierMessages,
    revealEarlierNearStart,
    previousTimeline,
  }
}

export type TranscriptHistoryState = ReturnType<typeof useTranscriptHistory>
