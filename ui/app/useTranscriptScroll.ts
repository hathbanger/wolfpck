import { useEffect, useLayoutEffect } from 'react'
import {
  atTranscriptEnd,
  restoreReadingPosition,
  watchTranscriptGeometry,
  watchTranscriptMotion,
} from '../transcript-scroll'
import type { Row } from '../cards'
import type { TranscriptViewState } from './useTranscriptView'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'
import type { HistoryWindowState } from './historyWindow'
import type { CouncilRoomState } from './useCouncilRoom'
import type { FoldHandoffsState } from './foldHandoffs'
import type { OperatorLanesState } from './operatorLanes'
import type { PackSnapshotState } from './usePackSnapshot'
import type { TranscriptHistoryState } from './useTranscriptHistory'

export function useTranscriptScroll({
  shell,
  view,
  feed,
  sittings,
  talk,
  folding,
  lanes,
  pages,
  paging,
}: {
  shell: ShellState
  view: TranscriptViewState
  feed: PackSnapshotState
  sittings: CouncilRoomState
  talk: ChatEventsState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
  pages: HistoryWindowState
  paging: TranscriptHistoryState
}) {
  const { thread, pack, page, inspected, active, data, loading, agent } = shell
  const {
    scroll,
    displayed,
    positions,
    setTranscriptFollow,
    previousTop,
    follow,
    transcriptMotion,
    panelReading,
    prependReading,
    setTranscriptReport,
    setHistoryStarts,
    historyKey,
    openOperatorLanes,
    setOpenOperatorLanes,
    revealChatMessage,
    chatJump,
    setChatJump,
    clearTranscriptJump,
  } = view
  const { historyLoads } = feed
  const { showCouncilResults, councilReportKey } = sittings
  const { events } = talk
  const { chatTimeline } = folding
  const { operatorRuns } = lanes
  const { visibleStart, jumpEvent, jumpIndex, historyStart, olderHistory } = pages
  const { loadHistory } = paging
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) {
      displayed.current = ''
      return
    }
    if (displayed.current !== thread) {
      const saved = positions.current[pack + ':' + thread]
      if (saved && Date.now() - saved.leftAt < 10 * 60_000) restoreReadingPosition(el, saved)
      else el.scrollTop = el.scrollHeight
      displayed.current = thread
      setTranscriptFollow(atTranscriptEnd(el))
      previousTop.current = el.scrollTop
    } else if (follow.current) transcriptMotion.follow(el)
  }, [thread, page, events.length, visibleStart, showCouncilResults])
  useLayoutEffect(() => {
    const saved = panelReading.current
    panelReading.current = undefined
    const el = scroll.current
    if (!saved || el !== saved.viewport) return
    if (saved.atEnd) el.scrollTop = el.scrollHeight
    else restoreReadingPosition(el, saved.position)
    previousTop.current = el.scrollTop
  }, [inspected])
  useLayoutEffect(() => {
    const viewport = scroll.current
    if (!viewport) return
    const position = prependReading.current
    prependReading.current = undefined
    if (position) {
      restoreReadingPosition(viewport, position)
      previousTop.current = viewport.scrollTop
    }
    if (!jumpEvent || displayed.current !== thread || active.current !== pack || page !== 'Chats') return
    if (councilReportKey) setTranscriptReport(councilReportKey)
    if (jumpIndex >= 0) {
      if (jumpIndex < historyStart)
        setHistoryStarts((starts) => ({ ...starts, [historyKey]: chatTimeline[jumpIndex].id }))
      const target = chatTimeline[jumpIndex].id
      const folded = lanes.watering.byEvent.get(target) ?? operatorRuns.get(target)?.head
      if (folded && !openOperatorLanes.has(folded)) {
        setOpenOperatorLanes((current) => new Set(current).add(folded))
        return
      }
      const findRow = (id: string) => viewport.querySelector<HTMLElement>('#' + CSS.escape(id))
      const exact = findRow(jumpEvent)
      const hit = exact?.matches('.consult-anchor, .entry[data-completed-reply] > span[aria-hidden=true]')
        ? exact.parentElement
        : (exact ?? findRow(chatTimeline[jumpIndex].id))
      if (hit) revealChatMessage(hit)
    } else if (olderHistory && !data?.events.some((event: Row) => event.id === jumpEvent)) {
      if (historyLoads.current.has(historyKey)) return
      const jump = chatJump
      void loadHistory(thread, { through: jumpEvent }).then(
        (loaded) => {
          if (!loaded) setChatJump((current) => (current === jump ? undefined : current))
        },
        () => setChatJump((current) => (current === jump ? undefined : current)),
      )
      return
    }
    setChatJump(undefined)
  }, [historyKey, visibleStart, chatJump, jumpIndex, page, data, openOperatorLanes])
  useEffect(
    () =>
      watchTranscriptMotion(() => {
        if (follow.current && scroll.current) transcriptMotion.follow(scroll.current, true)
      }),
    [transcriptMotion],
  )
  useLayoutEffect(() => {
    const root = scroll.current
    if (!root) return
    const stopWatching = watchTranscriptGeometry(root, () => {
      if (follow.current && scroll.current === root) transcriptMotion.follow(root)
    })
    return () => {
      stopWatching()
      transcriptMotion.stop()
      clearTranscriptJump()
    }
  }, [pack, thread, page, loading, !!agent, showCouncilResults, transcriptMotion])
}
