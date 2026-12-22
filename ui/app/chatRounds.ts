import type { Row } from '../cards'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'

export function chatRounds({ shell, talk }: { shell: ShellState; talk: ChatEventsState }) {
  const { data, thread, agent } = shell
  const { consultations, events } = talk
  // Group by the original continuation, even when rounds overlap in this chat.
  const visibleLeads = new Set((data?.tasks ?? []).filter((t: Row) => t.thread === thread).map((t: Row) => t.id))
  const rounds = new Map<string, Row[]>()
  for (const c of consultations) {
    if (!visibleLeads.has(c.continuation)) continue
    const key = c.invocation ?? c.continuation
    const round = rounds.get(key) ?? []
    round.push(c)
    rounds.set(key, round)
  }
  const peersByChild = new Map<string, Row[]>()
  for (const round of rounds.values()) {
    if (round.length > 1) for (const c of round) peersByChild.set(c.child, round)
  }
  const contactByChild = new Map(events.filter((e) => e.kind === 'contact').map((e) => [e.task, e]))
  const serialIssues: Row[] = (data?.serialIssues ?? []).filter(
    (item: Row) => item.leadThread === thread || item.workerThread === thread || item.builder === agent?.id,
  )
  const leadQueue = serialIssues.filter((item) => item.leadThread === thread)
  const queueBatch = (leadQueue.find((item) => item.batchState === 'waiting_for_teammate') ?? leadQueue[0])?.batch
  const queueItems = queueBatch ? serialIssues.filter((item) => item.batch === queueBatch) : []
  const supervised = serialIssues.filter((item) => item.builder === agent?.id && item.slots > 1)
  const buildBatch =
    supervised.find((item) => item.batchState === 'waiting_for_teammate')?.batch ?? supervised[0]?.batch
  const serialTasks = new Set(
    serialIssues
      .flatMap((item) => [item.batch, item.worker, item.reviewTask, ...(item.quietTasks ?? [])])
      .filter(Boolean),
  )
  const isBatchNarration = (e: Row) =>
    serialTasks.has(e.task) &&
    e.author !== 'owner' &&
    !e.body.issueBatchWin &&
    !e.body.issueQueueUpdate &&
    ['text', 'error', 'outcome', 'coding_tool'].includes(e.kind)
  const batchDetails = events.filter(isBatchNarration)
  return {
    isBatchNarration,
    contactByChild,
    peersByChild,
    rounds,
    visibleLeads,
    serialIssues,
    queueItems,
    serialTasks,
    queueBatch,
    buildBatch,
    batchDetails,
  }
}

export type ChatRoundsState = ReturnType<typeof chatRounds>
