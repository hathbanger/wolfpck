import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  AlarmClock,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  Clock3,
  Hourglass,
  PauseCircle,
  Search,
  Activity,
  UserRound,
  TriangleAlert,
  ListFilter,
  ArrowDown,
} from 'lucide-react'
import type { Listing, Overview } from './Routines'
import type { Row } from './cards'
import { Face, coatColor } from './Chrome'
import { wolfColors } from './wolf-shape'
import { currentSchedule, due } from './routine-order'
import { displayTime } from './display-time'
import './current-routines.css'

const groupIcons = {
  'Outside filters': ListFilter,
  'Needs attention': TriangleAlert,
  'Right now': Activity,
  Today: CalendarDays,
  Tomorrow: CalendarDays,
  Later: CalendarRange,
  Paused: PauseCircle,
}
const pageSize = 12
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
type Entry = ReturnType<typeof currentSchedule<Listing>>[number]

function Timing({ entry, now, outside }: { entry: Entry; now: number; outside: boolean }) {
  const { item, group, state, paused } = entry
  const next = item.next
  if (state === 'Scheduled' && next) {
    return (
      <span className="rq-time" title={displayTime(next)}>
        {(outside || group === 'Later') && <small>{date.format(next)}</small>}
        <Clock3 size={13} aria-hidden />
        <time aria-label={displayTime(next)} dateTime={new Date(next).toISOString()}>
          {time.format(next)}
        </time>
      </span>
    )
  }
  const Icon =
    state === 'Due now'
      ? AlarmClock
      : state === 'Running'
        ? Activity
        : state === 'Paused'
          ? PauseCircle
          : group === 'Needs attention'
            ? TriangleAlert
            : Hourglass
  return (
    <>
      <span className="rq-badge" data-status={state} data-attention={group === 'Needs attention' || undefined}>
        <Icon size={13} aria-hidden />
        {state}
      </span>
      {paused && state !== 'Paused' ? (
        <small>Schedule paused</small>
      ) : (
        !paused && next != null && !due(next, now) && <small>Next · {displayTime(next)}</small>
      )}
    </>
  )
}

