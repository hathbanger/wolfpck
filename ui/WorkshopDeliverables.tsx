import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  BadgeCheck,
  FileSearch,
  CircleHelp,
  History,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock3,
  FileText,
  Inbox,
  MessageSquare,
  RefreshCw,
  Search,
  TriangleAlert,
} from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Deliverable } from '../runtime/workshop/deliverables'
import { deliveryFocus, type DeliveryFocus } from '../runtime/routine-review'
import type { RatingHistory, Usefulness } from '../runtime/routine-usefulness'
import { ReportRating, RatingBar, type RateReport } from './WorkshopUsefulness'
import { api } from './api'
import { startVisibleRefresh } from './visible-interval'
import './workshop-deliverables.css'

const key = (item: Deliverable) => item.source + '/' + item.routine
const attention = new Set(['Missing', 'Stopped early', 'Overdue', 'Restricted', 'No evaluation', 'Unconfirmed'])
const signals = {
  confirmed: [BadgeCheck, 'Confirmed', 'Verified delivery or a recorded comparison with both worker receipts'],
  checked: [FileSearch, 'Evidence', 'A Page, a successful source read or a linked verification step'],
  unverified: [CircleHelp, 'Unverified', 'Output with no supporting read or receipt'],
  attention: [TriangleAlert, 'Check needed', 'A failed check, unavailable source or missing result'],
  waiting: [Clock3, 'Waiting', 'No finished run yet'],
} as const
type Level = keyof typeof signals
const flag = (row: Deliverable) =>
  attention.has(row.kind) || row.outcome?.level === 'attention' || row.latestHold || row.overdue || row.skipped > 0
const reports = new Set(['Page', 'Reply', 'Brief'])
const time = (ms: number | null) =>
  ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
const explanation: Record<string, string> = {
  'Quiet brief': 'The wolf filed a quiet brief. Whether anything changed is unverified.',
  'Stopped early': 'The run stopped early. Check any partial output before retrying.',
  'No evaluation': 'No comparison was recorded for this run. A reply alone cannot verify the result.',
  Unconfirmed: 'Slack delivery is unconfirmed. Check the destination before retrying.',
  Restricted: 'The source is hidden or its context has expired.',
  Missing: 'The run ended without a visible report.',
  Upcoming: 'Waiting for the first scheduled run.',
  'In progress': 'The run is still open.',
  Paused: 'The schedule is paused.',
  Overdue: 'The scheduled time passed without a recorded run.',
  Ended: 'This routine has ended.',
}

function Report({ text }: { text: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="wd-report">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        disallowedElements={['img', 'input']}
        components={{
          a: ({ href, children }) =>
            href?.startsWith('https://') ? (
              <button
                className="wd-link"
                title={href}
                onClick={() => void api.command('openDocumentLink', { url: href }).catch(() => setFailed(true))}
              >
                {children}
                <ArrowUpRight size={13} />
              </button>
            ) : (
              <>{children}</>
            ),
        }}
      >
        {text}
      </Markdown>
      {failed && <p role="alert">Couldn’t open that link.</p>}
    </div>
  )
}

function Gaps({ row }: { row: Deliverable }) {
  const [page, go] = useState(0)
  const size = 10,
    total = row.holds.reduce((sum, hold) => sum + hold.slots, row.skipped)
  if (!total) return null
  const entries = Array.from({ length: Math.min(size, total - page * size) }, (_, offset) => {
    let index = page * size + offset
    for (const hold of row.holds) {
      if (index < hold.slots) return hold.reason + ' before dispatch · ' + time(hold.due + index * hold.interval)
      index -= hold.slots
    }
    for (const range of row.ranges) {
      if (index < range.count)
        return 'Missing run ' + (range.first + index) + ' · ' + time(range.due + index * range.interval)
      index -= range.count
    }
  })
  return (
    <details>
      <summary>
        <ChevronRight size={15} />
        {total} scheduled {total === 1 ? 'time' : 'times'} without a run
      </summary>
      {entries.map((text, i) => (
        <p key={i} className="wd-note">
          {text}
        </p>
      ))}
      {total > size && (
        <div className="wd-meta">
          <button className="wd-link" disabled={!page} onClick={() => go(page - 1)}>
            Previous
          </button>
          {page + 1} / {Math.ceil(total / size)}
          <button className="wd-link" disabled={(page + 1) * size >= total} onClick={() => go(page + 1)}>
            Next
          </button>
        </div>
      )}
    </details>
  )
}

