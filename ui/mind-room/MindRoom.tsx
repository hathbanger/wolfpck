import { Search, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Backdrop } from '../../runtime/oracle/backdrops.ts'
import type { Idea, LinkKind, NeedLevel } from '../../runtime/oracle/map.ts'
import { packChatStyle } from '../appearance'
import { Button } from '../Button'
import { api, type Row } from '../cards'
import { BackdropButton, BackdropList } from './Backdrop'
import { GoalPanel } from './GoalPanel'
import { IdeaPanel, type Change } from './IdeaPanel'
import { needsAfterMove } from './layout'
import { Talk } from './Talk'
import { useOracleMap, type OracleMap, type Setting } from './useOracle'
import { LinkKey, WeatherMap } from './WeatherMap'
import './mind-room.css'

type Panel = { kind: 'talk' | 'about' } | { kind: 'idea' | 'goal'; id: string }

const opening =
  'Read up on this Pack. Then draft the goals you think we’re after, and put the ideas that would get us there on the map.'

export function MindRoom({ pack, packName, color }: { pack: string; packName: string; color: unknown }) {
  const [busy, setBusy] = useState(false)
  const { value, error, again } = useOracleMap(pack, busy)
  const working = !!value && 'ideas' in value && (value.talking || value.working.length > 0)
  useEffect(() => setBusy(working), [working])
  return (
    <div className="mind-room" style={packChatStyle(color)}>
      {!value ? (
        <p className="mind-quiet mind-wait" role="status">
          {error || 'Loading…'}
        </p>
      ) : 'ideas' in value ? (
        <Room key={pack} pack={pack} map={value} error={error} again={again} />
      ) : (
        <Door pack={pack} packName={packName} setting={value} again={again} />
      )}
    </div>
  )
}

function WhoSees({ setting }: { setting: Setting }) {
  const devices = setting.seenBy ?? []
  return (
    <>
      <p>
        Only you can open it: on the Mac that runs Wolfpack
        {devices.length
          ? `, and on your admin devices (${devices.join(', ')}).`
          : '. No other device has admin access.'}
      </p>
      <p>
        Your other wolves can’t find it with their tools, but one that can use that Mac’s terminal could open its file.
      </p>
    </>
  )
}

function Door({
  pack,
  packName,
  setting,
  again,
}: {
  pack: string
  packName: string
  setting: Setting
  again: () => Promise<void>
}) {
  const [name, setName] = useState('Oracle')
  const [opens, setOpens] = useState(false)
  const [failed, setFailed] = useState('')
  async function open() {
    setOpens(true)
    setFailed('')
    try {
      await api.command('oracleSetting', { pack, on: true, ...(!setting.exists && { name: name.trim() || 'Oracle' }) })
      await again()
    } catch (failure) {
      setFailed((failure as Error).message)
    } finally {
      setOpens(false)
    }
  }
  return (
    <form
      className="mind-door"
      onSubmit={(event) => {
        event.preventDefault()
        void open()
      }}
    >
      <h1>The Mind Room</h1>
      <p>
        One wolf to think with about where {packName} goes. It keeps every idea on a map, argues with you about which
        ones your goals really need, and gives each idea its own session to dig in. It can read this Pack. It can’t
        change, send or spend anything.
      </p>
      {!setting.exists && (
        <label>
          What’s it called?
          <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
        </label>
      )}
      <Button type="submit" variant="default" disabled={opens}>
        {opens ? 'Opening…' : setting.exists ? 'Switch it back on' : 'Open the room'}
      </Button>
      {failed && (
        <p className="mind-error" role="alert">
          {failed}
        </p>
      )}
      <div className="mind-quiet">
        <WhoSees setting={setting} />
      </div>
    </form>
  )
}

