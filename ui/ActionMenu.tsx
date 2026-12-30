import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export type MenuAnchor = { x: number; y: number; trigger: HTMLElement }
export function ActionMenu({
  anchor,
  label,
  close,
  children,
}: {
  anchor: MenuAnchor
  label: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const el = ref.current!
    const items = () =>
      Array.from(
        el.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
      )
    const bounds = el.getBoundingClientRect()
    el.style.left =
      Math.max(5, Math.min(anchor.x, innerWidth - bounds.width - 5)) + 'px'
    el.style.top =
      Math.max(5, Math.min(anchor.y, innerHeight - bounds.height - 5)) + 'px'
    items()[0]?.focus()
    const outside = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) dismiss.current()
    }
    const dismissOnMove = () => dismiss.current()
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', dismissOnMove)
    window.addEventListener('blur', dismissOnMove)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('resize', dismissOnMove)
      window.removeEventListener('blur', dismissOnMove)
      if (
        anchor.trigger.isConnected &&
        (document.activeElement === document.body ||
          el.contains(document.activeElement))
      )
        anchor.trigger.focus({ preventScroll: true })
    }
  }, [anchor, label])
  return createPortal(
    <div
      ref={ref}
      className="action-menu"
      role="menu"
      aria-label={label}
      // React bubbles portal events to the menu's owner, which would swap this menu for its own.
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        const items = Array.from(
          ref.current!.querySelectorAll<HTMLButtonElement>(
            'button:not(:disabled)',
          ),
        )
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          close()
          return
        }
        const next =
          e.key === 'ArrowDown'
            ? index + 1
            : e.key === 'ArrowUp'
              ? index - 1
              : e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? items.length - 1
                  : null
        if (next !== null && items.length) {
          e.preventDefault()
          items[(next + items.length) % items.length].focus()
        }
      }}
    >
      {children}
    </div>,
    document.body,
  )
}
