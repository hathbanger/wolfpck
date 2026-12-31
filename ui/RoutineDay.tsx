import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Eye, Play, Plus, Sparkles } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { Face, coatColor } from './Chrome'
import { wolfColors } from './wolf-shape'
import { toolPhrases } from './activity-phrases'
import type { RoutineRun } from '../runtime/routine-day'
import type { RoutineIdea } from '../runtime/routine-ideas'
import type { TaskTrace } from '../runtime/task-trace'
import type { Listing, Overview } from './Routines'
import './routine-day.css'

type Action = (command: string, args: Row, confirmation?: string) => Promise<boolean>
type Mark = { at: number; run?: RoutineRun }
type Tone = 'done' | 'live' | 'needs' | 'waiting' | 'trouble' | 'next'

const minute = 60_000
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const dayStart = (offset: number) => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + offset)
  return d.getTime()
}
export const dayWindow = (offset: number) => ({ from: dayStart(offset), to: dayStart(offset + 1) })

function tone(run: RoutineRun): Tone {
  if (run.outcome === 'attention' || run.state === 'waiting_for_input' || run.state === 'waiting_for_approval')
    return 'needs'
  if (run.outcome === 'failed' || ['blocked', 'interrupted', 'cancelled', 'failed'].includes(run.state))
    return 'trouble'
  if (run.state === 'queued' || run.state === 'running') return 'live'
  if (run.state.startsWith('waiting_')) return 'waiting'
  return 'done'
}
const toneWords: Record<Tone, string> = {
  done: 'Finished',
  live: 'Running now',
  needs: 'Needs you',
  waiting: 'Waiting',
  trouble: 'Didn’t finish',
  next: 'Coming up',
}

/** When a routine will next run inside the window. A cadence too fast to draw as separate runs becomes one band. */
function upcoming(
  item: Listing,
  from: number,
  to: number,
  now: number,
): { at: number[]; band?: [number, number]; every?: number } {
  const r = item.record
  if (item.past || item.status === 'Paused' || !item.next || item.kind === 'watch') return { at: [] }
  const step = item.kind === 'chat' ? (r.watchTitle ? 0 : Number(r.everyMinutes) * minute) : r.hourly ? 60 * minute : 0
  const first = Math.max(item.next, now)
  if (!step) return { at: first >= from && first < to ? [first] : [] }
  let start = item.next
  if (start < from) start += Math.ceil((from - start) / step) * step
  if (step < 30 * minute)
    return start < to ? { at: [], band: [Math.max(start, from), to], every: step / minute } : { at: [] }
  const at: number[] = []
  const left = item.kind === 'chat' && r.occurrences ? Number(r.occurrences) : Infinity
  for (let t = start; t < to && at.length < Math.min(60, left); t += step) at.push(t)
  return { at }
}

export function firstSentence(text: string, limit = 96) {
  const first = text.trim().split(/\n|(?<=[.!?])\s/)[0] ?? ''
  return first.length > limit ? first.slice(0, limit - 1).trimEnd() + '…' : first
}
const cadenceOf = (minutes: number) =>
  minutes % 10080 === 0
    ? minutes === 10080
      ? 'Every week'
      : `Every ${minutes / 10080} weeks`
    : minutes % 1440 === 0
      ? minutes === 1440
        ? 'Every day'
        : `Every ${minutes / 1440} days`
      : minutes % 60 === 0
        ? minutes === 60
          ? 'Every hour'
          : `Every ${minutes / 60} hours`
        : `Every ${minutes} min`
const hourWord = (hour: number) => new Date(2000, 0, 1, hour).toLocaleTimeString([], { hour: 'numeric' })

function nextAtHour(hour: number) {
  const d = new Date()
  d.setHours(hour, 0, 0, 0)
  if (d.getTime() < Date.now() + 2 * minute) d.setDate(d.getDate() + 1)
  return d.getTime()
}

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
const seconds = (ms: number) =>
  ms < 1000
    ? '<1s'
    : ms < 60_000
      ? Math.round(ms / 1000) + 's'
      : Math.floor(ms / 60_000) + 'm ' + Math.round((ms % 60_000) / 1000) + 's'
const tokens = (n: number) =>
  n < 1000 ? String(n) : n < 1_000_000 ? (n / 1000).toFixed(n < 10_000 ? 1 : 0) + 'k' : (n / 1_000_000).toFixed(1) + 'M'

