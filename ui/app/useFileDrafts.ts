import { useEffect, useRef, useState } from 'react'
import { attachmentProblem, encodeAttachments, useFileDrop } from '../FileUploads'
import { browser } from '../api'
import { type Row, api } from '../cards'
import type { ComposerDraftState } from './useComposerDraft'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'
import type { TranscriptViewState } from './useTranscriptView'
import type { NavigationState } from './useNavigation'
import type { AgentMention } from '../../runtime/mention-text'

export type AttachmentIntent = {
  caption: string
  fresh: boolean
  selection: string[] | null
  mentions?: AgentMention[]
  suppressLinkPreview?: boolean
  rejected?: boolean
}

export type FileBatch = { key: string; files: File[]; pending?: AttachmentIntent | null }

export type SavedFiles = {
  key: string
  files: Awaited<ReturnType<typeof encodeAttachments>>
  pending: AttachmentIntent | null
}

export function useFileDrafts({
  shell,
  overlays,
  view,
  compose,
  navigation,
  dropZone,
}: {
  shell: ShellState
  overlays: OverlaysState
  view: Pick<TranscriptViewState, 'composer'>
  compose: ComposerDraftState
  navigation: Pick<NavigationState, 'nav'>
  dropZone?: string
}) {
  const { data, thread, pack, E, active, page } = shell
  const { setPalette, setUploads } = overlays
  const { composer } = view
  const { draftScope, sending } = compose
  const { nav } = navigation
  const filePicker = useRef<HTMLInputElement>(null)
  const [fileDrafts, setFileDrafts] = useState<Record<string, FileBatch | null>>({})
  const [fileChanging, setFileChanging] = useState<string[]>([])
  const changingFiles = useRef(new Set<string>())
  const [fileReadError, setFileReadError] = useState('')
  const [fileStageErrors, setFileStageErrors] = useState<Record<string, string>>({})
  const [sendingFiles, setSendingFiles] = useState<string[]>([])
  const fileBatch = fileDrafts[draftScope]
  const pendingFile = fileBatch?.pending
  const keepsFiles = (id: string) =>
    !browser &&
    !data?.groups.some((g: Row) => g.id === id) &&
    !data?.councils?.some((c: Row) => c.id === id) &&
    data?.threads.some((t: Row) => t.id === id && !t.peer && !t.surface)
  const durableFiles = keepsFiles(thread)
  const filesLoading = durableFiles && fileBatch === undefined
  async function fileStorage(action: string, destination: string, args: Row = {}) {
    return api.command('composerFileDraft', { pack, thread: destination, action, ...args })
  }
  function restoreFiles(scope: string, saved: SavedFiles | null) {
    const restored = saved && {
      ...saved,
      files: saved.files.map(
        ({ name, bytes }) => new File([Uint8Array.from(atob(bytes), (byte) => byte.charCodeAt(0))], name),
      ),
    }
    setFileDrafts((all) => ({ ...all, [scope]: restored }))
  }
  useEffect(() => {
    if (!filesLoading) return
    let live = true
    setFileReadError('')
    void fileStorage('read', thread)
      .then((saved) => {
        if (live) restoreFiles(draftScope, saved)
      })
      .catch((error) => {
        if (live) setFileReadError(error.message)
      })
    return () => {
      live = false
    }
  }, [filesLoading, draftScope])
  async function stageFiles(destination: string, files: File[]) {
    const scope = pack + '/' + destination
    if (changingFiles.current.has(scope) || sending.current.has(destination)) return
    if (fileDrafts[scope]?.pending) {
      E('Retry the unconfirmed attachment before changing it.')
      return
    }
    if (!keepsFiles(destination)) {
      setFileDrafts((all) => ({ ...all, [scope]: files.length ? { key: crypto.randomUUID(), files } : null }))
      return
    }
    changingFiles.current.add(scope)
    setFileChanging((scopes) => [...scopes, scope])
    try {
      const saved = await fileStorage('stage', destination, {
        key: fileDrafts[scope]?.key ?? null,
        files: await encodeAttachments(files),
      })
      restoreFiles(scope, saved)
      setFileStageErrors((errors) => ({ ...errors, [scope]: '' }))
    } catch (error) {
      setFileStageErrors((errors) => ({ ...errors, [scope]: (error as Error).message }))
    } finally {
      changingFiles.current.delete(scope)
      setFileChanging((scopes) => scopes.filter((id) => id !== scope))
    }
  }
  function receiveFiles(files: File[], wolfThread?: string) {
    if (!data?.threads.length) {
      E('Create a Pack with an agent to attach files.')
      return
    }
    const dialogOpen = document.querySelector('dialog[open]:not(.command-shell)')
    if (wolfThread && (dialogOpen || active.current !== pack || !data.threads.some((t: Row) => t.id === wolfThread)))
      return
    setPalette(false)
    if (!wolfThread && (page !== 'Chats' || !thread || !composer.current || dialogOpen)) {
      setUploads(files)
      return
    }
    const destination = wolfThread ?? thread
    const scope = pack + '/' + destination
    if (sending.current.has(destination)) {
      E('Wait for this message to finish sending.')
      return
    }
    const combined = [...(fileDrafts[scope]?.files ?? []), ...files]
    const problem = attachmentProblem(combined)
    if (problem) {
      E(problem)
      return
    }
    E('')
    void stageFiles(destination, combined)
    if (wolfThread && (page !== 'Chats' || thread !== destination)) nav(destination)
    requestAnimationFrame(() => {
      if (composer.current?.dataset.thread === destination) composer.current.focus({ preventScroll: true })
    })
  }
  function removeFile(index: number) {
    if (fileBatch)
      void stageFiles(
        thread,
        fileBatch.files.filter((_, i) => i !== index),
      )
  }
  const { dropping, fileTarget } = useFileDrop(receiveFiles, E, dropZone)
  return {
    pendingFile,
    fileBatch,
    fileTarget,
    dropping,
    changingFiles,
    setFileChanging,
    restoreFiles,
    fileStorage,
    filesLoading,
    fileStageErrors,
    durableFiles,
    setSendingFiles,
    setFileDrafts,
    fileReadError,
    setFileStageErrors,
    fileChanging,
    sendingFiles,
    removeFile,
    filePicker,
    receiveFiles,
  }
}

export type FileDraftsState = ReturnType<typeof useFileDrafts>
