import { useId, useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BookOpenCheck,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Info,
  Layers,
  ListChecks,
  MessageCircle,
  Newspaper,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import type { WorkshopHomeView } from '../runtime/workshop/home'
import { Face } from './Chrome'
import type { Row } from './cards'
import {
  comparable,
  displayed,
  plural,
  series,
  takeaway,
  valueOf,
  type Metric,
  type Progress,
} from './workshop-metrics'

const metrics = { worked: 'Helpful uses', rate: 'Success rate', wolves: 'Wolves helped' } as const
const dayMs = 86_400_000
type People = { member: (id: string) => Row | undefined; chat: (thread: string, event?: string) => void }
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
const stamp = (at: number) =>
  new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function Delta({ current, prior, points = false }: { current: number | null; prior: number | null; points?: boolean }) {
  if (current == null || prior == null) return null
  const change = Number((current - prior).toFixed(1))
  const Icon = change > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span
      className="shop-delta"
      data-up={change > 0 || undefined}
      title={`Previous period · ${prior.toLocaleString(undefined, { maximumFractionDigits: 1 })}${points ? '%' : ''}`}
    >
      {change !== 0 && <Icon aria-hidden size={13} />}
      {change === 0 ? 'Same' : `${change > 0 ? '+' : ''}${change.toLocaleString()}${points ? ' pts' : ''}`}
    </span>
  )
}

function History({ progress, metric }: { progress: Progress; metric: Metric }) {
  const [hover, setHover] = useState<number>()
  const gradient = useId()
  const { days, current, prior, now } = progress
  const compare = comparable(progress)
  const points = series(current, metric),
    previous = series(prior, metric)
  const values = [...points, ...(compare ? previous : [])].filter((v): v is number => v !== null)
  const max = metric === 'rate' ? 100 : Math.ceil(Math.max(2, ...values) / 2) * 2
  const x = (i: number) => (i * 100) / (days - 1),
    y = (v: number) => 100 - (v * 100) / max
  const at = (i: number) => now - (days - 1 - i) * dayMs
  const path = (values: (number | null)[]) =>
    values.map((v, i) => (v == null ? '' : `${values[i - 1] == null ? 'M' : 'L'}${x(i)} ${y(v)}`)).join(' ')
  const plotted = hover ?? days - 1
  const daily = metric === 'rate'
  const pointText = (i: number) => {
    const row = current.points[i]
    return `${stamp(at(i))} · ${displayed(points[i], metric)} ${daily ? 'daily success' : metrics[metric].toLowerCase() + ' so far'} · ${row.worked} helpful, ${row.failed} failed in 24h${compare ? ' · Prior ' + displayed(previous[i], metric) : ''}`
  }
  return (
    <div className="shop-chart">
      <div className="shop-legend">
        <span>{daily ? 'Daily success rate' : 'Running total'}</span>
        {compare ? <span>Previous {days} days</span> : <small>Building comparison history</small>}
      </div>
      <div
        className="shop-plot"
        role="group"
        aria-label={metrics[metric] + ' over time'}
        onMouseLeave={() => setHover(undefined)}
      >
        {[max, max / 2, 0].map((v) => (
          <span className="shop-gridline" key={v} style={{ top: y(v) + '%' }}>
            <span>{displayed(v, metric)}</span>
          </span>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity=".19" />
              <stop offset="100%" stopColor="currentColor" stopOpacity=".015" />
            </linearGradient>
          </defs>
          {!daily && <path d={path(points) + ' L100 100 L0 100 Z'} fill={`url(#${gradient})`} />}
          {compare && (
            <path
              className="shop-prior"
              vectorEffect="non-scaling-stroke"
              d={path(previous)}
              fill="none"
              strokeWidth="1.6"
              strokeDasharray="4 4"
            />
          )}
          <path
            vectorEffect="non-scaling-stroke"
            d={path(points)}
            fill="none"
            stroke="currentColor"
            strokeLinejoin="round"
            strokeWidth="2.6"
          />
        </svg>
        {points.map(
          (v, i) =>
            v != null &&
            (i === plotted || daily) && (
              <i key={i} style={{ left: x(i) + '%', top: y(v) + '%' }} data-active={i === plotted || undefined} />
            ),
        )}
        {Array.from(new Set([0, Math.round((days - 1) / 3), Math.round(((days - 1) * 2) / 3), days - 1])).map((i) => (
          <small className="shop-tick" key={i} style={{ left: x(i) + '%' }}>
            {date(at(i))}
          </small>
        ))}
        <input
          type="range"
          min="0"
          max={days - 1}
          value={plotted}
          aria-label="Inspect chart by day"
          aria-valuetext={pointText(plotted)}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setHover(Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (days - 1)))
          }}
          onFocus={() => setHover(plotted)}
          onBlur={() => setHover(undefined)}
          onChange={(e) => setHover(+e.target.value)}
        />
        {hover !== undefined && (
          <span
            role="tooltip"
            className="shop-tip"
            style={{ left: `clamp(0px, ${x(plotted)}% - 104px, 100% - 208px)` }}
          >
            {pointText(plotted)}
          </span>
        )}
      </div>
    </div>
  )
}

