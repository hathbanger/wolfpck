import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { leftMenuBounds, leftMenuWidth, type LeftMenu } from './left-menu-layout'

export type LeftMenuSize = {
  width: number
  min: number
  max: number
  choose: (width: number) => void
  preview: (width: number | undefined) => void
}

export function useLeftMenuLayout() {
  const [viewport, setViewport] = useState(() => window.innerWidth)
  const [preferred, setPreferred] = useState<Partial<Record<LeftMenu, number>>>({})
  const [preview, setPreview] = useState<Partial<Record<LeftMenu, number>>>({})
  useEffect(() => {
    const update = () => setViewport(window.innerWidth)
    window.addEventListener('resize', update)
    update()
    return () => window.removeEventListener('resize', update)
  }, [])

  function size(menu: LeftMenu): LeftMenuSize {
    return {
      ...leftMenuBounds(menu, viewport),
      width: leftMenuWidth(menu, viewport, preview[menu] ?? preferred[menu]),
      choose: (width) => setPreferred(current => ({ ...current, [menu]: leftMenuWidth(menu, viewport, width) })),
      preview: (width) => setPreview(current => ({ ...current, [menu]: width })),
    }
  }
  const packs = size('packs')
  const chat = size('chat')
  const style = {
    '--expanded-packs-width': `${packs.width}px`,
    '--expanded-chat-width': `${chat.width}px`,
  } as CSSProperties
  return { packs, chat, style }
}

export function LeftMenuResize({ label, controls, size }: {
  label: string
  controls: string
  size: LeftMenuSize
}) {
  const { width, min, max, choose, preview } = size
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null)
  const [resizing, setResizing] = useState(false)
  function end() {
    drag.current = null
    setResizing(false)
    preview(undefined)
  }

  return <div
    role="separator"
    className="left-menu-resizer"
    tabIndex={0}
    aria-label={label}
    aria-controls={controls}
    aria-orientation="vertical"
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={width}
    aria-valuetext={`${width} pixels`}
    data-resizing={resizing || undefined}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointer: event.pointerId, x: event.clientX, width }
      setResizing(true)
    }}
    onPointerMove={(event) => {
      const start = drag.current
      if (start?.pointer === event.pointerId) preview(start.width + event.clientX - start.x)
    }}
    onPointerUp={(event) => {
      const start = drag.current
      if (start?.pointer !== event.pointerId) return
      const next = Math.min(max, Math.max(min, Math.round(start.width + event.clientX - start.x)))
      if (next !== start.width) choose(next)
      end()
    }}
    onLostPointerCapture={(event) => {
      if (drag.current?.pointer === event.pointerId) end()
    }}
    onKeyDown={(event) => {
      const step = event.shiftKey ? 64 : 16
      const widths: Record<string, number | undefined> = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max }
      const next = widths[event.key]
      if (next === undefined) return
      event.preventDefault()
      if (next !== width) choose(next)
    }}
  />
}
