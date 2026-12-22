import { useRef, useState } from 'react'
import { type ReadingPosition, captureReadingPosition, transcriptFollower } from '../transcript-scroll'
import type { ShellState } from './useShell'

export function useTranscriptView({ shell }: { shell: ShellState }) {
  const { pack, thread, chatNavigation, closeTools, setInspected } = shell
  const scroll = useRef<HTMLDivElement>(null)
  const positions = useRef<Record<string, ReadingPosition & { leftAt: number }>>({})
  const panelReading = useRef<{ viewport: HTMLDivElement; position: ReadingPosition; atEnd: boolean } | undefined>(
    undefined,
  )
  const follow = useRef(true)
  const previousTop = useRef(0)
  const displayed = useRef('')
  const composer = useRef<HTMLTextAreaElement>(null)
  const [transcriptMotion] = useState(transcriptFollower)
  const jumpPending = useRef(false)
  const [historyStarts, setHistoryStarts] = useState<Record<string, string>>({})
  const [chatJump, setChatJump] = useState<{ key: string; event: string }>()
  const prependReading = useRef<ReadingPosition | undefined>(undefined)
  const historyKey = pack + ':' + thread
  // The running card moves from the dock into the transcript on completion.
  // Keep the owner's expansion attached to the task across that move.
  const [expandedActivities, setExpandedActivities] = useState<Set<string>>(() => new Set())
  function activityExpansion(task: string) {
    const key = pack + ':' + task
    return {
      expanded: expandedActivities.has(key),
      setExpanded: (expanded: boolean) =>
        setExpandedActivities((previous) => {
          const next = new Set(previous)
          if (expanded) next.add(key)
          else next.delete(key)
          return next
        }),
    }
  }
  const [followingLatest, setFollowingLatest] = useState(true)
  const [jumpingToLatest, setJumpingToLatest] = useState(false)
  function clearTranscriptJump() {
    if (!jumpPending.current) return
    jumpPending.current = false
    setJumpingToLatest(false)
  }
  function setTranscriptFollow(value: boolean) {
    follow.current = value
    setFollowingLatest(value)
    if (!value) {
      transcriptMotion.stop()
      clearTranscriptJump()
    }
  }
  function jumpToChatMessage(event: string) {
    chatNavigation.current++
    setChatJump({ key: historyKey, event })
  }
  function revealChatMessage(hit: HTMLElement) {
    setTranscriptFollow(false)
    const collapsed = hit.closest<HTMLDetailsElement>('details.council-search-activity, details.merge-receipts')
    if (collapsed) collapsed.open = true
    // Only the linked row can nominate an answer field. For other decisions,
    // land on the question rather than priming a choice or destructive action.
    const landing =
      hit.querySelector<HTMLElement>('[data-chat-answer]:not(:disabled)') ??
      (hit.matches('.entry-card, .entry-approval, .entry-report') ? hit.querySelector<HTMLElement>('h3') : null) ??
      hit
    if (!landing.matches('input, textarea')) {
      landing.tabIndex = -1
      landing.dataset.chatLanding = ''
    }
    hit.scrollIntoView({ block: 'center' })
    landing.focus({ preventScroll: true })
    if (landing !== hit) landing.scrollIntoView({ block: 'nearest' })
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      hit.animate([{ backgroundColor: 'var(--hover)' }, { backgroundColor: 'transparent' }], { duration: 900 })
  }
  function selectInspection(id: string) {
    const el = scroll.current
    if (el)
      panelReading.current = {
        viewport: el,
        position: el.scrollTop === 0 ? { top: 0, offset: 0 } : captureReadingPosition(el),
        atEnd: el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1,
      }
    closeTools()
    setInspected(id)
  }
  const [transcriptReport, setTranscriptReport] = useState('')
  const [openOperatorLanes, setOpenOperatorLanes] = useState<ReadonlySet<string>>(new Set())
  return {
    composer,
    setChatJump,
    scroll,
    follow,
    positions,
    displayed,
    selectInspection,
    transcriptReport,
    chatJump,
    openOperatorLanes,
    setOpenOperatorLanes,
    historyStarts,
    historyKey,
    setHistoryStarts,
    jumpPending,
    clearTranscriptJump,
    setTranscriptFollow,
    setJumpingToLatest,
    transcriptMotion,
    prependReading,
    previousTop,
    panelReading,
    setTranscriptReport,
    revealChatMessage,
    jumpToChatMessage,
    followingLatest,
    activityExpansion,
    jumpingToLatest,
  }
}

export type TranscriptViewState = ReturnType<typeof useTranscriptView>
