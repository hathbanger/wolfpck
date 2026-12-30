import { useLayoutEffect, useRef } from 'react'
import { atTranscriptEnd } from '../transcript-scroll'
import type { FileDraftsState } from './useFileDrafts'
import type { ComposerDraftState } from './useComposerDraft'
import type { TranscriptViewState } from './useTranscriptView'
import type { ShellState } from './useShell'
import type { CouncilRoomState } from './useCouncilRoom'
import type { OverlaysState } from './useOverlays'
import type { ComposerApps } from './useChatApps'

export function useComposer({
  shell,
  overlays,
  view,
  compose,
  attachments,
  sittings,
  agentApps,
}: {
  shell: ShellState
  overlays: OverlaysState
  view: Pick<TranscriptViewState, 'composer' | 'scroll' | 'follow' | 'previousTop'>
  compose: ComposerDraftState
  attachments: FileDraftsState
  sittings: Pick<CouncilRoomState, 'showCouncilResults'>
  agentApps: ComposerApps
}) {
  const { page, thread, ch, agent, modal, E } = shell
  const { uploads, removing, palette } = overlays
  const { composer, scroll, follow, previousTop } = view
  const { draft, draftScope, sending } = compose
  const { pendingFile, fileBatch, fileTarget, dropping, changingFiles, setFileChanging, restoreFiles, fileStorage } =
    attachments
  const { showCouncilResults } = sittings
  const { apps } = agentApps
  const composerValue = pendingFile?.caption ?? draft
  useLayoutEffect(() => {
    const field = composer.current
    if (!field) return
    field.style.height = '33px'
    field.style.height = Math.max(33, Math.min(138, field.scrollHeight)) + 'px'
  }, [composerValue, page, thread, showCouncilResults])
  useLayoutEffect(() => {
    // Removing a draft card can clamp scrollTop before a resize fires its scroll event.
    // Record that clamp now so following the latest message survives the next reflow.
    const viewport = scroll.current
    if (viewport && follow.current && atTranscriptEnd(viewport)) previousTop.current = viewport.scrollTop
  }, [compose.draftLink, compose.suppressLinkPreview])
  const previousFileDraft = useRef({ draftScope, fileBatch })
  useLayoutEffect(() => {
    const previous = previousFileDraft.current
    previousFileDraft.current = { draftScope, fileBatch }
    const viewport = scroll.current
    if (!viewport || !follow.current || previous.draftScope !== draftScope || previous.fileBatch === fileBatch) return
    // The staged-file tray changes the viewport without adding an event.
    viewport.scrollTop = viewport.scrollHeight
    previousTop.current = viewport.scrollTop
  }, [draftScope, fileBatch])
  const droppingToChat =
    !ch?.surface &&
    !fileTarget &&
    dropping === 'files' &&
    page === 'Chats' &&
    !!agent &&
    !modal &&
    !uploads &&
    !removing &&
    !palette &&
    !document.querySelector('dialog[open]')
  async function editRejectedAttachment() {
    if (!pendingFile?.rejected || !fileBatch || sending.current.has(thread) || changingFiles.current.has(draftScope))
      return
    changingFiles.current.add(draftScope)
    setFileChanging((scopes) => [...scopes, draftScope])
    try {
      restoreFiles(draftScope, await fileStorage('reject', thread, { key: fileBatch.key }))
      apps.clearDraftItem()
      E('The files and caption are still in your draft. Select a new item, or send without an item.')
    } catch (error) {
      E((error as Error).message)
    } finally {
      changingFiles.current.delete(draftScope)
      setFileChanging((scopes) => scopes.filter((id) => id !== draftScope))
    }
  }
  return { droppingToChat, editRejectedAttachment, composerValue }
}

export type ComposerState = ReturnType<typeof useComposer>