export function Impact({ progress }: { progress: Progress }) {
  const [metric, select] = useState<Metric>('worked')
  const { current: p, prior, days } = progress
  const insight = takeaway(progress)
  return (
    <section className="shop-panel shop-impact" aria-label="Lesson impact">
      <h2>{insight.title}</h2>
      <p>{insight.detail}</p>
      <div className="shop-metrics">
        {(Object.keys(metrics) as Metric[]).map((key) => {
          const value = valueOf(p, key)
          return (
            <button type="button" key={key} aria-pressed={metric === key} onClick={() => select(key)}>
              <span>{metrics[key]}</span>
              <b>{displayed(value, key)}</b>
              {comparable(progress) && <Delta current={value} prior={valueOf(prior, key)} points={key === 'rate'} />}
            </button>
          )
        })}
      </div>
      {p.worked + p.failed > 0 || prior.worked + prior.failed > 0 ? (
        <History key={days + metric} progress={progress} metric={metric} />
      ) : (
        <p className="shop-empty">No reported outcomes in this range.</p>
      )}
      <details className="shop-counts">
        <summary>
          <Info size={14} aria-hidden />
          {plural(p.lessons, 'helpful lesson')} · {p.skipped} skipped · {p.unknown} unrated
        </summary>
        <p>
          Wolves report whether a lesson helped. Only versions written by Workshop agents count. Success rate uses
          helpful and failed reports. Skipped and unrated uses stay out of that rate.
        </p>
        <p>
          Each day covers 24 hours ending at{' '}
          {new Date(progress.now).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. Uses are dated
          when the lesson was opened. Late reports can change the totals. A comparison appears after two full periods of
          history.
        </p>
      </details>
    </section>
  )
}

function Spark({ values }: { values: number[] }) {
  const max = Math.max(1, ...values)
  return (
    <span className="shop-spark" aria-label={`Daily counts ${values.join(', ')}`} role="img">
      {values.map((v, i) => (
        <i key={i} data-empty={!v || undefined} style={{ height: Math.max(7, (v * 100) / max) + '%' }} />
      ))}
    </span>
  )
}

const highlights = (a: Progress['people'][number]) =>
  [
    a.helpful && `${a.helpful} helpful uses by ${plural(a.wolves, 'wolf', 'wolves')}`,
    a.saved && plural(a.saved, 'preference saved', 'preferences saved'),
    a.repairs && plural(a.repairs, 'successful access retry', 'successful access retries'),
    a.resumed && plural(a.resumed, 'job resumed', 'jobs resumed'),
    a.released && plural(a.released, 'lesson released', 'lessons released'),
    a.evaluations && plural(a.evaluations, 'model comparison'),
    ...a.activity,
    a.updates && plural(a.updates, 'update'),
  ].filter(Boolean)
export function CrewHighlights({ progress, member, chat }: { progress: Progress } & People) {
  const entries = progress.people
    .flatMap((a) => {
      const credit = a.resumed
        ? plural(a.resumed, 'job resumed', 'jobs resumed')
        : a.saved
          ? plural(a.saved, 'preference saved', 'preferences saved')
          : a.repairs
            ? plural(a.repairs, 'successful access retry', 'successful access retries')
            : a.evaluations
              ? plural(a.evaluations, 'model comparison')
              : a.helpful
                ? plural(a.helpful, 'helpful use')
                : a.released
                  ? plural(a.released, 'lesson released', 'lessons released')
                  : undefined
      return credit ? [{ a, credit }] : []
    })
    .slice(0, 4)
  if (!entries.length) return null
  return (
    <div className="shop-credits">
      {entries.map(({ a, credit }) => (
        <button type="button" key={a.id} onClick={() => chat(a.thread)} title={`Open ${a.name}’s chat`}>
          <Face agent={member(a.id) ?? a} />
          <span>
            <b>{a.name}</b>
            {credit}
          </span>
          <ArrowUpRight aria-hidden size={14} />
        </button>
      ))}
    </div>
  )
}

function Detail({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="shop-crew-line">
      <Icon size={15} aria-hidden />
      <span>{children}</span>
    </p>
  )
}

export function Crew({ progress, member, chat }: { progress: Progress } & People) {
  const [packs, showPacks] = useState(false)
  const [more, setMore] = useState(false)
  const [byCount, setByCount] = useState(false)
  const { people, recipients, days } = progress
  const count = packs ? recipients.length : people.length
  const limit = more ? count : 6
  const agents = byCount ? [...people].sort((a, b) => b.total - a.total) : people
  return (
    <section className="shop-panel shop-crew" aria-label="Workshop agents and Packs">
      <div className="shop-row">
        <h2>{packs ? 'Pack impact' : 'Crew activity'}</h2>
        <div className="shop-switch">
          {['Crew', 'Packs'].map((name, i) => (
            <button
              type="button"
              key={name}
              aria-pressed={+packs === i}
              onClick={() => {
                showPacks(Boolean(i))
                setMore(false)
              }}
            >
              {name} {i ? recipients.length : people.length}
            </button>
          ))}
        </div>
      </div>
      <div className="shop-columns shop-key">
        <span>{packs ? 'Pack' : 'Agent'}</span>
        <span>{packs ? 'Impact' : 'Highlights'}</span>
        <span>{days} days</span>
        {packs ? (
          <span>Helped</span>
        ) : (
          <button
            type="button"
            aria-pressed={byCount}
            onClick={() => setByCount(!byCount)}
            title="Sort by jobs with replies"
          >
            Jobs {byCount ? '↓' : '↕'}
          </button>
        )}
      </div>
      {packs
        ? recipients.slice(0, limit).map((r) => (
            <details key={r.id}>
              <summary className="shop-columns">
                <b>
                  <ChevronRight size={13} />
                  {r.name}
                </b>
                <span>
                  {[
                    r.wolves && plural(r.wolves, 'wolf', 'wolves'),
                    r.saved && `${r.saved} saved`,
                    r.resumed && `${r.resumed} resumed`,
                    r.repairs && plural(r.repairs, 'successful access retry', 'successful access retries'),
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'No helpful reports'}
                </span>
                <Spark values={r.uses} />
                <strong>{r.helpful}</strong>
              </summary>
              <div>
                <Detail icon={Activity}>
                  {r.helpful} helpful uses · {r.failed} failed
                  {comparable(progress) && ` · ${r.previous} helpful in the prior period`}
                </Detail>
                {progress.wins
                  .filter((win) => win.packId === r.id)
                  .map((win) => (
                    <Detail icon={BookOpenCheck} key={win.author + win.name}>
                      {win.name} · {win.worked} of {win.worked + win.failed} helped
                    </Detail>
                  ))}
              </div>
            </details>
          ))
        : agents.slice(0, limit).map((a) => (
            <details key={a.id}>
              <summary className="shop-columns">
                <b>
                  <ChevronRight size={13} />
                  <Face agent={member(a.id) ?? a} />
                  {a.name}
                </b>
                <span>
                  {highlights(a).slice(0, 2).join(' · ') ||
                    (a.total ? 'Replied on ' + plural(a.total, 'completed job') : '—')}
                </span>
                <Spark values={a.jobs} />
                <strong>{a.total}</strong>
              </summary>
              <div>
                <Detail icon={ListChecks}>
                  {a.total} completed jobs with replies · {a.previous} in the prior period
                </Detail>
                {!!highlights(a).length && <Detail icon={Activity}>{highlights(a).join(' · ')}</Detail>}
                {!!a.failed && (
                  <Detail icon={CircleAlert}>{plural(a.failed, 'reported miss', 'reported misses')}</Detail>
                )}
                {progress.wins
                  .filter((win) => win.author === a.id)
                  .slice(0, 3)
                  .map((win) => (
                    <Detail icon={BookOpenCheck} key={win.packId + win.name}>
                      {win.name} · {win.pack} · {win.worked}/{win.worked + win.failed} helped
                    </Detail>
                  ))}
                {!!a.packs.length && <Detail icon={Layers}>{a.packs.join(' · ')}</Detail>}
                <button type="button" className="shop-link shop-crew-line" onClick={() => chat(a.thread)}>
                  <MessageCircle size={15} aria-hidden />
                  <span>Open {a.name}’s chat</span>
                </button>
              </div>
            </details>
          ))}
      {!count && <p className="shop-empty">No results in this period.</p>}
      <div className="shop-row shop-footnote">
        <span>{packs ? 'Helpful lesson uses by day' : 'Jobs by last reply on completed work'}</span>
        {count > 6 && (
          <button type="button" className="shop-link" onClick={() => setMore(!more)}>
            {more ? 'Show less' : `All ${count} ${packs ? 'Packs' : 'agents'}`}
          </button>
        )}
      </div>
    </section>
  )
}

export function News({
  view,
  member,
  chat,
  mark,
  busy,
  unread,
}: { view: WorkshopHomeView; mark: () => void; busy: boolean; unread: number } & People) {
  const [more, setMore] = useState(false)
  const { wins, people } = view.progress
  const [latest, setLatest] = useState(false)
  const updates = latest ? view.news : [...view.news].sort((a, b) => Number(!!b.win) - Number(!!a.win))
  return (
    <section className="shop-panel shop-news" aria-label="Workshop news">
      <div className="shop-row">
        <h2>What’s new</h2>
        <div className="shop-switch">
          <button type="button" aria-pressed={!latest} onClick={() => setLatest(false)}>
            Highlights
          </button>
          <button type="button" aria-pressed={latest} onClick={() => setLatest(true)}>
            Latest
          </button>
        </div>
      </div>
      {!latest &&
        wins.slice(0, more ? 12 : 2).map((win) => {
          const a = people.find((p) => p.id === win.author)!
          return (
            <details key={win.author + win.name + win.packId} className="shop-win">
              <summary>
                <Sparkles size={16} />
                <span>
                  <b>{win.name}</b>
                  <small>
                    {a.name} · {win.pack} · {win.worked}/{win.worked + win.failed} helped
                  </small>
                </span>
                <ChevronDown size={14} />
              </summary>
              <p>
                {win.names.length === win.wolves && win.wolves
                  ? new Intl.ListFormat().format(win.names)
                  : plural(win.wolves, 'wolf', 'wolves')}{' '}
                in {win.pack} reported success. Last helpful use on {date(win.at)}.
              </p>
              <button className="shop-link" type="button" onClick={() => chat(a.thread)}>
                Talk to {a.name}
              </button>
            </details>
          )
        })}
      {updates.slice(0, more ? 24 : latest || !wins.length ? 6 : 3).map((n) => (
        <details key={n.id}>
          <summary>
            {n.win ? (
              <CircleCheck size={16} />
            ) : member(n.author) ? (
              <Face agent={member(n.author)} />
            ) : (
              <Newspaper size={14} />
            )}
            <span>
              <b>
                {n.win ||
                  n.title.replace(/^Published ([a-z0-9_-]+) v[0-9]+$/, (_, name: string) =>
                    name.replaceAll('-', ' ').replace(/^./, (c: string) => c.toUpperCase()),
                  )}
              </b>
              <small>
                {n.agent} · {stamp(n.at)}
              </small>
            </span>
            <ChevronDown size={14} />
          </summary>
          {n.detail && <p>{n.detail}</p>}
          <button type="button" className="shop-link" onClick={() => chat(n.thread, n.id)}>
            Open update
          </button>
        </details>
      ))}
      {!updates.length && (latest || !wins.length) && (
        <p className="shop-empty">Crew updates appear here as they happen.</p>
      )}
      <div className="shop-row shop-footnote">
        {(updates.length > (latest || !wins.length ? 6 : 3) || (!latest && wins.length > 2)) && (
          <button type="button" className="shop-link" onClick={() => setMore(!more)}>
            {more ? 'Show less' : 'More news'}
          </button>
        )}
        {unread > 0 && (
          <button className="shop-link" type="button" disabled={busy} onClick={mark}>
            Mark all {unread} read
          </button>
        )}
      </div>
    </section>
  )
}
