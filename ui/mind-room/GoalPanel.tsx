import { useState } from 'react'
import type { Goal, Idea } from '../../runtime/oracle/map.ts'
import { Button } from '../Button'
import type { Change } from './IdeaPanel'
import { levelNames, levels, type Need } from './layout'

const fields = [
  ['name', 'Goal', 80],
  ['meaning', 'What it means', 1200],
  ['doneWhen', 'We’re there when', 600],
] as const

export function GoalPanel({
  goal,
  ideas,
  needs,
  change,
  open,
  close,
}: {
  goal: Goal
  ideas: Idea[]
  needs: Need[]
  change: Change
  open: (id: string) => void
  close: () => void
}) {
  const [editing, setEditing] = useState(false)
  const confirmed = goal.state === 'confirmed'
  const now = { name: goal.name, meaning: goal.meaning, doneWhen: goal.done_when }
  const serves = [...levels]
    .reverse()
    .filter((level) => level !== 'none')
    .map((level) => ({
      level,
      ideas: ideas.filter((idea) =>
        needs.some((need) => need.idea === idea.id && need.goal === goal.id && need.level === level),
      ),
    }))
    .filter((group) => group.ideas.length)
  return (
    <>
      <header>
        <h2>{goal.name}</h2>
        <p className="mind-quiet">{confirmed ? 'Confirmed by you' : 'A draft. Only you can confirm a goal.'}</p>
      </header>
      <div className="mind-case">
        {editing ? (
          <form
            className="mind-form"
            onSubmit={(event) => {
              event.preventDefault()
              void change({ do: 'goal', id: goal.id, ...Object.fromEntries(new FormData(event.currentTarget)) }).then(
                (ok) => ok && setEditing(false),
              )
            }}
          >
            {fields.map(([field, label, max]) => (
              <label key={field}>
                {label}
                {field === 'name' ? (
                  <input name={field} defaultValue={now[field]} maxLength={max} required />
                ) : (
                  <textarea name={field} defaultValue={now[field]} maxLength={max} rows={3} required />
                )}
              </label>
            ))}
            <div>
              <Button type="submit" variant="default">
                Save
              </Button>
              <Button type="button" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p>{goal.meaning}</p>
            <h3>We’re there when</h3>
            <p>{goal.done_when}</p>
            <div className="mind-acts">
              <Button
                variant={confirmed ? 'outline' : 'default'}
                onClick={() => void change({ do: 'goal', id: goal.id, state: confirmed ? 'draft' : 'confirmed' })}
              >
                {confirmed ? 'Make it a draft again' : 'Yes, that’s my goal'}
              </Button>
              <Button onClick={() => setEditing(true)}>Reword it</Button>
              <Button
                onClick={() =>
                  void change({ do: 'goal', id: goal.id, state: 'retired' }, `Dropped the goal “${goal.name}”.`).then(
                    (ok) => ok && close(),
                  )
                }
              >
                Drop it
              </Button>
            </div>
          </>
        )}
        {!serves.length && <p className="mind-quiet">No idea serves this goal yet.</p>}
        {serves.map((group) => (
          <section key={group.level}>
            <h3>{group.level === 'essential' ? 'Fails without' : levelNames[group.level]}</h3>
            <ul>
              {group.ideas.map((idea) => (
                <li key={idea.id}>
                  <button type="button" className="mind-inline" onClick={() => open(idea.id)}>
                    {idea.name}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  )
}
