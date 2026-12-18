import { useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleDashed,
  Clock3,
  Minus,
  X,
} from 'lucide-react'

type CheckRun = { name: string; state: string; url?: string }
const groups = [
  { id: 'failed', label: 'Failed', Icon: X },
  { id: 'pending', label: 'Pending', Icon: Clock3 },
  { id: 'passed', label: 'Passed', Icon: Check },
  { id: 'skipped', label: 'Skipped', Icon: Minus },
  { id: 'neutral', label: 'Neutral', Icon: Minus },
  { id: 'cancelled', label: 'Cancelled', Icon: X },
  { id: 'other', label: 'Other', Icon: CircleDashed },
] as const
type Group = (typeof groups)[number]['id']
function groupOf(state: string): Group {
  switch (state.toUpperCase()) {
    case 'ERROR':
    case 'FAILURE':
    case 'TIMED_OUT':
    case 'ACTION_REQUIRED':
    case 'STARTUP_FAILURE':
      return 'failed'
    case 'PENDING':
    case 'IN_PROGRESS':
    case 'QUEUED':
    case 'WAITING':
    case 'REQUESTED':
    case 'EXPECTED':
      return 'pending'
    case 'SUCCESS':
      return 'passed'
    case 'CANCELLED':
      return 'cancelled'
    case 'NEUTRAL':
      return 'neutral'
    case 'SKIPPED':
      return 'skipped'
    default:
      return 'other'
  }
}
export function PullRequestChecks({
  checks,
  coverage,
  openLink,
}: {
  checks: CheckRun[]
  coverage?: string
  openLink: (url: string) => void
}) {
  const [filter, setFilter] = useState<Group | 'all' | null>(null)
  const buckets = groups.map((group) => ({
    ...group,
    runs: checks.filter((check) => groupOf(check.state) === group.id),
  }))
  const failures = buckets[0].runs
  const selected =
    filter === 'all'
      ? buckets.flatMap((group) => group.runs)
      : filter
        ? buckets.find((group) => group.id === filter)!.runs
        : failures.slice(0, 4)
  const complete =
    coverage?.includes('Check details complete') ||
    coverage?.includes('No reported checks')
  return (
    <section className="item-checks" aria-label="Checks">
      <div className="item-section-heading">
        <Activity className={failures.length ? 'checks-warning' : undefined} />
        <h3>
          {failures.length
            ? failures.length +
              (failures.length === 1 ? ' check failed' : ' checks failed')
            : 'Checks'}
        </h3>
        <span>
          {checks.length
            ? checks.length + (complete ? ' total' : ' reported')
            : ''}
        </span>
      </div>
      {checks.length > 0 && (
        <>
          <div className="check-meter" aria-hidden="true">
            {buckets
              .filter((g) => g.runs.length)
              .map((g) => (
                <i
                  key={g.id}
                  data-tone={g.id}
                  style={{ flexGrow: g.runs.length }}
                />
              ))}
          </div>
          <div className="check-legend" aria-label="Filter checks">
            {buckets
              .filter((g) => g.runs.length)
              .map((g) => (
                <button
                  type="button"
                  key={g.id}
                  aria-label={g.label + ' checks (' + g.runs.length + ')'}
                  aria-pressed={filter === g.id}
                  onClick={() => setFilter(filter === g.id ? null : g.id)}
                >
                  <i data-tone={g.id} />
                  <b>{g.runs.length}</b> {g.label.toLowerCase()}
                </button>
              ))}
          </div>
          {selected.length > 0 && (
            <ul
              className="check-results"
              aria-label={
                filter === null ? 'Failing checks' : 'Selected checks'
              }
            >
              {selected.map((run, i) => {
                const group = buckets.find((g) => g.id === groupOf(run.state))!
                const Icon = group.Icon
                const state = run.state.toLowerCase().replaceAll('_', ' ')
                return (
                  <li key={run.name + i}>
                    <span
                      className="check-result-icon"
                      data-tone={group.id}
                      title={state}
                    >
                      <Icon size={12} />
                    </span>
                    {run.url ? (
                      <button
                        onClick={() => openLink(run.url!)}
                        title={'Open check on GitHub · ' + state}
                      >
                        <span>{run.name}</span>
                        <ArrowUpRight size={12} />
                      </button>
                    ) : (
                      <span>{run.name}</span>
                    )}
                    <small className={group.id === 'other' ? '' : 'sr-only'}>
                      {state}
                    </small>
                  </li>
                )
              })}
            </ul>
          )}
          <button
            className="item-text-control"
            onClick={() => setFilter(filter === 'all' ? null : 'all')}
            aria-expanded={filter === 'all'}
          >
            {filter === 'all'
              ? 'Show fewer checks'
              : 'View all ' + checks.length + ' checks'}
            <ChevronDown size={13} />
          </button>
        </>
      )}
      {!complete ? (
        <p className="item-hint">Check data is incomplete for this revision.</p>
      ) : (
        !checks.length && (
          <p className="item-hint">No checks reported for this revision.</p>
        )
      )}
    </section>
  )
}
