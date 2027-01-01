import { useEffect, useState } from 'react'
import { api } from './api'
import { Button } from './Button'
import { displayTime } from './display-time'
import './owner-handoff.css'

type Lesson = {
  id: string
  version: number
  text: string
  question: string
  reply: string
  asks: boolean
  taught: number
  used: number | null
  confirmed: number
}

/** Everything the owner taught this wolf, in the wolf's profile. */
export function TaughtLessons({ pack, member, name }: { pack: string; member: string; name: string }) {
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [editing, setEditing] = useState<{ id: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = () => api.command('taughtLessons', { pack, member }).then(setLessons)
  useEffect(() => {
    setLessons([])
    setEditing(undefined)
    load().catch(() => {})
  }, [pack, member])
  const send = async (change: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      await api.command('taughtLesson', { pack, change })
      setEditing(undefined)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      await load().catch(() => {})
      setBusy(false)
    }
  }
  if (!lessons.length) return null
  return (
    <section className="profile-story owner-handoff" aria-label={`What you taught ${name}`}>
      <h4>What you taught me</h4>
      {error && <p role="alert">{error}</p>}
      <ul>
        {lessons.map((lesson) => (
          <li key={lesson.id}>
            {editing?.id === lesson.id ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void send({ do: 'edit', id: lesson.id, version: lesson.version, text: editing.text })
                }}
              >
                <label>
                  What {name} should remember
                  <textarea
                    autoFocus
                    maxLength={400}
                    value={editing.text}
                    disabled={busy}
                    onChange={(event) => setEditing({ id: lesson.id, text: event.target.value })}
                  />
                </label>
                <div className="handoff-actions">
                  <Button variant="default" disabled={busy || editing.text.trim().length < 3}>
                    Save
                  </Button>
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(undefined)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <>
                {lesson.text}
                <small className="handoff-next">
                  {lesson.asks ? 'Checks with you next time. ' : ''}
                  {lesson.used ? `Last used ${displayTime(lesson.used)}.` : 'Not used yet.'}
                </small>
                <details>
                  <summary>Where this came from</summary>
                  <p>
                    “{lesson.question}” You answered “{lesson.reply}” and taught it {displayTime(lesson.taught)}.
                  </p>
                </details>
                <div className="handoff-actions">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Edit: ${lesson.text}`}
                    onClick={() => setEditing({ id: lesson.id, text: lesson.text })}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Remove: ${lesson.text}`}
                    onClick={() => void send({ do: 'remove', id: lesson.id })}
                  >
                    Remove
                  </Button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
