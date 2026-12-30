import { useEffect, useState, type KeyboardEvent } from 'react'
import { api } from '../cards'
import type { ChatCommand } from '../../runtime/chat-commands'
import { browseCommand, browseCommands, openBrowse } from '../browse-store'

const builtIn: ChatCommand[] = browseCommands.map(({ id, description }) => ({
  id,
  description,
  kind: 'extension',
  members: [],
  everyone: true,
}))

/** Nothing but the command, under its name or the one it had first. */
const isQuest = (text: string) => ['/quest', '/side'].includes(text.trim().toLowerCase())

export function useSlashPicker({
  pack,
  thread,
  draft,
  setDraft,
  readOnly,
  openSides,
}: {
  pack: string
  thread: string
  draft: string
  setDraft: (text: string) => void
  readOnly: boolean
  openSides?: () => void
}) {
  const typed = readOnly ? undefined : /^\/([a-z0-9._-]*)$/i.exec(draft)?.[1]?.toLowerCase()
  // Built-in commands are sent as typed, never completed to something similar.
  const query = typed === 'note' || typed === 'goal' ? undefined : typed
  const active = query !== undefined
  const [loaded, setLoaded] = useState<{ thread: string; items: ChatCommand[]; error?: string }>()
  const [cursor, setCursor] = useState({ query: '', index: 0 })
  const [dismissed, setDismissed] = useState<string>()
  // Read again each time the menu opens, so installs and removals show up.
  useEffect(() => {
    // Each / starts over: Escape and the last highlight belong to the menu that closed.
    setDismissed(undefined)
    setCursor({ query: '', index: 0 })
    if (!active) return
    let live = true
    setLoaded(undefined)
    api.command('chatCommands', { pack, thread }).then(
      (items) => live && setLoaded({ thread, items: items as ChatCommand[] }),
      (error) => live && setLoaded({ thread, items: [], error: String(error.message ?? error) }),
    )
    return () => {
      live = false
    }
  }, [active, pack, thread])
  const current = loaded?.thread === thread ? loaded : undefined
  const matches = active
    ? [...(current?.items ?? []), ...builtIn].filter((item) =>
        [item.id, item.also].some((word) => word?.toLowerCase().includes(query)),
      )
    : []
  const open = active && !!current && dismissed !== draft
  const index = cursor.query === query ? Math.min(cursor.index, Math.max(matches.length - 1, 0)) : 0
  const browse = (text: string) => {
    if (openSides && !readOnly && isQuest(text)) {
      setDraft('')
      openSides()
      return true
    }
    const request = readOnly ? undefined : browseCommand(text)
    if (!request) return false
    setDraft('')
    openBrowse(request.tab, request.query)
    return true
  }
  const pick = (command: ChatCommand) => {
    // Picking /quest leaves room for its goal. Typing all of it and pressing Enter opens the list.
    if (command.id === 'quest' ? !isQuest(draft) || !browse(draft) : !browse('/' + command.id))
      setDraft('/' + command.id + ' ')
  }
  const keyDown = (event: KeyboardEvent) => {
    if (!open || !matches.length || event.nativeEvent.isComposing) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCursor({ query: query ?? '', index: (index + step + matches.length) % matches.length })
    } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') pick(matches[index])
    else if (event.key === 'Escape') setDismissed(draft)
    else return false
    event.preventDefault()
    return true
  }
  return { open, matches, index, error: current?.error, pick, browse, keyDown }
}

export function SlashPicker({ slash }: { slash: ReturnType<typeof useSlashPicker> }) {
  if (!slash.open) return null
  return (
    <div className="mention-picker">
      <div role="listbox" aria-label="Commands for this chat">
        {slash.matches.map((command, i) => (
          <div
            key={command.id}
            role="option"
            aria-selected={i === slash.index}
            ref={i === slash.index ? (node) => node?.scrollIntoView({ block: 'nearest' }) : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => slash.pick(command)}
          >
            <strong>/{command.id}</strong>
            <small>
              {!command.everyone && command.members.map((agent) => agent.name).join(', ') + ' only · '}
              {command.description}
            </small>
          </div>
        ))}
      </div>
      {!slash.matches.length && <p>{slash.error ?? 'No matching command.'}</p>}
    </div>
  )
}