export function CurrentRoutines({
  items,
  agents,
  day,
  selected,
  toggle,
  details,
}: {
  items: Listing[]
  agents: Row[]
  day: Overview['day']
  selected?: string
  toggle: (id?: string) => void
  details: (item: Listing) => ReactNode
}) {
  const [query, search] = useState('')
  const [wolf, chooseWolf] = useState('')
  const [status, chooseStatus] = useState('')
  const [limit, show] = useState(pageSize)
  const now = day?.now ?? Date.now()
  const queue = currentSchedule(items, day?.runs ?? [], now)
  const members = new Map(agents.map((a) => [a.id, a]))
  const wolves = new Map(items.map(({ record: r }) => [r.member, r.name]))
  const wanted = query.trim().toLowerCase()
  const candidates = queue.filter(({ item }) => {
    const r = item.record
    return (
      (!wolf || r.member === wolf) &&
      (!wanted || [item.title, r.name, r.instruction, item.cadence].join(' ').toLowerCase().includes(wanted))
    )
  })
  const statuses = new Map<string, number>()
  for (const row of candidates) statuses.set(row.state, (statuses.get(row.state) ?? 0) + 1)
  const matches = status ? candidates.filter((row) => row.state === status) : candidates
  // Deep links and new routines must open even outside the first page.
  const index = selected ? matches.findIndex((row) => row.item.id === selected) : -1
  const length = Math.max(limit, index + 1)
  useEffect(() => {
    if (length > limit) show(length)
  }, [length, limit])
  // A run can change status while the owner is editing. Keep its keyed form mounted
  // outside the filtered counts until the owner closes it or opens another routine.
  const outside = selected && index === -1 ? queue.find((row) => row.item.id === selected) : undefined
  const visible = matches.slice(0, length)
  if (outside) visible.unshift(outside)
  const section = (entry?: Entry) => entry && (entry === outside ? 'Outside filters' : entry.group)
  const reset = () => {
    search('')
    chooseWolf('')
    chooseStatus('')
    show(pageSize)
  }
  return (
    <>
      <div className="rq-tools">
        <label className="rq-search">
          <Search size={16} aria-hidden />
          <input
            type="search"
            value={query}
            aria-label="Find a routine"
            placeholder="Search routines"
            onChange={(event) => {
              search(event.target.value)
              show(pageSize)
            }}
          />
        </label>
        <label>
          <UserRound size={15} aria-hidden />
          <select
            aria-label="Filter by wolf"
            value={wolf}
            onChange={(event) => {
              chooseWolf(event.target.value)
              show(pageSize)
            }}
          >
            <option value="">All wolves</option>
            {wolf && !wolves.has(wolf) && <option value={wolf}>Unavailable wolf</option>}
            {[...wolves]
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([id, name]) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
          </select>
          <ChevronDown size={14} aria-hidden />
        </label>
        <label>
          <ListFilter size={16} aria-hidden />
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(event) => {
              chooseStatus(event.target.value)
              show(pageSize)
            }}
          >
            <option value="">All statuses</option>
            {status && !statuses.has(status) && <option value={status}>{status} (0)</option>}
            {[...statuses].map(([label, n]) => (
              <option key={label} value={label}>
                {label} ({n})
              </option>
            ))}
          </select>
          <ChevronDown size={14} aria-hidden />
        </label>
      </div>
      {(wolf || status || wanted) && (
        <div className="rq-results">
          <span role="status">
            {matches.length ? `${matches.length} of ${items.length} routines` : 'No matching routines'}
          </span>
          <button type="button" onClick={reset}>
            Clear filters
          </button>
        </div>
      )}
      <ul className="rq-list" aria-label="Current routines">
        {visible.map((entry, i) => {
          const { item, group } = entry
          const { record: r } = item
          const open = selected === item.id
          const agent = members.get(r.member)
          const heading = section(entry)!
          const start = section(visible[i - 1]) !== heading
          const end = section(visible[i + 1]) !== heading
          const GroupIcon = groupIcons[heading]
          const accent = agent ? wolfColors[coatColor(agent)][0] : 'var(--quiet)'
          const count = start ? matches.filter((row) => row.group === group).length : 0
          return (
            <li key={item.id} id={'routine-' + item.id} data-first={start || undefined} data-last={end || undefined}>
              {start && (
                <h3>
                  <GroupIcon size={16} aria-hidden />
                  {heading}
                  {entry !== outside && <small>{count}</small>}
                </h3>
              )}
              <div className="rq-item">
                <button
                  type="button"
                  className="rq-row"
                  aria-expanded={open}
                  aria-label={item.title}
                  aria-describedby={'cadence-' + item.id + ' next-' + item.id}
                  onClick={() => toggle(open ? undefined : item.id)}
                >
                  <span className="rq-avatar" style={{ '--coat': accent } as CSSProperties}>
                    {agent ? <Face agent={agent} /> : <UserRound size={18} aria-hidden />}
                  </span>
                  <span className="rq-name">
                    <strong title={item.title}>{item.title}</strong>
                    <small id={'cadence-' + item.id}>
                      {r.name} · {item.cadence}
                    </small>
                  </span>
                  <span className="rq-when" id={'next-' + item.id}>
                    <Timing entry={entry} now={now} outside={entry === outside} />
                  </span>
                  {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
                </button>
                {open && (
                  <section className="routine-detail" aria-label={item.title + ' details'}>
                    {details(item)}
                  </section>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {matches.length > length && (
        <button type="button" className="rq-more" onClick={() => show(length + pageSize)}>
          <ArrowDown size={14} aria-hidden /> Show more{' '}
          <small>
            {length} of {matches.length}
          </small>
        </button>
      )}
    </>
  )
}
