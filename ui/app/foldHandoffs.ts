import type { Row } from '../cards'
import type { OrchestrationReceipt } from '../../runtime/orchestration-receipts'
import { operatorLaneLabel, operatorUpdate } from '../operator-lane.ts'
import type { ChatEventsState } from './chatEvents'
import type { ShellState } from './useShell'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { ChatRoundsState } from './chatRounds'

export function foldHandoffs({
  shell,
  talk,
  work,
  lineup,
}: {
  shell: ShellState
  talk: ChatEventsState
  work: ChatRoundsState
  lineup: ChatTimelineEntriesState
}) {
  const { data, group, council } = shell
  const { tasks, consultations, liveMessages, liveWork, visibleEvents, operatorTasks, conversationTurns } = talk
  const { visibleLeads, contactByChild, peersByChild } = work
  const { showTeamConsultations, timeline, ownerChat } = lineup
  const tasksById = new Map(tasks.map((task) => [task.id, task]))
  const handoffs = new Map<string, Row>()
  const handoffAnswers = new Map<string, Row>()
  const handoffErrors = new Map<string, Row>()
  const outbox = new Map<string, Row>((data?.outbox ?? []).map((entry: Row) => [entry.id, entry]))
  const proposalTasks = new Set(
    (data?.reports ?? []).filter((report: Row) => report.status === 'proposed').map((report: Row) => report.task),
  )
  const cancelledRoots = new Set((data?.roots ?? []).filter((root: Row) => root.cancelled).map((root: Row) => root.id))
  if (showTeamConsultations) {
    for (const consult of consultations) {
      if (
        !visibleLeads.has(consult.continuation) ||
        proposalTasks.has(consult.child) ||
        contactByChild.get(consult.child)?.body.heldLabel
      )
        continue
      handoffs.set(consult.child, consult)
      if (consult.answer) handoffAnswers.set(consult.answer, consult)
      handoffErrors.set(consult.continuation, consult)
      handoffErrors.set(consult.child, consult)
    }
  }
  const handoffBatches = new Map<string, { members: Map<string, Row>; events: Row[] }>()
  const handoffRounds = new Map<string, { members: Map<string, Row>; events: Row[] }>()
  const receiptGroups = new Map<string, OrchestrationReceipt[]>()
  const chatTimeline: Row[] = []
  const councilSearches = new Map<string, Row[]>()
  let searches: Row[] | undefined
  const workUpdate = (slot: Row) => {
    const source = slot.kind === 'live_message' ? liveMessages.get(slot.id)?.source : undefined
    const result = source?.startsWith('task/') ? liveWork.get(source.slice(5))?.result : undefined
    // A work card can replace its final reply in the timeline. Keep an unmarked reply visible.
    if (result && visibleEvents.has(result) && !operatorLaneLabel(visibleEvents.get(result)!)) return
    return operatorUpdate(slot, {
      events: visibleEvents,
      labels: operatorTasks,
      work: liveWork,
      turns: conversationTurns,
      source,
    })
  }
  for (const event of timeline) {
    if (
      event.kind === 'orchestration_receipt' &&
      (event.body.kind === 'merge' || (ownerChat && event.body.kind === 'page')) &&
      !(ownerChat && workUpdate(event))
    ) {
      const previous = chatTimeline.at(-1)
      if (
        previous?.kind === 'orchestration_receipt' &&
        previous.body.kind === event.body.kind &&
        previous.task === event.task &&
        !(ownerChat && workUpdate(previous))
      ) {
        const receipts = receiptGroups.get(previous.id) ?? [previous.body as OrchestrationReceipt]
        receipts.push(event.body as OrchestrationReceipt)
        receiptGroups.set(previous.id, receipts)
        continue
      }
    }
    if (
      event.kind === 'coding_tool' &&
      event.body.id &&
      (event.body.outcome === 'ok' || event.body.outcome === 'partial') &&
      ((group && !council) ||
        (council && event.body.tool === 'coding.ast_grep' && /^\d+ structural matches?$/.test(event.body.summary)))
    ) {
      if (!searches) {
        searches = []
        councilSearches.set(event.id, searches)
        chatTimeline.push(event)
      }
      searches.push(event)
      continue
    }
    searches = undefined
    const contacts =
      event.kind === 'contact'
        ? (peersByChild.get(event.task) ?? [handoffs.get(event.task)]).filter(
            (contact): contact is Row => !!contact && handoffs.has(contact.child),
          )
        : event.kind === 'orchestration_receipt' && event.body.kind === 'reply'
          ? [handoffAnswers.get(event.body.target?.id)].filter(Boolean)
          : event.kind === 'error' &&
              !event.body.conversationTurn &&
              /finishing a previous turn/i.test(event.body.text ?? '')
            ? [handoffErrors.get(event.task)].filter(Boolean)
            : []
    const firstContact = contacts[0]
    if (!firstContact) {
      chatTimeline.push(event)
      continue
    }
    const roundKey = firstContact.invocation ?? firstContact.continuation
    let batch = handoffRounds.get(roundKey)
    if (!batch) {
      batch = { members: new Map(), events: [] }
      handoffRounds.set(roundKey, batch)
      handoffBatches.set(event.id, batch)
      chatTimeline.push(event)
    }
    batch.events.push(event)
    for (const contact of contacts) if (contact) batch.members.set(contact.child, contact)
  }
  return { chatTimeline, workUpdate, receiptGroups, handoffBatches, councilSearches, tasksById, outbox, cancelledRoots }
}

export type FoldHandoffsState = ReturnType<typeof foldHandoffs>
