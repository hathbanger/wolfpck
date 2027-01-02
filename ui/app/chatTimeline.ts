import { checkpointNotices, duplicateSignInNotices } from '../chat-notices'
import { liveMessageSlot } from '../live-message-slot'
import type { Row } from '../cards'
import { receiptInsertionIndex } from '../receipt-position'
import type { ChatEventsState } from './chatEvents'
import type { ChatRoundsState } from './chatRounds'
import type { ShellState } from './useShell'

export function chatTimelineEntries({
  shell,
  talk,
  work,
}: {
  shell: ShellState
  talk: ChatEventsState
  work: ChatRoundsState
}) {
  const { data, thread, ch, council, group } = shell
  const { events, tuckedErrors, conversationTurns, conversationErrors, conversationWork, liveMessages, liveWork } = talk
  const { isBatchNarration, contactByChild, peersByChild, rounds, serialIssues } = work
  const shownRounds = new Set<string>()
  const duplicateNotices = duplicateSignInNotices(events, tuckedErrors)
  const timeline = events.filter((e) => {
    if (duplicateNotices.has(e.id)) return false
    if (
      e.body.appBuild ||
      e.body.batchRecoveryRequest ||
      e.kind === 'routine_handoff' ||
      isBatchNarration(e) ||
      tuckedErrors.has(e.id)
    )
      return false
    if (e.kind === 'error' && e.body.conversationTurn) {
      const turn = e.body.conversationTurn
      return conversationTurns.get(turn)?.state === 'failed' && conversationErrors.get(turn) === e.id
    }
    if (
      e.body.conversationTurn &&
      e.kind === 'text' &&
      typeof e.body.text === 'string' &&
      /^Queued “[\s\S]+”\. I’ll post the result here\.$/.test(e.body.text) &&
      [...conversationWork.values()].some((task) => task.id === e.task)
    )
      return false
    if (e.body.workReport && contactByChild.has(e.task)) return false
    const round = e.kind === 'contact' && peersByChild.get(e.task)
    if (!round) return true
    const key = round[0].invocation ?? round[0].continuation
    if (shownRounds.has(key)) return false
    shownRounds.add(key)
    return true
  })
  const acknowledgments = new Map(
    timeline
      .filter((event) => event.kind === 'text' && event.body.acknowledgment === true)
      .map((event) => [event.body.conversationTurn, event]),
  )
  const eventOrder = new Map(events.map((event, index) => [event.id, index]))
  const taskCards = new Map<string, string>()
  for (const view of liveMessages.values()) {
    const slot = timeline.findIndex((e) => e.id === view.id)
    if (slot < 0) continue
    const work = view.source?.startsWith('task/') ? liveWork.get(view.source.slice(5)) : undefined
    // Issue batches and pending questions can replace the card that shows Work details.
    if (work && !work.pendingInput && !serialIssues.some((item) => item.batch === work.id))
      taskCards.set(work.id, view.id)
    const resultSlot = work?.result ? timeline.findIndex((e) => e.id === work.result) : -1
    if (resultSlot >= 0) {
      // Keep the card identity for chat links, but show the finished reply when it arrived.
      timeline[resultSlot] = timeline[slot]
      timeline.splice(slot, 1)
      continue
    }
    if (!view.anchor || !timeline.some((e) => e.id === view.anchor)) continue
    const [event] = timeline.splice(slot, 1)
    const acknowledgment = work?.origin === view.anchor ? acknowledgments.get(view.anchor) : undefined
    const entries = [event]
    if (acknowledgment && acknowledgment.author === view.author) {
      // Keep this turn together even if another owner message arrived before the acknowledgment.
      const position = timeline.indexOf(acknowledgment)
      if (position >= 0) entries.unshift(...timeline.splice(position, 1))
    }
    timeline.splice(liveMessageSlot(timeline, view.anchor, work?.id, view.id, eventOrder), 0, ...entries)
  }
  for (const [id, round] of rounds) {
    if (round.length < 2 || shownRounds.has(id)) continue
    const index = timeline.findIndex((e) => e.id === round[0].request)
    if (index >= 0)
      timeline.splice(index + 1, 0, {
        id: 'round-' + id,
        task: round[0].child,
        kind: 'contact',
        author: 'system',
        at: timeline[index].at,
        body: {},
      })
  }
  const orchestration = data?.orchestration?.[thread]
  const ownerChat =
    !!ch && !ch.peer && !ch.surface && !data?.groups?.some((item: Row) => item.id === thread) && !council
  const showTeamConsultations = ownerChat || (!!ch && !ch.peer && !!group && !council)
  if (showTeamConsultations) {
    for (const receipt of orchestration?.receipts ?? []) {
      const index = receiptInsertionIndex(timeline, receipt)
      // Resolve the original task before adjacent Pages can be combined.
      const source =
        ownerChat && receipt.kind === 'page' && receipt.sourceEvent
          ? conversationWork.get(receipt.sourceEvent)
          : undefined
      if (index !== undefined)
        timeline.splice(index, 0, {
          id: receipt.id,
          thread,
          kind: 'orchestration_receipt',
          task: source?.assignmentKind || source?.wateringHole ? source.id : undefined,
          author: 'system',
          at: receipt.at,
          body: receipt,
        })
    }
  }
  return {
    showTeamConsultations,
    timeline: checkpointNotices(timeline, ownerChat ? taskCards : undefined),
    ownerChat,
    orchestration,
    duplicateNotices,
  }
}

export type ChatTimelineEntriesState = ReturnType<typeof chatTimelineEntries>
