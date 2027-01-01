import { useState } from 'react'
import { GraduationCap } from 'lucide-react'
import { api } from './api'
import { Button } from './Button'

/** Turns an answer the owner just gave into that wolf's standing answer. */
export function TeachThis({
  pack,
  card,
  name,
  onError,
}: {
  pack: string
  card: string
  name: string
  onError: (message: string) => void
}) {
  const [text, setText] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const send = async (change: Record<string, unknown>) => {
    setBusy(true)
    try {
      return await api.command('taughtLesson', { pack, change })
    } catch (error) {
      onError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (saved)
    return (
      <p className="handoff-next" role="status">
        {name} will remember: “{text}” Change it in {name}’s profile.
      </p>
    )
  if (text === undefined)
    return (
      <Button
        type="button"
        variant="ghost"
        disabled={busy}
        onClick={async () => {
          const draft = await send({ do: 'draft', card })
          if (!draft) return
          setText(draft.text)
          setSaved(draft.saved)
        }}
      >
        <GraduationCap size={15} aria-hidden="true" /> {busy ? 'Writing it down…' : 'Teach this'}
      </Button>
    )
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault()
        if (await send({ do: 'teach', card, text })) setSaved(true)
      }}
    >
      <label>
        What {name} should remember
        <textarea
          autoFocus
          maxLength={400}
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div className="handoff-actions">
        <Button variant="default" disabled={busy || text.trim().length < 3}>
          Save
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setText(undefined)}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
