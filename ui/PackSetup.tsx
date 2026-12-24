import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, FolderOpen, X } from 'lucide-react'
import type { setupRoomView } from '../runtime/workshop/setup-room'
import { api, type Row } from './cards'
import { Button } from './Button'
import { Dialog } from './Chrome'
import { Prose } from './WateringHole'
import './pack-setup.css'

export const packSetupModal = 'Set up with my agent'
type View = ReturnType<typeof setupRoomView>
type Room = Extract<View, { open: true }>
type Run = (operation: Row) => Promise<boolean>
const explain = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Start({ view, run, busy }: { view: View; run: Run; busy: boolean }) {
  const [kind, setKind] = useState<'existing' | 'new'>('existing')
  const [folder, setFolder] = useState('')
  const [product, setProduct] = useState('')
  const [goal, setGoal] = useState('')
  const [error, setError] = useState('')
  async function pick() {
    setError('')
    try {
      const path = await api.command('pickHomebase')
      if (path) setFolder(path)
    } catch (error) {
      setError(explain(error))
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    void run({ action: 'open', project: kind === 'existing' ? { kind, folder } : { kind, product, goal } })
  }
  return (
    <form className="setup-start" onSubmit={submit}>
      <p>
        Your agent knows the project. Mason knows how to build a Pack. They plan it together while you watch, and
        nothing is created until you approve.
      </p>
      {view.unavailable && <p role="alert">{view.unavailable}</p>}
      <fieldset>
        <legend>What are you setting up?</legend>
        <label>
          <input type="radio" name="kind" checked={kind === 'existing'} onChange={() => setKind('existing')} />
          An existing project
        </label>
        <label>
          <input type="radio" name="kind" checked={kind === 'new'} onChange={() => setKind('new')} />
          Something new
        </label>
      </fieldset>
      {kind === 'existing' ? (
        <div className="setup-folder">
          <Button type="button" onClick={() => void pick()}>
            <FolderOpen aria-hidden="true" /> {folder ? 'Change folder' : 'Choose folder'}
          </Button>
          <code>{folder || 'The folder on the computer that runs Wolfpack'}</code>
        </div>
      ) : (
        <>
          <label>
            Name
            <input required maxLength={80} value={product} onChange={(event) => setProduct(event.target.value)} />
          </label>
          <label>
            What is it?
            <textarea
              required
              rows={3}
              maxLength={1000}
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
            />
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <Button
        variant="default"
        disabled={busy || !!view.unavailable || (kind === 'existing' ? !folder : !product.trim() || !goal.trim())}
      >
        Open setup room
      </Button>
    </form>
  )
}

function Door({ room, run, busy }: { room: Room; run: Run; busy: boolean }) {
  const [copied, setCopied] = useState(false)
  if (room.agent)
    return (
      <section className="setup-door">
        <h3>{room.agent.name} is at the door</h3>
        <p>Check that this TAP key belongs to your agent. Only this key will be able to use the room.</p>
        <dl>
          <dt>TAP key</dt>
          <dd>{room.agent.keyId}</dd>
          <dt>Verified by</dt>
          <dd>{room.agent.source.replace(/^https:\/\//, '')}</dd>
        </dl>
        <div className="setup-actions">
          <Button
            variant="default"
            disabled={busy}
            onClick={() => void run({ action: 'admit', room: room.room, fingerprint: room.agent!.fingerprint })}
          >
            Let it in
          </Button>
          <Button disabled={busy} onClick={() => void run({ action: 'refuse', room: room.room })}>
            Not my agent
          </Button>
        </div>
      </section>
    )
  return (
    <section className="setup-door">
      <h3>Give this to your agent</h3>
      <p>
        Paste it into Claude Code, Codex or another agent that has the project open. It signs in with its production TAP
        key.
      </p>
      <pre tabIndex={0}>{room.prompt}</pre>
      <div className="setup-actions">
        <Button
          variant="default"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(room.prompt)
              setCopied(true)
            } catch {
              setCopied(false)
            }
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copied ? 'Copied' : 'Copy prompt'}
        </Button>
        <span role="status">Waiting for your agent to arrive…</span>
      </div>
    </section>
  )
}

function Talk({ room, run, busy }: { room: Room; run: Run; busy: boolean }) {
  const [text, setText] = useState('')
  const sending = useRef({ key: crypto.randomUUID(), text: '' })
  const log = useRef<HTMLDivElement>(null)
  const last = room.messages.at(-1)?.seq
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [last, room.replying])
  async function send(event?: FormEvent) {
    event?.preventDefault()
    const body = text.trim()
    if (!body || busy) return
    if (sending.current.text !== body) sending.current = { key: crypto.randomUUID(), text: body }
    if (await run({ action: 'say', room: room.room, key: sending.current.key, text: body })) {
      setText('')
      sending.current = { key: crypto.randomUUID(), text: '' }
    }
  }
  return (
    <section className="setup-talk" aria-label="Conversation">
      <div className="setup-log" ref={log} role="log" tabIndex={0}>
        {room.messages.map((message) => (
          <article key={message.seq} data-from={message.author === 'Mason' ? 'mason' : 'project'}>
            <strong>{message.author === 'Owner' ? 'You' : message.author}</strong>
            <Prose text={message.text} />
          </article>
        ))}
        {room.replying && <p className="setup-quiet">Mason is thinking…</p>}
        {room.stuck && (
          <p role="alert">
            Mason couldn’t reply.{' '}
            <Button disabled={busy} onClick={() => void run({ action: 'retry', room: room.room })}>
              Try again
            </Button>
          </p>
        )}
      </div>
      {room.state === 'open' && !room.building && (
        <form onSubmit={send}>
          <textarea
            aria-label="Add something"
            placeholder="Add something they should know"
            rows={2}
            maxLength={8000}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) void send(event)
            }}
          />
          <Button disabled={busy || !text.trim()}>Send</Button>
        </form>
      )}
    </section>
  )
}

