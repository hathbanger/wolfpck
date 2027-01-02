import { useState, type ReactNode } from 'react'
import type { RunRate } from '../runtime/workshop/run-rate'

const ranges = [
  { id: 'day', label: 'Day', says: 'Last 24 hours, by the hour' },
  { id: 'week', label: 'Week', says: 'Last 7 days' },
  { id: 'month', label: 'Month', says: 'Last 30 days' },
] as const
type Range = (typeof ranges)[number]['id']
export type Series = { id: string; name: string; colour: number | null; days: number[]; hours: number[] }

export const tokens = (n: number) =>
  Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 }).format(n)
export const colourOf = (colour: number | null) => `var(--rate-${colour ?? 'rest'})`

/** A round number at or above the tallest bar, and the lines drawn on the way up to it. */
function scale(top: number) {
  if (top <= 0) return { max: 1, lines: [] as number[] }
  const size = 10 ** Math.floor(Math.log10(top / 3))
  const step = [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => top / n <= 4)!
  const count = Math.ceil(top / step)
  return { max: count * step, lines: Array.from({ length: count }, (_, i) => (i + 1) * step) }
}

/** Tokens over time, stacked by Pack. Choosing one Pack leaves only its bars, on a scale of its own. */
export function RunRateGraph({
  graph,
  series,
  only,
  children,
}: {
  graph: RunRate['graph']
  series: Series[]
  only?: string
  children?: ReactNode
}) {
  const [range, setRange] = useState<Range>('month')
  const [picked, setPicked] = useState<number | null>(null)
  const hourly = range === 'day'
  const keep = range === 'week' ? 7 : Infinity
  const times = hourly
    ? graph.hours.map((h) => new Date(h))
    : graph.days.slice(-keep).map((d) => new Date(d + 'T12:00'))
  const last = times.length - 1
  const shown = series.filter((s) => !only || s.id === only)
  const bars = times.map((time, i) => {
    const parts = shown.map((s) => ({ ...s, value: (hourly ? s.hours : s.days.slice(-keep))[i] ?? 0 }))
    const drawn = parts.filter((p) => p.value > 0)
    return { time, parts, drawn, total: parts.reduce((sum, p) => sum + p.value, 0) }
  })
  const { max, lines } = scale(Math.max(...bars.map((b) => b.total)))
  const at = picked === null ? null : Math.min(picked, last)
  const every = Math.ceil(bars.length / (hourly ? 6 : 7))
  const short = (d: Date) =>
    hourly
      ? d === times[last]
        ? 'now'
        : `${last - times.indexOf(d)}h ago`
      : range === 'week'
        ? d.toLocaleDateString(undefined, { weekday: 'short' })
        : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const long = (i: number) =>
    (hourly
      ? times[i].toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      : times[i].toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })) +
    (!hourly && i === last ? ', so far' : '')
  const left = (i: number) => ((i + 0.5) / bars.length) * 100
  const tip = at === null ? null : bars[at]
  const says = ranges.find((r) => r.id === range)!.says
  const name = only ? shown[0]?.name : 'every Pack'
  return (
    <div className="shop-rate-graph">
      <div className="shop-rate-head">
        <p>
          {range === 'month' && bars.length < 30 ? `Since ${short(times[0])}, by the day` : says}
          <small>{only ? name : 'all Packs'}</small>
        </p>
        <div role="group" aria-label="Graph range">
          {ranges.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={range === r.id}
              onClick={() => (setRange(r.id), setPicked(null))}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <div className="shop-plot shop-rate-plot" onPointerLeave={() => setPicked(null)}>
        {lines.map((line) => (
          <div key={line} className="shop-gridline" style={{ bottom: `${(100 * line) / max}%` }}>
            <span>{tokens(line)}</span>
          </div>
        ))}
        <div className="shop-rate-bars" aria-hidden data-picked={at !== null || undefined}>
          {bars.map((bar, i) => (
            <div key={+bar.time} data-active={at === i || undefined}>
              <div style={{ blockSize: `${(100 * bar.total) / max}%` }}>
                {bar.drawn.map((part, n) => (
                  <i
                    key={part.id}
                    // A gap beside a thin part would leave it floating.
                    data-gap={Math.min(part.value, bar.drawn[n + 1]?.value ?? 0) / max > 0.03 || undefined}
                    style={{ flexGrow: part.value, background: colourOf(part.colour) }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
        {bars.map(
          (bar, i) =>
            (last - i) % every === 0 && (
              <span key={+bar.time} className="shop-tick" style={{ left: `${left(i)}%` }}>
                {short(bar.time)}
              </span>
            ),
        )}
        <input
          type="range"
          min={0}
          max={last}
          value={at ?? last}
          aria-label={`Tokens used by ${name}`}
          aria-valuetext={`${long(at ?? last)}: ${tokens(bars[at ?? last].total)} tokens`}
          onChange={(e) => setPicked(Number(e.target.value))}
          onFocus={() => setPicked((p) => p ?? last)}
          onBlur={() => setPicked(null)}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setPicked(Math.max(0, Math.min(last, Math.floor(((e.clientX - box.left) / box.width) * bars.length))))
          }}
        />
        {tip && at !== null && (
          <div
            role="tooltip"
            className="shop-tip shop-rate-tip"
            style={left(at) > 50 ? { right: `${100 - left(at) + 2}%` } : { left: `${left(at) + 2}%` }}
          >
            <p>
              {long(at)} <b>{tokens(tip.total)}</b>
            </p>
            {!only &&
              tip.parts
                .filter((p) => p.value > 0)
                .reverse()
                .map((p) => (
                  <p key={p.id}>
                    <span>
                      <i style={{ background: colourOf(p.colour) }} />
                      {p.name}
                    </span>
                    <b>{tokens(p.value)}</b>
                  </p>
                ))}
          </div>
        )}
      </div>
      {children}
      <details className="shop-rate-table">
        <summary>Show the numbers</summary>
        <div>
          <table>
            <thead>
              <tr>
                <th scope="col">{hourly ? 'Hour' : 'Day'}</th>
                {shown.map((s) => (
                  <th key={s.id} scope="col">
                    {s.name}
                  </th>
                ))}
                {!only && <th scope="col">Total</th>}
              </tr>
            </thead>
            <tbody>
              {bars
                .map((bar, i) => (
                  <tr key={+bar.time}>
                    <th scope="row">{long(i)}</th>
                    {bar.parts.map((p) => (
                      <td key={p.id}>{tokens(p.value)}</td>
                    ))}
                    {!only && <td>{tokens(bar.total)}</td>}
                  </tr>
                ))
                .reverse()}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}