/** One run, step by step. It keeps reading while the run is going, so the owner can watch or debug it. */
function RunTrace({ pack, run, name }: { pack: string; run: RoutineRun; name: string }) {
  const [trace, setTrace] = useState<TaskTrace>()
  const [failed, setFailed] = useState(false)
  const end = useRef<HTMLLIElement>(null)
  const going = tone(run) === 'live'
  useEffect(() => {
    let live = true
    const load = () =>
      api.command('taskTrace', { pack, task: run.task }).then(
        (result) => {
          if (live) {
            setTrace(result as TaskTrace)
            setFailed(false)
          }
        },
        () => {
          if (live) setFailed(true)
        },
      )
    void load()
    const timer = going ? window.setInterval(() => !document.hidden && void load(), 2000) : undefined
    return () => {
      live = false
      if (timer) window.clearInterval(timer)
    }
  }, [pack, run.task, going])
  const steps = trace?.steps.length ?? 0
  useEffect(() => {
    if (going) end.current?.scrollIntoView({ block: 'nearest' })
  }, [steps, going])
  return (
    <div className="routine-trace" data-live={going || undefined} aria-label={`${name}’s steps`} role="log">
      {failed && <p>Couldn’t load this run’s steps.</p>}
      {!trace && !failed && <p>Loading steps…</p>}
      {trace && !trace.steps.length && (
        <p>{going ? `${name} is getting started…` : 'No steps were recorded for this run.'}</p>
      )}
      {trace && trace.truncated && <p>Showing the latest {trace.steps.length} steps.</p>}
      {trace && !!trace.steps.length && (
        <ol>
          {trace.steps.map((step, index) =>
            step.kind === 'thought' ? (
              <li key={index} className="routine-trace-thought">
                {step.text}
              </li>
            ) : (
              <li key={index} className="routine-trace-tool" data-outcome={step.outcome}>
                <span>{toolPhrases[step.tool] ?? step.tool}</span>
                {toolPhrases[step.tool] && <code>{step.tool}</code>}
                {outcomes[step.outcome] !== '' && <em>{outcomes[step.outcome] ?? step.outcome}</em>}
                {step.finished !== null && <small>{seconds(step.finished - step.at)}</small>}
              </li>
            ),
          )}
          <li ref={end} aria-hidden="true" />
        </ol>
      )}
      {trace && (
        <p className="routine-trace-stats">
          {trace.stats.tools} tool call{trace.stats.tools === 1 ? '' : 's'}
          {trace.stats.failedTools > 0 && <> · {trace.stats.failedTools} didn’t work</>}
          {trace.stats.unconfirmedTools > 0 && <> · {trace.stats.unconfirmedTools} unconfirmed</>}
          {trace.usage.calls > 0 && <> · {tokens(trace.usage.total)} tokens</>}
          {trace.started !== null && trace.last !== null && trace.last > trace.started && (
            <> · {seconds(trace.last - trace.started)}</>
          )}
        </p>
      )}
    </div>
  )
}