function Evidence({ row, previous }: { row: Deliverable; previous?: Deliverable }) {
  if (!row.outcome || row.outcome.level === 'waiting') return null
  const { level, label, reason } = row.outcome
  const [Icon] = signals[level]
  return (
    <div className="wd-evidence" data-level={level}>
      <Icon size={17} aria-hidden />
      <div>
        <strong>{label}</strong> {reason}
        {row.historical && (
          <div>
            <History size={13} aria-hidden /> Saved report · A source has changed since this run.
          </div>
        )}
        {previous?.outcome && previous.outcome.label !== label && (
          <div>
            Run {previous.slot} · {previous.outcome.label}
          </div>
        )}
      </div>
    </div>
  )
}

function Result({ row, previous }: { row: Deliverable; previous?: Deliverable }) {
  return (
    <>
      <div className="wd-meta">
        <span data-warn={attention.has(row.kind) || undefined}>{row.kind}</span>
        {row.slot != null && (
          <>
            Run {row.slot} · {time(row.scheduled)} · {row.tools} successful tool {row.tools === 1 ? 'call' : 'calls'}
          </>
        )}
      </div>
      <Evidence row={row} previous={previous} />
      {row.overdue && row.task && (
        <p className="wd-note">Overdue since {time(row.due)}. The last run is shown below.</p>
      )}
      {row.applied && (
        <p className="wd-feedback">
          <Check size={14} /> Included “{deliveryFocus[row.applied.focus][0]}” from{' '}
          {row.applied.slot ? 'run ' + row.applied.slot : 'the starting report'} in this run’s instructions.
        </p>
      )}
      <Gaps row={row} />
      {explanation[row.kind] &&
        (!row.outcome ||
          row.outcome.level === 'waiting' ||
          ['Quiet brief', 'Stopped early', 'Overdue', 'Missing'].includes(row.kind)) && (
          <p className="wd-note">{explanation[row.kind]}</p>
        )}
      {row.content && <Report text={row.content} />}
      {row.page &&
        (row.page.url.startsWith('https://') ? (
          <Report text={`[Open Wolfpack Page](${row.page.url}) · ${row.page.title}`} />
        ) : (
          <p>{row.page.title}</p>
        ))}
      {row.slackPage?.url.startsWith('https://') && (
        <Report text={`[Open Page sent to Slack](${row.slackPage.url}) · ${row.slackPage.title}`} />
      )}
      {!row.reviewable && row.review && (
        <p className="wd-feedback">Owner feedback · {deliveryFocus[row.review.focus][0]}</p>
      )}
    </>
  )
}

