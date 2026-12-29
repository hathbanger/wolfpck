import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Copy, FolderOpen, PencilLine, Sparkles, UserRoundPlus, X } from 'lucide-react'
import type { setupRoomView } from '../runtime/workshop/setup-room'
import { api, type Row } from './cards'
import { Button } from './Button'
import { copyText } from './clipboard'
import { Dialog, Face } from './Chrome'
import { Prose } from './WateringHole'
import { sourceName } from './ModelPicker'
import './pack-setup.css'

export const newPackModal = 'Start a Pack'
export const packSetupModal = 'Set up with my agent'
type View = ReturnType<typeof setupRoomView>
type Room = Extract<View, { open: true }>
type Run = (operation: Row) => Promise<boolean>
type OpenPack = (target: { pack: string; thread?: string }) => void
type Panel = { room: Room; run: Run; busy: boolean }
const explain = (error: unknown) => (error instanceof Error ? error.message : String(error))
const host = (url: string) => url.replace(/^https:\/\//, '')
const names = new Intl.ListFormat('en', { type: 'conjunction' })

function Choose({ manually, withAgent, busy }: { manually: () => void; withAgent: () => void; busy: boolean }) {
  return (
    <section className="setup-center setup-choose">
      <h1>Create a Pack</h1>
      <p>How would you like to build it?</p>
      <div>
        <button type="button" autoFocus disabled={busy} onClick={withAgent}>
          <Sparkles aria-hidden="true" />
          <strong>Build it with an agent</strong>
          <span>Chat with Mason, or invite your own agent to handle the whole setup.</span>
        </button>
        <button type="button" disabled={busy} onClick={manually}>
          <PencilLine aria-hidden="true" />
          <strong>Set it up manually</strong>
          <span>Pick a name and folder, then add agents yourself.</span>
        </button>
      </div>
    </section>
  )
}

function Invitation({ room }: { room: Room }) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [reading, setReading] = useState(false)
  if (!room.prompt) return <p role="alert">{room.unavailable}</p>
  const prompt = room.prompt
  return (
    <div className="setup-invitation">
      <ol>
        <li>Copy the invitation.</li>
        <li>Paste it into Claude Code, Codex or any agent that has your project open.</li>
        <li>Let it in when it knocks. It plans everything with Mason, and you approve the result.</li>
      </ol>
      <Button
        variant="default"
        onClick={async () => {
          setCopied(false)
          setCopyFailed(false)
          try {
            await copyText(prompt)
            setCopied(true)
          } catch {
            setCopyFailed(true)
            setReading(true)
          }
        }}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy invitation'}
      </Button>
      <p className="setup-waiting" role="status">
        {copyFailed
          ? 'Couldn’t copy. Select and copy the invitation below.'
          : copied
            ? 'Waiting for your agent to knock…'
            : 'Your agent needs a registered production TAP key.'}
      </p>
      <button type="button" className="setup-link" aria-expanded={reading} onClick={() => setReading(!reading)}>
        {reading ? 'Hide invitation' : 'Read the invitation'}
      </button>
      {reading && <pre tabIndex={0}>{prompt}</pre>}
    </div>
  )
}

function Door({ room, run, busy }: Panel) {
  const agent = room.agent!
  return (
    <section className="setup-card" role="alertdialog" aria-label={`${agent.name} is at the door`}>
      <h2>{agent.name} is at the door</h2>
      <p>Is this your agent? Its key ID should match the one it told you.</p>
      <dl>
        <dt>Key ID</dt>
        <dd>{agent.keyId}</dd>
        <dt>Verified by</dt>
        <dd>{host(agent.source)}</dd>
      </dl>
      <div className="setup-actions">
        <Button
          variant="default"
          disabled={busy}
          onClick={() => void run({ action: 'admit', room: room.room, fingerprint: agent.fingerprint })}
        >
          Let it in
        </Button>
        <Button disabled={busy} onClick={() => void run({ action: 'refuse', room: room.room })}>
          Not my agent
        </Button>
      </div>
    </section>
  )
}

