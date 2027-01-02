import { ChevronDown, ArrowUpRight, Check, CircleAlert, CircleCheck, CircleHelp, CirclePause, Clock3, Code2, FileText, FolderOpen, GitPullRequest, Globe, ListChecks, Mail, MessageSquare, Monitor, Search, Send, Terminal, Users, Wrench } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { TaskFeedCursor, TaskFeedHistoryItem, TaskFeedItem, TaskFeedPage } from '../runtime/task-trace'
import { orderTaskFeedHistory, publicReplyProgress, taskFeedLabel } from './task-feed-activity'
import { Button } from './Button'
import { api, type Row } from './cards'
import { displayTime } from './display-time'
import { workingPhrases } from './activity-phrases'
import './conversation-task.css'

export function useTaskFeed(pack: string, task: string, running: boolean, version: number) {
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
  return { target, visible, items, state }
}

const state: Record<string, string> = {
  queued: 'Queued',
  running: 'Working',
  waiting_for_teammate: 'Waiting for a teammate',
  paused: 'Pack paused',
  waiting_for_user: 'Needs your input',
  cancelling: 'Stopping',
  completed: 'Replied',
  replied: 'Replied',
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

const actionIcons = {
  browser: Globe, computer: Terminal, desktop: Monitor, github: GitPullRequest,
  knowledge: Search, source: FileText, team: Users, work: ListChecks,
  pages: FileText, slack: Send, telegram: Send, agentmail: Mail, chat: MessageSquare,
  code: Code2, coding: Code2, workspace: FolderOpen, routine: Clock3, docs: FileText,
}

export function HistoryRow({ item, icon: UpdateIcon = MessageSquare, note }: { item: TaskFeedItem; icon?: typeof MessageSquare; note?: string }) {
  if (item.kind === 'update') return <li className="task-history-item"><UpdateIcon className="task-history-kind" size={13} aria-hidden="true" /><span>{item.text}</span></li>
  const group = item.tool.split('.')[0] as keyof typeof actionIcons
  const ActionIcon = Object.hasOwn(actionIcons, group) ? actionIcons[group] : Wrench
  const Outcome = item.outcome === 'ok' ? CircleCheck
    : ['queued', 'running', 'waiting_for_authorization'].includes(item.outcome) ? Clock3
    : ['cancelled', 'interrupted'].includes(item.outcome) ? CirclePause
    : item.outcome === 'unknown' ? CircleHelp : CircleAlert
  return <li className="task-history-item" data-outcome={item.outcome}>
    <ActionIcon className="task-history-kind" size={13} aria-hidden="true" /><span>{taskFeedLabel(item)}{note && <small className="task-history-note">{note}</small>}</span>
    <Outcome className="task-history-outcome" size={13} aria-hidden="true" />
  </li>
}

function PublicActivity({ pack, task, details, running, version, visible, id, checkpoint }: {
  pack: string; task: string; details: () => void; running: boolean; version: number; visible: boolean; id: string
  checkpoint?: string
}) {
  const [items, setItems] = useState<TaskFeedHistoryItem[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const history = useRef(new Map<string, TaskFeedHistoryItem>())
  const cursor = useRef<TaskFeedCursor | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let live = true
    let loading = false
    const load = async () => {
      if (loading || document.hidden) return
      loading = true
      try {
        let hasMore = true
        while (live && hasMore) {
          const page: TaskFeedPage = await api.command('taskFeedActivity', {
            pack, task, history: cursor.current ? { after: cursor.current } : {},
          })
          if (!live) break
          cursor.current = page.cursor
          if (page.items.length) {
            for (const item of page.items) history.current.set(item.id, item)
            setItems(orderTaskFeedHistory(history.current.values()))
          }
          hasMore = page.hasMore
        }
        const pending = [...history.current.values()].filter(item => item.kind === 'tool' && item.pending)
        for (let i = 0; live && i < pending.length; i += 64) {
          const batch = pending.slice(i, i + 64)
          const refreshed: TaskFeedHistoryItem[] = await api.command('taskFeedActivity', {
            pack, task, history: { refresh: batch.map(item => item.id.slice('tool:'.length)) },
          })
          if (!live) break
          for (const item of batch) history.current.delete(item.id)
          for (const item of refreshed) history.current.set(item.id, item)
          setItems(orderTaskFeedHistory(history.current.values()))
        }
        if (live) setState('ready')
      } catch {
        if (live) setState('failed')
      } finally { loading = false }
    }
    // Expansion loads the recorded history once. While the task runs, fetch only
    // the tail and unresolved tool IDs, independent of the collapsed preview.
    void load()
    document.addEventListener('visibilitychange', load)
    const timer = running && visible ? window.setInterval(load, 3000) : undefined
    return () => {
      live = false
      document.removeEventListener('visibilitychange', load)
      window.clearInterval(timer)
    }
  }, [pack, task, running, version, visible, retry])
  const taskLink = () => <a className="task-view" href={'#task-' + task} onClick={event => {
    event.preventDefault()
    details()
  }}>View task <ArrowUpRight size={13} aria-hidden="true" /></a>
  return <div id={id} className="reply-public-activity">
    {taskLink()}
    {checkpoint && <p className="task-feed-note">{checkpoint}</p>}
    {!!items.length && <ol className="task-history-rows" aria-label="Activity history">
      {items.map(item => <HistoryRow key={item.id} item={item} />)}
    </ol>}
    {state === 'loading' && <p role="status">Loading activity…</p>}
    {state === 'ready' && !items.length && !checkpoint && <p>No public updates yet.</p>}
    {state === 'failed' && <p>Couldn’t load activity. <Button onClick={() => { setState('loading'); setRetry(value => value + 1) }}>Retry</Button></p>}
    {taskLink()}
  </div>
}

