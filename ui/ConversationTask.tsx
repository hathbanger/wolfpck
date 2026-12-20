import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { TaskFeedItem } from '../runtime/task-trace'
import { publicReplyProgress, taskBreadcrumbs } from './task-feed-activity'
import { Button } from './Button'
import { api, type Row } from './cards'
import { displayTime } from './display-time'
import { workingPhrases } from './activity-phrases'
import './conversation-task.css'

function useTaskFeed(pack: string, task: string, running: boolean, version: number) {
  const target = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(false)
  const [items, setItems] = useState<TaskFeedItem[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    const node = target.current
    if (!node) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) return
    let live = true
    let loading = false
    const load = async () => {
      if (loading || document.hidden) return
      loading = true
      try {
        const result: TaskFeedItem[] = await api.command('taskFeedActivity', { pack, task })
        if (live) { setItems(result); setState('ready') }
      } catch {
        if (live) setState('failed')
      } finally { loading = false }
    }
    void load()
    document.addEventListener('visibilitychange', load)
    const timer = running ? window.setInterval(load, 3000) : undefined
    return () => {
      live = false
      document.removeEventListener('visibilitychange', load)
      window.clearInterval(timer)
    }
  }, [pack, task, running, version, visible])
  return { target, items, state }
}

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
  pack,
  task,
  replyComplete = false,
  liveReply = false,
  act,
  details,
  jump,
  error,
  paused,
  execution,
  switchModel,
}: {
  pack: string
  task: Row
  replyComplete?: boolean
  liveReply?: boolean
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
  const { target, items, state: feedState } = useTaskFeed(pack, task.id, activity === 'running', task.updatedAt)
  const crumbs = taskBreadcrumbs(items)
  const progress = liveReply && !replyComplete ? publicReplyProgress(items) : undefined
  const startedAt = typeof execution?.started === 'number' && execution.started > 0 ? execution.started : undefined
  return (
    <section ref={target} className="conversation-task" aria-label={liveReply ? 'Reply activity' : 'Task: ' + task.title} data-activity={activity}>
      {!!progress?.recent.length && (
        <ol className="task-crumbs" aria-label="Recent progress">
          {progress.recent.map(item => <li key={item.id}>{item.text}</li>)}
        </ol>
      )}
      <div className="task-status-row">
        {!replyComplete && <ActivityPhrase activity={activity} progress={activity === 'running' ? progress?.label : undefined} />}
        <DeliveryStatus task={task} />
        {activity === 'running' && startedAt && <Elapsed startedAt={startedAt} />}
        {!replyComplete && saved && <small>Update saved</small>}
        {!replyComplete && task.pendingInput && task.state === 'waiting_for_user' && (
          <Button onClick={() => jump(task.pendingInput)}>Respond</Button>
        )}
        {!replyComplete && task.canRetry === 1 && (
          <Button onClick={() => act('retry', { id: task.id, thread: task.thread, attempt: execution?.epoch })}>Retry</Button>
        )}
        {activity === 'failed' && switchModel && <Button onClick={switchModel}>Switch work model</Button>}
      </div>
      {!replyComplete && description && !open && <p className="task-activity-error">{description}</p>}
      {feedState === 'failed' && <small className="task-feed-note">Couldn’t load activity.</small>}
      {!liveReply && activity === 'running' && crumbs.length > 0 && (
        <ol className="task-crumbs" aria-label="Recent thoughts">
          {crumbs.map(item => <li key={item.id}>{item.text}</li>)}
        </ol>
      )}
      <div className="task-feed-actions">
        <button type="button" className="task-view" onClick={details}>View task</button>
      </div>
      {progress && <details className="reply-public-activity">
        <summary>Show activity</summary>
        {progress.updates.length > 0
          ? <ol>{progress.updates.map(item => <li key={item.id}>{item.text}</li>)}</ol>
          : feedState !== 'failed' && <p>{feedState === 'loading' ? 'Loading activity…' : 'No public updates yet.'}</p>}
      </details>}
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
