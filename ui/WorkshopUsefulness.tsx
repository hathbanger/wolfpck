import { useState } from 'react'
import { ArrowRight, ArrowUpRight, ChartNoAxesColumn, ChevronRight, ThumbsDown, ThumbsUp, Undo2 } from 'lucide-react'
import type { Deliverable } from '../runtime/workshop/deliverables'
import {
  ratingSummary,
  reasonsFor,
  usefulnessReasons,
  type RatingHistory,
  type Reason,
  type Verdict,
} from '../runtime/routine-usefulness'
import { deliveryFocus, type DeliveryFocus } from '../runtime/routine-review'

export type RateReport = (row: Deliverable, verdict: Verdict | null, reason: Reason | null) => void
const suggestions: Partial<Record<Reason, DeliveryFocus>> = {
  wrong: 'proof',
  proof: 'proof',
  repeat: 'change',
  unclear: 'brief',
  next: 'next',
}

export function ReportRating({
  row,
  disabled,
  rate,
  suggest,
}: {
  row: Deliverable
  disabled: boolean
  rate: RateReport
  suggest?: (f: DeliveryFocus) => void
}) {
  if (!row.usefulness) return null
  const { verdict, reason } = row.usefulness
  const tip = reason && suggestions[reason]
  return (
    <div className="wd-rating" role="group" aria-label={'Rate report from run ' + row.slot}>
      <div>
        <strong>Did this help?</strong>
        {(['useful', 'missed'] as const).map((v) => {
          const Icon = v === 'useful' ? ThumbsUp : ThumbsDown
          return (
            <button
              type="button"
              key={v}
              data-grade={v}
              aria-pressed={verdict === v}
              disabled={disabled}
              onClick={() => {
                if (verdict !== v) rate(row, v, null)
              }}
            >
              <Icon size={14} />
              {v === 'useful' ? 'Useful' : 'Missed'}
            </button>
          )
        })}
        {verdict && (
          <button className="wd-undo" disabled={disabled} onClick={() => rate(row, null, null)}>
            <Undo2 size={13} /> Undo
          </button>
        )}
      </div>
      {verdict && (
        <div className="wd-why">
          <span>Why? · Optional</span>
          {reasonsFor[verdict].map((r) => (
            <button
              key={r}
              aria-pressed={reason === r}
              disabled={disabled}
              onClick={() => rate(row, verdict, reason === r ? null : r)}
            >
              {usefulnessReasons[r]}
            </button>
          ))}
        </div>
      )}
      {tip && suggest && row.reviewable && !row.review && (
        <button className="wd-link" disabled={disabled} onClick={() => suggest(tip)}>
          <ArrowRight size={14} /> Ask for “{deliveryFocus[tip][0]}” next run
        </button>
      )}
    </div>
  )
}

type Entry = RatingHistory & { row: Deliverable }
const key = (entry: { source: string; routine: string }) => entry.source + '/' + entry.routine
export function RatingBar({
  rows,
  ratings,
  selected,
  checking,
  onPick,
}: {
  rows: Deliverable[]
  ratings: RatingHistory[]
  selected: string
  checking: boolean
  onPick: (row: Deliverable, slot?: number) => void
}) {
  const [misses, setMisses] = useState(false)
  // Keep the disclosure open through a refresh, but never render a cached
  // verdict or reason until the source Pack confirms visibility again.
  if (checking)
    return (
      <section className="wd-ratings" aria-label="Owner ratings" aria-busy="true">
        <details>
          <summary>Checking ratings…</summary>
        </details>
      </section>
    )
  const byKey = new Map(rows.map((row) => [key(row), row]))
  const history: Entry[] = ratings
    .flatMap((x) => {
      const row = byKey.get(key(x))
      return row ? [{ ...x, row }] : []
    })
    .sort((a, b) => b.at - a.at)
  const score = ratingSummary(history)
  const pending = rows.filter((row) => row.usefulness && !row.usefulness.verdict)
  pending.sort((a, b) => Number(!!b.applied) - Number(!!a.applied))
  const next = pending[pending.findIndex((row) => key(row) === selected) + 1] ?? pending[0]
  if (!score.total && !pending.length) return null
  return (
    <section className="wd-ratings" aria-label="Owner ratings">
      <details>
        <summary>
          <ChevronRight size={14} />
          <ChartNoAxesColumn size={15} />
          <strong>Your ratings · 30 days</strong>
          {score.total ? (
            <>
              <span data-grade="useful">{score.useful} useful</span>
              <span data-grade="missed">{score.missed} missed</span>
            </>
          ) : (
            <span>No ratings yet</span>
          )}
          {!!score.compared && (
            <span>
              After feedback · {score.improved} improved · {score.declined} declined
            </span>
          )}
        </summary>
        <div className="wd-rating-history">
          <p>Ratings you gave in the last 30 days for the routines in view. Only readable reports count.</p>
          <p>
            {score.compared
              ? 'After a requested change, ' +
                score.improved +
                ' went from missed to useful, ' +
                score.declined +
                ' from useful to missed and ' +
                (score.compared - score.improved - score.declined) +
                ' stayed the same.'
              : 'To compare two runs, rate a report, choose a preference for the next run and rate that result when it arrives.'}
          </p>
          {!!score.total && (
            <>
              <button type="button" className="wd-link" aria-pressed={misses} onClick={() => setMisses(!misses)}>
                {misses ? 'Show all ratings' : 'Show misses only'}
              </button>
              {misses && !score.missed && <p>No misses in this view.</p>}
              {history
                .filter((x) => !misses || x.verdict === 'missed')
                .map((x) => (
                  <button
                    className="wd-rated-run"
                    key={key(x) + '/' + x.slot}
                    onClick={(e) => {
                      e.currentTarget.closest('details')?.removeAttribute('open')
                      onPick(x.row, x.slot)
                    }}
                  >
                    <strong>
                      {x.row.wolf} · {x.row.pack}
                    </strong>
                    <span>
                      {x.row.title} · Run {x.slot}
                      {x.prior && (
                        <small>
                          {deliveryFocus[x.prior.focus][0]} · Run {x.prior.slot} was {x.prior.verdict}
                        </small>
                      )}
                    </span>
                    <span data-grade={x.verdict}>
                      {x.verdict === 'useful' ? 'Useful' : 'Missed'}
                      {x.reason && ' · ' + usefulnessReasons[x.reason]}
                    </span>
                    <time>{new Date(x.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time>
                    <ArrowUpRight size={14} />
                  </button>
                ))}
            </>
          )}
        </div>
      </details>
      {next && (
        <button className="wd-link" onClick={() => onPick(next)}>
          Next unrated · {pending.length}
          <ArrowRight size={14} />
        </button>
      )}
    </section>
  )
}
