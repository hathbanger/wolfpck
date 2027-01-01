import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowUp, ArrowUpRight, MessageCircle } from 'lucide-react'
import type { StreamCursor, StreamItem } from '../runtime/activity-stream'
import { api } from './api'
import { Button } from './Button'
import { PackIcon } from './PackIcon'
import { brandOf, deed } from './activity-brands'
import { isMoment, land, type StreamRow } from './activity-rows'
import './activity-stream.css'

type PackCard = { id: string; name: string; icon?: string | null }
type Target = { pack: string; thread: string }
type Batch = {
  items: StreamItem[]
  cursor: StreamCursor
  now: number
  pulse?: Record<string, number>[]
  packs?: PackCard[]
}

const slot = 30_000
const slots = 60
const waitingLimit = 400

const ago = (ms: number) =>
  ms < 5_000
    ? 'now'
    : ms < 60_000
      ? `${Math.floor(ms / 1000)}s`
      : ms < 3_600_000
        ? `${Math.floor(ms / 60_000)}m`
        : ms < 86_400_000
          ? `${Math.floor(ms / 3_600_000)}h`
          : `${Math.floor(ms / 86_400_000)}d`

function names(list: string[]) {
  if (list.length > 3) return `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]
}

/** The last half hour, one column for each 30 seconds, in the colours of what the wolves were using. */
function Pulse({ counts, now }: { counts: Map<number, Record<string, number>>; now: number }) {
  const last = Math.floor(now / slot)
  const columns = Array.from({ length: slots }, (_, i) => {
    const colors = new Map<string, number>()
    for (const [tool, n] of Object.entries(counts.get(last - slots + 1 + i) ?? {}))
      colors.set(brandOf(tool).color, (colors.get(brandOf(tool).color) ?? 0) + n)
    return [...colors].sort(([a], [b]) => (a < b ? -1 : 1))
  })
  const most = Math.max(8, ...columns.map((column) => column.reduce((sum, [, n]) => sum + n, 0)))
  return (
    <div className="stream-pulse" aria-hidden="true">
      {columns.map((column, i) => (
        <span key={last - slots + 1 + i}>
          {column.map(([color, n]) => (
            <i key={color} style={{ background: color, height: `${(n / most) * 100}%` }} />
          ))}
        </span>
      ))}
    </div>
  )
}

function Row({
  row,
  now,
  pack,
  open,
  toggle,
  chief,
  ask,
  openChat,
}: {
  row: StreamRow
  now: number
  pack?: PackCard
  open: boolean
  toggle: () => void
  chief?: string
  ask?: (text: string) => void
  openChat: (target: Target) => void
}) {
  const { item } = row
  const { icon: Icon, color } = brandOf(item.tool ?? item.brand)
  const [failed, setFailed] = useState('')
  const who = item.kind === 'you' ? 'You' : item.who
  const text = deed(item)
  const loud = item.kind !== 'tool' && isMoment(row)
  const good = item.kind === 'done' || item.brand === 'resumed'
  const times = item.kind === 'tool' && row.ids.length > 1 ? row.ids.length : 0
  const place = pack?.name ?? 'Another Pack'
  return (
    <li
      className="stream-row"
      data-loud={loud ? (good ? 'good' : 'soft') : undefined}
      data-open={open || undefined}
      data-wrong={row.wrong > 0 || undefined}
      style={{ '--brand': color } as CSSProperties}
    >
      <button type="button" className="stream-line" aria-expanded={open} onClick={toggle}>
        <span className="stream-tile" data-going={row.going.length > 0 || undefined} key={row.beat}>
          <Icon size={17} aria-hidden="true" />
        </span>
        <span className="stream-words">
          <span>
            {who && <strong>{who}</strong>} {item.kind === 'you' ? <q>{text}</q> : text}
            {times > 0 && (
              <b className="stream-times" key={times}>
                ×{times}
              </b>
            )}
          </span>
          {item.job && <small>{item.job}</small>}
        </span>
        <span className="stream-from" title={place}>
          <PackIcon name={pack?.icon ?? undefined} size={18} />
          <time>{ago(now - item.at)}</time>
        </span>
      </button>
      {open && (
        <div className="stream-more">
          {failed && <p role="alert">{failed}</p>}
          <p>
            {place}
            {row.wrong > 0 && ` · ${row.wrong} of ${row.ids.length} went wrong`}
          </p>
          <div className="actions">
            {ask && (
              <Button
                variant="default"
                onClick={() =>
                  ask(
                    `From the feed: ${[who, text].filter(Boolean).join(' ')}${times ? ` (${times} times)` : ''} in ${place}${item.job ? `, on “${item.job}”` : ''}.${item.url ? ' ' + item.url : ''}\n`,
                  )
                }
              >
                <MessageCircle aria-hidden="true" /> Ask {chief ?? 'Chief'}
              </Button>
            )}
            {item.thread && (
              <Button onClick={() => openChat({ pack: item.pack, thread: item.thread! })}>Open chat</Button>
            )}
            {item.url && (
              <Button
                onClick={() =>
                  void api.command('openEvidenceLink', { url: item.url }).catch((error) => setFailed(error.message))
                }
              >
                Open on GitHub <ArrowUpRight aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  )
}

export function ActivityStream({
  openChat,
  ask,
  chief,
}: {
  openChat: (target: Target) => void
  /** Puts words about one item in the chat beside the stream. */
  ask?: (text: string) => void
  chief?: string
}) {
  const [rows, setRows] = useState<StreamRow[]>()
  const [packs, setPacks] = useState<PackCard[]>([])
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now)
  const [waiting, setWaiting] = useState(0)
  const [pack, setPack] = useState('')
  const [moments, setMoments] = useState(false)
  const [open, setOpen] = useState('')
  const queue = useRef<StreamItem[]>([])
  const counts = useRef(new Map<number, Record<string, number>>())
  const offset = useRef(0)
  const list = useRef<HTMLOListElement>(null)
  const scrolled = useRef(false)
  // Reading back or looking into one row holds the stream still. What arrives meanwhile waits on top.
  const held = useRef(false)
  held.current = !!open || scrolled.current

  useEffect(() => {
    let live = true
    let timer: number | undefined
    let reading = false
    let cursor: StreamCursor | undefined
    const counted = new Set<string>()
    async function read() {
      if (!live || reading || document.hidden) return
      window.clearTimeout(timer)
      reading = true
      let wait = 1_000
      try {
        const batch: Batch = await api.command('activityStream', cursor ? { cursor } : {})
        if (!live) return
        offset.current = batch.now - Date.now()
        const first = !cursor
        cursor = batch.cursor
        if (batch.packs) setPacks(batch.packs)
        if (batch.pulse) {
          const last = Math.floor(batch.now / slot)
          counts.current = new Map(batch.pulse.map((tools, i) => [last - batch.pulse!.length + 1 + i, tools]))
        }
        for (const item of batch.items) {
          if (item.kind !== 'tool' || counted.has(item.id)) continue
          counted.add(item.id)
          if (first) continue
          const at = Math.floor(item.at / slot)
          const tools = counts.current.get(at) ?? {}
          tools[item.tool!] = (tools[item.tool!] ?? 0) + 1
          counts.current.set(at, tools)
        }
        for (const at of counts.current.keys()) if (at < Math.floor(batch.now / slot) - slots) counts.current.delete(at)
        if (counted.size > 5_000) for (const id of [...counted].slice(0, 2_500)) counted.delete(id)
        if (first) setRows(batch.items.reduce(land, []))
        else queue.current = [...queue.current, ...batch.items].slice(-waitingLimit)
        setNow(batch.now)
        setError('')
      } catch (failure) {
        if (!live) return
        wait = 4_000
        setError((failure as Error).message)
      } finally {
        reading = false
        if (live) timer = window.setTimeout(() => void read(), wait)
      }
    }
    // Lands what is waiting a few at a time, faster when more is waiting, so a burst pours in instead of jumping.
    const pour = window.setInterval(() => {
      if (!queue.current.length) return
      if (held.current) {
        setWaiting(queue.current.length)
        return
      }
      const batch = queue.current.splice(0, Math.ceil(queue.current.length / 8))
      setWaiting(0)
      setRows((current) => batch.reduce(land, current ?? []))
    }, 130)
    const seen = () => void read()
    document.addEventListener('visibilitychange', seen)
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
      window.clearInterval(pour)
      document.removeEventListener('visibilitychange', seen)
    }
  }, [])

  const shown = useMemo(
    () => rows?.filter((row) => (!pack || row.item.pack === pack) && (!moments || isMoment(row))),
    [rows, pack, moments],
  )
  const busy = [...new Set((rows ?? []).filter((row) => row.going.length && row.item.who).map((row) => row.item.who!))]
  const beat = Math.floor(now / slot)
  const sum = (at: number) => Object.values(counts.current.get(at) ?? {}).reduce((total, n) => total + n, 0)
  const minute = Math.round(sum(beat) + sum(beat - 1) + sum(beat - 2) * (1 - (now % slot) / slot))
  const from = new Set((rows ?? []).map((row) => row.item.pack))

  function latest() {
    setOpen('')
    scrolled.current = false
    if (list.current) list.current.scrollTop = 0
  }
  useLayoutEffect(latest, [pack, moments])

  return (
    <section className="stream" aria-label="Live activity">
      <div className="stream-head">
        <p className="stream-rate">
          <strong key={minute}>{minute}</strong> moves in the last minute
        </p>
        <p className="stream-busy">
          {busy.length
            ? `${names(busy)} ${busy.length > 1 ? 'are' : 'is'} at it right now`
            : 'The Packs are catching their breath'}
        </p>
        <Pulse counts={counts.current} now={now} />
      </div>
      <div className="stream-filters" role="group" aria-label="Show">
        <button
          type="button"
          aria-pressed={!pack && !moments}
          onClick={() => {
            setPack('')
            setMoments(false)
          }}
        >
          Everything
        </button>
        <button type="button" aria-pressed={moments} onClick={() => setMoments((value) => !value)}>
          Big moments
        </button>
        {packs
          .filter(({ id }) => from.has(id))
          .map((choice) => (
            <button
              type="button"
              key={choice.id}
              aria-pressed={pack === choice.id}
              onClick={() => setPack((value) => (value === choice.id ? '' : choice.id))}
            >
              <PackIcon name={choice.icon ?? undefined} size={15} /> {choice.name}
            </button>
          ))}
      </div>
      {error && (
        <p className="stream-error" role="alert">
          Lost the feed, trying again. {error}
        </p>
      )}
      <div className="stream-body">
        {waiting > 0 && (
          <button type="button" className="stream-waiting" onClick={latest}>
            <ArrowUp size={14} aria-hidden="true" /> {waiting} new
          </button>
        )}
        <ol
          ref={list}
          className="stream-list"
          tabIndex={0}
          aria-label="What the Packs are doing"
          onScroll={({ currentTarget }) => {
            scrolled.current = currentTarget.scrollTop > 30
          }}
        >
          {shown?.map((row) => (
            <Row
              key={row.key}
              row={row}
              now={now}
              pack={packs.find(({ id }) => id === row.item.pack)}
              open={open === row.key}
              toggle={() => setOpen((value) => (value === row.key ? '' : row.key))}
              chief={chief}
              ask={
                ask &&
                ((text) => {
                  ask(text)
                  setOpen('')
                })
              }
              openChat={openChat}
            />
          ))}
          {!shown && !error && <li className="stream-empty">Tuning in…</li>}
          {shown?.length === 0 && (
            <li className="stream-empty">
              {moments
                ? 'No big moments yet. Finished jobs, questions and fixes land here.'
                : 'Quiet for now. The next move lands here.'}
            </li>
          )}
        </ol>
      </div>
    </section>
  )
}
