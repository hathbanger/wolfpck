import { useLayoutEffect, useRef, useState } from 'react'
import type { Row } from '../cards'
import { ownerInput, setOwnerInput } from '../owner-inputs'
import type { ShellState } from './useShell'
import type { TranscriptViewState } from './useTranscriptView'

export function useComposerDraft({ shell, view }: { shell: ShellState; view: TranscriptViewState }) {
  const { pack, thread, data } = shell
  const { composer } = view
  const [draft, S] = useState('')
  const [fresh, F] = useState(false)
  const [sendingMessages, setSendingMessages] = useState<Record<string, string>>({})
  const [sendingTexts, setSendingTexts] = useState<Record<string, { thread: string; text: string; at: number }>>({})
  const [sentMessages, setSentMessages] = useState<Set<string>>(() => new Set())
  const draftScope = pack + '/' + thread
  const loadedDraftScope = useRef('')
  const [replyDrafts, setReplyDrafts] = useState<Record<string, Row | undefined>>({})
  const replyDraft = replyDrafts[draftScope]
  const setReplyDraft = (message?: Row) => setReplyDrafts((drafts) => ({ ...drafts, [draftScope]: message }))
  const sending = useRef(new Set<string>())
  useLayoutEffect(() => {
    loadedDraftScope.current = draftScope
    S(ownerInput(pack, 'draft:' + thread) ?? '')
    F(false)
  }, [draftScope, !!data])
  function addPreviewToDraft(text: string) {
    const updated = [draft, text].filter(Boolean).join('\n\n')
    S(updated)
    setOwnerInput(pack, 'draft:' + thread, updated)
    requestAnimationFrame(() => composer.current?.focus())
  }
  return {
    F,
    draftScope,
    sending,
    S,
    sendingMessages,
    sendingTexts,
    addPreviewToDraft,
    setReplyDraft,
    draft,
    fresh,
    loadedDraftScope,
    setSendingMessages,
    replyDraft,
    setSendingTexts,
    setSentMessages,
    setReplyDrafts,
    sentMessages,
  }
}

export type ComposerDraftState = ReturnType<typeof useComposerDraft>
