import type { UpcomingWork } from '../../runtime/orchestration-receipts'
import type { ChatRoundsState } from './chatRounds'
import type { ChatEventsState } from './chatEvents'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { ShellState } from './useShell'

export function upcomingWork({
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
  const { member, thread } = shell
  const { events, consultations, tasks } = talk
  const { queueItems } = work
  const { ownerChat, orchestration } = lineup
  const queueNext =
    queueItems.find((item) => item.workerState === 'running') ?? queueItems.find((item) => item.queueState === 'Queued')
  const nextContact = events.findLast(
    (event) =>
      event.kind === 'contact' &&
      consultations.some(
        (contact) =>
          contact.child === event.task &&
          !contact.answer &&
          !contact.unavailable &&
          tasks.some(
            (task) =>
              task.id === contact.child &&
              ['queued', 'running', 'awaiting_delivery', 'waiting_for_teammate'].includes(task.state),
          ),
      ),
  )
  const upNext: UpcomingWork | undefined = ownerChat
    ? (orchestration?.next ??
      (queueNext && {
        id: queueNext.url,
        label: 'Issue #' + queueNext.url.split('/').at(-1),
        target: queueNext.workerThread
          ? { kind: 'event', thread: queueNext.workerThread, id: '' }
          : { kind: 'external', id: queueNext.url },
      }) ??
      (nextContact && {
        id: nextContact.id,
        label: 'Waiting for ' + (member(nextContact.body.to)?.name ?? 'a teammate'),
        target: { kind: 'event', thread, id: nextContact.id },
      }))
    : undefined
  return { upNext }
}

export type UpcomingWorkState = ReturnType<typeof upcomingWork>