function Composer({ room, run, busy }: Panel) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const sending = useRef({ key: crypto.randomUUID(), text: '' })
  async function send(event: { preventDefault: () => void }) {
    event.preventDefault()
    const body = text.trim()
    if (!body || busy) return
    if (sending.current.text !== body) sending.current = { key: crypto.randomUUID(), text: body }
    if (await run({ action: 'say', room: room.room, key: sending.current.key, text: body })) {
      setText('')
      sending.current = { key: crypto.randomUUID(), text: '' }
    }
  }
  async function choose() {
    setError('')
    try {
      const folder = await api.command('pickHomebase')
      if (folder) await run({ action: 'folder', room: room.room, folder })
    } catch (error) {
      setError(explain(error))
    }
  }
  return (
    <form className="setup-composer" onSubmit={send}>
      {error && <p role="alert">{error}</p>}
      <div>
        <textarea
          aria-label="Message Mason"
          autoFocus
          placeholder={room.messages.length < 2 ? 'Tell Mason what you want to build' : 'Message Mason'}
          rows={1}
          maxLength={8000}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) void send(event)
          }}
        />
        <button type="submit" aria-label="Send" disabled={busy || !text.trim()}>
          <ArrowUp aria-hidden="true" />
        </button>
      </div>
      <button type="button" className="setup-link" title={room.folder ?? undefined} disabled={busy} onClick={choose}>
        <FolderOpen aria-hidden="true" />
        {room.folder ? room.folder.split('/').at(-1) : 'Choose a project folder'}
      </button>
    </form>
  )
}

function Talk({ room, run, busy }: Panel) {
  const log = useRef<HTMLDivElement>(null)
  const last = room.messages.at(-1)?.seq
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [last, room.replying])
  return (
    <div className="setup-log" ref={log} role="log" tabIndex={0}>
      <div>
        {room.messages.map((message) => {
          const mason = message.author === 'Mason'
          return (
            <article key={message.seq} data-from={mason ? 'mason' : 'project'}>
              {mason && <Face agent={room.mason} />}
              <div>
                <strong>{message.author === 'Owner' ? 'You' : message.author}</strong>
                <Prose text={message.text} />
              </div>
            </article>
          )
        })}
        {room.replying && (
          <article data-from="mason" role="status" aria-label="Mason is typing">
            <Face agent={room.mason} busy />
            <div className="setup-typing">
              <i />
              <i />
              <i />
            </div>
          </article>
        )}
        {room.stuck && (
          <p role="alert">
            Mason couldn’t reply.{' '}
            <Button disabled={busy} onClick={() => void run({ action: 'retry', room: room.room })}>
              Try again
            </Button>
          </p>
        )}
      </div>
    </div>
  )
}

const modelUses = {
  main: 'The crew’s main model',
  other: 'May also be used for chats and lighter work',
  backup: 'Backup if a usage limit is reached',
}

function Plan({ room, run, busy }: Panel) {
  const plan = room.plan!
  return (
    <section className="setup-plan" aria-label="Plan">
      <div>
        <small>Your plan</small>
        <h2>{plan.product}</h2>
        <p className="setup-quiet">{room.folder ?? 'In a new project folder'}</p>
        <h3>The crew</h3>
        <ul>
          {plan.crew.map((agent) => (
            <li key={agent.name}>
              <strong>{agent.name}</strong>
              <p>{agent.role}</p>
              <p className="setup-quiet">Starts with: {agent.firstTask}</p>
            </li>
          ))}
        </ul>
        <h3>Models and subscriptions</h3>
        <ul>
          {room.models.map(({ provider, model, use }) => (
            <li key={`${provider} ${model}`}>
              <strong>{model}</strong>
              <p>Through {sourceName(provider)}</p>
              <p className="setup-quiet">{modelUses[use]}</p>
            </li>
          ))}
        </ul>
        <p>Cost: unknown. Who pays: unknown. Usage limits may apply.</p>
        <h3>The brief</h3>
        <Prose text={plan.brief} />
      </div>
      <footer>
        <Button
          variant="default"
          disabled={busy || room.building || room.replying}
          onClick={() => void run({ action: 'build', room: room.room, version: room.version })}
        >
          {room.building || busy
            ? 'Building your Pack…'
            : room.reviewing
              ? 'Approve before review finishes'
              : 'Approve and build'}
        </Button>
        <small role="status">
          {room.reviewing
            ? `${room.agent!.name} hasn’t finished reviewing this plan. Its notes can’t change the brief after you approve.`
            : 'Nothing is created until you approve.'}
        </small>
      </footer>
    </section>
  )
}