function Ideas({ pack, agent, act, busy }: { pack: string; agent: Row; act: Action; busy: boolean }) {
  const [state, setState] = useState<{ ideas: RoutineIdea[]; available: boolean }>()
  const [failed, setFailed] = useState(false)
  const [added, setAdded] = useState<string[]>([])
  const box = useRef<HTMLDivElement>(null)
  const asked = useRef(false)
  useEffect(() => {
    const node = box.current
    if (!node) return
    let live = true
    const load = () => {
      if (asked.current) return
      asked.current = true
      api.command('routineIdeas', { pack, member: agent.id }).then(
        (result) => live && setState(result),
        () => live && setFailed(true),
      )
    }
    // Suggestions are written the first time an agent's day is looked at.
    if (typeof IntersectionObserver === 'undefined') {
      load()
      return () => {
        live = false
      }
    }
    const seen = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && load(), {
      rootMargin: '200px',
    })
    seen.observe(node)
    return () => {
      live = false
      seen.disconnect()
    }
  }, [pack, agent.id])
  return (
    <div className="routine-ideas" ref={box} aria-label={`Ideas for ${agent.name}`} role="group">
      <h4>
        <Sparkles size={13} /> {agent.name} could also
      </h4>
      {failed ? (
        <p>Couldn’t think of ideas just now.</p>
      ) : !state ? (
        <p role="status">Reading {agent.name}’s role for ideas…</p>
      ) : !state.ideas.length ? (
        <p>{state.available ? 'No ideas yet.' : `Ideas need ${agent.name} to run on a Claude or Codex model.`}</p>
      ) : (
        <ul>
          {state.ideas.map((idea) => {
            const done = added.includes(idea.title)
            return (
              <li key={idea.title}>
                <strong>{idea.title}</strong>
                <small>
                  {cadenceOf(idea.everyMinutes)}
                  {idea.everyMinutes % 1440 === 0 && ' · ' + hourWord(idea.hour)}
                </small>
                {idea.why && <p>{idea.why}</p>}
                <details>
                  <summary>What {agent.name} would do</summary>
                  <p>{idea.instruction}</p>
                </details>
                <Button
                  disabled={busy || done}
                  onClick={async () => {
                    const scheduled = await act(
                      'routineCreate',
                      {
                        routine: {
                          member: agent.id,
                          instruction: idea.instruction,
                          everyMinutes: idea.everyMinutes,
                          firstAt: nextAtHour(idea.hour),
                        },
                      },
                      `Added to ${agent.name}’s day. You can change it any time.`,
                    )
                    if (scheduled) setAdded((titles) => [...titles, idea.title])
                  }}
                >
                  <Plus size={13} /> {done ? 'Added' : `Add to ${agent.name}’s day`}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function Instruction({ item, act, busy }: { item: Listing; act: Action; busy: boolean }) {
  const r = item.record
  const [text, setText] = useState<string>(r.instruction)
  useEffect(() => setText(r.instruction), [r.id, r.instruction])
  const fixed = !!r.watchTitle || !!r.localClock || !!r.den || !['scheduled', 'paused'].includes(r.status)
  if (fixed) return <p className="routine-instruction-fixed">{r.instruction}</p>
  const changed = text.trim() !== r.instruction && !!text.trim()
  return (
    <form
      className="routine-instruction"
      onSubmit={async (event) => {
        event.preventDefault()
        await act(
          'routineRewrite',
          { id: r.id, instruction: text.trim() },
          'Saved. The next run uses the new instruction.',
        )
      }}
    >
      <label>
        What {r.name} does each time
        <textarea value={text} maxLength={2000} required onChange={(event) => setText(event.target.value)} />
      </label>
      {changed && (
        <div className="routine-actions">
          <Button variant="default" disabled={busy}>
            Save instruction
          </Button>
          <Button type="button" onClick={() => setText(r.instruction)}>
            Undo
          </Button>
        </div>
      )}
    </form>
  )
}

export function RoutineDay({
  pack,
  data,
  rows,
  agents,
  offset,
  setOffset,
  act,
  busy,
  paused,
  detail,
  create,
}: {
  pack: string
  data: Overview
  rows: Listing[]
  agents: Row[]
  offset: number
  setOffset: (offset: number) => void
  act: Action
  busy: boolean
  paused: boolean
  detail: (item: Listing) => ReactNode
  create: () => void
}) {
  const [open, setOpen] = useState<string>()
  const [watching, setWatching] = useState<string>()
  const [inspect, setInspect] = useState<string>()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const { from, to } = dayWindow(offset)
  const runs = useMemo(() => data.day?.runs ?? [], [data.day])
  const place = (at: number) => Math.min(100, Math.max(0, ((at - from) / (to - from)) * 100)) + '%'
  const today = offset === 0
  const title = new Date(from).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
  const lanes = agents
    .filter((agent) => !agent.chief)
    .map((agent) => {
      const mine = rows.filter((item) => item.record.member === agent.id && !item.past)
      const routines = mine.filter((item) => item.kind !== 'watch')
      const watches = mine.filter((item) => item.kind === 'watch')
      const lines = routines.map((item) => {
        const ran = runs.filter((run) => run.routine === item.id && run.at >= from && run.at < to)
        const going = runs.filter((run) => run.routine === item.id && tone(run) === 'live')
        return {
          item,
          ran,
          live: going[0],
          ahead: offset < 0 ? { at: [] as number[] } : upcoming(item, from, to, today ? now : from),
        }
      })
      return { agent, lines, watches }
    })
    .sort((a, b) => Number(!!b.lines.length || !!b.watches.length) - Number(!!a.lines.length || !!a.watches.length))
  const liveCount = runs.filter((run) => tone(run) === 'live').length
  const routineCount = lanes.reduce((sum, lane) => sum + lane.lines.length, 0)
  const watchCount = lanes.reduce((sum, lane) => sum + lane.watches.length, 0)

  function voice(lane: (typeof lanes)[number]) {
    const working = lane.lines.find((line) => line.live)
    if (working) return `I’m working on “${firstSentence(working.item.title, 60)}” right now.`
    const needs = lane.lines.find((line) => line.ran.some((run) => tone(run) === 'needs'))
    if (needs) return `I need you on “${firstSentence(needs.item.title, 60)}”.`
    const next = lane.lines
      .flatMap((line) => line.ahead.at.filter((at) => at >= now).map((at) => ({ at, title: line.item.title })))
      .sort((a, b) => a.at - b.at)[0]
    const watch = lane.watches.length
      ? `I’m watching ${lane.watches.length} pull request${lane.watches.length === 1 ? '' : 's'}`
      : ''
    if (next && today)
      return `${watch ? watch + '. ' : ''}Next up: “${firstSentence(next.title, 60)}” at ${clock(next.at)}.`
    if (watch) return watch + '.'
    if (lane.lines.length)
      return today
        ? 'Nothing more on my schedule today.'
        : offset < 0
          ? 'Here’s what I ran that day.'
          : 'Here’s what I have planned.'
    return 'My day is open. Here’s what I could take on.'
  }

  return (
    <div className="routine-day">
      <header className="routine-day-head">
        <div>
          <h2>{today ? 'Today' : offset === -1 ? 'Yesterday' : offset === 1 ? 'Tomorrow' : title}</h2>
          <p>
            {today || Math.abs(offset) === 1 ? title + ' · ' : ''}
            {routineCount} routine{routineCount === 1 ? '' : 's'}
            {watchCount > 0 && ` · ${watchCount} watch${watchCount === 1 ? '' : 'es'}`}
            {liveCount > 0 && <b> · {liveCount} running now</b>}
          </p>
        </div>
        <div className="routine-day-nav" role="group" aria-label="Day">
          <button aria-label="Previous day" onClick={() => setOffset(offset - 1)}>
            <ChevronLeft size={16} />
          </button>
          <button disabled={today} onClick={() => setOffset(0)}>
            Today
          </button>
          <button aria-label="Next day" disabled={offset >= 7} onClick={() => setOffset(offset + 1)}>
            <ChevronRight size={16} />
          </button>
        </div>
      </header>
      {paused && (
        <p className="routine-day-paused">
          This Pack is paused, so nothing on the schedule will start. Resume it in Tasks.
        </p>
      )}
      <div className="routine-hours" aria-hidden="true">
        <span />
        <div>
          {[0, 3, 6, 9, 12, 15, 18, 21].map((hour) => (
            <i key={hour} style={{ left: (hour / 24) * 100 + '%' }}>
              {hourWord(hour)}
            </i>
          ))}
        </div>
      </div>
      {lanes.map((lane) => {
        const { agent } = lane
        const accent = wolfColors[coatColor(agent)]
        const style = { '--lane': accent[0], '--lane-deep': accent[1] } as CSSProperties
        const busyNow = lane.lines.some((line) => line.live)
        return (
          <section className="routine-lane" key={agent.id} style={style} aria-label={`${agent.name}’s day`}>
            <header>
              <Face agent={agent} busy={busyNow} className="routine-face" />
              <div>
                <h3>
                  {agent.name} <small>{firstSentence(agent.description || agent.role || '', 80)}</small>
                </h3>
                <p>{voice(lane)}</p>
              </div>
            </header>
            {(lane.lines.length > 0 || lane.watches.length > 0) && (
              <ul className="routine-lines">
                {lane.lines.map(({ item, ran, live, ahead }) => {
                  const expanded = open === item.id
                  const marks: (Mark & { tone: Tone })[] = [
                    ...ran.map((run) => ({ at: run.at, run, tone: tone(run) })),
                    ...ahead.at.map((at) => ({ at, tone: 'next' as const })),
                  ]
                  const shown = expanded
                    ? (runs.find((run) => run.task === inspect) ?? live ?? ran[ran.length - 1])
                    : undefined
                  return (
                    <li key={item.id} data-open={expanded || undefined}>
                      <div className="routine-line">
                        <button
                          className="routine-line-name"
                          aria-expanded={expanded}
                          onClick={() => {
                            setOpen(expanded ? undefined : item.id)
                            setInspect(undefined)
                          }}
                        >
                          <strong title={item.title}>{firstSentence(item.title, 120)}</strong>
                          <small>
                            {item.status ?? item.cadence}
                            {live && ' · running'}
                          </small>
                        </button>
                        <div className="routine-track">
                          {today && <i className="routine-now" style={{ left: place(now) }} />}
                          {ahead.band && (
                            <span
                              className="routine-band"
                              style={{ left: place(ahead.band[0]), right: `calc(100% - ${place(ahead.band[1])})` }}
                              title={`Every ${ahead.every} min`}
                            />
                          )}
                          {marks.map((mark) => (
                            <button
                              key={(mark.run?.task ?? 'next') + mark.at}
                              className="routine-mark"
                              data-tone={mark.tone}
                              style={{ left: place(mark.at) }}
                              title={`${clock(mark.at)} · ${toneWords[mark.tone]}${mark.run?.manual ? ' · run by hand' : ''}`}
                              aria-label={`${item.title}, ${clock(mark.at)}, ${toneWords[mark.tone]}`}
                              onClick={() => {
                                setOpen(item.id)
                                setInspect(mark.run?.task)
                              }}
                            />
                          ))}
                        </div>
                      </div>
                      {expanded && (
                        <div className="routine-dig">
                          <div className="routine-dig-main">
                            {item.kind === 'chat' && <Instruction item={item} act={act} busy={busy} />}
                            {item.kind === 'chat' && !item.record.watchTitle && !item.record.localClock && (
                              <div className="routine-actions">
                                <Button
                                  variant="default"
                                  disabled={busy || !!live || paused}
                                  onClick={() =>
                                    act(
                                      'routineRunNow',
                                      { id: item.id },
                                      `${agent.name} is on it. Watch the run on the right.`,
                                    )
                                  }
                                >
                                  <Play size={13} /> Run now
                                </Button>
                              </div>
                            )}
                            {detail(item)}
                          </div>
                          <div className="routine-dig-runs">
                            <h4>{today ? 'Today’s runs' : 'Runs that day'}</h4>
                            {!ran.length && !live && <p>{today ? 'Hasn’t run yet today.' : 'No runs.'}</p>}
                            <ul>
                              {[...(live && !ran.includes(live) ? [live] : []), ...[...ran].reverse()].map((run) => (
                                <li key={run.task}>
                                  <button
                                    aria-pressed={shown?.task === run.task}
                                    data-tone={tone(run)}
                                    onClick={() => setInspect(run.task)}
                                  >
                                    <i />
                                    {clock(run.at)} · {toneWords[tone(run)]}
                                    {run.manual && ' · by hand'}
                                  </button>
                                </li>
                              ))}
                            </ul>
                            {shown && (
                              <>
                                <h4>
                                  {tone(shown) === 'live'
                                    ? `Watching ${agent.name} work`
                                    : `What ${agent.name} did at ${clock(shown.at)}`}
                                </h4>
                                <RunTrace key={shown.task} pack={pack} run={shown} name={agent.name} />
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </li>
                  )
                })}
                {lane.watches.length > 0 && (
                  <li data-open={watching === agent.id || undefined}>
                    <div className="routine-line">
                      <button
                        className="routine-line-name"
                        aria-expanded={watching === agent.id}
                        onClick={() => setWatching(watching === agent.id ? undefined : agent.id)}
                      >
                        <strong>
                          <Eye size={13} /> Watching {lane.watches.length} pull request
                          {lane.watches.length === 1 ? '' : 's'}
                        </strong>
                        <small>Checks again when something changes</small>
                      </button>
                      <div className="routine-track">
                        {today && <i className="routine-now" style={{ left: place(now) }} />}
                        {offset >= 0 && (
                          <span
                            className="routine-band routine-band-watch"
                            style={{ left: today ? place(now) : 0, right: 0 }}
                          />
                        )}
                      </div>
                    </div>
                    {watching === agent.id && (
                      <ul className="routine-watches">
                        {lane.watches.map((item) => (
                          <li key={item.id}>
                            <details>
                              <summary>
                                <strong>{item.title}</strong>
                                <small>{item.status ?? (item.next ? 'Next check ' + clock(item.next) : '')}</small>
                              </summary>
                              <div className="routine-detail">{detail(item)}</div>
                            </details>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )}
              </ul>
            )}
            <Ideas pack={pack} agent={agent} act={act} busy={busy} />
          </section>
        )
      })}
      {!lanes.length && (
        <div className="routine-empty">
          <strong>No agents yet</strong>
          <span>Add an agent, then give it a day.</span>
          <Button onClick={create}>
            <Plus size={14} /> New routine
          </Button>
        </div>
      )}
    </div>
  )
}
