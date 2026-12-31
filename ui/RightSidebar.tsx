import { useEffect, useRef, useState, type ReactNode } from 'react'

const preference = 'layout.rightSidebarWidth'
const minimum = 240

export function RightSidebar({
  children,
  label,
  className,
  close,
  defaultWidth = 300,
  expanded = false,
}: {
  children: ReactNode
  label: string
  className: string
  close: () => void
  defaultWidth?: number
  expanded?: boolean
}) {
  const [preferred, setPreferred] = useState(() => {
    const saved = Number(localStorage.getItem(preference))
    return Number.isFinite(saved) && saved >= minimum ? saved : defaultWidth
  })
  const [viewport, setViewport] = useState(() => window.innerWidth)
  const [preview, setPreview] = useState<number | null>(null)
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(
    null,
  )
  // Leave enough of the conversation visible in both docked and overlay layouts.
  const maximum = Math.max(minimum, Math.floor(viewport * 0.62))
  const clamp = (value: number) =>
    Math.min(maximum, Math.max(minimum, Math.round(value)))
  const width = expanded ? maximum : clamp(preview ?? preferred)
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector('dialog[open],[role="menu"],.popover[open]')
      )
        return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [close])
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  function commit(value: number) {
    setPreferred(value)
    localStorage.setItem(preference, String(value))
  }
  function endDrag() {
    drag.current = null
    setPreview(null)
  }
  return (
    <aside
      id="right-sidebar"
      className={'right-sidebar ' + className}
      aria-label={label}
      style={{ width }}
    >
      <div
        role="separator"
        hidden={expanded}
        className="sidebar-resizer"
        tabIndex={0}
        aria-label="Resize right sidebar"
        aria-orientation="vertical"
        aria-controls="right-sidebar"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={width}
        aria-valuetext={width + ' pixels'}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return
          e.preventDefault()
          e.currentTarget.focus({ preventScroll: true })
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { pointer: e.pointerId, x: e.clientX, width }
        }}
        onPointerMove={(e) => {
          const start = drag.current
          if (start?.pointer === e.pointerId)
            setPreview(clamp(start.width + start.x - e.clientX))
        }}
        onPointerUp={(e) => {
          const start = drag.current
          if (start?.pointer !== e.pointerId) return
          const next = clamp(start.width + start.x - e.clientX)
          if (next !== start.width) commit(next)
          endDrag()
        }}
        onLostPointerCapture={endDrag}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 64 : 16
          const next = {
            ArrowLeft: width + step,
            ArrowRight: width - step,
            Home: minimum,
            End: maximum,
          }[e.key]
          if (next === undefined) return
          e.preventDefault()
          commit(clamp(next))
        }}
      />
      {children}
    </aside>
  )
}
