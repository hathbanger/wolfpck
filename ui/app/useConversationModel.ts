import { useEffect, useRef } from 'react'
import type { ModelSelection } from '../ModelPicker'
import { ownerInput, setOwnerInput } from '../owner-inputs'
import { type Row, api } from '../cards'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { ChatEventsState } from './chatEvents'
import type { TranscriptViewState } from './useTranscriptView'
import type { PackSnapshotState } from './usePackSnapshot'

export function useConversationModel({
  shell,
  view,
  feed,
  navigation,
  talk,
}: {
  shell: ShellState
  view: TranscriptViewState
  feed: PackSnapshotState
  navigation: NavigationState
  talk: ChatEventsState
}) {
  const { ch, pack, thread, data, page, modal, route } = shell
  const { setTranscriptFollow, follow, scroll, transcriptMotion } = view
  const { refresh } = feed
  const { M } = navigation
  const { tasks } = talk
  const resumedCredential = useRef('')
  const bind = ch ? JSON.parse(ch.binding) : { provider: 'ollama', model: 'llama3.2:3b' }
  const intentKey = 'model.intent:' + pack + ':' + thread
  let intent: (ModelSelection & { ref: string }) | undefined
  try {
    intent = JSON.parse(ownerInput(pack, intentKey) ?? 'null') ?? undefined
  } catch {}
  useEffect(() => {
    if (!intent || !data || !thread || page !== 'Chats') return
    const card = data.cards.find((c: Row) => c.id === intent.ref)
    if (!card) return
    if (
      card.state === 'cancelled' ||
      data.operations.some((o: Row) => o.args?.ref === intent.ref && o.state === 'denied')
    ) {
      setOwnerInput(pack, intentKey, null)
      return
    }
    if (
      !modal &&
      resumedCredential.current !== intent.ref &&
      data.grants.some((g: Row) => g.ref === intent.ref && g.enabled)
    ) {
      resumedCredential.current = intent.ref
      M('Conversation binding')
    }
  }, [data, thread, page, modal, intentKey])
  async function connectModel(value: ModelSelection) {
    const pendingCard = data?.cards.find(
      (c: Row) =>
        c.kind === 'secret' &&
        c.state === 'pending' &&
        c.scope?.expires > Date.now() &&
        c.scope?.operation === value.provider &&
        tasks.some((t) => t.id === c.task && t.thread === thread),
    )
    const ref =
      pendingCard?.id ??
      (await api.command('form', {
        pack,
        thread,
        kind: 'secret',
        scope: value.provider,
      }))
    setOwnerInput(pack, intentKey, JSON.stringify({ ...value, ref }))
    M('')
    const sameChat = () =>
      route.current.pack === pack && route.current.thread === thread && route.current.page === 'Chats'
    if (sameChat()) setTranscriptFollow(true)
    await refresh()
    requestAnimationFrame(() => {
      if (sameChat() && follow.current && scroll.current) transcriptMotion.follow(scroll.current)
    })
  }
  async function applyModel(value: ModelSelection) {
    await api.command('bind', { pack, thread, binding: value })
    setOwnerInput(pack, intentKey, null)
    await refresh()
    M('')
  }
  return { bind, intent, applyModel, connectModel }
}

export type ConversationModelState = ReturnType<typeof useConversationModel>
