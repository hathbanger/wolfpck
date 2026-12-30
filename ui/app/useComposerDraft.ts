import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { firstLink } from '../link-preview'
import type { Row } from '../cards'
import { ownerInput, setOwnerInput } from '../owner-inputs'
import type { ShellState } from './useShell'
import type { TranscriptViewState } from './useTranscriptView'
import { moveMentions, type AgentMention } from '../../runtime/mention-text'

type DraftTags = { scope: string; text: string; mentions: AgentMention[] }

function savedTags(value: string | null): Omit<DraftTags, 'scope'> {
  try {
    const { text, mentions } = JSON.parse(value ?? '')
    if (typeof text === 'string' && Array.isArray(mentions)) return { text, mentions }
  } catch {
    /* An unreadable record leaves the draft as plain text. */
  }
  return { text: '', mentions: [] }
}

export function useComposerDraft({ shell, view }: { shell: ShellState; view: Pick<TranscriptViewState, 'composer'> }) {
  const { pack, thread, data } = shell
  const { composer } = view
  const [draft, S] = useState('')
  const [fresh, F] = useState(false)
  const [sendingMessages, setSendingMessages] = useState<Record<string, string>>({})
  const [sendingTexts, setSendingTexts] = useState<
    Record<
      string,
      { thread: string; text: string; at: number; mentions?: AgentMention[]; suppressLinkPreview?: boolean }
    >
  >({})
  const [sentMessages, setSentMessages] = useState<Set<string>>(() => new Set())
  const draftScope = pack + '/' + thread
  const loadedDraftScope = useRef('')
  const draftLink = useMemo(() => firstLink(draft), [draft])
  const [dismissed, setDismissed] = useState<{ scope: string; url: string | null }>()
  const suppressLinkPreview = !!draftLink && dismissed?.scope === draftScope && dismissed.url === draftLink
  function hidePreview(hide: boolean) {
    const url = hide && draftLink ? draftLink : null
    setDismissed({ scope: draftScope, url })
    setOwnerInput(pack, 'draft-no-preview:' + thread, url)
    composer.current?.focus()
  }
  const [tags, setTags] = useState<DraftTags>({ scope: '', text: '', mentions: [] })
  // The draft can change through paste, voice, or another panel, so tags follow the text instead of the keyboard.
  const mentions = useMemo(
    () => (tags.scope === draftScope ? moveMentions(tags.text, draft, tags.mentions) : []),
    [draft, draftScope, tags],
  )
  const [replyDrafts, setReplyDrafts] = useState<Record<string, Row | undefined>>({})
  const replyDraft = replyDrafts[draftScope]
  const setReplyDraft = (message?: Row) => setReplyDrafts((drafts) => ({ ...drafts, [draftScope]: message }))
  const sending = useRef(new Set<string>())
  useLayoutEffect(() => {
    loadedDraftScope.current = draftScope
    S(ownerInput(pack, 'draft:' + thread) ?? '')
    setDismissed({ scope: draftScope, url: ownerInput(pack, 'draft-no-preview:' + thread) })
    setTags({ scope: draftScope, ...savedTags(ownerInput(pack, 'draft-tags:' + thread)) })
    F(false)
  }, [draftScope, !!data])
  // Editing surrounding text keeps the choice. Removing or replacing the destination resets it.
  useLayoutEffect(() => {
    if (dismissed?.scope === draftScope && dismissed.url && !suppressLinkPreview) {
      setDismissed(undefined)
      setOwnerInput(pack, 'draft-no-preview:' + thread, null)
    }
  }, [dismissed, draftScope, suppressLinkPreview])
  function saveTags(text: string, next: AgentMention[]) {
    setTags({ scope: draftScope, text, mentions: next })
    setOwnerInput(pack, 'draft-tags:' + thread, next.length ? JSON.stringify({ text, mentions: next }) : null)
  }
  useLayoutEffect(() => {
    if (tags.scope === draftScope && tags.mentions.length && tags.text !== draft) saveTags(draft, mentions)
  }, [draft, draftScope, tags])
  function setDraft(text: string, next?: AgentMention[]) {
    S(text)
    setOwnerInput(pack, 'draft:' + thread, text)
    if (next) saveTags(text, next)
  }
  function addPreviewToDraft(text: string) {
    const updated = [draft, text].filter(Boolean).join('\n\n')
    S(updated)
    setOwnerInput(pack, 'draft:' + thread, updated)
    requestAnimationFrame(() => composer.current?.focus())
  }
  return {
    mentions,
    draftLink,
    suppressLinkPreview,
    hidePreview,
    setDraft,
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
