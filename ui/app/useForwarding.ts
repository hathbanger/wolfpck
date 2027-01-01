import { useEffect, useState } from 'react'
import type { AgentMessageLink } from '../QuickAgent'
import { commandCenterPack } from '../../runtime/command-center-id'
import { useMessageActions } from '../useMessageActions'
import { useReplyFeedback } from '../ReplyFeedback'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'
import type { ComposerDraftState } from './useComposerDraft'
import type { TranscriptViewState } from './useTranscriptView'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'

export function useForwarding({
  shell,
  overlays,
  view,
  compose,
  actions,
  talk,
}: {
  shell: ShellState
  overlays: OverlaysState
  view: TranscriptViewState
  compose: ComposerDraftState
  actions: ActionsState
  talk: ChatEventsState
}) {
  const { pack, centerAccess, page, thread, data, member, agent, modal, E } = shell
  const { removing, palette, uploads } = overlays
  const { composer } = view
  const { setReplyDraft } = compose
  const { act } = actions
  const { events } = talk
  const replyFeedback = useReplyFeedback(
    pack,
    thread,
    centerAccess.chief && page === 'Chats' && !!shell.ch && !shell.ch.peer,
    E,
  )
  const [intakeLink, setIntakeLink] = useState<AgentMessageLink & { pack: string }>()
  const [chiefForward, setChiefForward] = useState<AgentMessageLink>()
  const chiefForwardHere =
    pack === commandCenterPack &&
    centerAccess.chief &&
    page === 'Chats' &&
    chiefForward?.thread === thread &&
    events.some((event) => event.id === chiefForward.event)
  useEffect(() => {
    setChiefForward(undefined)
  }, [pack, thread, page, centerAccess.chief])
  const messageActions = useMessageActions({
    packIcon: data?.pack.icon,
    openSide: shell.openSide,
    senderName: (author) => (author === 'owner' ? 'You' : (member(author)?.name ?? 'Wolfpack')),
    reply: setReplyDraft,
    canSendToAgent: (message) =>
      pack !== commandCenterPack ||
      (centerAccess.chief &&
        agent?.chief === true &&
        message.author === agent.id &&
        typeof message.body.text === 'string'),
    sendToAgent: (message) => {
      const link = {
        thread,
        event: message.id,
        sender: message.author === 'owner' ? 'You' : (member(message.author)?.name ?? 'Wolfpack'),
        text: message.body.text,
      }
      if (pack === commandCenterPack) setChiefForward(link)
      else setIntakeLink({ ...link, pack })
    },
    pack,
    thread,
    events,
    composer,
    active: page === 'Chats' && !!agent && !modal && !removing && !palette && !uploads,
    act,
    fail: E,
  })
  return { replyFeedback, messageActions, setIntakeLink, chiefForwardHere, chiefForward, setChiefForward, intakeLink }
}

export type ForwardingState = ReturnType<typeof useForwarding>
