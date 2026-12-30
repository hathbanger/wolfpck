import { Check, CircleDashed } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { FactKind, Goal, Idea, LinkKind, NeedLevel } from '../../runtime/oracle/map.ts'
import { Button } from '../Button'
import { api, type Row } from '../cards'
import { externalEvidenceUrl } from '../../runtime/toolkit/evidence-url'
import { levelNames, levelOf, levels, type Need } from './layout'
import { Talk } from './Talk'
import { useBeat } from './useOracle'
import { linkNames } from './WeatherMap'
import type { ShownIdea } from '../../runtime/oracle/opened.ts'

export type Change = (change: Row, done?: string) => Promise<boolean>

const factNames: [FactKind, string][] = [
  ['today', 'What’s true today'],
  ['benefit', 'What you’d get'],
  ['pitfall', 'What could go wrong'],
  ['unlock', 'What it makes possible'],
  ['cost', 'Cost'],
  ['assumption', 'What has to be true'],
  ['test', 'The cheapest way to be wrong'],
]
// Read from the other idea's side.
const reverse: Record<LinkKind, string> = {
  unlocks: 'Unlocked by',
  needs: 'Needed by',
  together: linkNames.together,
  clashes: linkNames.clashes,
}

export function IdeaPanel({
  pack,
  idea,
  goals,
  needs,
  ideas,
  change,
  changed,
  open,
}: {
  pack: string
  idea: Idea
  goals: Goal[]
  needs: Need[]
  ideas: Idea[]
  change: Change
  changed: () => void
  open: (id: string) => void
}) {
  const [tab, setTab] = useState<'talk' | 'case'>('talk')
  const level = levelOf(idea.id, needs)
  const pulls = goals.filter((goal) =>
    needs.some((need) => need.idea === idea.id && need.goal === goal.id && need.level !== 'none'),
  )
  const judged = needs.some((need) => need.idea === idea.id)
  return (
    <>
      <header>
        <h2>{idea.name}</h2>
        <p>
          <strong>{judged ? levelNames[level] : 'Not weighed yet'}.</strong>
          {pulls.length > 0 && ` Pulls toward ${pulls.map((goal) => `“${goal.name}”`).join(' and ')}.`}
        </p>
        {idea.state !== 'open' && idea.reason && <p className="mind-quiet">{idea.reason}</p>}
        <div className="mind-tabs" role="tablist" aria-label="This idea">
          {(
            [
              ['talk', 'Talk it over'],
              ['case', 'The case'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      </header>
      {tab === 'talk' ? (
        <Talk
          pack={pack}
          idea={idea.id}
          name={idea.name}
          placeholder="Argue with this idea"
          openers={['What could kill this?', 'Which goal fails without it?', 'What’s the cheapest way to test it?']}
          changed={changed}
        />
      ) : (
        <Case key={idea.id} {...{ pack, idea, goals, ideas, change, open }} />
      )}
    </>
  )
}

function Case({
  pack,
  idea,
  goals,
  ideas,
  change,
  open,
}: {
  pack: string
  idea: Idea
  goals: Goal[]
  ideas: Idea[]
  change: Change
  open: (id: string) => void
}) {
  // Read again when the map says the idea changed.
  const read = useCallback(
    (): Promise<ShownIdea> => api.command('oracleIdea', { pack, id: idea.id }),
    [pack, idea.id, idea.revision],
  )
  const { value, error, again } = useBeat(read, 10_000)
  const [editing, setEditing] = useState(false)
  const [killing, setKilling] = useState(false)
  const nameOf = (id: string) => ideas.find((other) => other.id === id)?.name ?? 'Another idea'
  if (!value) return <p className="mind-quiet mind-case">{error || 'Loading…'}</p>
  const act = async (input: Row, done?: string) => {
    const ok = await change(input, done)
    await again()
    return ok
  }
  const edit = (input: Row, done?: string) => act({ do: 'edit', id: idea.id, revision: value.revision, ...input }, done)
  return (
    <div className="mind-case">
      {editing ? (
        <form
          className="mind-form"
          onSubmit={(event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            void edit({ name: form.get('name'), summary: form.get('summary') }).then((ok) => ok && setEditing(false))
          }}
        >
          <label>
            Name
            <input name="name" defaultValue={value.name} maxLength={80} required />
          </label>
          <label>
            What it is
            <textarea name="summary" defaultValue={value.summary} rows={4} maxLength={1200} required />
          </label>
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
        <p>
          {value.summary}{' '}
          <button type="button" className="mind-inline" onClick={() => setEditing(true)}>
            Reword it
          </button>
        </p>
      )}
      <h3>How much each goal needs it</h3>
      {!goals.length && <p className="mind-quiet">There are no goals yet.</p>}
      {goals.map((goal) => {
        const need = value.needs.find((each) => each.goal === goal.id)
        return (
          <div key={goal.id} className="mind-need">
            <label>
              <span>{goal.name}</span>
              <select
                value={need?.level ?? ''}
                onChange={(event) =>
                  void edit({ needs: [{ goal: goal.id, level: event.target.value, why: 'You set this on the map.' }] })
                }
              >
                {!need && <option value="">Not weighed yet</option>}
                {[...levels].reverse().map((level: NeedLevel) => (
                  <option key={level} value={level}>
                    {level === 'essential'
                      ? 'Fails without it'
                      : level === 'none'
                        ? 'Doesn’t need it'
                        : levelNames[level]}
                  </option>
                ))}
              </select>
            </label>
            {need?.why && <p>{need.why}</p>}
          </div>
        )
      })}
      {factNames.map(([kind, title]) => {
        const facts = value.facts.filter((fact) => fact.kind === kind)
        return (
          facts.length > 0 && (
            <section key={kind}>
              <h3>{title}</h3>
              <ul>
                {facts.map((fact) => (
                  <li key={fact.id}>
                    {fact.text}{' '}
                    <span className="mind-fact" title={fact.source ?? undefined}>
                      {fact.checked ? (
                        <Check size={12} aria-hidden="true" />
                      ) : (
                        <CircleDashed size={12} aria-hidden="true" />
                      )}
                      {!fact.checked ? (
                        'guess'
                      ) : fact.link || externalEvidenceUrl(fact.source ?? undefined) ? (
                        <a
                          href={fact.source!}
                          rel="noopener noreferrer"
                          onClick={(event) => {
                            event.preventDefault()
                            void api
                              .command(fact.link ? 'openDocumentLink' : 'openEvidenceLink', { url: fact.source })
                              .catch(() => undefined)
                          }}
                        >
                          {fact.link ? new URL(fact.link).host : 'checked'}
                        </a>
                      ) : (
                        'checked'
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )
        )
      })}
      {value.links.length > 0 && (
        <section>
          <h3>What it touches</h3>
          <ul>
            {value.links.map((link) => {
              const mine = link.a === idea.id
              const other = mine ? link.b : link.a
              return (
                <li key={link.a + link.b + link.kind}>
                  {(mine ? linkNames : reverse)[link.kind as LinkKind]}{' '}
                  <button type="button" className="mind-inline" onClick={() => open(other)}>
                    {nameOf(other)}
                  </button>
                  . {link.why}
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {killing ? (
        <form
          className="mind-form"
          onSubmit={(event) => {
            event.preventDefault()
            const why = String(new FormData(event.currentTarget).get('why')).trim()
            void act({ do: 'kill', id: idea.id, why }, `Killed “${idea.name}”. The reason stays with it.`)
          }}
        >
          <label>
            Why does it die?
            <input name="why" maxLength={600} required autoFocus />
          </label>
          <div>
            <Button type="submit" variant="default">
              Kill it
            </Button>
            <Button type="button" onClick={() => setKilling(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="mind-acts">
          {['parked', 'killed'].includes(idea.state) ? (
            <Button variant="default" onClick={() => void act({ do: 'bring_back', id: idea.id })}>
              Bring it back
            </Button>
          ) : (
            idea.state === 'open' && (
              <>
                <Button onClick={() => void act({ do: 'park', id: idea.id }, `Parked “${idea.name}”.`)}>Park it</Button>
                <Button onClick={() => setKilling(true)}>Kill it…</Button>
              </>
            )
          )}
        </div>
      )}
    </div>
  )
}
