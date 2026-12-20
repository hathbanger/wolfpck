import { useEffect, useRef, useState } from 'react'
import type { TaskTrace } from '../runtime/task-trace'
import { toolPhrases } from './activity-phrases'
import './task-thinking.css'

type Action = (name: string, args: Record<string, unknown>) => Promise<unknown>

const outcomes: Record<string, string> = {
  ok: '',
  running: 'running',
  queued: 'queued',
  failed: 'failed',
  denied: 'not allowed',
  limited: 'budget reached',
  cancelled: 'cancelled',
  interrupted: 'interrupted',
  unknown: 'unconfirmed',
  conflict: 'conflict',
  partial: 'partial',
  setup_required: 'needs setup',
  stale: 'superseded',
}

const seconds = (ms: number) => ms < 1000 ? '<1s' : ms < 60_000 ? Math.round(ms / 1000) + 's' : Math.floor(ms / 60_000) + 'm ' + Math.round((ms % 60_000) / 1000) + 's'
const tokens = (n: number) => n < 1000 ? String(n) : n < 1_000_000 ? (n / 1000).toFixed(n < 10_000 ? 1 : 0) + 'k' : (n / 1_000_000).toFixed(1) + 'M'

export function TaskThinking({ task, running, thoughts, act, chatActivity }: { task: string; running: boolean; thoughts?: number; act: Action; chatActivity?: boolean }) {
  const [open, setOpen] = useState(false)
  const [trace, setTrace] = useState<TaskTrace | null>(null)
  const [failed, setFailed] = useState(false)
  const read = useRef(act)
  read.current = act
  useEffect(() => {
    if (!open) return
    let live = true
    const load = () => read.current('taskTrace', { task }).then(
      result => { if (live) { setTrace(result as TaskTrace); setFailed(false) } },
      () => { if (live) setFailed(true) })
    load()
    const timer = running ? window.setInterval(() => { if (!document.hidden) load() }, 3000) : undefined
    return () => { live = false; if (timer) window.clearInterval(timer) }
  }, [open, running, task])
  const steps = trace ? trace.stats.thoughts + trace.stats.tools : undefined
  const label = steps !== undefined ? `${steps} step${steps === 1 ? '' : 's'}` : thoughts ? `${thoughts} thought${thoughts === 1 ? '' : 's'}` : ''
  return (
    <details className="task-thinking" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{chatActivity ? (open ? 'Hide activity' : 'Show activity') : 'Thinking'}{label && <span> · {label}</span>}</summary>
      {failed && <p className="task-thinking-note">Couldn’t load this task’s steps.</p>}
      {open && !trace && !failed && <p className="task-thinking-note">Loading…</p>}
      {trace && (
        <>
          {!trace.steps.length && <p className="task-thinking-note">No steps recorded for this task.</p>}
          {trace.truncated && <p className="task-thinking-note">Showing the latest {trace.steps.length} steps.</p>}
          <ol>
            {trace.steps.map((step, i) => step.kind === 'thought'
              ? <li key={i} className="trace-thought">{step.text}</li>
              : <li key={i} className="trace-tool" data-outcome={step.outcome}>
                  {toolPhrases[step.tool] ? <><span>{toolPhrases[step.tool]}</span><code>{step.tool}</code></> : <span>{step.tool}</span>}
                  {outcomes[step.outcome] !== '' && <em>{outcomes[step.outcome] ?? step.outcome}</em>}
                  {step.finished !== null && <small>{seconds(step.finished - step.at)}</small>}
                </li>)}
          </ol>
          <p className="task-thinking-stats">
            {trace.stats.tools} tool call{trace.stats.tools === 1 ? '' : 's'}
            {trace.stats.failedTools > 0 && <> · {trace.stats.failedTools} didn’t work</>}
            {trace.stats.unconfirmedTools > 0 && <> · {trace.stats.unconfirmedTools} unconfirmed</>}
            {trace.usage.calls > 0 && <> · {tokens(trace.usage.total)} tokens{trace.usage.reasoning > 0 && <> ({tokens(trace.usage.reasoning)} reasoning)</>}</>}
            {trace.usage.cost !== null && trace.usage.cost > 0 && <> · ${trace.usage.cost.toFixed(2)}</>}
            {trace.started !== null && trace.last !== null && trace.last > trace.started && <> · {seconds(trace.last - trace.started)}</>}
          </p>
        </>
      )}
    </details>
  )
}