function Plan({
  room,
  run,
  busy,
  openPack,
}: {
  room: Room
  run: Run
  busy: boolean
  openPack: (target: { pack: string; thread?: string }) => void
}) {
  const { plan } = room
  if (!plan)
    return (
      <section className="setup-plan" aria-label="Plan">
        <h3>The plan</h3>
        <p className="setup-quiet">
          Mason’s brief and the agents it suggests will appear here. You approve them before anything is created.
        </p>
      </section>
    )
  return (
    <section className="setup-plan" aria-label="Plan">
      <div>
        <h3>{plan.product}</h3>
        <p className="setup-quiet">
          {room.project.kind === 'existing' ? room.project.folder : 'A new project folder is created with this brief'}
        </p>
        <h4>Agents</h4>
        <ul>
          {plan.crew.map((agent) => (
            <li key={agent.name}>
              <strong>{agent.name}</strong>
              <p>{agent.role}</p>
              <p>
                <b>Starts with:</b> {agent.firstTask}
              </p>
            </li>
          ))}
        </ul>
        <h4>Brief</h4>
        <Prose text={plan.brief} />
      </div>
      <footer>
        {room.pack ? (
          <Button
            variant="default"
            onClick={() => openPack({ pack: room.pack!, ...(room.thread && { thread: room.thread }) })}
          >
            Open {plan.product}
          </Button>
        ) : (
          <>
            <Button
              variant="default"
              disabled={busy || room.building || room.replying}
              onClick={() => void run({ action: 'build', room: room.room, version: room.version })}
            >
              {room.building ? 'Building the Pack…' : 'Approve and build'}
            </Button>
            <small>Creates the Pack and its {plan.crew.length} agents, and starts their first tasks.</small>
          </>
        )}
      </footer>
    </section>
  )
}

export function PackSetup({
  close,
  openPack,
}: {
  close: () => void
  openPack: (target: { pack: string; thread?: string }) => void
}) {
  const [view, setView] = useState<View>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [ending, setEnding] = useState(false)
  const latest = useRef(0)
  const load = useCallback(async () => {
    const ticket = ++latest.current
    try {
      const next: View = await api.command('packSetupView')
      if (ticket === latest.current) setView(next)
    } catch (error) {
      if (ticket === latest.current) setError(explain(error))
    }
  }, [])
  useEffect(() => {
    let timer: number | undefined
    let stopped = false
    const next = async () => {
      if (!document.hidden) await load()
      if (!stopped) timer = window.setTimeout(next, 1500)
    }
    void next()
    return () => {
      stopped = true
      latest.current++
      window.clearTimeout(timer)
    }
  }, [load])
  const run: Run = async (operation) => {
    setBusy(true)
    setError('')
    try {
      const next: View = await api.command('packSetup', { operation })
      latest.current++
      setView(next)
      return true
    } catch (error) {
      setError(explain(error))
      await load()
      return false
    } finally {
      setBusy(false)
    }
  }
  const inside = view?.open && (view.state === 'open' || view.state === 'built')
  return (
    <Dialog label={packSetupModal} className="setup-dialog" close={close}>
      <div className="modal setup-room" data-inside={!!inside}>
        <header>
          <div>
            <h2>{view?.open ? 'Setup room' : 'Set up a Pack with your agent'}</h2>
            {view?.open && view.agent && inside && (
              <p className="setup-quiet">
                Mason and {view.agent.name} · verified by {view.agent.source.replace(/^https:\/\//, '')}
              </p>
            )}
          </div>
          {view?.open &&
            (ending ? (
              <span className="setup-actions" role="group" aria-label="Close room">
                {view.state === 'built' ? 'Your agent leaves the room.' : 'This ends the conversation and its plan.'}
                <Button
                  autoFocus
                  disabled={busy}
                  onClick={async () => {
                    if (await run({ action: 'close', room: view.room })) setEnding(false)
                  }}
                >
                  Yes, close room
                </Button>
                <Button variant="ghost" onClick={() => setEnding(false)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <Button variant="ghost" onClick={() => setEnding(true)}>
                Close room
              </Button>
            ))}
          <Button variant="ghost" aria-label="Hide" title="Hide. The room stays open" onClick={close}>
            <X aria-hidden="true" />
          </Button>
        </header>
        {error && <p role="alert">{error}</p>}
        {!view ? (
          <p role="status">Loading…</p>
        ) : !view.open ? (
          <Start view={view} run={run} busy={busy} />
        ) : inside ? (
          <div className="setup-body">
            <Talk room={view} run={run} busy={busy} />
            <Plan room={view} run={run} busy={busy} openPack={openPack} />
          </div>
        ) : (
          <Door key={view.room} room={view} run={run} busy={busy} />
        )}
      </div>
    </Dialog>
  )
}
