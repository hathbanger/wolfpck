import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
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
import { api } from './api'
import { startVisibleRefresh } from './visible-interval'
import './workshop-deliverables.css'

const key = (item: Deliverable) => item.source + '/' + item.routine
const attention = new Set(['Missing', 'Stopped early', 'Overdue', 'Restricted', 'No evaluation', 'Unconfirmed'])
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

function Result({ row }: { row: Deliverable }) {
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
      {explanation[row.kind] && <p className="wd-note">{explanation[row.kind]}</p>}
      {row.content && <Report text={row.content} />}
      {row.page &&
        (row.page.url.startsWith('https://') ? (
          <Report text={`[Open Wolfpack Page](${row.page.url}) · ${row.page.title}`} />
        ) : (
          <p>{row.page.title}</p>
        ))}
      {!row.reviewable && row.review && (
        <p className="wd-feedback">Owner feedback · {deliveryFocus[row.review.focus][0]}</p>
      )}
    </>
  )
}

type Results = { items: Deliverable[]; more: boolean }
function Reader({
  pack,
  selected,
  back,
  refresh,
}: {
  pack: string
  selected: Deliverable
  back: () => void
  refresh: () => void
}) {
  const [data, setData] = useState<Results>()
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, retry] = useState(0)
  const { source, routine } = selected
  const top = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    top.current?.scrollTo(0, 0)
    void api
      .command('workshopDeliverables', { pack, source, routine })
      .then((result: Results) => {
        if (live) {
          setData(result)
          setFailed('')
        }
      })
      .catch(() => {
        if (live) setFailed('Couldn’t load the report.')
      })
    return () => {
      live = false
    }
  }, [pack, source, routine, attempt])
  const row = data?.items[0]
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
  async function older() {
    if (!data || busy) return
    setBusy(true)
    try {
      const result: Results = await api.command('workshopDeliverables', {
        pack,
        source,
        routine,
        before: data.items.at(-1)?.slot,
      })
      setData({ items: [...data.items, ...result.items], more: result.more })
      setFailed('')
    } catch {
      setFailed('Couldn’t load earlier runs.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="wd-reader" ref={top} aria-label="Routine report" role="region">
      <button className="wd-list-back" onClick={back}>
        <ArrowLeft size={15} /> All deliverables
      </button>
      <div className="wd-meta">
        <strong>{selected.wolf}</strong> · {selected.pack}
      </div>
      <h2>{selected.title}</h2>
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
          <Result row={row} />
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
                <ChevronRight size={15} /> {time(item.scheduled)} · {item.kind}
                {item.review && ' · Reviewed'}
              </summary>
              <Result row={item} />
            </details>
          ))}
          {data.more && (
            <button className="wd-link" disabled={busy} onClick={() => void older()}>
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
  const [selected, select] = useState('')
  const [refresh, reload] = useState(0)
  const [failed, setFailed] = useState(false)
  const ended = filter === 'Ended'
  const update = () => reload((i) => i + 1)
  useEffect(
    () =>
      startVisibleRefresh(
        async (current) => {
          try {
            const result: Results = await api.command('workshopDeliverables', { pack, ended })
            if (current()) {
              setRows(result.items)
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
    [pack, ended, refresh],
  )
  const options = new Map(rows?.map((row) => [row.source, row.pack]))
  const matches = (rows ?? []).filter(
    (row) =>
      (!source || row.source === source) &&
      [row.wolf, row.pack, row.title, row.content, row.baseline?.report]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  const active = matches.filter((row) => !row.paused && !row.ended)
  const filters: Record<string, Deliverable[]> = {
    All: active,
    Reports: active.filter((row) => !row.latestHold && !row.overdue && reports.has(row.kind)),
    'Needs attention': active.filter(
      (row) => row.latestHold || row.overdue || row.skipped > 0 || attention.has(row.kind),
    ),
    Quiet: active.filter((row) => row.kind === 'Quiet brief'),
    Upcoming: active.filter((row) => row.kind === 'Upcoming'),
    Reviewed: active.filter((row) => row.review || row.applied),
    Paused: matches.filter((row) => row.paused),
    Ended: ended ? matches : [],
  }
  const visible = filters[filter]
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
              show(name)
              select('')
            }}
          >
            {name}
            {rows && (name === 'Ended') === ended && <span>{list.length}</span>}
          </button>
        ))}
      </div>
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
              const warn = attention.has(row.kind) || row.latestHold || row.overdue || row.skipped > 0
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
                    <time>{time(row.scheduled ?? row.due)}</time>
                  </span>
                  <b>{row.title}</b>
                  <span className="wd-preview">{preview(row)}</span>
                  <span className="wd-meta">
                    <span data-warn={warn || undefined}>
                      {row.latestHold ? 'Held before dispatch' : row.overdue ? 'Overdue' : row.kind}
                    </span>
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
            key={[key(current), current.artifact, current.review?.revision, current.baseline?.at, refresh].join('/')}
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
