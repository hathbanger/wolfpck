import { ArrowDownRight, ArrowUpRight, Gauge } from 'lucide-react'
import { useState } from 'react'
import type { RunRate } from '../runtime/workshop/run-rate'
import { RunRateGraph, colourOf, tokens, type Series } from './RunRateGraph'
import './workshop-run-rate.css'

const share = (n: number) => (n > 0 && n < 0.01 ? 'under 1%' : Math.round(n * 100) + '%')
const dollars = (n: number) =>
  n < 0.01 ? 'under $0.01' : n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
const rest = 'rest'
const addUp = (lists: number[][]) => (lists[0] ?? []).map((_, i) => lists.reduce((sum, list) => sum + list[i], 0))

export function WorkshopRunRate({ rate }: { rate: RunRate }) {
  const { days, perDay, today, cached, care, packs, money, graph } = rate
  const [only, setOnly] = useState<string>()
  const whole = Math.round(days)
  const span =
    days < 1.5
      ? 'Since yesterday'
      : days < 6.95
        ? `Since your first use, ${whole} days ago`
        : 'Average of the last 7 days'
  const change = perDay ? Math.round((today / perDay - 1) * 100) : 0
  const Icon = change > 0 ? ArrowUpRight : ArrowDownRight
  // Packs without a colour of their own share one row and one colour, here and in the graph.
  const others = packs.filter((p) => p.colour === null)
  const rows: (Series & { perDay: number })[] = [
    ...packs.filter((p) => p.colour !== null),
    ...(others.length
      ? [
          {
            id: rest,
            name: `${others.length} more`,
            colour: null,
            perDay: others.reduce((sum, p) => sum + p.perDay, 0),
            days: addUp(others.map((p) => p.days)),
            hours: addUp(others.map((p) => p.hours)),
          },
        ]
      : []),
  ]
  // Bars stack in colour order, so a Pack stays in the same place as its use changes.
  const series = [...rows].sort((a, b) => (a.colour ?? Infinity) - (b.colour ?? Infinity))
  const chosen = rows.some((row) => row.id === only) ? only : undefined
  const top = Math.max(...rows.map((row) => row.perDay))
  return (
    <section className="shop-panel shop-rate" aria-label="Run rate">
      <h2>
        <Gauge size={17} aria-hidden /> Run rate <small>{span}, all Packs</small>
      </h2>
      {!packs.length ? (
        <p className="shop-empty">This fills in once a wolf uses a model.</p>
      ) : (
        <div className="shop-rate-body">
          <div>
            <p className="shop-rate-now">
              <b>{tokens(perDay)}</b> tokens a day
            </p>
            <dl>
              <div>
                <dt>Last 24 hours</dt>
                <dd>
                  {tokens(today)}
                  {days >= 1.5 && (
                    <span className="shop-delta">
                      {change !== 0 && <Icon aria-hidden size={13} />}
                      {change === 0
                        ? 'same as average'
                        : `${Math.abs(change)}% ${change > 0 ? 'above' : 'below'} average`}
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Cached</dt>
                <dd>{share(cached)}</dd>
              </div>
              <div>
                <dt>Looking after PRs</dt>
                <dd>{share(care)}</dd>
              </div>
              {money && (
                <div>
                  <dt>Pay-per-use models</dt>
                  <dd>
                    {dollars(money.perDay)} a day
                    {money.estimated && <small title="Estimated at list prices">estimated</small>}
                  </dd>
                </div>
              )}
            </dl>
          </div>
          <ul aria-label="Tokens a day by Pack" data-chosen={chosen && true}>
            {rows.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  aria-pressed={chosen === row.id}
                  title={chosen === row.id ? 'Show every Pack' : `Show only ${row.name} in the graph`}
                  onClick={() => setOnly(chosen === row.id ? undefined : row.id)}
                >
                  <span>{row.name}</span>
                  <b>{tokens(row.perDay)}</b>
                  <i
                    aria-hidden
                    style={{
                      inlineSize: `${Math.max(1, top ? (100 * row.perDay) / top : 0)}%`,
                      background: colourOf(row.colour),
                    }}
                  />
                </button>
              </li>
            ))}
          </ul>
          <RunRateGraph graph={graph} series={series} only={chosen} />
        </div>
      )}
    </section>
  )
}
