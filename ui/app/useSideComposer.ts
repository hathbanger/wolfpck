import { useMemo, useRef, useState, type RefObject } from 'react'
import type { Row } from '../cards'
import { transcriptFollower } from '../transcript-scroll'
import { useMessageActions } from '../useMessageActions'
import { commandRunner } from './commandRunner'
import { useComposer } from './useComposer'
import { useComposerDraft } from './useComposerDraft'
import { useFileDrafts } from './useFileDrafts'
import { useSendMessage } from './useSendMessage'
import type { ComposerApps } from './useChatApps'
import type { NavigationState } from './useNavigation'
import type { OverlaysState } from './useOverlays'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ShellState } from './useShell'

export type SideHost = {
  shell: ShellState
  overlays: OverlaysState
  feed: PackSnapshotState
  navigation: NavigationState
}

// A side session has no app beside it to pick an item from.
const apps = {
  attachment: undefined,
  resolveAttachment: async () => ({ selector: undefined, close: () => {} }),
  clearDraftItem: () => {},
  detach: () => {},
}
const agentApps: ComposerApps = { apps }

/** The chat's own composer, writing in a side session. */
export function useSideComposer({
  host,
  thread,
  entries,
  scroll,
  follow,
  fail,
  again,
}: {
  host: SideHost
  thread: string
  entries: Row[]
  scroll: RefObject<HTMLDivElement | null>
  follow: RefObject<boolean>
  fail: ShellState['E']
  again: () => void
}) {
  const { overlays, feed, navigation } = host
  const { pack, data, ch } = host.shell
  const own = ch && { ...ch, id: thread }
  const shell: ShellState = {
    ...host.shell,
    thread,
    ch: own,
    group: undefined,
    council: undefined,
    data: data && own ? { ...data, threads: [...data.threads, own] } : data,
    E: fail,
  }
  const composer = useRef<HTMLTextAreaElement>(null)
  const previousTop = useRef(0)
  const displayed = useRef(thread)
  const [transcriptMotion] = useState(transcriptFollower)
  const setTranscriptFollow = (value: boolean) => {
    follow.current = value
    if (!value) transcriptMotion.stop()
  }
  function jumpToChatMessage(id: string) {
    const message = scroll.current?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`)
    if (!message) return
    setTranscriptFollow(false)
    message.scrollIntoView({ block: 'center' })
    message.focus({ preventScroll: true })
  }
  const view = {
    composer,
    scroll,
    follow,
    previousTop,
    displayed,
    transcriptMotion,
    setTranscriptFollow,
    jumpToChatMessage,
  }
  const refresh = async () => {
    again()
    return feed.refresh()
  }
  const events = useMemo(
    () =>
      entries.flatMap((entry) =>
        entry.type === 'text' && entry.id && entry.text
          ? [{ id: entry.id, kind: 'text', thread, author: entry.from, body: { text: entry.text } }]
          : [],
      ),
    [entries, thread],
  )
  const act = commandRunner({ pack, E: fail, refresh })
  const compose = useComposerDraft({ shell, view })
  const attachments = useFileDrafts({ shell, overlays, view, compose, navigation, dropZone: '[data-side-drop]' })
  const drafting = useComposer({
    shell,
    overlays,
    view,
    compose,
    attachments,
    sittings: { showCouncilResults: false },
    agentApps,
  })
  const sender = useSendMessage({
    shell,
    view,
    compose,
    feed: { refresh },
    attachments,
    actions: { act },
    room: { groupRoom: null },
    agentApps,
  })
  const messageActions = useMessageActions({
    pack,
    thread,
    events,
    composer,
    active: !shell.modal && !overlays.removing && !overlays.palette && !overlays.uploads,
    act,
    senderName: (author) => (author === 'owner' ? 'You' : (shell.member(author)?.name ?? 'Wolfpack')),
    reply: compose.setReplyDraft,
    fail,
    panel: true,
  })
  return { shell, view, events, compose, attachments, drafting, sender, messageActions, agentApps }
}

export type SideComposerState = ReturnType<typeof useSideComposer>
