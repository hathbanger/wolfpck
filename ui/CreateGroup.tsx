import { useState } from 'react'
import { Check } from 'lucide-react'
import { Dialog, Face } from './Chrome'
import { Button } from './Button'
import type { Row } from './cards'
export function CreateGroup({
  agents,
  close,
  create,
  error,
}: {
  agents: Row[]
  close: () => void
  create: (members: string[]) => Promise<void>
  error: string
}) {
  const [ids, select] = useState<string[]>([]),
    [busy, wait] = useState(false)
  return (
    <Dialog label="New group chat" close={close}>
      <form
        className="modal group-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (ids.length < 2 || busy) return
          wait(true)
          try {
            await create(ids)
          } finally {
            wait(false)
          }
        }}
      >
        <header>
          <h2>New group chat</h2>
          <p>Pick 2–8 agents. The first one leads.</p>
        </header>
        <fieldset disabled={busy}>
          <legend className="sr-only">Members</legend>
          {agents.map((a) => (
            <label key={a.id} className="group-person">
              <input
                type="checkbox"
                name="members"
                value={a.id}
                checked={ids.includes(a.id)}
                disabled={ids.length >= 8 && !ids.includes(a.id)}
                onChange={(e) =>
                  select(
                    e.target.checked
                      ? [...ids, a.id]
                      : ids.filter((i) => i !== a.id),
                  )
                }
              />
              <Face agent={a} />
              <span className="group-person-name">{a.name}</span>
              {ids[0] === a.id && <small className="group-person-lead">Coordinator</small>}
              <span className="group-person-check" aria-hidden="true">{ids.includes(a.id) && <Check size={12} />}</span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button variant="default" disabled={ids.length < 2 || busy}>
            {busy ? 'Creating…' : 'Create group'}
            {ids.length > 0 ? ' · ' + ids.length : ''}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}
