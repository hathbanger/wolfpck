import { useEffect } from 'react'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'

export function useCommandShortcut({
  shell,
  overlays,
  openSettings,
}: {
  shell: ShellState
  overlays: OverlaysState
  openSettings?: () => void
}) {
  const { closeTools, page } = shell
  const { setPalette } = overlays
  function showCommands() {
    closeTools()
    document.querySelectorAll<HTMLDetailsElement>('details.popover[open]').forEach((el) => {
      el.open = false
    })
    setPalette(true)
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        e.key.toLowerCase() !== 'k' ||
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey ||
        e.isComposing ||
        e.repeat
      )
        return
      if (document.querySelector('dialog[open]:not(.command-shell)')) return
      e.preventDefault()
      if (document.querySelector('dialog.command-shell[open]')) setPalette(false)
      else showCommands()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  useEffect(() => {
    if (!window.wolfpack?.macWindowControls || !openSettings) return
    const shortcut = (event: KeyboardEvent) => {
      if (!document.querySelector('dialog[open]')) handleAppSettingsShortcut(event, page, openSettings)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [openSettings, page])
  return { showCommands }
}

export type CommandShortcutState = ReturnType<typeof useCommandShortcut>

export function handleAppSettingsShortcut(event: KeyboardEvent, page: string, openSettings: () => void) {
  if (
    event.key !== ',' ||
    !event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat
  )
    return
  event.preventDefault()
  if (page !== 'Settings') openSettings()
}
