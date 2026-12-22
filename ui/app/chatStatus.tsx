import { operatorLaneLabel } from '../operator-lane'
import { latestFollowUps } from '../work-follow-ups'
import { Face } from '../Chrome'
import { ActivityPhrase } from '../ConversationTask'
import type { ChatEventsState } from './chatEvents'
import type { ShellState } from './useShell'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { ChatRoundsState } from './chatRounds'
import type { OperatorLanesState } from './operatorLanes'
import type { FoldHandoffsState } from './foldHandoffs'

export function chatStatus({
  shell,
  talk,
  work,
  lineup,
  folding,
  lanes,
}: {
  shell: ShellState
  talk: ChatEventsState
  work: ChatRoundsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
}) {
  const { thread, data, member, agent } = shell
  const { tasks, events, consultations, conversationWork, conversationTurns, visibleEvents, liveWork } = talk
  const { serialTasks } = work
  const { duplicateNotices, ownerChat } = lineup
  const { chatTimeline } = folding
  const { dockedWork, dockedTask } = lanes
  const threadTasks = tasks.filter((t) => t.thread === thread && !t.automaticReview)
  // An earlier task can finish after newer messages, for example when an agent replies.
  const activityTaskIds = new Set(threadTasks.map((t) => t.id))
  const latestActivity = events.findLast((e) => activityTaskIds.has(e.task))
  const currentTask =
    threadTasks.find((t) => t.state === 'running') ??
    threadTasks.find((t) => t.state === 'queued') ??
    threadTasks.find((t) => t.id === latestActivity?.task) ??
    threadTasks.at(-1)
  const latestBlockedError =
    currentTask?.state === 'blocked'
      ? events.findLast((e) => e.task === currentTask.id && e.kind === 'error' && !duplicateNotices.has(e.id))
      : undefined
  const statusText: Record<string, string> = {
    running: 'Working',
    queued: 'Queued',
    waiting_for_input: 'Waiting for your answer',
    waiting_for_approval: 'Needs your approval',
    review_pending: 'Ready for review',
    awaiting_delivery: 'Waiting for delivery',
    waiting_for_teammate: 'Waiting for a teammate',
    interrupted: 'Last task interrupted',
    blocked: 'Last task blocked',
  }
  const specialists =
    currentTask?.state === 'waiting_for_teammate' ? consultations.filter((c) => c.continuation === currentTask.id) : []
  const teamWaiting = specialists.length > 1
  const stoppedPeer =
    specialists.length === 1 && !specialists[0].answer && !specialists[0].unavailable
      ? tasks.find((t) => t.id === specialists[0].child && ['blocked', 'interrupted'].includes(t.state))
      : undefined
  const status = data?.pack.paused
    ? 'Pack paused'
    : currentTask &&
        (serialTasks.has(currentTask.id) || [...conversationWork.values()].some((task) => task.id === currentTask.id))
      ? ''
      : currentTask && data?.issueBatchTasks?.includes(currentTask.id)
        ? 'Tracking GitHub issues'
        : stoppedPeer
          ? (member(stoppedPeer.owner)?.name ?? 'Your teammate') + ' stopped before replying'
          : teamWaiting
            ? `Heard from ${specialists.filter((c) => c.answer).length} of ${specialists.length} specialists`
            : currentTask &&
              !(currentTask.state === 'blocked' && data?.routineChat?.notices[currentTask.id]?.recoveredAt) &&
              statusText[currentTask.state]
  const replies = [...conversationTurns.values()].filter((turn) => !operatorLaneLabel(visibleEvents.get(turn.id) ?? {}))
  const pendingReply =
    replies.find((turn) => turn.state === 'running') ?? replies.find((turn) => turn.state === 'queued')
  // Personal DMs use one trailing status, preferring tracked work to a queued follow-up.
  const directWork = ownerChat
    ? (dockedWork.find(({ task }) => task.id === currentTask?.id) ?? dockedWork[0])
    : undefined
  const directRuntimeReply = ownerChat && !directWork && !pendingReply && status === 'Working' ? currentTask : undefined
  const followUps = latestFollowUps(
    chatTimeline,
    liveWork.values(),
    (task) => dockedTask(task) && (!ownerChat || directWork?.task.id === task.id),
  )
  const pendingReplyProgress = pendingReply && (
    <div className="work-status chat-reply-progress">
      <Face agent={member(pendingReply.member) ?? agent} busy={pendingReply.state === 'running'} />
      <ActivityPhrase activity={pendingReply.state} ariaLabel="Replying" />
    </div>
  )
  return {
    followUps,
    pendingReply,
    currentTask,
    latestBlockedError,
    directWork,
    directRuntimeReply,
    pendingReplyProgress,
    status,
    teamWaiting,
  }
}

export type ChatStatusState = ReturnType<typeof chatStatus>