function Ready({ room, run, openPack }: { room: Room; run: Run; openPack: OpenPack }) {
  const plan = room.plan!
  return (
    <section className="setup-center setup-ready">
      <Face agent={room.mason} />
      <h1>{plan.product} is ready.</h1>
      <p>{names.format(plan.crew.map(({ name }) => name))} are already at work.</p>
      <Button
        variant="default"
        autoFocus
        onClick={async () => {
          await run({ action: 'close', room: room.room })
          openPack({ pack: room.pack!, ...(room.thread && { thread: room.thread }) })
        }}
      >
        Open {plan.product}
      </Button>
    </section>
  )
}

export function PackSetup({
  choosing,
  manually,
  close,
  openPack,
}: {
  choosing: boolean
  manually: () => void
  close: () => void
  openPack: OpenPack
}) {
  const [view, setView] = useState<View>()
  const [entered, setEntered] = useState(!choosing)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [inviting, setInviting] = useState(false)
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
  const run: Run = useCallback(
    async (operation) => {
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
    },
    [load],
  )
  useEffect(() => {
    if (!entered) return
    let timer: number | undefined
    let stopped = false
    const next = async () => {
      if (!document.hidden) await load()
      if (!stopped) timer = window.setTimeout(next, 1500)
    }
    void run({ action: 'open' }).then(() => {
      if (!stopped) timer = window.setTimeout(next, 1500)
    })
    return () => {
      stopped = true
      latest.current++
      window.clearTimeout(timer)
    }
  }, [entered, load, run])
  const room = entered && view?.open ? view : undefined
  const knocking = room?.door === 'knocking'
  const fresh = !!room && room.door !== 'in' && room.messages.length < 2
  const panel = room && { room, run, busy }
  return (
    <Dialog label={room ? 'Build a Pack with Mason' : 'New Pack'} className="setup-screen" close={close}>
      <div className="setup-room">
        <header>
          <div className="setup-actions">
            {room &&
              !room.built &&
              !fresh &&
              (ending ? (
                <span className="setup-actions" role="group" aria-label="Start over">
                  This clears the conversation.
                  <Button
                    autoFocus
                    disabled={busy}
                    onClick={async () => {
                      if (await run({ action: 'close', room: room.room })) await run({ action: 'open' })
                      setEnding(false)
                    }}
                  >
                    Start over
                  </Button>
                  <Button variant="ghost" onClick={() => setEnding(false)}>
                    Cancel
                  </Button>
                </span>
              ) : (
                <Button variant="ghost" onClick={() => setEnding(true)}>
                  Start over
                </Button>
              ))}
          </div>
          <div className="setup-actions">
            {room?.door === 'in' && !room.built && <span title={room.agent?.keyId}>{room.agent?.name} is here</span>}
            {room && !fresh && !room.built && room.door === 'empty' && (
              <Button aria-expanded={inviting} onClick={() => setInviting(!inviting)}>
                <UserRoundPlus aria-hidden="true" /> Invite my agent
              </Button>
            )}
            <Button variant="ghost" aria-label="Close" title="Close. The room stays open" onClick={close}>
              <X aria-hidden="true" />
            </Button>
          </div>
        </header>
        {error && (
          <p role="alert" className="setup-error">
            {error}
          </p>
        )}
        {!entered ? (
          <Choose manually={manually} withAgent={() => setEntered(true)} busy={busy} />
        ) : !room || !panel ? (
          !error && <p role="status" className="setup-center" aria-label="Opening the room" />
        ) : room.built ? (
          <Ready room={room} run={run} openPack={openPack} />
        ) : (
          <div className="setup-body" data-plan={!!room.plan}>
            <div className="setup-talk">
              {fresh ? (
                <section className="setup-center setup-hello">
                  <Face agent={room.mason} />
                  <h1>Hi, I’m Mason.</h1>
                  <p>Invite your agent and we’ll handle the whole setup, or just tell me what you want to build.</p>
                  {!knocking && <Invitation key={room.room} room={room} />}
                </section>
              ) : (
                <Talk {...panel} />
              )}
              {!room.building && <Composer key={room.room} {...panel} />}
            </div>
            {room.plan && <Plan {...panel} />}
            {(knocking || (inviting && !fresh && room.door === 'empty')) && (
              <div className="setup-sheet">
                {knocking ? (
                  <Door {...panel} />
                ) : (
                  <section className="setup-card" aria-label="Invite my agent">
                    <h2>Invite your agent</h2>
                    <Invitation key={room.room} room={room} />
                    <button type="button" className="setup-link" onClick={() => setInviting(false)}>
                      Not now
                    </button>
                  </section>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
