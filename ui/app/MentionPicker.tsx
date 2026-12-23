import { useEffect, useRef } from 'react'
import type { MentionPickerState } from './useMentionPicker'

export function MentionPicker({ picker }: { picker: MentionPickerState }) {
  const { open, matches, index, list, pick } = picker
  const selected = useRef<HTMLDivElement>(null)
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [index, open])
  if (!open) return null
  return (
    <div className="mention-picker">
      <div id={list} role="listbox" aria-label="Tag an agent in this Pack">
        {matches.map((agent, i) => (
          <div
            key={agent.id}
            id={list + '-' + i}
            ref={i === index ? selected : undefined}
            role="option"
            aria-selected={i === index}
            // Keep the text field focused so its caret stays in place.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(agent)}
          >
            <strong>@{agent.name}</strong>
            {agent.role && <small>{agent.role}</small>}
          </div>
        ))}
      </div>
      <p>Tags are for reference. They don’t message or assign the agent.</p>
    </div>
  )
}