function Room({
  pack,
  map,
  error,
  again,
}: {
  pack: string
  map: OracleMap
  error: string
  again: () => Promise<void>
}) {
  const name = map.name ?? 'Oracle'
  const [panel, setPanel] = useState<Panel>()
  const [session, setSession] = useState<string>()
  const current = map.sessions?.find((chat) => chat.thread === session) ?? map.sessions?.[0]
  const [creating, setCreating] = useState(false)
  const pending = useRef<{ key: string; source?: string } | undefined>(undefined)
  const [search, setSearch] = useState('')
  const [off, setOff] = useState(() => new Set<LinkKind>())
  const [said, setSaid] = useState<{ text: string; undo?: () => Promise<unknown> }>()
  const [failed, setFailed] = useState('')
  const [what, setWhat] = useState('')
  // The one just picked shows at once. The saved one takes over when it arrives.
  const [picked, setPicked] = useState<Backdrop>()
  const backdrop = picked ?? map.backdrop ?? 'plain'
  const find = useRef<HTMLInputElement>(null)
  const goals = useMemo(() => map.goals.filter((goal) => goal.state !== 'retired'), [map.goals])
  const shown = useMemo(() => map.ideas.filter((idea) => ['open', 'made_real'].includes(idea.state)), [map.ideas])
  const links = useMemo(() => map.links.filter((link) => !off.has(link.kind)), [map.links, off])
  const thinking = useMemo(() => new Set(map.working), [map.working])
  const away = map.ideas.filter((idea) => ['parked', 'killed'].includes(idea.state))
  const dropped = map.goals.filter((goal) => goal.state === 'retired')
  const drafts = goals.filter((goal) => goal.state === 'draft').length
  const wanted = search.trim().toLowerCase()
  const matches = wanted
    ? shown.filter((idea) => (idea.name + ' ' + idea.summary).toLowerCase().includes(wanted))
    : undefined
  const found = matches && new Set(matches.map((idea) => idea.id))
  const idea = panel?.kind === 'idea' ? map.ideas.find((each) => each.id === panel.id) : undefined
  const goal = panel?.kind === 'goal' ? goals.find((each) => each.id === panel.id) : undefined
  const openIdea = useCallback((id: string) => setPanel({ kind: 'idea', id }), [])
  const close = useCallback(() => setPanel(undefined), [])

  const send = useCallback(
    async (change: Row) => {
      setFailed('')
      try {
        await api.command('oracleChange', { pack, change })
        await again()
        return true
      } catch (failure) {
        setFailed((failure as Error).message)
        await again()
        return false
      }
    },
    [pack, again],
  )
  /** Makes a change. One that says what it did can be undone where it is said. */
  const change: Change = async (input, done) => {
    const ok = await send(input)
    if (!ok) return false
    const back =
      input.do === 'goal'
        ? { do: 'goal', id: input.id, state: map.goals.find((each) => each.id === input.id)?.state }
        : { do: 'bring_back', id: input.id }
    setSaid(done ? { text: done, undo: () => send(back) } : undefined)
    return true
  }
  async function move(id: string, to: NeedLevel, near: string | undefined) {
    const moved = map.ideas.find((each) => each.id === id)!
    const next = needsAfterMove(
      id,
      to,
      map.needs.filter((need) => goals.some((each) => each.id === need.goal)),
      near,
    )
    if (!next.length) return setSaid({ text: 'Add a goal first. Without one, nothing can need this idea.' })
    try {
      // What it was, with the reasons, so that Undo puts back exactly that.
      const before = (await api.command('oracleIdea', { pack, id })).needs as Row[]
      const edit = async (needs: Row[]) => {
        const { revision } = await api.command('oracleIdea', { pack, id })
        return send({ do: 'edit', id, revision, needs })
      }
      if (!(await edit(next.map((need) => ({ ...need, why: 'You moved it here on the map.' }))))) return
      const restore = next.map(({ goal }) => {
        const was = before.find((need) => need.goal === goal)
        return { goal, level: was?.level ?? 'none', why: was?.why ?? 'You took back a move on the map.' }
      })
      setSaid({ text: `Moved “${moved.name}”.`, undo: () => edit(restore) })
    } catch (failure) {
      setFailed((failure as Error).message)
    }
  }
  async function decorate(kind: Backdrop) {
    setPicked(kind)
    setFailed('')
    try {
      await api.command('oracleSetting', { pack, backdrop: kind })
      await again()
    } catch (failure) {
      setFailed((failure as Error).message)
    } finally {
      // Unless another one was picked meanwhile.
      setPicked((now) => (now === kind ? undefined : now))
    }
  }
  async function startSession(source?: string) {
    if (creating) return
    setCreating(true)
    setFailed('')
    const prior = pending.current
    const request = prior && prior.source === source ? prior : { key: crypto.randomUUID(), source }
    pending.current = request
    try {
      const { thread } = await api.command('oracleSession', { pack, ...request })
      await again()
      setSession(thread)
      pending.current = undefined
    } catch (failure) {
      setFailed((failure as Error).message)
    } finally {
      setCreating(false)
    }
  }
  async function ask(text: string) {
    setFailed('')
    try {
      await api.command('oracleMessage', { pack, session: current?.thread, text, key: crypto.randomUUID() })
      setWhat('')
      setPanel({ kind: 'talk' })
      void again()
    } catch (failure) {
      setFailed((failure as Error).message)
    }
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        document.querySelector('dialog[open], [role="menu"], .popover[open], .mind-looks:popover-open')
      )
        return
      const typing = (event.target as Element).closest?.('input, textarea, select, [contenteditable]')
      if (event.key === 'Escape' && panel) {
        event.preventDefault()
        close()
      } else if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault()
        find.current?.focus()
      }
    }
    // Before the window's own Escape, which would close the side menu first.
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [panel, close])

  const many = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
  return (
    <div className="mind-floor" data-panel={panel ? '' : undefined}>
      <section className="mind-stage" data-backdrop={backdrop} aria-label="Idea map">
        <div className="mind-top">
          <button type="button" className="mind-name" onClick={() => setPanel({ kind: 'about' })}>
            <strong>{name}</strong>
            <span>
              {many(shown.length, 'idea')}, {many(goals.length, 'goal')}
            </span>
          </button>
          <label className="mind-find">
            <Search size={14} aria-hidden="true" />
            <input
              ref={find}
              type="search"
              value={search}
              placeholder="Find an idea"
              aria-label="Find an idea"
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && matches?.[0]) {
                  openIdea(matches[0].id)
                  setSearch('')
                }
              }}
            />
          </label>
          <BackdropButton />
        </div>
        <WeatherMap
          backdrop={backdrop}
          goals={goals}
          ideas={shown}
          needs={map.needs}
          links={links}
          selected={idea && shown.includes(idea) ? idea.id : undefined}
          goal={goal?.id}
          found={found}
          working={thinking}
          openIdea={openIdea}
          openGoal={(id) => setPanel({ kind: 'goal', id })}
          move={(id, to, near) => void move(id, to, near)}
        />
        {shown.length > 0 && (
          <LinkKey
            off={off}
            toggle={(kind) =>
              setOff((now) => {
                const next = new Set(now)
                if (!next.delete(kind)) next.add(kind)
                return next
              })
            }
          />
        )}
        {!shown.length && !goals.length && !map.talking && (
          <div className="mind-empty">
            <p>An empty map. {name} can read up on this Pack and draft the first goals and ideas.</p>
            <Button variant="default" onClick={() => void ask(opening)}>
              Draft a first map
            </Button>
          </div>
        )}
        <Away ideas={away} goals={dropped} open={openIdea} back={(input) => void send(input)} />
      </section>
      <BackdropList chosen={backdrop} choose={(kind) => void decorate(kind)} />
      <div className="mind-bar">
        <p role="status">
          {failed || error ? (
            <span className="mind-error">{failed || error}</span>
          ) : wanted ? (
            matches!.length ? (
              `${many(matches!.length, 'idea')} found. Press Enter to open ${matches!.length === 1 ? 'it' : 'the first'}.`
            ) : (
              'Nothing on the map matches.'
            )
          ) : said ? (
            <>
              {said.text}{' '}
              {said.undo && (
                <button
                  type="button"
                  className="mind-inline"
                  onClick={() => {
                    setSaid(undefined)
                    void said.undo!()
                  }}
                >
                  Undo
                </button>
              )}
            </>
          ) : map.talking ? (
            `${name} is thinking.`
          ) : thinking.size ? (
            `${many(thinking.size, 'idea')} thinking.`
          ) : drafts ? (
            `${many(drafts, 'draft goal')}. Click one to say if it’s yours.`
          ) : shown.length ? (
            'Drag an idea closer to the goals if they need it more.'
          ) : (
            'Or start with a thought of your own.'
          )}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (what.trim()) void ask('What if we ' + what.trim())
          }}
        >
          <label>
            <strong>What if we</strong>
            <input value={what} aria-label="What if we" onChange={(event) => setWhat(event.target.value)} />
          </label>
          <Button type="submit" variant="default" disabled={!what.trim()}>
            Think about it
          </Button>
          <Button
            type="button"
            aria-pressed={panel?.kind === 'talk'}
            onClick={() => setPanel(panel?.kind === 'talk' ? undefined : { kind: 'talk' })}
          >
            Talk with {name}
          </Button>
        </form>
      </div>
      {(panel?.kind === 'talk' || panel?.kind === 'about' || idea || goal) && (
        <aside
          className="mind-panel"
          key={panel!.kind + ('id' in panel! ? panel!.id : '')}
          aria-label={idea?.name ?? goal?.name ?? name}
        >
          <button type="button" className="mind-close" aria-label="Close" onClick={close}>
            <X size={17} />
          </button>
          {idea ? (
            <IdeaPanel
              {...{ pack, idea, goals, change }}
              needs={map.needs}
              ideas={map.ideas}
              changed={() => void again()}
              open={openIdea}
            />
          ) : goal ? (
            <GoalPanel goal={goal} ideas={shown} needs={map.needs} change={change} open={openIdea} close={close} />
          ) : panel!.kind === 'about' ? (
            <About pack={pack} name={name} map={map} again={again} />
          ) : (
            <>
              <header>
                <h2>{name}</h2>
              </header>
              {current && (
                <div className="mind-sessions" role="group" aria-label="Oracle sessions">
                  <select
                    aria-label="Saved Oracle sessions"
                    value={current.thread}
                    disabled={creating}
                    onChange={(event) => setSession(event.target.value)}
                  >
                    {map.sessions.map((chat, index) => (
                      <option key={chat.thread} value={chat.thread}>
                        {chat.kind === 'original'
                          ? 'Original session'
                          : `Session ${index + 1}${chat.kind === 'fork' ? ' (fork)' : ''}`}
                      </option>
                    ))}
                  </select>
                  <div>
                    <Button disabled={creating} onClick={() => void startSession()}>
                      New session
                    </Button>
                    <Button disabled={creating || current.working} onClick={() => void startSession(current.thread)}>
                      Fork session
                    </Button>
                  </div>
                </div>
              )}
              <Talk
                key={current?.thread}
                pack={pack}
                session={current?.thread}
                name={name}
                placeholder="Think out loud"
                openers={goals.length ? ['What would you do next?', 'Which idea do you trust least?'] : [opening]}
                changed={() => void again()}
              />
            </>
          )}
        </aside>
      )}
    </div>
  )
}

