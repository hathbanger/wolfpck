import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { tunedFields, type Tuned, type TunedField } from '../runtime/profile-tuning-schema'
import type { TuningView } from '../runtime/profile-tuning'
import { api } from './api'
import { Button } from './Button'
import type { Row } from './cards'
import { coatColor } from './Chrome'
import { changes, keystroke, shorten, strokeSize } from './live-text'
import { useReading } from './side-reading'
import { wolfColors } from './wolf-shape'
import './live-profile.css'

const labels: Record<TunedField, string> = {
  role: 'Role',
  description: 'Description',
  ownership: 'What I look after',
  dayToDay: 'A day in my life',
}
const fresh = 120_000
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Plays the saved draft as typing. The text it ends on is always exactly the saved one. */
function useTyping(view: TuningView | undefined) {
  const [shown, setShown] = useState<Tuned>()
  const [cursor, setCursor] = useState<{ field: TunedField; at: number }>()
  const size = useRef<Record<string, number>>({})
  useEffect(() => {
    if (!view) return
    if (!shown) {
      const replay = (view.state === 'open' || view.state === 'ready') && Date.now() - view.updated < fresh && !still()
      setShown(replay ? view.base : view.draft)
      return
    }
    const waiting = tunedFields.filter((field) => shown[field] !== view.draft[field])
    const field = waiting.find((name) => name === cursor?.field) ?? waiting[0]
    if (!field) {
      size.current = {}
      return
    }
    if (still()) {
      setShown(view.draft)
      return
    }
    // Moving to another field is a step of its own, so the owner sees where the wolf goes.
    const moving = cursor?.field !== field
    const timer = window.setTimeout(
      () => {
        size.current[field] = Math.max(size.current[field] ?? 0, strokeSize(shown[field], view.draft[field]))
        const next = keystroke(shown[field], view.draft[field], moving ? 0 : size.current[field])
        setCursor({ field, at: next.cursor })
        if (!moving) setShown({ ...shown, [field]: next.text })
      },
      moving ? 450 : 16,
    )
    return () => window.clearTimeout(timer)
  }, [view, shown, cursor])
  const typing = !!view && !!shown && tunedFields.some((field) => shown[field] !== view.draft[field])
  return { shown, cursor: typing ? cursor : undefined, typing }
}

function FieldText({ before, now, cursor, whole }: { before: string; now: string; cursor?: number; whole: boolean }) {
  if (cursor !== undefined)
    return (
      <>
        {whole ? now.slice(0, cursor) : shorten(now.slice(0, cursor), true, false, 220)}
        <span className="live-cursor" aria-hidden="true" />
        {whole ? now.slice(cursor) : shorten(now.slice(cursor), false, true, 120)}
      </>
    )
  const pieces = changes(before, now)
  return pieces.map((piece, i) =>
    piece.kind === 'added' ? (
      <ins key={i}>{piece.text}</ins>
    ) : piece.kind === 'removed' ? (
      <del key={i}>{piece.text}</del>
    ) : (
      <span key={i}>{whole ? piece.text : shorten(piece.text, i === 0, i === pieces.length - 1)}</span>
    ),
  )
}

