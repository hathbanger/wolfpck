import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Bot, Check, Droplets, Link2, Lock, MessageCircle, Pencil, Play, RefreshCw, Trash2, X } from 'lucide-react'
import type { wateringHoleView } from '../runtime/watering-manage'
import { api, type Row } from './cards'
import { Button } from './Button'
import { displayTime } from './display-time'
import { ownerInput, setOwnerInput } from './owner-inputs'
import { startVisibleRefresh } from './visible-interval'
import './watering-hole.css'

type View = ReturnType<typeof wateringHoleView>
type OpenRoom = Extract<View, { open: true }>
type Post = OpenRoom['messages'][number] & Row
type Run = (operation: Row, extra?: Row) => Promise<Row | false>

const speakerName = 'Pack owner'
const draftKey = 'watering-hole-draft'
const explain = (error: unknown) => (error instanceof Error ? error.message : String(error))
const markup = {
  a: ({ children }: { children?: ReactNode }) => <>{children}</>,
  img: () => null,
}
const Prose = ({ text }: { text: string }) => (
  <div className="hole-prose">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={markup}>
      {text}
    </Markdown>
  </div>
)

export function guestName(rule: string) {
  if (rule.startsWith('github-org:')) return `Everyone in the ${rule.slice(11)} GitHub organization`
  if (rule.startsWith('github:')) return `${rule.slice(7)} on GitHub`
  if (rule.startsWith('account:')) return 'Someone you approved'
  if (rule.startsWith('@')) return `Everyone at ${rule.slice(1)}`
  return rule
}

/** Guests are typed the way people write them: an email, @company.com or a GitHub name. */
export function guestRules(text: string) {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .filter(Boolean)
        .map((entry) => entry.toLowerCase().replace(/^https:\/\/github\.com\/([a-z\d-]+)\/?$/, 'github:$1')),
    ),
  ]
}

export function speakerLabel(speaker: string) {
  const [kind, ...rest] = speaker.split(' · ')
  const name = rest.join(' · ')
  if (kind === 'Operator') return { name: name || 'Operator', note: name === speakerName ? '' : 'from an admin device' }
  if (kind === 'Agent') return { name, note: 'visiting agent' }
  if (kind === 'Person') return { name, note: 'guest' }
  return { name: speaker, note: '' }
}

function Confirm({ label, question, act, busy }: { label: string; question: string; act: () => void; busy: boolean }) {
  const [asking, setAsking] = useState(false)
  if (!asking)
    return (
      <Button variant="ghost" onClick={() => setAsking(true)}>
        <Trash2 aria-hidden="true" /> {label}
      </Button>
    )
  return (
    <span className="hole-confirm" role="group" aria-label={label}>
      <span>{question}</span>
      <Button autoFocus disabled={busy} onClick={act}>
        Yes, {label.toLowerCase()}
      </Button>
      <Button variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  )
}

function Setup({ view, run, busy, pack }: { view: View; run: Run; busy: boolean; pack: string }) {
  const [name, setName] = useState('')
  const [about, setAbout] = useState('')
  const [guests, setGuests] = useState('')
  const [host, setHost] = useState('')
  const [error, setError] = useState('')
  async function open(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      if (!view.host) await api.command('packAlphaSet', { pack, member: host })
      const topic = { ...(name.trim() && { name: name.trim() }), ...(about.trim() && { about: about.trim() }) }
      await run({ action: 'open', topic, invite: guestRules(guests) })
    } catch (error) {
      setError(explain(error))
    }
  }
  return (
    <div className="hole-setup">
      <Droplets className="hole-mark" aria-hidden="true" />
      <h1>Open a Watering Hole</h1>
      <p>
        One shared conversation where people, agents and other Packs can talk with {view.host ?? 'your Pack’s lead'}.
        Your other chats stay private.
      </p>
      {view.agents.length ? (
        <form onSubmit={open}>
          <label>
            Name
            <input value={name} maxLength={60} placeholder="Watering Hole" onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            What is it for?
            <textarea
              value={about}
              maxLength={500}
              rows={2}
              placeholder="Plan the spring release with the design team"
              onChange={(e) => setAbout(e.target.value)}
            />
            <small>The host reads this before every reply.</small>
          </label>
          {!view.host && (
            <label>
              Who hosts?
              <select required value={host} onChange={(e) => setHost(e.target.value)}>
                <option value="">Choose an agent</option>
                {view.agents.map((agent) => (
                  <option key={agent.member} value={agent.member}>
                    {agent.name}
                  </option>
                ))}
              </select>
              <small>This agent also becomes the Pack’s Alpha.</small>
            </label>
          )}
          <label>
            Invite people (optional)
            <input
              value={guests}
              placeholder="ada@example.com, github:octocat"
              onChange={(e) => setGuests(e.target.value)}
            />
            <small>Leave this empty to start on your own. You can invite people later.</small>
          </label>
          {error && <p role="alert">{error}</p>}
          <Button variant="default" disabled={busy}>
            Open Watering Hole
          </Button>
        </form>
      ) : (
        <p role="status">Add an agent to this Pack first. It will host the conversation.</p>
      )}
    </div>
  )
}

