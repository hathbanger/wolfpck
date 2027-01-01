import { wateringActivity } from '../watering-activity'
import { operatorLanes } from '../operator-lane'
import type { Row } from '../cards'
import React from 'react'
import { OperatorLane } from '../OperatorLane'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { FoldHandoffsState } from './foldHandoffs'
import type { ChatEventsState } from './chatEvents'
import type { TranscriptViewState } from './useTranscriptView'
import type { ChatRoundsState } from './chatRounds'

export function useOperatorLanes({
  view,
  talk,
  work,
  lineup,
  folding,
}: {
  view: TranscriptViewState
  talk: ChatEventsState
  work: ChatRoundsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
}) {
  const { openOperatorLanes, setOpenOperatorLanes } = view
  const { liveMessages, operatorTasks, visibleEvents, liveWork } = talk
  const { serialIssues } = work
  const { ownerChat } = lineup
  const { chatTimeline, workUpdate } = folding
  const operatorUpdates = ownerChat
    ? new Map(
        chatTimeline.flatMap((slot) => {
          const update = workUpdate(slot)
          return update ? [[slot.id, update] as const] : []
        }),
      )
    : undefined
  const watering = wateringActivity(chatTimeline, liveWork, operatorUpdates, liveMessages, visibleEvents)
  for (const id of watering.byEvent.keys()) operatorUpdates?.delete(id)
  const operatorRuns = operatorLanes(
    chatTimeline,
    ownerChat
      ? undefined
      : new Map(
          chatTimeline.flatMap((slot: Row) => {
            const source = slot.kind === 'live_message' ? liveMessages.get(slot.id)?.source : undefined
            const label = source?.startsWith('task/') ? operatorTasks.get(source.slice(5)) : undefined
            return label ? [[slot.id, label] as [string, string]] : []
          }),
        ),
    operatorUpdates,
  )
  const operatorLaneSlot = (slot: Row, first: boolean, render: () => React.ReactNode) => {
    const run = operatorRuns.get(slot.id)
    if (!run) return render()
    const open = openOperatorLanes.has(run.head)
    const detail = () => {
      const entry = render()
      const update = operatorUpdates?.get(slot.id)
      return entry && update ? (
        <div key={slot.id} className="operator-lane-detail">
          <small>Operator: {update.label}</small>
          {entry}
        </div>
      ) : (
        entry
      )
    }
    if (slot.id !== run.head && !first) return open ? detail() : null
    const toggle = () =>
      setOpenOperatorLanes((current) => {
        const next = new Set(current)
        if (!next.delete(run.head)) next.add(run.head)
        return next
      })
    return (
      <React.Fragment key={slot.id}>
        <OperatorLane run={run} open={open} toggle={toggle} />
        {open && detail()}
      </React.Fragment>
    )
  }
  const dockedTask = (task: Row) =>
    task.state === 'running' &&
    !(task.result && visibleEvents.has(task.result)) &&
    !operatorTasks.has(task.id) &&
    !watering.groupedTasks.has(task.id)
  const dockedWork = chatTimeline.flatMap((slot: Row) => {
    const live = slot.kind === 'live_message' ? liveMessages.get(slot.id) : undefined
    const taskId = live?.source?.startsWith('task/') ? live.source.slice(5) : undefined
    const task = taskId && !serialIssues.some((item) => item.batch === taskId) ? liveWork.get(taskId) : undefined
    return task && dockedTask(task) ? [{ slot, task }] : []
  })
  return { watering, operatorRuns, dockedWork, dockedTask, operatorLaneSlot }
}

export type OperatorLanesState = ReturnType<typeof useOperatorLanes>
