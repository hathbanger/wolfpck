import { useState } from 'react'
import { ChevronRight, Repeat2 } from 'lucide-react'
import type { WorkshopHomeView } from '../runtime/workshop/home'
import { plural } from './workshop-metrics'
import './workshop-routines.css'

type Routines = NonNullable<WorkshopHomeView['routines']>
type Routine = Routines[number]

function cadence(minutes: number) {
  if (!minutes) return 'On change'
  for (const [size, label] of [
    [10080, 'week'],
    [1440, 'day'],
    [60, 'hour'],
    [1, 'minute'],
  ] as const) {
    if (minutes % size === 0) return minutes === size ? `Every ${label}` : `Every ${plural(minutes / size, label)}`
  }
}

function due(r: Routine, now: number) {
  if (r.ended) return 'Ended'
  if (r.paused) return 'Paused'
  if (r.next == null) return 'No next run'
  const next = new Date(r.next)
  const time = next.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const day =
    next.toDateString() === new Date(now).toDateString()
      ? 'Today'
      : next.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return (
    <time dateTime={next.toISOString()} title={next.toLocaleString()}>
      {day} · {time}
    </time>
  )
}

const overdue = (r: Routine, now: number) => !r.paused && r.next != null && r.next < now - 60_000
const names = (rows: Routines, field: 'pack' | 'wolf') =>
  [...new Set(rows.map((r) => r[field]))].sort((a, b) => a.localeCompare(b))

function RoutineRow({ r, now, days }: { r: Routine; now: number; days: number }) {
  const late = overdue(r, now)
  const missed = r.completed - r.reported
  return (
    <details>
      <summary className="shop-routine-row">
        <span className="shop-routine-owner">
          <ChevronRight size={14} aria-hidden />
          <span>
            <b>
              {r.wolf} <span>· {r.pack}</span>
            </b>
            <small title={r.title}>{r.title}</small>
          </span>
        </span>
        <span className="shop-routine-next" data-alert={late || r.stalled || undefined}>
          {due(r, now)}
          <small>{r.stalled ? 'Run overdue' : late ? 'Past due' : cadence(r.minutes)}</small>
        </span>
        {r.ticks ? (
          <>
            <span data-alert={r.blocked > 0 || undefined}>
              <b>{r.completed.toLocaleString()}</b> / {r.ticks.toLocaleString()}
              {r.blocked > 0 && <small>{r.blocked} stopped</small>}
            </span>
            <span data-alert={missed > 0 || undefined}>
              <b>{r.reported.toLocaleString()}</b>
              {missed > 0 && <small>{missed} unconfirmed</small>}
              {r.briefs > 0 && <small>{plural(r.briefs, 'brief')}</small>}
            </span>
          </>
        ) : (
          <span className="shop-routine-empty">No data</span>
        )}
      </summary>
      <div className="shop-routine-detail">
        <b>
          {r.wolf} · {r.pack}
        </b>
        <p>{r.title}</p>
        <p>
          {cadence(r.minutes)} ·{' '}
          {r.paused || r.next == null ? due(r, now) : `Next run ${new Date(r.next).toLocaleString()}`}
        </p>
        <p>
          {r.ticks
            ? `${r.completed} of ${plural(r.ticks, 'run')} completed · ${r.replies} with a reply · ${plural(r.briefs, 'brief')} (${r.unchanged} unchanged) · ${r.reads} with successful tool use · ${r.blocked} stopped early`
            : `No runs recorded in the last ${days} days.`}
        </p>
        {r.unfinished > 0 && <p>{r.unfinished} unfinished in this period.</p>}
        {r.stalled && <p>A run has been unfinished for at least one interval, possibly since before this period.</p>}
      </div>
    </details>
  )
}

