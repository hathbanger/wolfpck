import { useEffect, useRef, useState } from 'react'
import type { CrewItem, CrewKind, crewFeed } from '../../runtime/workshop/crew-feed'
import { crewKindLabels, crewKindOrder as order, dayHeading, dayStart, forLine, groupByDay } from './crew-feed-format'
import { Button } from '../Button'
import { message } from './useAgentApps'
import './crew-feed.css'

type Feed = ReturnType<typeof crewFeed>
type Filters = { kind: CrewKind | ''; team: string; q: string; day: string }

function Entry({ item }: { item: CrewItem }) {
  const sections = [
    item.why && [item.kind === 'lesson' || item.kind === 'fix' ? 'What went wrong first' : 'Details', item.why],
    item.steps && ['The playbook agents now follow', item.steps],
    item.check && ['How the crew will know it worked', item.check],
  ].filter(Boolean) as [string, string][]
  return (
    <article className="crew-entry" data-kind={item.kind}>
      <time dateTime={new Date(item.at).toISOString()}>
        {new Date(item.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
      </time>
      <div>
        <span className="crew-tag">{crewKindLabels[item.kind].label}</span>
        <h4>{item.title}</h4>
        <p>{item.what}</p>
        <small>{forLine(item)}</small>
        {(sections.length > 0 || item.link) && (
          <details>
            <summary>{item.kind === 'lesson' ? 'Why, and the steps' : 'More'}</summary>
            {sections.map(([title, text]) => (
              <section key={title}>
                <strong>{title}</strong>
                <p>{text}</p>
              </section>
            ))}
            {item.link && (
              <section>
                <strong>Source</strong>
                <a href={item.link} target="_blank" rel="noreferrer">{item.link.replace(/^https?:\/\/(www\.)?/, '')}</a>
              </section>
            )}
          </details>
        )}
      </div>
    </article>
  )
}

export function CrewFeed({ call }: { call: (cmd: string, args?: Record<string, unknown>) => Promise<any> }) {
  const [filters, setFilters] = useState<Filters>({ kind: '', team: '', q: '', day: '' })
  const [search, setSearch] = useState('')
  const [feed, setFeed] = useState<Feed>()
  const [items, setItems] = useState<CrewItem[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const args = (f: Filters, before?: number) => {
    const day = f.day ? dayStart(f.day) : undefined
    const end = day && new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()
    return {
      offset: new Date().getTimezoneOffset(),
      ...(f.kind && { kind: f.kind }),
      ...(f.team && { team: f.team }),
      ...(f.q && { q: f.q }),
      ...(day && { since: day.getTime() }),
      ...((before ?? end) !== undefined && { before: before ?? end }),
    }
  }
  useEffect(() => {
    const n = ++seq.current
    setBusy(true)
    setError('')
    call('workshopCrewFeed', args(filters))
      .then((next: Feed) => {
        if (n !== seq.current) return
        setFeed(next)
        setItems(next.items)
      })
      .catch(e => n === seq.current && setError(message(e)))
      .finally(() => n === seq.current && setBusy(false))
  }, [call, filters])
  useEffect(() => {
    const timer = setTimeout(() => setFilters(f => (f.q === search.trim() ? f : { ...f, q: search.trim() })), 200)
    return () => clearTimeout(timer)
  }, [search])
  async function more() {
    if (!feed?.next) return
    const n = ++seq.current
    setBusy(true)
    try {
      const next: Feed = await call('workshopCrewFeed', args(filters, feed.next))
      if (n !== seq.current) return
      setFeed(next)
      setItems(prev => [...prev, ...next.items])
    } catch (e) {
      if (n === seq.current) setError(message(e))
    } finally {
      if (n === seq.current) setBusy(false)
    }
  }
  const set = (change: Partial<Filters>) => setFilters(f => ({ ...f, ...change }))
  if (!feed) return <div className="crew-feed">{error ? <p role="alert">{error}</p> : <p>Loading the crew feed…</p>}</div>
  const max = Math.max(1, ...feed.days.map(d => d.total))
  const packs = Object.entries(feed.totals.packs).sort((a, b) => b[1] - a[1])
  const groups = groupByDay(items)
  const label = (day: string) => dayStart(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return (
    <div className="crew-feed">
      <header>
        <h3>The crew taught your agents <b>{feed.totals.kinds.lesson}</b> new {feed.totals.kinds.lesson === 1 ? 'habit' : 'habits'}</h3>
        <p>Every time an agent finishes a job you asked for, Dexter reads what happened and writes down what to do better next time. Here is everything the crew did, newest first.</p>
      </header>
      <section className="crew-days" aria-label="What the crew did each day">
        <div className="crew-bars">
          {feed.days.map(d => (
            <button
              key={d.day}
              type="button"
              aria-pressed={filters.day === d.day}
              aria-label={`${dayHeading(d.day)}: ${d.total} ${d.total === 1 ? 'thing' : 'things'}`}
              title={`${dayHeading(d.day)}: ${d.total}`}
              data-dim={!!filters.day && filters.day !== d.day}
              onClick={() => set({ day: filters.day === d.day ? '' : d.day })}
            >
              {order.filter(kind => d.kinds[kind]).map(kind => (
                <span key={kind} data-kind={kind} style={{ height: `${(d.kinds[kind]! / max) * 100}%` }} />
              ))}
            </button>
          ))}
        </div>
        <div className="crew-axis">
          <small>{label(feed.days[0].day)}</small>
          <small>{filters.day ? 'Tap the day again to see every day' : 'Tap a day to read just that day'}</small>
          <small>Today</small>
        </div>
      </section>
      <div className="crew-chips" role="group" aria-label="Kind of work">
        <button type="button" aria-pressed={!filters.kind} onClick={() => set({ kind: '' })}>Everything · {feed.totals.all}</button>
        {order.filter(kind => feed.totals.kinds[kind]).map(kind => (
          <button key={kind} type="button" data-kind={kind} aria-pressed={filters.kind === kind} onClick={() => set({ kind })}>
            {crewKindLabels[kind].plural} · {feed.totals.kinds[kind]}
          </button>
        ))}
      </div>
      {packs.length > 1 && (
        <div className="crew-chips" role="group" aria-label="Pack">
          <button type="button" aria-pressed={!filters.team} onClick={() => set({ team: '' })}>All Packs</button>
          {packs.map(([name, count]) => (
            <button key={name} type="button" aria-pressed={filters.team === name} onClick={() => set({ team: name })}>
              {name} · {count}
            </button>
          ))}
        </div>
      )}
      <label className="crew-search">
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search, for example “merge” or “Anvil”" aria-label="Search the crew feed" />
        <small>{feed.matching === feed.totals.all ? `${feed.matching} entries` : `${feed.matching} of ${feed.totals.all} entries`}</small>
      </label>
      {error && <p role="alert">{error}</p>}
      {!items.length && !busy && <p className="crew-empty">Nothing matches. Try a shorter search or clear a filter.</p>}
      {groups.map(group => (
        <section key={group.day} className="crew-day" aria-label={dayHeading(group.day)}>
          <h4>{dayHeading(group.day)}</h4>
          {group.items.map(item => <Entry key={item.id} item={item} />)}
        </section>
      ))}
      {feed.next !== null && (
        <Button className="crew-more" disabled={busy} onClick={() => void more()}>
          {busy ? 'Loading…' : `Show more · ${feed.remaining} left`}
        </Button>
      )}
    </div>
  )
}
