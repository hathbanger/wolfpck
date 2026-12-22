import { useEffect } from 'react'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'

export function useCommandShortcut({ shell, overlays }: { shell: ShellState; overlays: OverlaysState }) {
  const { closeTools } = shell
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
  return { showCommands }
}

export type CommandShortcutState = ReturnType<typeof useCommandShortcut>
