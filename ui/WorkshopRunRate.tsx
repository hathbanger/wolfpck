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
  // The busiest Pack of the month sits at the bottom, where its bars share a baseline. Small ones collect on top.
  const size = (row: Series) => row.days.reduce((sum, n) => sum + n, 0)
  const series = [...rows].sort((a, b) => size(b) - size(a))
  const chosen = rows.some((row) => row.id === only) ? only : undefined
  return (
    <section className="shop-panel shop-rate" aria-label="Run rate">
      <h2>
        <Gauge size={17} aria-hidden /> Run rate <small>{span}, all Packs</small>
      </h2>
      {!packs.length ? (
        <p className="shop-empty">This fills in once a wolf uses a model.</p>
      ) : (
        <div className="shop-rate-body">
          <dl>
            <div>
              <dt>tokens a day</dt>
              <dd>{tokens(perDay)}</dd>
            </div>
            <div>
              <dt>
                last 24 hours
                {days >= 1.5 && change !== 0 && (
                  <span className="shop-delta">
                    <Icon aria-hidden size={13} />
                    {`${Math.abs(change)}% ${change > 0 ? 'above' : 'below'} average`}
                  </span>
                )}
              </dt>
              <dd>{tokens(today)}</dd>
            </div>
            <div>
              <dt>cached</dt>
              <dd>{share(cached)}</dd>
            </div>
            <div>
              <dt>looking after PRs</dt>
              <dd>{share(care)}</dd>
            </div>
            {money && (
              <div>
                <dt>
                  a day on pay-per-use models
                  {money.estimated && <span title="Estimated at list prices"> (estimated)</span>}
                </dt>
                <dd>{dollars(money.perDay)}</dd>
              </div>
            )}
          </dl>
          <RunRateGraph graph={graph} series={series} only={chosen}>
            <ul aria-label="Tokens a day by Pack" data-chosen={chosen && true}>
              {rows.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    aria-pressed={chosen === row.id}
                    title={chosen === row.id ? 'Show every Pack' : `Show only ${row.name} in the graph`}
                    onClick={() => setOnly(chosen === row.id ? undefined : row.id)}
                  >
                    <i aria-hidden style={{ background: colourOf(row.colour) }} />
                    <span>{row.name}</span>
                    <b>{tokens(row.perDay)}</b>
                  </button>
                </li>
              ))}
            </ul>
          </RunRateGraph>
        </div>
      )}
    </section>
  )
}