export function ConversationTask({
  pack,
  task,
  checkpoint,
  replyComplete = false,
  compact = false,
  onReadHistory,
  liveReply = false,
  act,
  details,
  jump,
  error,
  paused,
  execution,
  switchModel,
  expanded,
  setExpanded,
}: {
  pack: string
  task: Row
  checkpoint?: string
  replyComplete?: boolean
  compact?: boolean
  onReadHistory?: () => void
  liveReply?: boolean
  act: Action
  details: () => void
  jump: (id: string) => void
  error?: string
  paused?: boolean
  execution?: Row
  switchModel?: () => void
  expanded: boolean
  setExpanded: (expanded: boolean) => void
}) {
  const open = ['queued', 'running', 'waiting_for_user'].includes(task.state)
  const saved = open && task.revision > task.appliedRevision && task.revision > 1
  const description = error || task.updatePayload?.detail
  const activity = replyComplete ? 'replied' : task.state !== 'running' ? task.state :
    paused ? 'paused' : execution?.state === 'waiting_for_teammate' ? 'waiting_for_teammate' : 'running'
  const { target, visible, items, state: feedState } = useTaskFeed(pack, task.id, activity === 'running', task.updatedAt)
  const historyId = useId()
  const current = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    // A docked card remounts beside its final reply. Recover the keyboard
    // position if the removed card had focus, leaving the composer alone.
    if (expanded && document.activeElement === document.body)
      current.current?.focus({ preventScroll: true })
  }, [])
  const showCurrent = activity === 'running'
  const progress = !replyComplete && (liveReply || showCurrent) ? publicReplyProgress(items, showCurrent) : undefined
  const previous = progress?.recent ?? []
  const currentLabel = showCurrent ? progress?.label : undefined
  const startedAt = typeof execution?.started === 'number' && execution.started > 0 ? execution.started : undefined
  const toggle = (trigger: HTMLButtonElement) => {
    if (!expanded) {
      opener.current = trigger
      if (compact) onReadHistory?.()
    }
    setExpanded(!expanded)
  }
  useLayoutEffect(() => {
    if (!opener.current) return
    if (expanded) current.current?.focus({ preventScroll: true })
    else {
      const restore = opener.current.isConnected ? opener.current : current.current
      restore?.focus({ preventScroll: true })
      opener.current = null
    }
  }, [expanded])
  return (
    <section ref={compact ? undefined : target} className="conversation-task" aria-label={liveReply ? 'Reply activity' : 'Task: ' + task.title} data-activity={activity}
      data-thinking={(showCurrent && !currentLabel) || undefined}
      onKeyDown={event => {
        if (expanded && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          setExpanded(false)
        }
      }}>
      {!!previous.length && (
        <ol className="task-crumbs" aria-label="Recent progress" hidden={expanded}>
          {previous.map(item => <li key={item.id}>
            <button type="button" className="task-activity-trigger" aria-expanded={expanded} aria-controls={historyId}
              onClick={event => toggle(event.currentTarget)}>{item.text}</button>
          </li>)}
        </ol>
      )}
      <div className="task-status-row">
        {compact ? <button ref={current} type="button" className="task-activity-current chat-work-details" aria-expanded={expanded}
          aria-controls={historyId} onClick={event => toggle(event.currentTarget)}>
          <ListChecks size={14} aria-hidden /> Work details <ChevronDown size={13} aria-hidden />
        </button> : <button ref={current} type="button" className="task-activity-trigger task-activity-current" aria-expanded={expanded}
          aria-controls={historyId} aria-label={currentLabel ?? state[activity] ?? activity} onClick={event => toggle(event.currentTarget)}>
          <ActivityPhrase activity={activity} progress={currentLabel} />
        </button>}
        {!compact && <DeliveryStatus task={task} />}
        {activity === 'running' && startedAt && <Elapsed startedAt={startedAt} />}
        {!replyComplete && saved && <small>Update saved</small>}
        {!replyComplete && task.pendingInput && task.state === 'waiting_for_user' && (
          <Button onClick={() => jump(task.pendingInput)}>Respond</Button>
        )}
        {!replyComplete && task.canRetry === 1 && (
          <Button onClick={() => act('retry', { id: task.id, thread: task.thread, attempt: execution?.epoch })}>Retry</Button>
        )}
        {!replyComplete && (task.canRetry === 0 || task.unconfirmed === 1) && execution && ['blocked', 'interrupted'].includes(execution.state) && (
          <Button onClick={() => act('conversationCancel', {
            id: task.id, thread: task.thread, attempt: execution.epoch, expectedState: execution.state, confirmed: true,
          })}>I checked, it’s done</Button>
        )}
        {activity === 'failed' && switchModel && <Button onClick={switchModel}>Switch work model</Button>}
      </div>
      {compact && <DeliveryStatus task={task} />}
      {!replyComplete && description && !open && <p className="task-activity-error">{description}</p>}
      {!expanded && feedState === 'failed' && <small className="task-feed-note">Couldn’t load activity.</small>}
      {expanded ? <PublicActivity id={historyId} key={task.id} pack={pack} task={task.id} details={() => { setExpanded(false); details() }}
        checkpoint={checkpoint} running={open || task.state === 'cancelling'} version={task.updatedAt} visible={visible} /> : <div id={historyId} hidden />}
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
