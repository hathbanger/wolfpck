import { type FormEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowLeft,
  Bot,
  Check,
  Droplets,
  Link2,
  Lock,
  MessageCircle,
  Play,
  RefreshCw,
  Settings2,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import type { wateringHoleView } from '../runtime/watering-manage'
import { browser } from './api'
import { api, type Row } from './cards'
import { Button } from './Button'
import { CodeBlock } from './CodeBlock'
import { copyText } from './clipboard'
import { Dialog, Face } from './Chrome'
import { displayTime } from './display-time'
import { ownerInput, setOwnerInput } from './owner-inputs'
import { startVisibleRefresh } from './visible-interval'
import { headline, topicGroups, topicState, type TopicState } from './watering-topics'
import './watering-hole.css'

type View = ReturnType<typeof wateringHoleView>
type OpenRoom = Extract<View, { open: true }>
type Post = OpenRoom['messages'][number] & Row
type Run = (operation: Row, extra?: Row) => Promise<Row | false>

const speakerName = 'Pack owner'
const draftKey = 'watering-hole-draft'
const explain = (error: unknown) => (error instanceof Error ? error.message : String(error))
const markup = {
  pre: CodeBlock,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => {
    if (!externalEvidenceUrl(href)) return <>{children}</>
    const pull = children === href && href.match(/^https:\/\/github\.com\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)$/)
    return (
      <button
        type="button"
        className="hole-link"
        title={href}
        onClick={() => void api.command('openEvidenceLink', { url: href }).catch(() => undefined)}
      >
        {pull ? `${pull[1]} #${pull[2]}` : children}
      </button>
    )
  },
  img: () => null,
}
export const Prose = ({ text }: { text: string }) => (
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

const workLabel: Record<string, string> = {
  'waiting to start': 'Waiting to start',
  'in progress': 'Working on it',
  'waiting on the owner': 'Needs your answer',
  done: 'Finished',
  stopped: 'Stopped',
}

function Work({
  post,
  room,
  run,
  busy,
  openHost,
}: {
  post: Post
  room: OpenRoom
  run: Run
  busy: boolean
  openHost: (thread?: string) => void
}) {
  const [starting, setStarting] = useState(false)
  const work = post.work as Row | undefined
  const canStart = post.answer && room.current && (!work || work.restart)
  const decisions = room.updates.decisions.filter((item) => item.post === post.request)
  const activity = room.updates.activity.filter((item) => item.post === post.request)
  return (
    <aside className="hole-work" aria-label="Work from this topic">
      <h2>Work</h2>
      {decisions.map((item) => (
        <div key={item.id} className="hole-decision">
          <strong>Needs your answer</strong>
          <p>{item.text}</p>
          <Button variant="default" onClick={() => openHost(item.thread)}>
            <MessageCircle aria-hidden="true" /> Answer in chat
          </Button>
        </div>
      ))}
      {work && (
        <>
          {!decisions.length && (
            <p className="hole-status" data-state={topicState(post)}>
              <strong>{workLabel[work.status] ?? work.status}</strong>
              <span>{work.agent}</span>
            </p>
          )}
          {work.result && (
            <section className="hole-result" aria-label="Result">
              <Prose text={work.result} />
              <footer>
                <span>{work.shared ? 'Everyone in the room can see this' : 'Only you can see this'}</span>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run({ action: 'shareResult', task: work.task, version: work.shared ? null : work.version })
                  }
                >
                  {work.shared ? 'Stop sharing' : 'Share with the room'}
                </Button>
              </footer>
            </section>
          )}
          <details className="hole-brief">
            <summary>What {work.agent} was asked to do</summary>
            <Prose text={work.instruction} />
          </details>
          {activity.length > 0 && (
            <ol className="hole-activity" aria-label="Progress">
              {activity.map((item) => (
                <li key={item.id}>
                  {item.text}
                  <time dateTime={new Date(item.at).toISOString()}>{displayTime(item.at)}</time>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      {starting ? (
        <StartWork post={post} room={room} run={run} busy={busy} close={() => setStarting(false)} />
      ) : canStart ? (
        <>
          {!work && <p>Nothing started from this yet. Hand it to an agent and follow the work here.</p>}
          <Button onClick={() => setStarting(true)}>
            <Play aria-hidden="true" /> {work ? 'Start again' : 'Start work'}
          </Button>
        </>
      ) : (
        !work && <p>You can start work once there is a reply.</p>
      )}
    </aside>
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

function Asked({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const long = text.length > 420
  return (
    <div className="hole-asked" data-clipped={long && !all}>
      <Prose text={text} />
      {long && (
        <button type="button" className="hole-link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Show the whole message'}
        </button>
      )}
    </div>
  )
}

function Reader({ post, room, run, busy, face }: { post: Post; room: OpenRoom; run: Run; busy: boolean; face?: Row }) {
  const speaker = speakerLabel(post.speaker)
  const draft = room.draft?.request === post.request ? room.draft?.text : ''
  return (
    <article className="hole-topic">
      <header>
        <strong>{speaker.name}</strong>
        {speaker.note && <span>{speaker.note}</span>}
        <time dateTime={new Date(post.started).toISOString()}>{displayTime(post.started)}</time>
        <Confirm
          label="Remove"
          question="Remove this message and its reply for everyone?"
          busy={busy}
          act={() => void run({ action: 'remove', post: post.request })}
        />
      </header>
      <Asked text={post.question} />
      <div className="hole-reply" aria-busy={post.state === 'waiting'}>
        <header>
          {face && <Face agent={face} />}
          <strong>{post.author}</strong>
        </header>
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
    </article>
  )
}

function topicChip(post: Post, state: TopicState) {
  if (post.state === 'waiting') return 'Writing a reply'
  if (post.state === 'failed') return 'No reply'
  const work = post.work as Row | undefined
  if (work) return `${work.agent}: ${(workLabel[work.status] ?? work.status).toLowerCase()}`
  return state === 'you' ? 'Needs your answer' : ''
}

function Topics({ room, current, open }: { room: OpenRoom; current?: string; open: (request: string) => void }) {
  const decisions = room.updates.decisions.map((item) => item.post)
  return (
    <nav
      className="hole-topics"
      aria-label="Topics"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const rows = [...event.currentTarget.querySelectorAll('button')]
        const next =
          rows[rows.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1)]
        if (!next) return
        event.preventDefault()
        next.focus()
      }}
    >
      {topicGroups(room.messages as Post[], decisions).map(({ label, topics }) => (
        <section key={label}>
          <h2>{label}</h2>
          {topics.map(({ post, state }) => {
            const chip = topicChip(post, state)
            return (
              <button
                key={post.request}
                type="button"
                aria-current={post.request === current || undefined}
                onClick={() => open(post.request)}
              >
                <strong>{headline(post.question, post.author)}</strong>
                {post.answer && <span className="hole-gist">{headline(post.answer, post.author)}</span>}
                <span className="hole-meta">
                  {chip && <em data-state={state}>{chip}</em>}
                  <span>
                    {speakerLabel(post.speaker).name} · {displayTime(post.started)}
                  </span>
                </span>
              </button>
            )
          })}
        </section>
      ))}
    </nav>
  )
}

function TopicReader({
  room,
  current,
  reading,
  back,
  select,
  run,
  busy,
  faces,
  openChats,
}: {
  room: OpenRoom
  current: string
  reading: boolean
  back: () => void
  select: (request: string) => void
  run: Run
  busy: boolean
  faces: Row[]
  openChats: (thread?: string) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  const posts = room.messages as Post[]
  const index = posts.findIndex((post) => post.request === current)
  useLayoutEffect(() => {
    const el = strip.current
    if (!el || !el.clientWidth) return
    el.scrollLeft = index * el.clientWidth
  }, [index, reading, room.page])

  const step = (direction: number) => {
    const post = posts[index + direction]
    if (post) select(post.request)
  }
  return (
    <div className="hole-reader">
      <div className="hole-reader-tools">
        <Button className="hole-back" variant="ghost" onClick={back}>
          <ArrowLeft aria-hidden="true" /> All topics
        </Button>
        {posts.length > 1 && (
          <div className="hole-reader-nav">
            <Button variant="ghost" disabled={index === 0} onClick={() => step(-1)}>
              Previous topic
            </Button>
            <span>
              {index + 1} of {posts.length}
            </span>
            <Button variant="ghost" disabled={index === posts.length - 1} onClick={() => step(1)}>
              Next topic
            </Button>
          </div>
        )}
      </div>
      <div
        ref={strip}
        className="hole-comment-row"
        tabIndex={0}
        role="region"
        aria-label="Topic comments"
        onScrollEnd={(event) => {
          const el = event.currentTarget
          if (!el.clientWidth) return
          const visible = posts[Math.round(el.scrollLeft / el.clientWidth)]
          if (visible && visible.request !== current) select(visible.request)
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
          event.preventDefault()
          step(event.key === 'ArrowLeft' ? -1 : 1)
        }}
      >
        {posts.map((post) => (
          <div className="hole-comment-slide" data-current={post.request === current} key={post.request}>
            <Reader
              post={post}
              room={room}
              run={run}
              busy={busy}
              face={faces.find((agent) => agent.name === post.author)}
            />
            <Work post={post} room={room} run={run} busy={busy} openHost={openChats} />
          </div>
        ))}
      </div>
    </div>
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
        placeholder="Message the room to start a new topic"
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
    setCopied('')
    setInvitation('')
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
      await copyText(text)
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
        <>
          <p role="alert">Couldn’t copy. Select and copy the invitation below.</p>
          <textarea
            readOnly
            rows={5}
            aria-label="Invitation to copy"
            value={invitation}
            onFocus={(event) => event.currentTarget.select()}
          />
        </>
      )}
      <p>
        Nothing is sent for you: copy each person’s invitation and send it yourself. Guests can read everything said
        here and bring their own agents. Copying again after you leave this page replaces the last invitation.
      </p>
    </section>
  )
}

function Details({ room, run, busy, done }: { room: OpenRoom; run: Run; busy: boolean; done: () => void }) {
  const [name, setName] = useState(room.topic.name ?? '')
  const [about, setAbout] = useState(room.topic.about ?? '')
  return (
    <section>
      <form
        className="hole-edit"
        onSubmit={async (event) => {
          event.preventDefault()
          const topic = { ...(name.trim() && { name: name.trim() }), ...(about.trim() && { about: about.trim() }) }
          if (await run({ action: 'edit', topic })) done()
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
          <small>{room.host} reads this before every reply.</small>
        </label>
        <Button variant="default" disabled={busy}>
          Save
        </Button>
      </form>
      <Confirm
        label="Close room"
        question="Its link stops working and you can’t reopen this conversation. Work already started keeps going."
        busy={busy}
        act={() => void run({ action: 'close', page: room.page })}
      />
    </section>
  )
}

export function WateringHole({
  pack,
  packs,
  faces,
  canManage,
  openChats,
}: {
  pack: string
  packs: Row[]
  faces: Row[]
  canManage: boolean
  openChats: (thread?: string) => void
}) {
  const [view, setView] = useState<View>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const latest = useRef(0)
  const [selected, setSelected] = useState('')
  const [reading, setReading] = useState(false)
  const [panel, setPanel] = useState<'people' | 'room'>()
  const load = useCallback(async () => {
    const ticket = ++latest.current
    try {
      const next: View = await api.command('wateringHoleView', { pack })
      if (ticket === latest.current) {
        setView(next)
        setError('')
      }
      return next
    } catch (error) {
      if (ticket === latest.current) setError(explain(error))
    }
  }, [pack])
  useEffect(() => {
    if (!canManage) return
    const stop = startVisibleRefresh(async () => void (await load()), 10_000, { pack, refreshOnWake: true })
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
  const newest = view?.open ? (view.messages.at(-1)?.request as string | undefined) : undefined
  const chosen = view?.open && view.messages.some((post) => post.request === selected)
  // Hold the topic being read: a new message arrives in the list without replacing it.
  useEffect(() => {
    if (newest && !chosen) setSelected(newest)
  }, [newest, chosen])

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
      const next = await load()
      if (next?.open && (operation.action === 'say' || operation.action === 'consult')) {
        setSelected(String(next.messages.at(-1)?.request ?? ''))
        setReading(true)
      }
      if (operation.action === 'close') setPanel(undefined)
      if (operation.action === 'remove') setReading(false)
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
  const people = view.guests.length + view.visitors.length
  const post = (view.messages.find((item) => item.request === selected) ?? view.messages.at(-1)) as Post | undefined
  return (
    <div className="hole" data-reading={reading}>
      <header className="hole-head">
        <div>
          <h1>{view.topic.name ?? 'Watering Hole'}</h1>
          <p>
            {view.topic.about ? `${view.topic.about} · ` : ''}Hosted by {view.host}
          </p>
        </div>
        <Button onClick={() => setPanel('people')}>
          <UserPlus aria-hidden="true" /> {people ? `People (${people + 1})` : 'Invite people'}
        </Button>
        <Button
          onClick={async () => {
            setCopied(false)
            setError('')
            try {
              await copyText(view.url)
              setCopied(true)
            } catch {
              setError('Could not copy. The link is ' + view.url)
            }
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />} {copied ? 'Copied' : 'Copy link'}
        </Button>
        <Button variant="ghost" onClick={() => setPanel('room')}>
          <Settings2 aria-hidden="true" /> Room settings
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
      <div className="hole-body" data-empty={!post}>
        {post && (
          <Topics
            room={view}
            current={post.request}
            open={(request) => {
              setSelected(request)
              setReading(true)
            }}
          />
        )}
        <main>
          {post && browser ? (
            <div
              className="hole-reader hole-reader--single"
              key={post.request}
              tabIndex={0}
              role="region"
              aria-label="Topic"
            >
              <Button className="hole-back" variant="ghost" onClick={() => setReading(false)}>
                <ArrowLeft aria-hidden="true" /> All topics
              </Button>
              <Reader
                post={post}
                room={view}
                run={run}
                busy={busy}
                face={faces.find((agent) => agent.name === post.author)}
              />
              <Work post={post} room={view} run={run} busy={busy} openHost={openChats} />
            </div>
          ) : post ? (
            <TopicReader
              key={view.page}
              room={view}
              current={post.request}
              reading={reading}
              back={() => setReading(false)}
              select={setSelected}
              run={run}
              busy={busy}
              faces={faces}
              openChats={openChats}
            />
          ) : (
            <div className="hole-empty">
              <strong>The room is quiet</strong>
              <p>Say what you want to work out. {view.host} replies here, and so can another Pack’s Alpha.</p>
            </div>
          )}
          <Composer room={view} pack={pack} packs={packs.filter((other) => other.id !== pack)} run={run} />
        </main>
      </div>
      {panel && (
        <Dialog
          label={panel === 'people' ? 'People' : 'Room settings'}
          className="hole-dialog"
          close={() => setPanel(undefined)}
        >
          <div className="modal hole-panel">
            <header>
              <h2>{panel === 'people' ? 'People' : 'Room settings'}</h2>
              <Button variant="ghost" aria-label="Close" onClick={() => setPanel(undefined)}>
                <X aria-hidden="true" />
              </Button>
            </header>
            {alert}
            {panel === 'people' ? (
              <People room={view} run={run} busy={busy} />
            ) : (
              <Details room={view} run={run} busy={busy} done={() => setPanel(undefined)} />
            )}
          </div>
        </Dialog>
      )}
    </div>
  )
}