/** A wolf edits its own profile here while the owner watches, and the owner decides whether it counts. */
export function LiveProfile({
  pack,
  id,
  agent,
  version,
  canDecide,
  act,
  close,
}: {
  pack: string
  id: string
  agent: Row
  version: unknown
  canDecide: boolean
  act: (op: string, args: Row) => Promise<unknown>
  close: () => void
}) {
  const read = useCallback(() => api.command('profileTuning', { pack, id }) as Promise<TuningView | null>, [pack, id])
  const { value, error, again } = useReading(read, version)
  const view = value ?? undefined
  const { shown, cursor, typing } = useTyping(view)
  const [whole, setWhole] = useState<Partial<Record<TunedField, boolean>>>({})
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const at = cursor?.field ?? view?.field ?? undefined
  useLayoutEffect(() => {
    if (!at) return
    box.current
      ?.querySelector(`[data-field="${at}"]`)
      ?.scrollIntoView({ block: 'center', behavior: still() ? 'auto' : 'smooth' })
  }, [at, !!shown])
  async function send(change: Row) {
    setBusy(true)
    try {
      // The app's own way of sending a command also reloads the profile everywhere else it is shown.
      await act('profileTuningChange', { change: { id, ...change } })
    } finally {
      again()
      setBusy(false)
    }
  }
  if (error && !view) return <p role="alert">{error}</p>
  if (value === null) return <p>This change is no longer available.</p>
  if (!view || !shown) return <p role="status">Opening {agent.name}’s profile…</p>
  const live = view.state === 'open' || view.state === 'ready'
  const settled = live && !typing && !view.working && view.changed.length > 0
  const status = {
    open:
      typing || view.working
        ? `${agent.name} is editing`
        : view.changed.length
          ? 'Ready for you'
          : 'Nothing changed yet',
    ready: typing ? `${agent.name} is editing` : 'Ready for you',
    used: 'In use',
    undone: 'Undone',
    dropped: 'Put away',
  }[view.state]
  // The profile itself is what counts once the draft is settled, so a draft nobody took shows no changes.
  const before = view.state === 'undone' || view.state === 'dropped' ? undefined : view.base
  return (
    <div
      className="live-profile"
      ref={box}
      data-state={typing ? 'typing' : view.state}
      style={{ '--wolf': wolfColors[coatColor(agent)][0] } as React.CSSProperties}
    >
      {tunedFields.map((field) => {
        const original = view.base[field]
        const text = before ? shown[field] : original
        const edited = !!before && (text !== original || cursor?.field === field)
        return (
          <section key={field} data-field={field} data-here={at === field && live} data-edited={edited}>
            <h4>
              {labels[field]}
              {at === field && live && <span className="live-tag">{agent.name}</span>}
            </h4>
            <p>
              {text || original ? (
                <FieldText
                  before={original}
                  now={text}
                  cursor={cursor?.field === field ? cursor.at : undefined}
                  whole={!!whole[field] || !edited}
                />
              ) : (
                <span className="live-empty">Empty</span>
              )}
            </p>
            {edited && !cursor && original.length > 220 && (
              <button type="button" onClick={() => setWhole({ ...whole, [field]: !whole[field] })}>
                {whole[field] ? 'Show only the change' : 'Show the whole text'}
              </button>
            )}
          </section>
        )
      })}
      <footer>
        <div role="status">
          <strong>{status}</strong>
          {view.state === 'used' ? (
            <span>{agent.name} follows this from the next message. Try it.</span>
          ) : (
            view.state === 'ready' && !typing && view.why && <span>{view.why}</span>
          )}
        </div>
        {settled && view.therapyWaiting && (
          <small>
            {agent.name} also has a change waiting in Therapy. If you use this one, that change has to be rehearsed
            again.
          </small>
        )}
        <div className="live-actions">
          {live ? (
            canDecide && (
              <>
                <Button
                  type="button"
                  variant="default"
                  disabled={busy || !settled}
                  onClick={() => void send({ do: 'use', version: view.version })}
                >
                  Use this
                </Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void send({ do: 'drop' })}>
                  Not now
                </Button>
              </>
            )
          ) : (
            <>
              <Button type="button" variant="default" onClick={close}>
                Done
              </Button>
              {view.state === 'used' && canDecide && (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void send({ do: 'undo' })}>
                  Undo
                </Button>
              )}
            </>
          )}
        </div>
      </footer>
    </div>
  )
}

/** The chat's own line about it, which also brings the panel back. */
export function TuningNote({
  pack,
  id,
  name,
  version,
  open,
}: {
  pack: string
  id: string
  name: string
  version: unknown
  open: () => void
}) {
  const read = useCallback(() => api.command('profileTuning', { pack, id }) as Promise<TuningView | null>, [pack, id])
  const { value } = useReading(read, version)
  const line = !value
    ? `${name} opened their profile.`
    : {
        open: `${name} is changing their profile with you.`,
        ready: value.why || `${name} has a change ready for you.`,
        used: `You changed how ${name} works. ${value.why}`,
        undone: `You undid this change to ${name}.`,
        dropped: `${name}’s profile stayed as it was.`,
      }[value.state]
  return (
    <section className="tuning-note" aria-label={`Change to ${name}`}>
      <p>{line.trim()}</p>
      {value && value.state !== 'dropped' && (
        <Button type="button" variant="ghost" onClick={open}>
          {value.state === 'ready' ? 'Look and decide' : 'Show it'}
        </Button>
      )}
    </section>
  )
}
