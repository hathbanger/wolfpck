import React, { useEffect, useState } from 'react'
import { startVisibleRefresh } from './visible-interval'
import { BookOpen } from 'lucide-react'
import { api, type Row } from './cards'
const labels: Record<string, string> = {
  current: 'Current',
  updated: 'Updated since this reply',
  unavailable: 'No longer available',
  renamed: 'Renamed',
}
export function NoteSources({
  pack,
  thread,
  event,
}: {
  pack: string
  thread: string
  event: string
}) {
  const [open, setOpen] = useState(false),
    [sources, setSources] = useState<Row[] | null>(null),
    [error, setError] = useState(false)
  useEffect(() => {
    if (!open) return
    return startVisibleRefresh(async (isCurrent) => {
      try {
        const result = await api.command('citationDetails', {
          pack,
          thread,
          id: event,
        })
        if (isCurrent()) {
          setSources(result)
          setError(false)
        }
      } catch {
        if (isCurrent()) setError(true)
      }
    }, 2500, { pack, refreshOnWake: true })
  }, [pack, thread, event, open])
  return (
    <div className="note-sources">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setSources(null)
          setOpen(!open)
        }}
      >
        <BookOpen size={12} />
        Notes consulted
      </button>
      {open &&
        (error ? (
          <span>Sources unavailable</span>
        ) : sources ? (
          sources.map((s) => (
            <span key={s.id + s.version + s.name}>
              {s.name} · {labels[s.status]}
              {s.status === 'renamed' ? ' to ' + s.currentName : ''}
            </span>
          ))
        ) : (
          <span>Checking notes…</span>
        ))}
    </div>
  )
}