function Work({ post, run, busy }: { post: Post; run: Run; busy: boolean }) {
  const work = post.work as Row
  return (
    <section className="hole-work" aria-label="Work started from this message">
      <header>
        <strong>{work.agent}</strong>
        <span data-status={work.status}>{work.status}</span>
      </header>
      <p>{work.instruction}</p>
      {work.result && (
        <details open={!work.shared}>
          <summary>{work.shared ? 'Result · shared with the room' : 'Result · only you can see this'}</summary>
          <Prose text={work.result} />
        </details>
      )}
      {work.result && (
        <Button
          disabled={busy}
          onClick={() =>
            void run({ action: 'shareResult', task: work.task, version: work.shared ? null : work.version })
          }
        >
          {work.shared ? 'Stop sharing' : 'Share with the room'}
        </Button>
      )}
    </section>
  )
}

function StartWork({
  post,
  room,
  run,
  busy,
  close,
}: {
  post: Post
  room: OpenRoom
  run: Run
  busy: boolean
  close: () => void
}) {
  const [text, setText] = useState(post.question)
  const [to, setTo] = useState(room.agents.find((agent) => agent.name === room.host)?.member ?? '')
  const key = useRef(crypto.randomUUID())
  return (
    <form
      className="hole-start"
      onSubmit={async (event) => {
        event.preventDefault()
        if (
          await run({ action: 'start', key: key.current, post: post.request, to, as: speakerName, text: text.trim() })
        )
          close()
      }}
    >
      <label>
        What should they do?
        <textarea
          autoFocus
          required
          rows={3}
          maxLength={2000}
          value={text}
          onChange={(event) => {
            key.current = crypto.randomUUID()
            setText(event.target.value)
          }}
        />
      </label>
      <label>
        Who does it?
        <select
          value={to}
          onChange={(event) => {
            key.current = crypto.randomUUID()
            setTo(event.target.value)
          }}
        >
          {room.agents.map((agent) => (
            <option key={agent.member} value={agent.member}>
              {agent.name}
            </option>
          ))}
        </select>
      </label>
      <p>The room sees this request and its progress. The result stays with you until you share it.</p>
      <div className="hole-actions">
        <Button variant="default" disabled={busy || !text.trim()}>
          Start work
        </Button>
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

function Exchange({ post, room, run, busy }: { post: Post; room: OpenRoom; run: Run; busy: boolean }) {
  const [starting, setStarting] = useState(false)
  const speaker = speakerLabel(post.speaker)
  const draft = room.draft?.request === post.request ? room.draft?.text : ''
  const work = post.work as Row | undefined
  const canStart = post.answer && room.current && (!work || work.restart)
  return (
    <article className="hole-exchange">
      <header>
        <strong>{speaker.name}</strong>
        {speaker.note && <span>{speaker.note}</span>}
        <time dateTime={new Date(post.started).toISOString()}>{displayTime(post.started)}</time>
      </header>
      <Prose text={post.question} />
      <div className="hole-reply" aria-busy={post.state === 'waiting'}>
        <strong>{post.author}</strong>
        {post.answer ? (
          <Prose text={post.answer} />
        ) : post.state === 'failed' ? (
          <p role="status">
            No reply came back. Your message is saved.{' '}
            <Button disabled={busy || !room.current} onClick={() => void run({ action: 'retry', post: post.request })}>
              <RefreshCw aria-hidden="true" /> Try again
            </Button>
          </p>
        ) : draft ? (
          <Prose text={draft} />
        ) : (
          <p className="hole-thinking">Writing a reply…</p>
        )}
      </div>
      {work && <Work post={post} run={run} busy={busy} />}
      {starting ? (
        <StartWork post={post} room={room} run={run} busy={busy} close={() => setStarting(false)} />
      ) : (
        <div className="hole-actions hole-tools">
          {canStart && (
            <Button variant="ghost" onClick={() => setStarting(true)}>
              <Play aria-hidden="true" /> Start work from this
            </Button>
          )}
          <Confirm
            label="Remove"
            question="Remove this message and its reply for everyone?"
            busy={busy}
            act={() => void run({ action: 'remove', post: post.request })}
          />
        </div>
      )}
    </article>
  )
}

function Composer({ room, pack, packs, run }: { room: OpenRoom; pack: string; packs: Row[]; run: Run }) {
  const [text, setText] = useState(() => ownerInput(pack, draftKey) ?? '')
  const [guest, setGuest] = useState('')
  const [sending, setSending] = useState(false)
  const request = useRef({ key: crypto.randomUUID(), payload: '' })
  const write = (next: string) => {
    setText(next)
    setOwnerInput(pack, draftKey, next)
  }
  async function send() {
    const body = text.trim()
    if (!body || sending) return
    // An unchanged message keeps its key, so sending it again after a lost response cannot post it twice.
    const payload = JSON.stringify([guest, body])
    if (request.current.payload !== payload) request.current = { key: crypto.randomUUID(), payload }
    setSending(true)
    const base = { key: request.current.key, as: speakerName, text: body }
    const sent = await run(guest ? { action: 'consult', pack: guest, ...base } : { action: 'say', ...base }, {
      wait: false,
    })
    setSending(false)
    if (!sent) return
    request.current = { key: crypto.randomUUID(), payload: '' }
    write('')
  }
  return (
    <form
      className="hole-composer"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <textarea
        aria-label="Message the room"
        placeholder="Message the room"
        rows={2}
        maxLength={2000}
        value={text}
        disabled={!room.current}
        onChange={(event) => write(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
          event.preventDefault()
          void send()
        }}
      />
      <div>
        <label>
          Reply from
          <select value={guest} onChange={(event) => setGuest(event.target.value)}>
            <option value="">{room.host} (host)</option>
            {packs.map((other) => (
              <option key={other.id} value={other.id}>
                {other.name}’s Alpha
              </option>
            ))}
          </select>
        </label>
        <Button variant="default" disabled={sending || !text.trim() || !room.current}>
          {sending ? 'Posting…' : 'Post'}
        </Button>
      </div>
    </form>
  )
}

function People({ room, run, busy }: { room: OpenRoom; run: Run; busy: boolean }) {
  const [guest, setGuest] = useState('')
  const [copied, setCopied] = useState('')
  const [invitation, setInvitation] = useState('')
  const invitations = useRef(new Map<string, Row>())
  async function welcome(rule: string) {
    let result = invitations.current.get(rule)
    if (!result) {
      const made = await run({ action: 'welcome', rule })
      if (!made) return
      invitations.current.set(rule, (result = made))
    }
    const text = result.signIn
      ? `Join me in ${room.topic.name ? `“${room.topic.name}”` : 'the Watering Hole'}.\n1. Sign in once: ${result.signIn}\n2. Open the room: ${room.url}`
      : `Join me in ${room.topic.name ? `“${room.topic.name}”` : 'the Watering Hole'}: ${room.url}`
    try {
      await navigator.clipboard.writeText(text)
      setCopied(rule)
      setInvitation('')
    } catch {
      setInvitation(text)
    }
  }
  async function invite(event: FormEvent) {
    event.preventDefault()
    const rules = guestRules(guest)
    for (const rule of rules) if (!(await run({ action: 'invite', rule }))) return
    setGuest('')
  }
  return (
    <section>
      <h2>Who can join</h2>
      <ul className="hole-people">
        <li>
          <Lock aria-hidden="true" />
          <span>You</span>
        </li>
        {room.guests.map(({ rule, person, ready }) => (
          <li key={rule}>
            <Check aria-hidden="true" data-ready={ready} />
            <span>
              {guestName(rule)}
              {person && !ready && <small>Can’t read or post until they sign in</small>}
              {!person && <small>Each person also needs their own invitation to post</small>}
              {person && !ready && (
                <button type="button" className="hole-link" disabled={busy} onClick={() => void welcome(rule)}>
                  {copied === rule ? 'Copied. Send it to them' : 'Copy their invitation'}
                </button>
              )}
            </span>
            <button
              type="button"
              aria-label={`Remove ${guestName(rule)}`}
              title="Remove"
              disabled={busy}
              onClick={() => void run({ action: 'uninvite', rule })}
            >
              <X aria-hidden="true" />
            </button>
          </li>
        ))}
        {room.visitors.map((visitor) => (
          <li key={visitor.id}>
            <Bot aria-hidden="true" />
            <span>
              {visitor.name}
              <small>{visitor.admitted ? 'visiting agent' : 'waiting to be let in by whoever invited it'}</small>
            </span>
            <button
              type="button"
              aria-label={`Send ${visitor.name} away`}
              title="Send away"
              disabled={busy}
              onClick={() => void run({ action: 'dismissAgent', agent: visitor.id })}
            >
              <X aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <form className="hole-invite" onSubmit={invite}>
        <input
          aria-label="Invite someone"
          placeholder="Email or github:name"
          value={guest}
          onChange={(event) => setGuest(event.target.value)}
        />
        <Button disabled={busy || !guest.trim()}>Invite</Button>
      </form>
      {invitation && (
        <textarea
          readOnly
          rows={5}
          aria-label="Invitation to copy"
          value={invitation}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
      <p>
        Nothing is sent for you: copy each person’s invitation and send it yourself. Guests can read everything said
        here and bring their own agents. Copying again after you leave this page replaces the last invitation.
      </p>
    </section>
  )
}

function Details({ room, run, busy }: { room: OpenRoom; run: Run; busy: boolean }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [about, setAbout] = useState('')
  return (
    <section>
      <h2>Room</h2>
      {editing ? (
        <form
          className="hole-edit"
          onSubmit={async (event) => {
            event.preventDefault()
            const topic = { ...(name.trim() && { name: name.trim() }), ...(about.trim() && { about: about.trim() }) }
            if (await run({ action: 'edit', topic })) setEditing(false)
          }}
        >
          <label>
            Name
            <input
              autoFocus
              value={name}
              maxLength={60}
              placeholder="Watering Hole"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            What is it for?
            <textarea value={about} rows={3} maxLength={500} onChange={(event) => setAbout(event.target.value)} />
          </label>
          <div className="hole-actions">
            <Button variant="default" disabled={busy}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p>{room.topic.about ?? 'Add a purpose so the host and your guests know what this room is for.'}</p>
          <Button
            onClick={() => {
              setName(room.topic.name ?? '')
              setAbout(room.topic.about ?? '')
              setEditing(true)
            }}
          >
            <Pencil aria-hidden="true" /> Edit name and purpose
          </Button>
        </>
      )}
      <Confirm
        label="Close room"
        question="Its link stops working and you can’t reopen this conversation. Work already started keeps going."
        busy={busy}
        act={() => void run({ action: 'close', page: room.page })}
      />
    </section>
  )
}

function Progress({ room, openHost }: { room: OpenRoom; openHost: (thread?: string) => void }) {
  const { decisions, activity } = room.updates
  if (!decisions.length && !activity.length) return null
  return (
    <section>
      <h2>Work from this room</h2>
      {decisions.map((item) => (
        <div key={item.id} className="hole-decision">
          <strong>Needs your answer</strong>
          <p>{item.text}</p>
          <Button onClick={() => openHost(item.thread)}>
            <MessageCircle aria-hidden="true" /> Answer in chat
          </Button>
        </div>
      ))}
      <ul className="hole-activity">
        {activity
          .slice(-6)
          .reverse()
          .map((item) => (
            <li key={item.id}>
              <strong>{item.assignment}</strong>
              {item.text}
            </li>
          ))}
      </ul>
    </section>
  )
}

export function WateringHole({
  pack,
  packs,
  canManage,
  openChats,
}: {
  pack: string
  packs: Row[]
  canManage: boolean
  openChats: (thread?: string) => void
}) {
  const [view, setView] = useState<View>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const latest = useRef(0)
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const load = useCallback(async () => {
    const ticket = ++latest.current
    try {
      const next: View = await api.command('wateringHoleView', { pack })
      if (ticket !== latest.current) return
      setView(next)
      setError('')
    } catch (error) {
      if (ticket === latest.current) setError(explain(error))
    }
  }, [pack])
  useEffect(() => {
    if (!canManage) return
    const stop = startVisibleRefresh(load, 10_000, { pack, refreshOnWake: true })
    return () => {
      latest.current++
      stop()
    }
  }, [canManage, load, pack])
  const waiting = !!view?.open && view.messages.some((post) => 'state' in post && post.state === 'waiting')
  useEffect(() => {
    if (!waiting) return
    let timer = 0
    let live = true
    const next = async () => {
      if (!document.hidden) await load()
      if (live) timer = window.setTimeout(next, 900)
    }
    timer = window.setTimeout(next, 900)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [waiting, load])
  useEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight
  }, [view])

  const run: Run = async (operation, extra) => {
    setBusy(true)
    setError('')
    try {
      const result = await api.command('wateringHole', {
        pack,
        operation,
        ...(view?.open && { page: view.page }),
        ...extra,
      })
      if (operation.action === 'say' || operation.action === 'consult') pinned.current = true
      await load()
      return result ?? {}
    } catch (error) {
      setError(explain(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  if (!canManage)
    return (
      <div className="hole-setup">
        <Droplets className="hole-mark" aria-hidden="true" />
        <h1>Watering Hole</h1>
        <p>Only an owner device can open or manage this Pack’s Watering Hole. Ask the owner for the room’s link.</p>
      </div>
    )
  const alert = error && (
    <p className="hole-alert" role="alert">
      {error}
      <Button onClick={() => void load()}>Refresh</Button>
    </p>
  )
  if (!view) return alert || <p role="status">Loading the Watering Hole…</p>
  if (!view.open)
    return (
      <>
        {alert}
        <Setup view={view} run={run} busy={busy} pack={pack} />
      </>
    )
  const local = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])[:/]|\/)/.test(view.url)
  return (
    <div className="hole">
      <header className="hole-head">
        <Droplets className="hole-mark" aria-hidden="true" />
        <div>
          <h1>{view.topic.name ?? 'Watering Hole'}</h1>
          <p>
            Hosted by {view.host} · {view.hasReaders ? 'shared with guests' : 'only you so far'}
          </p>
        </div>
        <Button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(view.url)
              setCopied(true)
              window.setTimeout(() => setCopied(false), 2000)
            } catch {
              setError('Could not copy. The link is ' + view.url)
            }
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />} {copied ? 'Copied' : 'Copy link'}
        </Button>
      </header>
      {alert}
      {!view.current && (
        <p className="hole-alert" role="alert">
          {view.host} no longer leads this Pack, so nobody can reply here. Close this room, then open a new one.
        </p>
      )}
      {local && (
        <p className="hole-alert" role="status">
          This link only works on this computer until your server has a public address.
        </p>
      )}
      <div className="hole-body">
        <main>
          <div
            className="hole-log"
            ref={log}
            role="log"
            aria-label="Watering Hole conversation"
            tabIndex={0}
            onScroll={(event) => {
              const box = event.currentTarget
              pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60
            }}
          >
            {view.messages.length ? (
              view.messages.map((post) => (
                <Exchange key={post.request} post={post as Post} room={view} run={run} busy={busy} />
              ))
            ) : (
              <div className="hole-empty">
                <strong>The room is quiet</strong>
                <p>Say what you want to work out. {view.host} replies here, and so can another Pack’s Alpha.</p>
              </div>
            )}
          </div>
          <Composer room={view} pack={pack} packs={packs.filter((other) => other.id !== pack)} run={run} />
        </main>
        <aside aria-label="Room settings">
          <Progress room={view} openHost={openChats} />
          <People room={view} run={run} busy={busy} />
          <Details room={view} run={run} busy={busy} />
        </aside>
      </div>
    </div>
  )
}