function Away({
  ideas,
  goals,
  open,
  back,
}: {
  ideas: Idea[]
  goals: OracleMap['goals']
  open: (id: string) => void
  back: (change: Row) => void
}) {
  const parked = ideas.filter((idea) => idea.state === 'parked')
  const killed = ideas.filter((idea) => idea.state === 'killed')
  if (!ideas.length && !goals.length) return null
  return (
    <details className="mind-away">
      <summary>
        {[
          parked.length && `${parked.length} parked`,
          killed.length && `${killed.length} killed`,
          goals.length && `${goals.length} dropped goal${goals.length === 1 ? '' : 's'}`,
        ]
          .filter(Boolean)
          .join(', ')}
      </summary>
      <ul>
        {[...parked, ...killed].map((idea) => (
          <li key={idea.id}>
            <button type="button" className="mind-inline" onClick={() => open(idea.id)}>
              {idea.name}
            </button>
            <button
              type="button"
              aria-label={`Bring back ${idea.name}`}
              onClick={() => back({ do: 'bring_back', id: idea.id })}
            >
              Bring back
            </button>
          </li>
        ))}
        {goals.map((goal) => (
          <li key={goal.id}>
            <span>{goal.name}</span>
            <button
              type="button"
              aria-label={`Bring back the goal ${goal.name}`}
              onClick={() => back({ do: 'goal', id: goal.id, state: 'draft' })}
            >
              Bring back
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}

function About({ pack, name, map, again }: { pack: string; name: string; map: OracleMap; again: () => Promise<void> }) {
  const [failed, setFailed] = useState('')
  const week = map.lastWeek
  return (
    <>
      <header>
        <h2>{name}</h2>
      </header>
      <div className="mind-case">
        <WhoSees setting={map} />
        <p>It reads this Pack’s work, code, issues and pull requests. It can’t change, send or spend anything.</p>
        {week && (
          <>
            <h3>Last 7 days</h3>
            <p>
              {week.calls} model call{week.calls === 1 ? '' : 's'}, {Math.round(week.tokens / 1000).toLocaleString()}k
              tokens
              {week.cost > 0 && `, $${week.cost.toFixed(2)}`}. This Pack’s own totals leave these out.
            </p>
          </>
        )}
        <div className="mind-acts">
          <Button
            onClick={async () => {
              setFailed('')
              try {
                await api.command('oracleSetting', { pack, on: false })
                await again()
              } catch (failure) {
                setFailed((failure as Error).message)
              }
            }}
          >
            Switch it off
          </Button>
        </div>
        <p className="mind-quiet">The map and the talks stay, for when you switch it on again.</p>
        {failed && (
          <p className="mind-error" role="alert">
            {failed}
          </p>
        )}
      </div>
    </>
  )
}
