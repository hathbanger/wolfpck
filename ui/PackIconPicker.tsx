import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Search, X } from 'lucide-react'
import names from 'virtual:wolfpack-game-icons'
import { PackIcon, iconLabel } from './PackIcon'

const columns = 6,
  rowHeight = 58
export default function PackIconPicker({
  current,
  packName,
  heading = 'Choose a Pack icon',
  color,
  save,
  close,
}: {
  current?: string | null
  packName: string
  heading?: string
  color?: string
  save: (name: string) => Promise<boolean>
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    list = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null)
  const [query, Q] = useState(''),
    [top, T] = useState(0),
    [saving, S] = useState(false),
    [error, E] = useState('')
  const icons = useMemo(
    () =>
      names.filter((name) =>
        name.toLowerCase().includes(
          query
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]/g, ''),
        ),
      ),
    [query],
  )
  const start = Math.max(0, Math.floor(top / rowHeight) - 2) * columns
  const end = Math.min(icons.length, start + columns * 12)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    search.current?.focus()
    return () => el.close()
  }, [])
  async function pick(name: string) {
    if (saving) return
    S(true)
    E('')
    try {
      if (await save(name)) close()
      else E('The icon could not be saved. Try again.')
    } finally {
      S(false)
    }
  }
  function focus(index: number) {
    const el = list.current
    if (!el || index < 0 || index >= icons.length) return
    const y = Math.floor(index / columns) * rowHeight
    if (y < el.scrollTop || y + rowHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, y - el.clientHeight / 2)
      T(el.scrollTop)
    }
    requestAnimationFrame(() =>
      el
        .querySelector<HTMLButtonElement>('[data-index="' + index + '"]')
        ?.focus(),
    )
  }
  return (
    <dialog
      ref={dialog}
      className="pack-icon-dialog"
      aria-labelledby="pack-icon-heading"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div>
        <header>
          <div>
            <h2 id="pack-icon-heading">{heading}</h2>
            <small>{packName}</small>
          </div>
          <button onClick={close} aria-label="Close icon picker">
            <X size={18} />
          </button>
        </header>
        <label className="pack-icon-search">
          <Search size={17} />
          <input
            ref={search}
            type="search"
            placeholder="Search Game Icons…"
            aria-label="Search Game Icons"
            value={query}
            onChange={(e) => {
              Q(e.target.value)
              T(0)
              if (list.current) list.current.scrollTop = 0
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                focus(0)
              }
            }}
          />
        </label>
        <div
          className="pack-icon-grid-scroll"
          aria-label="Game Icons"
          ref={list}
          onScroll={(e) => T(e.currentTarget.scrollTop)}
        >
          <div
            style={{
              height: Math.ceil(icons.length / columns) * rowHeight,
              position: 'relative',
            }}
          >
            <div
              className="pack-icon-grid"
              style={{ top: Math.floor(start / columns) * rowHeight }}
            >
              {icons.slice(start, end).map((name, i) => (
                <button
                  key={name}
                  type="button"
                  data-index={start + i}
                  aria-pressed={current === name}
                  aria-label={iconLabel(name)}
                  title={iconLabel(name)}
                  disabled={saving}
                  onClick={() => pick(name)}
                  onKeyDown={(e) => {
                    const delta = (
                      {
                        ArrowRight: 1,
                        ArrowLeft: -1,
                        ArrowDown: columns,
                        ArrowUp: -columns,
                      } as Record<string, number>
                    )[e.key]
                    if (delta !== undefined) {
                      e.preventDefault()
                      focus(start + i + delta)
                    }
                  }}
                >
                  <PackIcon name={name} size={30} color={color} />
                  {current === name && (
                    <Check size={11} className="pack-icon-check" />
                  )}
                </button>
              ))}
            </div>
          </div>
          {!icons.length && <p>No icons match “{query}”.</p>}
        </div>
        <footer>
          <span>{icons.length.toLocaleString()} icons</span>
          <small>Game-icons.net contributors · CC BY 3.0</small>
        </footer>
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>
  )
}
