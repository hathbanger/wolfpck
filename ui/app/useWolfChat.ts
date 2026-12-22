import { useLayoutEffect, useRef } from 'react'
import type { TranscriptViewState } from './useTranscriptView'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'

export function useWolfChat({
  shell,
  view,
  navigation,
}: {
  shell: ShellState
  view: TranscriptViewState
  navigation: NavigationState
}) {
  const { page, thread, active, pack, data, chatNavigation } = shell
  const { composer } = view
  const { nav } = navigation
  const wolfFocus = useRef<{ pack: string; thread: string; navigation: number } | undefined>(undefined)
  function focusWolfComposer(id: string) {
    const field = composer.current
    if (
      page !== 'Chats' ||
      thread !== id ||
      active.current !== pack ||
      data?.pack.id !== pack ||
      !field?.isConnected ||
      field.dataset.thread !== id ||
      field.readOnly ||
      field.matches(':disabled') ||
      field.closest('[inert]') ||
      document.querySelector('dialog[open]')
    )
      return
    field.focus({ preventScroll: true })
  }
  function openWolfChat(id: string) {
    if (page === 'Chats' && thread === id) {
      focusWolfComposer(id)
      return
    }
    nav(id, undefined, false)
    wolfFocus.current = { pack, thread: id, navigation: chatNavigation.current }
  }
  // The rail offers only routes in the current snapshot. After navigation,
  // focus once on the committed editor, not on a later background update.
  useLayoutEffect(() => {
    const intent = wolfFocus.current
    wolfFocus.current = undefined
    if (intent && intent.pack === pack && intent.navigation === chatNavigation.current) focusWolfComposer(intent.thread)
  }, [pack, page, thread])
  return { openWolfChat }
}

export type WolfChatState = ReturnType<typeof useWolfChat>
