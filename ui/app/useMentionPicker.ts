import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import type { Row } from '../cards'
import { insertMention, mentionLimit, mentionMatches, mentionQuery } from '../../runtime/mention-text'
import type { ComposerDraftState } from './useComposerDraft'
import type { ShellState } from './useShell'
import type { TranscriptViewState } from './useTranscriptView'

export function useMentionPicker({
  shell,
  view,
  compose,
  readOnly,
}: {
  shell: ShellState
  view: Pick<TranscriptViewState, 'composer'>
  compose: ComposerDraftState
  readOnly: boolean
}) {
  const { agents, ch, council, data, group } = shell
  const { composer } = view
  const { draft, draftScope, mentions, setDraft } = compose
  const list = useId()
  const [caret, setCaret] = useState({ scope: '', at: 0 })
  const [closed, setClosed] = useState('')
  const [choice, setChoice] = useState({ query: '', index: 0 })
  const available =
    !readOnly && !council && !ch?.surface && data?.agentMentions === true && mentions.length < mentionLimit
  const typed = available && caret.scope === draftScope ? mentionQuery(draft, caret.at, mentions) : undefined
  const matches: Row[] = typed
    ? mentionMatches(agents as (Row & { name: string })[], typed.query).filter(
        (agent) => group || agent.id !== ch?.owner,
      )
    : []
  const slot = typed ? draftScope + ':' + typed.start : ''
  const open = !!typed && matches.length > 0 && closed !== slot
  const query = slot + ':' + (typed?.query ?? '')
  const index = choice.query === query ? Math.min(choice.index, matches.length - 1) : 0

  // Dismissing the list lasts only for the tag being typed.
  useEffect(() => {
    if (!slot) setClosed('')
  }, [slot])

  function pick(agent: Row) {
    if (!typed) return
    const next = insertMention(draft, mentions, typed, { id: agent.id, name: agent.name })
    setDraft(next.text, next.mentions)
    setCaret({ scope: draftScope, at: next.caret })
    requestAnimationFrame(() => {
      const field = composer.current
      if (!field || field.value !== next.text) return
      field.focus()
      field.setSelectionRange(next.caret, next.caret)
    })
  }
  // Returns true when the picker used the key.
  function keyDown(event: KeyboardEvent) {
    if (!open || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : matches.length - 1
      setChoice({ query, index: (index + step) % matches.length })
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) pick(matches[index])
    else if (event.key === 'Escape') setClosed(slot)
    else return false
    event.preventDefault()
    return true
  }
  function track(field: HTMLTextAreaElement) {
    const at = field.selectionStart === field.selectionEnd ? field.selectionStart : 0
    if (caret.scope !== draftScope || caret.at !== at) setCaret({ scope: draftScope, at })
  }
  return { open, matches, index, list, pick, keyDown, track, close: () => setCaret({ scope: '', at: 0 }) }
}

export type MentionPickerState = ReturnType<typeof useMentionPicker>
