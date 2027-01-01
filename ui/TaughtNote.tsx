import { useEffect, useState } from 'react'
import { api } from './api'
import { Button } from './Button'
import './owner-handoff.css'

/** A wolf used something the owner taught it, and they say whether it got it right. */
export function TaughtNote({
  pack,
  id,
  text,
  name,
  onError,
}: {
  pack: string
  id: string
  text: string
  name: string
  onError: (message: string) => void
}) {
  const [view, setView] = useState<{ state: string; text: string; removed: boolean } | null>()
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const load = () => api.command('taughtLessons', { pack, catch: id }).then(setView)
  useEffect(() => {
    // Only the owner can judge a catch. Anyone else just reads the note.
    load().catch(() => setView(null))
  }, [pack, id])
  const send = async (change: Record<string, unknown>) => {
    setBusy(true)
    try {
      await api.command('taughtLesson', { pack, change })
      setDraft(undefined)
      await load()
    } catch (error) {
      onError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card owner-handoff" aria-label={`${name} used what you taught`}>
      <p>{text}</p>
      {view?.state === 'confirmed' && <small role="status">You said that’s it.</small>}
      {view?.state === 'corrected' && (
        <small role="status">Corrected. {name} asks you next time and proposes the new answer.</small>
      )}
      {view?.state === 'open' &&
        !view.removed &&
        (draft === undefined ? (
          <div className="handoff-actions">
            <Button
              type="button"
              variant="default"
              disabled={busy}
              onClick={() => void send({ do: 'confirm', catch: id })}
            >
              That’s it
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(view.text)}>
              Not quite
            </Button>
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void send({ do: 'correct', catch: id, text: draft })
            }}
          >
            <label>
              What {name} should remember instead
              <textarea
                autoFocus
                maxLength={400}
                value={draft}
                disabled={busy}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <div className="handoff-actions">
              <Button variant="default" disabled={busy || draft.trim().length < 3}>
                Save
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
                Cancel
              </Button>
            </div>
          </form>
        ))}
    </section>
  )
}
