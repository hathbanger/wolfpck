import type { Row } from '../cards'
import { operatorWork } from '../operator-lane'
import type { ShellState } from './useShell'
import type { ComposerDraftState } from './useComposerDraft'

export function chatEvents({ shell, compose }: { shell: ShellState; compose: ComposerDraftState }) {
  const { data, thread } = shell
  const { sendingMessages, draftScope, sendingTexts } = compose
  const tasks: Row[] = data?.tasks ?? []
  const consultations: Row[] = data?.consultations ?? []
  const consultTasks = new Set(consultations.map((c) => c.child))
  const answers = new Set(consultations.map((c) => c.answer).filter(Boolean))
  const historicalForwards: Row[] = (data?.events ?? []).filter(
    (e: Row) => e.thread === thread && e.body.forwardedFrom && answers.has(e.body.source),
  )
  const forwardedIds = new Set(historicalForwards.map((e) => e.id))
  const forwardedTasks = new Set(historicalForwards.filter((e) => !e.hidden).map((e) => e.task))
  const sentDrafts = new Set(
    (data?.events ?? []).filter((e: Row) => e.body.draft && e.sent_task).map((e: Row) => e.sent_task),
  )
  const editedRequests = new Set(consultations.filter((c) => sentDrafts.has(c.child)).map((c) => c.request))
  const messageFiles = new Map<string, Row>()
  for (const e of data?.events ?? []) {
    if (e.thread === thread && e.kind === 'upload' && e.body.captionEvent) messageFiles.set(e.body.captionEvent, e)
  }
  const events: Row[] =
    data?.events.filter(
      (e: Row) =>
        e.thread === thread &&
        !e.hidden &&
        !data.pinnedEvents?.has(e.id) &&
        !(e.kind === 'upload' && e.body.captionEvent) &&
        !forwardedIds.has(e.id) &&
        !e.body.heldReceipt &&
        // The card shows this answer, and the owner didn't type it.
        !e.body.lesson &&
        !(e.body.draft && e.sent_task) &&
        !editedRequests.has(e.id) &&
        !((e.kind === 'report' || (e.kind === 'outcome' && e.body.pair)) && consultTasks.has(e.task)),
    ) ?? []
  const sendingKey = sendingMessages[draftScope]
  const waitingForReceipt =
    !!sendingKey &&
    !events.some(
      (event) => event.author === 'owner' && (event.id === sendingKey || event.body.requestKey === sendingKey),
    )
  for (const [key, optimistic] of Object.entries(sendingTexts))
    if (
      optimistic.thread === thread &&
      Date.now() - optimistic.at < 60_000 &&
      !events.some((event) => event.author === 'owner' && (event.id === key || event.body.requestKey === key))
    )
      events.push({
        id: key,
        thread,
        author: 'owner',
        kind: 'text',
        at: optimistic.at,
        body: {
          text: optimistic.text,
          mentions: optimistic.mentions,
          suppressLinkPreview: optimistic.suppressLinkPreview,
          sending: true,
        },
      })
  const conversationWork = new Map<string, Row>(
    (data?.conversationWork ?? [])
      .filter((task: Row) => task.thread === thread)
      .map((task: Row) => [task.origin, task]),
  )
  const conversationTurns = new Map<string, Row>(
    (data?.conversationTurns ?? []).filter((turn: Row) => turn.thread === thread).map((turn: Row) => [turn.id, turn]),
  )
  const conversationErrors = new Map<string, string>()
  for (const e of events) {
    if (e.kind === 'error' && e.body.conversationTurn) conversationErrors.set(e.body.conversationTurn, e.id)
  }
  const visibleEvents = new Map(events.map((event) => [event.id, event]))
  const liveMessages = new Map<string, Row>(
    (data?.liveMessages ?? []).filter((view: Row) => view.thread === thread).map((view: Row) => [view.id, view]),
  )
  const liveWork = new Map([...conversationWork.values()].map((task) => [task.id, task]))
  const operatorTasks = operatorWork(liveWork.values(), visibleEvents)
  const tuckedErrors = new Set(
    [...liveMessages.values()].flatMap((view) => {
      const task = view.source?.startsWith('task/') && liveWork.get(view.source.slice(5))
      return task?.errorEvent && visibleEvents.has(view.id) && !task.result ? [task.errorEvent] : []
    }),
  )
  const latestReply = events.findLast((event) => event.kind === 'text' && !event.body.appBuild)?.id
  return {
    consultations,
    events,
    tuckedErrors,
    conversationTurns,
    conversationErrors,
    conversationWork,
    liveMessages,
    liveWork,
    tasks,
    visibleEvents,
    operatorTasks,
    sendingKey,
    forwardedTasks,
    messageFiles,
    latestReply,
    waitingForReceipt,
  }
}

export type ChatEventsState = ReturnType<typeof chatEvents>
