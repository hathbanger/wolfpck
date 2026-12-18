import { ArrowUpRight, Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from './Button'
import { api, type Row } from './cards'
import { displayTime } from './display-time'
import { toolPhrases, workingPhrases } from './activity-phrases'
import './conversation-task.css'
import { TaskThinking } from './TaskThinking'

const state: Record<string, string> = {
  queued: 'Queued',
  running: 'Working',
  waiting_for_teammate: 'Waiting for a teammate',
  paused: 'Pack paused',
  waiting_for_user: 'Needs your input',
  cancelling: 'Stopping',
  completed: 'Replied',
  failed: 'Couldn’t finish',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
}


export function ActivityPhrase({ activity, progress, ariaLabel }: { activity: string; progress?: string; ariaLabel?: string }) {
  const [index, setIndex] = useState(0)
  const running = activity === 'running'
  useEffect(() => {
    if (!running || progress) return
    const timer = window.setInterval(() => {
      if (!document.hidden) setIndex(value => (value + 1) % workingPhrases.length)
    }, 4500)
    return () => window.clearInterval(timer)
  }, [running, progress])
  const label = progress ?? state[activity] ?? activity
  const phrase = running && !progress ? workingPhrases[index] : label
  return <span className="task-activity" data-running={running} role="status" aria-label={(running && ariaLabel) || label}>
    {running
      ? <span className="task-dots" aria-hidden="true"><i /><i /><i /></span>
      : <span className="task-signal" aria-hidden="true" />}
    <span key={phrase} className="task-phrase" aria-hidden="true">{phrase}</span>
  </span>
}
export function SentCheck() {
  return <span className="chat-sent-check" role="status" aria-label="Sent" title="Sent">
    <Check size={10} strokeWidth={2.6} aria-hidden="true" />
  </span>
}

export function DeliveryStatus({ task }: { task: Row }) {
  if (!task.deliveryState || !task.deliveryDetail) return null
  return <small className="task-delivery" role="status">{task.deliveryDetail}</small>
}

type Action = (name: string, args: Row) => Promise<unknown>
function Elapsed({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 1000)
    return () => window.clearInterval(timer)
  }, [startedAt])
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const clock = seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
  return <time className="task-elapsed" dateTime={'PT' + seconds + 'S'} aria-hidden="true">{clock}</time>
}

export function ConversationTask({
  task,
  replyComplete = false,
  act,
  details,
  jump,
  error,
  paused,
  execution,
  switchModel,
}: {
  task: Row
  replyComplete?: boolean
  act: Action
  details: () => void
  jump: (id: string) => void
  error?: string
  paused?: boolean
  execution?: Row
  switchModel?: () => void
}) {
  const open = ['queued', 'running', 'waiting_for_user'].includes(task.state)
  const saved = open && task.revision > task.appliedRevision && task.revision > 1
  const description = error || task.updatePayload?.detail
  const activity = replyComplete ? 'replied' : task.state !== 'running' ? task.state :
    paused ? 'paused' : execution?.state === 'waiting_for_teammate' ? 'waiting_for_teammate' : 'running'
  const detail = task.updateKind === 'progress' && task.updatePayload?.detail
  const progress = activity === 'running'
    ? [task.thought, detail].find(value => typeof value === 'string' && value.trim())?.trim()
    : undefined
  const startedAt = typeof execution?.started === 'number' && execution.started > 0 ? execution.started : undefined
  return (
    <section className="conversation-task" aria-label={'Task: ' + task.title} data-activity={activity}>
      <div className="task-status-row">
        {!replyComplete && <ActivityPhrase activity={activity} progress={activity === 'running' && !progress ? toolPhrases[task.activeTool] : undefined} />}
        <DeliveryStatus task={task} />
        {activity === 'running' && startedAt && <Elapsed startedAt={startedAt} />}
        {!replyComplete && saved && <small>Update saved</small>}
        <Button className="task-view" variant="ghost" onClick={details} aria-label="View task" title="View task"><ArrowUpRight size={14} aria-hidden="true" /></Button>
        {!replyComplete && task.pendingInput && task.state === 'waiting_for_user' && (
          <Button onClick={() => jump(task.pendingInput)}>Respond</Button>
        )}
        {!replyComplete && task.canRetry === 1 && (
          <Button onClick={() => act('retry', { id: task.id, thread: task.thread, attempt: execution?.epoch })}>Retry</Button>
        )}
        {activity === 'failed' && switchModel && <Button onClick={switchModel}>Switch work model</Button>}
      </div>
      {!replyComplete && description && !open && <p className="task-activity-error">{description}</p>}
      {progress && <p className="task-reply-update" aria-live="polite">{progress}</p>}
      <TaskThinking chatActivity task={task.id} running={!replyComplete && task.state === 'running'} thoughts={task.thoughts} act={act} />
    </section>
  )
}

const taskUpdates: Record<string, string> = {
  accepted: 'Work accepted',
  started: 'Execution started',
  steering_requested: 'Instruction saved',
  steering_applied: 'Updated instructions picked up',
  cancellation_requested: 'Cancellation requested',
  cancelled: 'Execution stopped',
  interrupted: 'Execution needs review',
  completed: 'Result recorded',
  input_needed: 'Waiting for your input',
  failed: 'Execution failed',
}

export function ConversationTaskHistory({
  pack,
  task,
}: {
  pack: string
  task: Row
}) {
  const [updates, setUpdates] = useState<Row[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    api
      .command('conversationState', { pack, thread: task.thread, id: task.id })
      .then((value) => {
        if (live) {
          setUpdates(value.events)
          setError('')
        }
      })
      .catch((error) => {
        if (live) setError(error.message)
      })
    return () => {
      live = false
    }
  }, [pack, task.id, task.thread, task.updatedAt])
  if (error) return <p role="alert">{error}</p>
  return (
    <ol className="conversation-history">
      {updates
        .filter(
          (update) => taskUpdates[update.kind] || update.kind === 'late_result',
        )
        .map((update) => (
          <li key={update.eventId}>
            <small>
              {displayTime(update.occurredAt)} · Revision {update.revision}
            </small>
            {update.kind === 'late_result' ? (
              <details>
                <summary>
                  {update.payload.disposition === 'stale'
                    ? 'Result from an older revision'
                    : 'Result received during cancellation'}
                </summary>
                <p>{update.payload.text}</p>
              </details>
            ) : (
              <p>{update.payload.detail ?? taskUpdates[update.kind]}</p>
            )}
          </li>
        ))}
    </ol>
  )
}
