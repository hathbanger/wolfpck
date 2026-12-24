import { useEffect, useState, type MouseEvent } from 'react'

// On a phone the Packs and wolves columns slide over the chat. Choosing anything in them closes the menu,
// except a control that only opens something inside it. A wolf's own menu is a right-click, so a tap chooses the wolf.
export function usePhoneMenu() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [open])
  return {
    open,
    toggle: () => setOpen((shown) => !shown),
    close: () => setOpen(false),
    choose: (event: MouseEvent) => {
      const control = (event.target as Element).closest?.(
        '.packs-column button, .packs-column a, .rail button, .rail a',
      )
      if (!open || !control) return
      const chooses = control.matches('[data-rail-wolf], #pack-toggle')
      if (chooses || !control.matches('[aria-haspopup], [aria-expanded]')) setOpen(false)
    },
  }
}
