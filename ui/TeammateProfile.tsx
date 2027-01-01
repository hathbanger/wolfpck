import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { api } from './cards'
import type { WorkExample } from '../runtime/teammate-profile'

export function TeammateFields({
  specialties = '',
  ownership = '',
}: {
  specialties?: string
  ownership?: string
}) {
  return (
    <>
      <label>
        Ask me about
        <textarea
          name="specialties"
          defaultValue={specialties}
          maxLength={360}
          rows={2}
          placeholder="Topics teammates can bring to me"
        />
      </label>
      <label>
        Areas I own
        <textarea
          key={ownership}
          name="ownership"
          defaultValue={ownership}
          maxLength={360}
          rows={2}
          placeholder="Components, workflows, or decisions"
        />
      </label>
    </>
  )
}
export function SharedExamples({
  pack,
  member,
  openChat,
}: {
  pack: string
  member: string
  openChat: (thread: string, event?: string) => void
}) {
  const [examples, setExamples] = useState<WorkExample[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const entries = await api.command('agentWorkExamples', {
          pack,
          id: member,
        })
        if (live) {
          setExamples(entries)
          setError('')
        }
      } catch {
        if (live) {
          setExamples(undefined)
          setError('Couldn’t load completed work. Retrying…')
        }
      }
      if (live) timer = setTimeout(load, 5000)
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [pack, member])
  return (
    <section aria-label="Completed shared work">
      <h4>Completed shared work</h4>
      {error ? (
        <p role="status">{error}</p>
      ) : !examples ? (
        <small>Loading examples…</small>
      ) : examples.length ? (
        examples.map((example) => (
          <button
            key={example.kind + example.id}
            className="details-link"
            onClick={() => openChat(example.thread, example.event ?? undefined)}
          >
            <span>
              <small>
                {example.kind === 'note' ? 'Shared note' : 'Shared memory'}
              </small>
              <br />
              {example.title}
            </span>
            <ArrowUpRight size={15} />
          </button>
        ))
      ) : (
        <small>
          When this agent publishes a shared note or saves shared memory in a
          completed task, it appears here.
        </small>
      )}
    </section>
  )
}