type Results = { items: Deliverable[]; more: boolean; ratings?: RatingHistory[] }
function Reader({
  pack,
  selected,
  checking,
  slot,
  latest,
  refreshRatings,
  back,
  refresh,
}: {
  pack: string
  selected: Deliverable
  checking: boolean
  slot?: number
  latest: () => void
  refreshRatings: () => void
  back: () => void
  refresh: () => void
}) {
  const [data, setData] = useState<Results & { verified: Deliverable }>()
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, retry] = useState(0)
  const { source, routine } = selected
  const [pages, setPages] = useState(1)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let live = true
    // Each feed poll or wake replaces selected, even when the latest result is unchanged.
    // Revalidate all loaded history as an earlier reply or grant may have been withdrawn.
    async function read() {
      const items: Deliverable[] = []
      let more = true
      for (let i = 0; i < pages && more; i++) {
        const before = items.at(-1)?.slot ?? (slot ? slot + 1 : undefined)
        const batch: Results = await api.command('workshopDeliverables', {
          pack,
          source,
          routine,
          ...(before && { before }),
        })
        if (!live) return
        if (!i && slot && batch.items[0]?.slot !== slot) throw Error('Run no longer available.')
        items.push(...batch.items)
        more = batch.more && !!batch.items.length
      }
      setData({ items, more, verified: selected })
      setFailed('')
    }
    setLoading(true)
    void read()
      .catch(() => {
        if (live) {
          setData(undefined)
          setFailed('Couldn’t load the report.')
        }
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [pack, selected, source, routine, attempt, pages, slot])
  // Discard the rendered history as soon as a poll starts. Preserve the open
  // disclosure controls so that an older withdrawal can be shown in place.
  const currentHistory = !checking && !loading && data?.verified === selected
  const row = slot && !currentHistory ? undefined : data?.items[0]
  const rate: RateReport = async (item, verdict, reason) => {
    const grade = item.usefulness
    if (!grade || busy) return
    setBusy(true)
    try {
      const saved: Usefulness = await api.command('workshopDeliveryReview', {
        pack,
        source,
        routine,
        usefulness: { task: item.task, report: grade.report, expected: grade.revision, verdict, reason },
      })
      setData(
        (d) =>
          d && {
            ...d,
            items: d.items.map((x) =>
              x.task === item.task && x.usefulness?.report === grade.report ? { ...x, usefulness: saved } : x,
            ),
          },
      )
      setFailed('')
      refreshRatings()
    } catch {
      setFailed('Couldn’t confirm the rating. Reload to check it.')
    } finally {
      setBusy(false)
    }
  }
  const save = async (focus: DeliveryFocus) => {
    if (!row || busy) return
    setBusy(true)
    try {
      const review = await api.command('workshopDeliveryReview', {
        pack,
        source,
        routine,
        task: row.task,
        artifact: row.artifact,
        expected: row.review?.revision ?? null,
        focus: row.review?.focus === focus ? null : focus,
      })
      setData((d) => d && { ...d, items: [{ ...row, review }, ...d.items.slice(1)] })
      setFailed('')
      refresh()
    } catch {
      setFailed('Refresh the latest report to check whether your feedback was saved.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="wd-reader" aria-label="Routine report" role="region">
      <button className="wd-list-back" onClick={back}>
        <ArrowLeft size={15} /> All deliverables
      </button>
      <div className="wd-meta">
        <strong>{selected.wolf}</strong> · {selected.pack}
      </div>
      <h2>{selected.title}</h2>
      {!!slot && (
        <button className="wd-link" onClick={latest}>
          <ArrowLeft size={14} /> Back to latest report
        </button>
      )}
      {!row && !failed && <p role="status">Opening report…</p>}
      {failed && (
        <p role="alert">
          {failed}{' '}
          <button className="wd-link" onClick={() => retry((i) => i + 1)}>
            Reload
          </button>
        </p>
      )}
      {row && data && (
        <>
          {!slot && (
            <div className="wd-next">
              <Clock3 size={14} />
              {row.ended
                ? 'Ended'
                : row.paused
                  ? 'Paused'
                  : row.overdue
                    ? 'Overdue · ' + time(row.due)
                    : 'Next run · ' + time(row.due)}
            </div>
          )}
          {currentHistory && (
            <ReportRating row={row} disabled={busy || !!failed} rate={rate} suggest={(f) => void save(f)} />
          )}
          <Result row={row} previous={currentHistory ? data.items[1] : undefined} />
          {row.fromBaseline && row.baseline && (
            <>
              <h3>Starting report · {time(row.baseline.at)}</h3>
              <p className="wd-note">Independent baseline · separate from scheduled work</p>
              <Report text={row.baseline.report} />
            </>
          )}
          {row.reviewable && (
            <div className="wd-controls" role="group" aria-label="Feedback for next run">
              <b>{row.fromBaseline ? 'Review the starting report for the next run' : 'For the next run'}</b>
              <div>
                {(Object.keys(deliveryFocus) as DeliveryFocus[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    disabled={busy || !!failed}
                    aria-pressed={row.review?.focus === f}
                    onClick={() => void save(f)}
                  >
                    {row.review?.focus === f && <Check size={13} />}
                    {deliveryFocus[f][0]}
                  </button>
                ))}
              </div>
              <p role="status">
                {row.review
                  ? 'Saved · ' + deliveryFocus[row.review.focus][1] + ' Select again to undo.'
                  : 'Choose one preference for this routine only.'}
              </p>
            </div>
          )}
          {!row.fromBaseline && row.baseline && (
            <details className="wd-baseline" open={!row.content && !row.page}>
              <summary>
                <ChevronRight size={15} /> Starting report · {time(row.baseline.at)}
              </summary>
              <p className="wd-note">Independent baseline · separate from scheduled work</p>
              <Report text={row.baseline.report} />
            </details>
          )}
          {data.items.length > 1 && <h3>Earlier runs</h3>}
          {data.items.slice(1).map((item) => (
            <details key={item.task}>
              <summary>
                <ChevronRight size={15} /> {time(item.scheduled)} · {currentHistory ? item.kind : 'Checking access…'}
                {currentHistory && item.outcome && ' · ' + item.outcome.label}
                {currentHistory && item.review && ' · Reviewed'}
                {currentHistory &&
                  item.usefulness?.verdict &&
                  (item.usefulness.verdict === 'useful' ? ' · Useful' : ' · Missed')}
              </summary>
              {currentHistory && (
                <>
                  <ReportRating row={item} disabled={busy || !!failed} rate={rate} />
                  <Result row={item} />
                </>
              )}
            </details>
          ))}
          {data.more && (
            <button className="wd-link" disabled={busy || loading} onClick={() => setPages((n) => n + 1)}>
              Load earlier runs
            </button>
          )}
        </>
      )}
    </div>
  )
}

function preview(row: Deliverable) {
  return (row.content || row.page?.title || row.baseline?.report || explanation[row.kind] || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*#`|_]/g, '')
    .trim()
}

export function WorkshopDeliverables({ pack, back }: { pack: string; back: () => void }) {
  const [rows, setRows] = useState<Deliverable[]>()
  const [search, query] = useState('')
  const [source, scope] = useState('')
  const [filter, show] = useState('All')
  const [level, inspect] = useState<Level | null>(null)
  const [selected, setSelected] = useState('')
  const [target, setTarget] = useState<number>()
  const [ratings, setRatings] = useState<RatingHistory[]>([])
  const [gradeRefresh, reloadGrades] = useState(0)
  function select(value: string, slot?: number) {
    setSelected(value)
    setTarget(slot)
  }
  const [refresh, reload] = useState(0)
  const [failed, setFailed] = useState(false)
  const [checking, setChecking] = useState(false)
  const ended = filter === 'Ended'
  const update = () => reload((i) => i + 1)
  useEffect(
    () =>
      startVisibleRefresh(
        async (current) => {
          setChecking(true)
          try {
            const result: Results = await api.command('workshopDeliverables', { pack, ended })
            if (current()) {
              setChecking(false)
              setRows(result.items)
              setRatings(result.ratings ?? [])
              setFailed(false)
            }
          } catch {
            if (current()) {
              setRows(undefined)
              setFailed(true)
            }
          }
        },
        30000,
        { refreshOnWake: true },
      ),
    [pack, ended, refresh, gradeRefresh],
  )
  const options = new Map(rows?.map((row) => [row.source, row.pack]))
  const matches = (rows ?? []).filter(
    (row) =>
      (!source || row.source === source) &&
      [
        row.wolf,
        row.pack,
        row.title,
        row.content,
        row.baseline?.report,
        row.outcome?.label,
        row.historical ? 'saved report' : ' ',
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  const active = matches.filter((row) => !row.paused && !row.ended)
  const filters: Record<string, Deliverable[]> = {
    All: active,
    Reports: active.filter((row) => !row.latestHold && !row.overdue && reports.has(row.kind)),
    'Needs attention': active.filter(flag),
    Quiet: active.filter((row) => row.kind === 'Quiet brief'),
    Upcoming: active.filter((row) => row.kind === 'Upcoming'),
    Reviewed: active.filter((row) => row.review || row.applied || row.usefulness?.verdict),
    Paused: matches.filter((row) => row.paused),
    Ended: ended ? matches : [],
  }
  const subset = filters[filter]
  const visible = level ? subset.filter((row) => row.outcome?.level === level) : subset
  const reading = visible.find((row) => key(row) === selected)
  const current = reading ?? visible[0]
  return (
    <section className="shop wd" aria-label="Workshop deliverables">
      <div className="shop-heading">
        <button className="shop-plain" onClick={back}>
          <ArrowLeft size={15} /> Workshop
        </button>
        <h1>Deliverables</h1>
        <span className="shop-running">Latest run per routine · Owner only</span>
        <button className="shop-plain" onClick={update} aria-label="Refresh deliverables">
          <RefreshCw size={15} />
        </button>
      </div>
      <div className="wd-filters">
        <label>
          <Search size={16} />
          <input
            aria-label="Search deliverables"
            placeholder="Search reports, wolves or routines"
            value={search}
            onChange={(e) => {
              query(e.target.value)
              select('')
            }}
          />
        </label>
        <select
          aria-label="Filter deliverables by Pack"
          value={source}
          onChange={(e) => {
            scope(e.target.value)
            select('')
          }}
        >
          <option value="">All Packs</option>
          {[...options]
            .sort((a, b) => a[1].localeCompare(b[1]))
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </select>
      </div>
      <div className="wd-tabs">
        {Object.entries(filters).map(([name, list]) => (
          <button
            aria-pressed={filter === name}
            key={name}
            onClick={() => {
              if ((name === 'Ended') !== ended) {
                setRows(undefined)
                scope('')
              }
              inspect(null)
              show(name)
              select('')
            }}
          >
            {name}
            {rows && (name === 'Ended') === ended && <span>{list.length}</span>}
          </button>
        ))}
      </div>
      {rows && (level || subset.some((row) => row.outcome)) && (
        <div className="wd-signals" role="group" aria-label="Run evidence">
          {(Object.keys(signals) as Level[]).map((id) => {
            const [Icon, name, hint] = signals[id]
            const total = subset.filter((row) => row.outcome?.level === id).length
            return (
              <button
                type="button"
                key={id}
                title={hint}
                data-level={id}
                aria-pressed={level === id}
                disabled={!total && level !== id}
                onClick={() => {
                  inspect(level === id ? null : id)
                  select('')
                }}
              >
                <Icon size={16} aria-hidden />
                <strong>{total}</strong>
                {name}
              </button>
            )
          })}
        </div>
      )}
      {rows && (
        <RatingBar
          rows={visible}
          ratings={ratings}
          checking={checking}
          selected={selected}
          onPick={(row, slot) => select(key(row), slot === row.slot ? undefined : slot)}
        />
      )}
      {failed ? (
        <p role="alert">
          Couldn’t load deliverables.{' '}
          <button className="wd-link" onClick={update}>
            Try again
          </button>
        </p>
      ) : !rows ? (
        <p role="status">Loading deliverables…</p>
      ) : !current ? (
        <p className="shop-panel">No routines match this view.</p>
      ) : (
        <div className="shop-panel wd-body" data-reading={!!reading}>
          <div className="wd-items" role="group" aria-label="Routine feed">
            {visible.map((row) => {
              const warn = flag(row)
              const Icon = warn
                ? TriangleAlert
                : row.kind === 'Reply'
                  ? MessageSquare
                  : reports.has(row.kind)
                    ? FileText
                    : row.task
                      ? Inbox
                      : Clock3
              return (
                <button key={key(row)} aria-pressed={current === row} onClick={() => select(key(row))}>
                  <span className="wd-meta">
                    <Icon size={15} data-warn={warn || undefined} />
                    <strong>{row.wolf}</strong> · {row.pack}
                    {!checking && row.usefulness?.verdict && (
                      <small data-grade={row.usefulness.verdict}>
                        {row.usefulness.verdict === 'useful' ? 'Useful' : 'Missed'}
                      </small>
                    )}
                    <time>{time(row.scheduled ?? row.due)}</time>
                  </span>
                  <b>{row.title}</b>
                  <span className="wd-preview">{preview(row)}</span>
                  <span className="wd-meta">
                    <span data-warn={warn || undefined}>
                      {row.latestHold ? 'Held before dispatch' : row.overdue ? 'Overdue' : row.kind}
                    </span>
                    {row.outcome && row.outcome.level !== 'waiting' && (
                      <small data-level={row.outcome.level}>{row.outcome.label}</small>
                    )}
                    {row.skipped > 0 && <span data-warn>{row.skipped} missed</span>}
                    {row.review
                      ? 'Feedback saved'
                      : row.applied
                        ? 'Feedback included'
                        : !row.content && row.baseline
                          ? 'Starting report'
                          : ''}
                  </span>
                </button>
              )
            })}
          </div>
          <Reader
            checking={checking}
            slot={reading ? target : undefined}
            latest={() => select(key(current))}
            refreshRatings={() => reloadGrades((n) => n + 1)}
            key={[
              key(current),
              current.artifact,
              reading ? target : undefined,
              current.review?.revision,
              current.baseline?.at,
              current.historical,
              current.outcome?.label,
              current.outcome?.reason,
              refresh,
            ].join('/')}
            pack={pack}
            selected={current}
            back={() => select('')}
            refresh={update}
          />
        </div>
      )}
    </section>
  )
}