export function WorkshopRoutines({ routines, days, now }: { routines: Routines; days: number; now: number }) {
  const [pack, setPack] = useState('')
  const [wolf, setWolf] = useState('')
  const [more, setMore] = useState(false)
  const [gaps, setGaps] = useState(false)
  const packs = [...new Map(routines.map((r) => [r.packId, r.pack])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const chosenPack = packs.some(([id]) => id === pack) ? pack : ''
  const inPack = routines.filter((r) => !chosenPack || r.packId === chosenPack)
  const wolves = names(inPack, 'wolf')
  const chosenWolf = wolves.includes(wolf) ? wolf : ''
  const rows = inPack.filter((r) => !chosenWolf || r.wolf === chosenWolf)
  const problems = rows.filter((r) => r.stalled || r.blocked || r.completed > r.reported || overdue(r, now))
  const visible = (gaps ? problems : rows)
    .slice()
    .sort(
      (a, b) =>
        Number(b.stalled) - Number(a.stalled) ||
        Number(a.ended) - Number(b.ended) ||
        Number(a.paused) - Number(b.paused) ||
        (a.next ?? Infinity) - (b.next ?? Infinity) ||
        a.wolf.localeCompare(b.wolf) ||
        a.title.localeCompare(b.title),
    )
  const sum = (field: 'ticks' | 'completed' | 'reported' | 'blocked' | 'reads') =>
    visible.reduce((n, r) => n + r[field], 0)
  const wolfCount = new Set(visible.map((r) => JSON.stringify([r.packId, r.wolf]))).size
  const limit = 5
  return (
    <section className="shop-panel shop-routines" aria-label="Routines">
      <div className="shop-row">
        <h2>
          <Repeat2 size={17} aria-hidden />
          Routines <span className="shop-count">{visible.length}</span>
        </h2>
        {routines.length > 0 && (
          <div className="shop-routine-filters">
            <select
              aria-label="Filter routines by Pack"
              value={chosenPack}
              onChange={(e) => {
                setPack(e.target.value)
                setWolf('')
                setMore(false)
                setGaps(false)
              }}
            >
              <option value="">All Packs</option>
              {packs.map(([id, p]) => (
                <option key={id} value={id}>
                  {packs.some(([k, name]) => k !== id && name === p) ? p + ' · ' + id.slice(0, 8) : p}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter routines by wolf"
              value={chosenWolf}
              onChange={(e) => {
                setWolf(e.target.value)
                setMore(false)
                setGaps(false)
              }}
            >
              <option value="">All wolves</option>
              {wolves.map((w) => (
                <option key={w}>{w}</option>
              ))}
            </select>
          </div>
        )}
      </div>
      {!routines.length ? (
        <p className="shop-footnote">No recurring routines to show.</p>
      ) : (
        <>
          <div className="shop-row shop-routine-caption">
            <small>
              Last {days} days · {plural(new Set(visible.map((r) => r.packId)).size, 'Pack')} ·{' '}
              {plural(wolfCount, 'wolf', 'wolves')}
            </small>
            {(problems.length > 0 || gaps) && (
              <button
                type="button"
                className="shop-link"
                title="Past due, unfinished for an interval, stopped early or no reply or brief recorded"
                aria-pressed={gaps}
                onClick={() => {
                  setGaps(!gaps)
                  setMore(false)
                }}
              >
                {gaps ? 'Clear gaps filter' : `Show gaps (${problems.length})`}
              </button>
            )}
          </div>
          {!visible.length ? (
            <p className="shop-footnote">No gaps in this period.</p>
          ) : sum('ticks') ? (
            <dl>
              {(
                [
                  ['ticks', 'Runs'],
                  ['completed', 'Completed'],
                  ['reported', 'Reported'],
                  ['reads', 'Used tools'],
                  ['blocked', 'Stopped early'],
                ] as const
              ).map(([field, label]) => (
                <div key={field} data-alert={(field === 'blocked' && sum(field) > 0) || undefined}>
                  <dt>{label}</dt>
                  <dd>{sum(field).toLocaleString()}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="shop-footnote">No runs recorded in the last {days} days.</p>
          )}
          <div className="shop-routine-row shop-key">
            <span>Wolf · Pack</span>
            <span>Next run</span>
            <span>Done / runs</span>
            <span>Reported</span>
          </div>
          {visible.slice(0, more ? visible.length : limit).map((r) => (
            <RoutineRow key={r.packId + r.id} r={r} now={now} days={days} />
          ))}
          {visible.length > limit && (
            <button type="button" className="shop-link" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Show less' : `Show all ${visible.length} routines`}
            </button>
          )}
          <p className="shop-footnote">
            Runs count started tasks. Reported counts a completed run once for a chat reply or a brief, even with no
            changes. Tool use requires a successful call. Stopped early includes blocked, interrupted, cancelled and
            failed runs.
          </p>
        </>
      )}
    </section>
  )
}
