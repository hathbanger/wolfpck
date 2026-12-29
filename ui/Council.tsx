import { useRef, useState, type CSSProperties } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, ChevronDown, Copy, Download, FileText, Landmark } from 'lucide-react'
import { ActionMenu, type MenuAnchor } from './ActionMenu'
import { Dialog, Face } from './Chrome'
import { Button } from './Button'
import { copyText } from './clipboard'
import type { Row } from './cards'
import { api } from './cards'
import { ChatReply } from './ChatReply'
import { CouncilGuestSeat } from './CouncilHearing'
import { useCouncilReadOnly } from './council-read-only'
import { coatColor } from './face-traits'
import { wolfColors } from './wolf-shape'
import './council.css'

export const voice = (agent?: Row) =>
  ({ '--member': wolfColors[coatColor(agent ?? {})][0] }) as CSSProperties

type Seat = { agent: string; lens: string }

export function CreateCouncil({
  agents,
  close,
  create,
  error,
}: {
  agents: Row[]
  close: () => void
  create: (council: { name: string; chair: string; members: Seat[] }) => Promise<void>
  error: string
}) {
  const [name, rename] = useState(''),
    [seats, seat] = useState<Seat[]>([]),
    [chair, preside] = useState(''),
    [busy, wait] = useState(false)
  const presiding = seats.some((s) => s.agent === chair) ? chair : (seats[0]?.agent ?? '')
  const ready =
    name.trim().length > 0 && seats.length >= 2 && seats.every((s) => s.lens.trim())
  return (
    <Dialog label="Create council" close={close}>
      <form
        className="modal group-form council-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!ready || busy) return
          wait(true)
          try {
            await create({
              name: name.trim(),
              chair: presiding,
              members: seats.map((s) => ({ agent: s.agent, lens: s.lens.trim() })),
            })
          } finally {
            wait(false)
          }
        }}
      >
        <Landmark size={24} />
        <h2>Create council</h2>
        <p>
          A council weighs a proposal before anyone builds it. Give each agent the lens it
          speaks from and pick who chairs.
        </p>
        <label className="council-name">
          <span>Name</span>
          <input
            autoFocus
            value={name}
            maxLength={60}
            placeholder="Payments API"
            onChange={(e) => rename(e.target.value)}
          />
        </label>
        <fieldset disabled={busy}>
          <legend className="sr-only">Members</legend>
          {agents.map((a) => {
            const mine = seats.find((s) => s.agent === a.id)
            return (
              <div key={a.id} className={'council-seat' + (mine ? ' seated' : '')}>
                <label className="group-person">
                  <input
                    type="checkbox"
                    name="members"
                    value={a.id}
                    checked={!!mine}
                    disabled={seats.length >= 8 && !mine}
                    onChange={(e) =>
                      seat(
                        e.target.checked
                          ? [...seats, { agent: a.id, lens: String(a.role ?? '').slice(0, 60) }]
                          : seats.filter((s) => s.agent !== a.id),
                      )
                    }
                  />
                  <Face agent={a} />
                  <span>
                    <strong>{a.name}</strong>
                    <small>{a.role}</small>
                  </span>
                  <i>{mine && <Check size={13} />}</i>
                </label>
                {mine && (
                  <div className="council-seat-detail">
                    <input
                      aria-label={'Lens for ' + a.name}
                      value={mine.lens}
                      maxLength={60}
                      placeholder="Lens, such as Security"
                      onChange={(e) =>
                        seat(
                          seats.map((s) =>
                            s.agent === a.id ? { ...s, lens: e.target.value } : s,
                          ),
                        )
                      }
                    />
                    <label>
                      <input
                        type="radio"
                        name="chair"
                        checked={presiding === a.id}
                        onChange={() => preside(a.id)}
                      />
                      Chair
                    </label>
                  </div>
                )}
              </div>
            )
          })}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button variant="default" disabled={!ready || busy}>
            {busy ? 'Creating…' : 'Create council'}
            {seats.length > 0 ? ' · ' + seats.length : ''}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}

export const stanceLabel: Record<string, string> = {
  pursue: 'Pursue',
  revise: 'Revise',
  reject: 'Reject',
  'need-info': 'Needs information',
  unstated: 'Replied in chat',
}

const plain = (e: unknown) =>
  (e as Error).message

export async function downloadReport(pack: string, report: Row, format: 'md' | 'pdf') {
  const name = /^#\s+(.+)$/m.exec(report.markdown)?.[1] ?? 'Council report'
  return api.command('councilExport', {
    pack,
    id: report.id,
    name,
    format,
    ...(format === 'pdf' && {
      html: renderToStaticMarkup(<Markdown remarkPlugins={[remarkGfm]}>{report.markdown}</Markdown>),
    }),
  })
}

function Murmur({ murmur, whisper = false }: { murmur: Row; whisper?: boolean }) {
  return (
    <>
      <p key={murmur.text} className="council-murmur" data-state={murmur.state}>
        {murmur.state === 'running' && (
          <i aria-hidden="true">
            <b />
            <b />
            <b />
          </i>
        )}
        {murmur.text}
        {murmur.state === 'running' && murmur.steps > 1 && <small> · {murmur.steps} steps</small>}
      </p>
      {whisper && murmur.whisper && (
        <span className="council-overheard">
          <q>{murmur.whisper}</q>
        </span>
      )}
    </>
  )
}

export const heat = (value: number) =>
  value < 20 ? 'Cold' : value < 40 ? 'Cool' : value < 60 ? 'Undecided' : value < 80 ? 'Warm' : 'Hot'

function Gauge({ name, readings }: { name: string; readings: Row[] }) {
  const now = readings.at(-1)
  const before = readings.at(-2)
  const moved = now && before ? now.value - before.value : 0
  return (
    <div
      className="council-gauge"
      role="meter"
      aria-label={name + ' temperature'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now?.value}
      aria-valuetext={now ? now.value + ', ' + heat(now.value) : 'No reading yet'}
      title={now?.note || undefined}
      data-empty={now ? undefined : ''}
    >
      <span>
        <i style={{ left: (now?.value ?? 50) + '%' }} />
      </span>
      <small>
        {now ? (
          <>
            <b key={now.at}>{now.value}°</b> {heat(now.value)}
            {moved !== 0 && <em data-moved={moved > 0 ? 'up' : 'down'}>{moved > 0 ? '▲' : '▼'} {Math.abs(moved)}</em>}
          </>
        ) : (
          'No reading yet'
        )}
      </small>
      {now?.note && <q>{now.note}</q>}
    </div>
  )
}

export function CouncilBench({
  members,
  agents,
  murmurs,
  temperatures,
  guest,
}: {
  members: Row[]
  agents: Row[]
  murmurs: Row[]
  temperatures: Row[]
  guest?: Row
}) {
  const seats = members.filter((m) => m.kind === 'agent' && !m.chair)
  const split = Math.ceil(seats.length / 2)
  const row = [...seats.slice(0, split), ...members.filter((m) => m.kind === 'agent' && m.chair), ...seats.slice(split)]
  return (
    <section className="council-bench" aria-label="Council members">
      {row.map((m) => {
        const murmur = murmurs.find((x) => x.member === m.id)
        const agent = agents.find((a) => a.id === m.id)
        return (
          <figure key={m.id} data-state={murmur?.state ?? 'idle'} data-chair={m.chair ? '' : undefined} style={voice(agent)}>
            <Face agent={agent} busy={murmur?.state === 'running'} />
            <figcaption>
              <strong>{m.name}</strong>
              <small>{m.chair ? 'Chair' : m.lens}</small>
            </figcaption>
            {!m.chair && <Gauge name={m.name} readings={temperatures.filter((t) => t.member === m.id)} />}
            {murmur && <Murmur murmur={murmur} whisper />}
          </figure>
        )
      })}
      {guest && <CouncilGuestSeat hearing={guest} />}
    </section>
  )
}

export function CouncilSitting({ number, title }: { number: number; title: string }) {
  return (
    <div className="council-sitting" role="separator" aria-label={'Session ' + number}>
      <span>
        Session {number}
        {title && ' · ' + title}
      </span>
    </div>
  )
}

export function CouncilBar({
  members,
  artifacts,
  agents,
  council,
  sessions,
  openSession,
  session,
  turns,
  murmurs,
  latest,
  temperature,
  pack,
  fail,
  verdict,
  hearing,
  answered,
  invite,
  assess,
  report,
  addIssue,
  newSession,
  seatDelegate,
  watchLinks,
  seatInterviews,
  issueOutput,
  showIssueOutput,
}: {
  members: Row[]
  artifacts: Row[]
  agents: Row[]
  council: Row
  sessions: Row[]
  openSession: (id: string) => void
  session?: Row
  turns: Row[]
  murmurs: Row[]
  latest?: Row
  temperature?: number
  pack: string
  fail: (message: string) => void
  verdict?: () => void
  hearing?: Row
  answered?: string
  invite: () => void
  assess: () => void
  report: () => void
  addIssue: (issue: string) => Promise<boolean>
  newSession: (title: string) => Promise<boolean>
  seatDelegate: (markdown: string) => Promise<boolean>
  watchLinks?: () => void
  seatInterviews?: () => void
  issueOutput?: string
  showIssueOutput?: () => void
}) {
  const readOnly = useCouncilReadOnly()
  const [form, open] = useState<'' | 'issue'>(''),
    [value, type] = useState(''),
    [waiting, wait] = useState(false)
  const [menu, setMenu] = useState<MenuAnchor>()
  const delegateFile = useRef<HTMLInputElement>(null)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const assessing = turns.filter((t) => t.kind === 'assess')
  const filed = assessing.filter((t) => !['queued', 'running'].includes(t.state)).length
  const busy = ['assessing', 'debating', 'reporting'].includes(session?.phase)
  const openVerdict = latest && verdict
  const closeIssue = () => {
    open('')
    menuTrigger.current?.focus()
  }
  const menuItem = (label: string, run: () => void, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      onClick={() => {
        setMenu(undefined)
        run()
      }}
    >
      {label}
    </button>
  )
  return (
    <section className="council-bar" aria-label="Council members and documents">
      <div className="council-toolbar" role="group" aria-label="Council session controls">
        <div className="council-picker">
          <label>
            Session
            <select
              className="council-sessions"
              aria-label="Session"
              value={council.id}
              onChange={(e) => openSession(e.target.value)}
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  Session {s.number}
                  {s.title && ' · ' + s.title}
                  {s.phase === 'assessing' && ' · assessing'}
                  {s.phase === 'debating' && ' · discussing'}
                  {s.phase === 'reporting' && ' · writing report'}
                </option>
              ))}
            </select>
          </label>
          {!readOnly && (
            <Button
              variant="outline"
              disabled={waiting}
              onClick={async () => {
                wait(true)
                try {
                  await newSession('')
                } finally {
                  wait(false)
                }
              }}
            >
              New session
            </Button>
          )}
        </div>
        <div className="council-status">
          <div role="status">
            {temperature !== undefined && (
              <span className="council-average" title="Average of every member’s latest reading">
                Council temperature <b>{temperature}°</b> {heat(temperature)}
              </span>
            )}
            {session?.phase === 'assessing' && (
              <span>Assessing independently · {filed} of {assessing.length} filed</span>
            )}
            {session?.phase === 'debating' && (
              <span>Discussing · round {session.round} of {session.rounds}</span>
            )}
            {session?.phase === 'reporting' && <span>The chair is writing the one-pager</span>}
            {hearing && <span>Hearing · {answered}</span>}
          </div>
          {!readOnly && issueOutput && showIssueOutput &&
            <Button variant="ghost" onClick={showIssueOutput}>{issueOutput}</Button>}
          {hearing && !readOnly && (
            <Button variant="ghost" onClick={invite}>
              View invitation
            </Button>
          )}
        </div>
        {readOnly ? (
          <div className="council-actions">
            {openVerdict && (
              <Button variant="default" onClick={openVerdict}>
                Open verdict
              </Button>
            )}
          </div>
        ) : (
        <div className="council-actions">
          {openVerdict ? (
            <Button variant="default" onClick={openVerdict}>
              Open verdict
            </Button>
          ) : !busy ? (
            <Button variant="default" onClick={assess}>
              Assess proposal
            </Button>
          ) : null}
          <Button
            ref={menuTrigger}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(e) => {
              const trigger = e.currentTarget
              const { left, bottom } = trigger.getBoundingClientRect()
              setMenu(menu ? undefined : { x: left, y: bottom + 4, trigger })
            }}
          >
            More actions <ChevronDown size={14} aria-hidden="true" />
          </Button>
          {menu && (
            <ActionMenu anchor={menu} label="More actions" close={() => setMenu(undefined)}>
              {menuItem('Add GitHub issue', () => {
                type('')
                if (form) closeIssue()
                else open('issue')
              })}
              {showIssueOutput && menuItem('Review a GitHub issue', showIssueOutput)}
              {menuItem('Seat a delegate', () => delegateFile.current?.click(), busy || waiting)}
              {session?.phase === 'assessed' && menuItem('Rewrite report', report)}
              {latest &&
                menuItem('Download report', () =>
                  void downloadReport(pack, latest, 'pdf').catch((e) => fail(plain(e))),
                )}
              {!hearing && latest && session?.phase === 'assessed' &&
                menuItem('Invite outside session', invite)}
              {openVerdict && !busy && menuItem('Assess proposal', assess)}
              {watchLinks && menuItem('Watch link', watchLinks)}
              {seatInterviews && menuItem('Seat interviews', seatInterviews)}
            </ActionMenu>
          )}
          <input
            ref={delegateFile}
            type="file"
            accept=".md,text/markdown"
            hidden
            disabled={busy || waiting}
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              wait(true)
              try {
                await seatDelegate(await file.text())
              } finally {
                wait(false)
              }
            }}
          />
        </div>
        )}
      </div>
      <ul className="council-roster">
        {members
          .filter((m) => m.kind === 'agent')
          .map((m) => {
            const murmur = busy ? murmurs.find((x) => x.member === m.id) : undefined
            return (
              <li
                key={m.id}
                title={readOnly ? undefined : 'Mention with @' + m.name}
                className={murmur ? 'murmuring' : undefined}
              >
                <Face agent={agents.find((a) => a.id === m.id)} />
                <span>
                  <strong>{m.name}</strong>
                  <small>{m.chair ? 'Chair' : m.lens}</small>
                </span>
                {murmur && <Murmur murmur={murmur} />}
              </li>
            )
          })}
      </ul>
      {artifacts.length > 0 && (
        <ul className="council-documents" aria-label="Council documents">
          {artifacts.map((a) => (
            <li key={a.id} title={a.name}>
              <FileText size={13} />
              <span>
                <strong>{a.name}</strong>
                <small>
                  {a.pages ? a.pages + ' pages' : a.lines.toLocaleString() + ' lines'} · read in
                  full
                </small>
              </span>
            </li>
          ))}
        </ul>
      )}
      {form && !readOnly && (
        <form
          className="council-quick"
          onSubmit={async (e) => {
            e.preventDefault()
            if (waiting || !value.trim()) return
            wait(true)
            try {
              if (await addIssue(value.trim())) {
                type('')
                closeIssue()
              }
            } finally {
              wait(false)
            }
          }}
        >
          <label>
            <span>GitHub issue</span>
            <input
              autoFocus
              value={value}
              maxLength={300}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && closeIssue()}
              placeholder="Issue link, owner/repo#123, or #123"
            />
          </label>
          <small>
            The issue and its comments become a document every member reads.
          </small>
          <Button variant="default" type="submit" disabled={waiting || !value.trim()}>
            {waiting ? 'Working…' : 'Add issue'}
          </Button>
          <Button variant="ghost" type="button" onClick={closeIssue}>
            Cancel
          </Button>
        </form>
      )}
    </section>
  )
}

export const positionLabel: Record<string, string> = {
  agree: 'agrees',
  dispute: 'disputes',
  need_evidence: 'wants evidence',
}

export function CouncilPosition({ body, members }: { body: Row; members: Row[] }) {
  return (
    <div className="council-position" data-position={body.position}>
      <blockquote title={body.claim}>
        <b>
          {members.find((m) => m.id === body.target)?.name ?? 'A member'} · finding {body.finding}
          {body.revised && ' (revised)'}
        </b>
        <span>{String(body.claim).replace(/^\d+\.\s*/, '')}</span>
      </blockquote>
      <p>
        <em>{positionLabel[body.position] ?? body.position}</em> {body.reason}
      </p>
    </div>
  )
}

export function CouncilTimeline({
  posts,
  members,
  agents,
  temperatures,
}: {
  posts: Row[]
  members: Row[]
  agents: Row[]
  temperatures: Row[]
}) {
  return (
    <section className="card council-card council-timeline" aria-label="Closing posts">
      <span className="eyebrow">Closing posts</span>
      {posts.map((post) => {
        const member = members.find((m) => m.id === post.member)
        const agent = agents.find((a) => a.id === post.member)
        const reading = temperatures.filter((t) => t.member === post.member).at(-1)
        return (
          <article key={post.member} style={voice(agent)}>
            <Face agent={agent} />
            <div>
              <header>
                <strong>{member?.name}</strong>
                <small>
                  @{String(member?.lens ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')} ·{' '}
                  {new Date(post.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </small>
                {reading && (
                  <em>
                    {reading.value}° {heat(reading.value)}
                  </em>
                )}
              </header>
              <p>{post.text}</p>
            </div>
          </article>
        )
      })}
    </section>
  )
}

export function CouncilStreams({
  streams,
  members,
  agents,
}: {
  streams: Row[]
  members: Row[]
  agents: Row[]
}) {
  return (
    <>
      {streams.map((s) => {
        const agent = agents.find((a) => a.id === s.member)
        const member = members.find((m) => m.id === s.member)
        return (
          <article key={s.task} className="entry council-voice council-live" style={voice(agent)} aria-label={(member?.name ?? 'Member') + ' is speaking'}>
            <div className="by">
              <Face agent={agent} busy />
              {member?.name ?? agent?.name}
              {member && <small>{member.chair ? 'Chair' : member.lens}</small>}
              <i aria-hidden="true">
                <b />
                <b />
                <b />
              </i>
            </div>
            {(s.text || s.thinking) && (
              <div className="markdown">
                {s.text && <Markdown remarkPlugins={[remarkGfm]} skipHtml>{s.text}</Markdown>}
                {s.thinking && (
                  <div className="council-thinking">
                    <Markdown remarkPlugins={[remarkGfm]} skipHtml>{s.thinking}</Markdown>
                  </div>
                )}
              </div>
            )}
          </article>
        )
      })}
    </>
  )
}

function AssessmentDetail({
  m,
  a,
  members,
  agents,
  positions,
}: {
  m: Row
  a: Row
  members: Row[]
  agents: Row[]
  positions: Row[]
}) {
  return (
    <div className="council-assessment-body">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml>{a.body.summary}</Markdown>
      {a.body.findings?.length > 0 && (
        <ul aria-label="Findings">
          {a.body.findings.map((f: Row, i: number) => (
            <li key={i}>
              <b data-basis={f.basis}>{f.basis}</b> {f.claim}
              {f.ref && <small> · {f.ref}</small>}
              {positions
                .filter((x) => x.target === m.id && x.finding === i + 1)
                .map((x) => (
                  <span
                    key={x.member}
                    className="council-stand"
                    data-position={x.position}
                    style={voice(agents.find((g) => g.id === x.member))}
                  >
                    <b>
                      {members.find((g) => g.id === x.member)?.name} {positionLabel[x.position]}
                    </b>{' '}
                    {x.reason}
                  </span>
                ))}
            </li>
          ))}
        </ul>
      )}
      {a.body.risks?.length > 0 && (
        <>
          <h4>Risks</h4>
          <ul>
            {a.body.risks.map((r: string, i: number) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </>
      )}
      {a.body.questions?.length > 0 && (
        <>
          <h4>Open questions</h4>
          <ul>
            {a.body.questions.map((q: string, i: number) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </>
      )}
      {a.body.alternative && (
        <>
          <h4>Alternative</h4>
          <p>{a.body.alternative}</p>
        </>
      )}
    </div>
  )
}

const brief = (text: string) => {
  const clean = String(text).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim()
  const first = /^.{40,220}?[.!?](?=\s|$)/.exec(clean)?.[0] ?? clean.slice(0, 200)
  return first.length < clean.length && !/[.!?]$/.test(first) ? first + '…' : first
}

export function CouncilAssessments({
  members,
  assessments,
  agents,
  positions = [],
  murmurs = [],
  streams = [],
  temperatures = [],
  live = false,
  docked = false,
}: {
  members: Row[]
  assessments: Row[]
  agents: Row[]
  positions?: Row[]
  murmurs?: Row[]
  streams?: Row[]
  temperatures?: Row[]
  live?: boolean
  docked?: boolean
}) {
  const [open, show] = useState('')
  const seats = members.filter((m) => m.kind === 'agent' && !m.chair)
  const opened = seats.find((m) => m.id === open)
  const detail = opened && assessments.find((x) => x.member === opened.id)
  return (
    <section className="council-board" aria-label="Independent assessments" data-docked={docked ? '' : undefined}>
      <header>
        <span className="eyebrow">Independent assessments</span>
        <small>
          {assessments.length} of {seats.length} filed · each written without seeing the others
        </small>
      </header>
      <div>
        {seats.map((m) => {
          const a = assessments.find((x) => x.member === m.id)
          const agent = agents.find((x) => x.id === m.id)
          const murmur = murmurs.find((x) => x.member === m.id)
          const stream = streams.find((x) => x.member === m.id)
          const reading = temperatures.filter((t) => t.member === m.id).at(-1)
          const taken = positions.filter((x) => x.target === m.id)
          const disputed = taken.filter((x) => x.position === 'dispute').length
          const state = a ? 'filed' : live ? (murmur?.state ?? 'queued') : 'none'
          const filed = a && a.stance !== 'unstated'
          return (
            <button
              key={m.id}
              type="button"
              className="council-tile"
              data-state={state}
              style={voice(agent)}
              disabled={!filed}
              aria-label={m.name + (filed ? ', open full assessment' : '')}
              onClick={() => show(m.id)}
            >
              <span className="council-tile-head">
                <Face agent={agent} busy={state === 'running'} />
                <span>
                  <strong>{m.name}</strong>
                  <small>{m.lens}</small>
                </span>
                {a ? (
                  <em data-stance={a.stance}>{stanceLabel[a.stance] ?? a.stance}</em>
                ) : (
                  <em data-stance="none">
                    {state === 'running' ? 'Working' : state === 'queued' ? 'Up next' : 'No response'}
                  </em>
                )}
              </span>
              {filed ? (
                <>
                  <span className="council-tile-brief">{brief(a.body.summary)}</span>
                  <span className="council-tile-meta">
                    {reading && (
                      <b>
                        {reading.value}° {heat(reading.value)}
                      </b>
                    )}
                    <span>{a.body.findings?.length ?? 0} findings</span>
                    <span>{a.body.risks?.length ?? 0} risks</span>
                    <span>{a.body.questions?.length ?? 0} questions</span>
                    {taken.length > 0 && (
                      <span data-disputed={disputed ? '' : undefined}>
                        {disputed ? disputed + ' disputed' : taken.length + ' agreed or queried'}
                      </span>
                    )}
                    <i>Open ›</i>
                  </span>
                </>
              ) : a ? (
                <span className="council-tile-brief">Replied in the chat, with no numbered findings.</span>
              ) : state === 'running' ? (
                <>
                  <span className="council-tile-progress" aria-hidden="true" />
                  <span className="council-tile-doing">
                    {murmur?.text}
                    {(murmur?.steps ?? 0) > 1 && ' · ' + murmur?.steps + ' steps'}
                    {reading && ' · ' + reading.value + '°'}
                  </span>
                  <span className="council-tile-stream">{stream?.thinking.replace(/[*_`#>]+/g, '') || murmur?.whisper || ' '}</span>
                </>
              ) : (
                <span className="council-tile-doing">
                  {state === 'queued' ? 'Waiting for a free seat' : 'This member did not file an assessment in time.'}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {opened && detail && (
        <Dialog label={opened.name + ' assessment'} close={() => show('')} className="council-detail-dialog">
          <article className="modal council-assessment council-detail" style={voice(agents.find((x) => x.id === opened.id))}>
            <header>
              <Face agent={agents.find((x) => x.id === opened.id)} />
              <span>
                <strong>{opened.name}</strong>
                <small>{opened.lens}</small>
              </span>
              <em data-stance={detail.stance}>{stanceLabel[detail.stance] ?? detail.stance}</em>
              <Button variant="ghost" onClick={() => show('')}>
                Close
              </Button>
            </header>
            <AssessmentDetail m={opened} a={detail} members={members} agents={agents} positions={positions} />
          </article>
        </Dialog>
      )}
    </section>
  )
}

export function CouncilResults({
  title, report, pack, fail, verdict, transcript, invite, pending,
  members, agents, temperatures, assessments, positions, posts,
}: {
  title: string
  report: Row
  pack: string
  fail: (message: string) => void
  verdict: () => void
  transcript: () => void
  invite?: () => void
  pending: boolean
  members: Row[]
  agents: Row[]
  temperatures: Row[]
  assessments: Row[]
  positions: Row[]
  posts: Row[]
}) {
  const readOnly = useCouncilReadOnly()
  return (
    <section className="council-results" aria-label="Council results">
      <header className="council-results-header">
        <h2>{title}</h2>
        <div>
          <Button variant="default" onClick={verdict}>Open verdict</Button>
          {!readOnly && invite && (
            <Button onClick={invite}>{pending ? 'View invitation' : 'Invite outside agent'}</Button>
          )}
          <Button onClick={transcript}>View transcript</Button>
        </div>
      </header>
      <ul className="council-results-temperatures" aria-label="Agent temperatures">
        {members.filter((m) => m.kind === 'agent').map((m) => (
          <li key={m.id}>
            <strong>{m.name}</strong>
            <Gauge name={m.name} readings={temperatures.filter((t) => t.member === m.id)} />
          </li>
        ))}
      </ul>
      <div className="council-results-columns">
        <CouncilReport report={report} pack={pack} fail={fail} />
        <CouncilAssessments members={members} agents={agents} assessments={assessments}
          positions={positions} temperatures={temperatures} />
      </div>
      {posts.length > 0 ? (
        <CouncilTimeline posts={posts} members={members} agents={agents} temperatures={temperatures} />
      ) : (
        <section className="card council-card council-timeline" aria-label="Closing posts">
          <span className="eyebrow">Closing posts</span>
          <p className="council-note">No closing posts were filed.</p>
        </section>
      )}
    </section>
  )
}

export function CouncilReport({
  report,
  pack,
  fail,
  verdict,
}: {
  report: Row
  pack: string
  fail: (message: string) => void
  verdict?: () => void
}) {
  const readOnly = useCouncilReadOnly()
  const [status, say] = useState('')
  const attempt = async (work: () => Promise<string>) => {
    try {
      say(await work())
    } catch (e) {
      fail(plain(e))
    }
  }
  return (
    <section className="card council-card council-report" aria-label="Council report">
      <span className="eyebrow">One-page report · draft {report.version}</span>
      <ChatReply
        text={report.markdown}
        before={null}
        agentReply
        full
        initiallyExpanded
        pack={pack}
        sharedOnly
        onError={fail}
      />
      <footer>
        {verdict && (
          <Button variant="default" onClick={verdict}>
            Open verdict
          </Button>
        )}
        {!readOnly && <>
        <Button
          variant="outline"
          onClick={() =>
            attempt(async () => ((await downloadReport(pack, report, 'pdf')) ? 'Saved as PDF' : ''))
          }
        >
          <Download size={14} /> Download PDF
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            attempt(async () => ((await downloadReport(pack, report, 'md')) ? 'Saved as Markdown' : ''))
          }
        >
          <Download size={14} /> Download Markdown
        </Button>
        <Button
          variant="outline"
          onClick={async () => {
            say('')
            try {
              await copyText(report.markdown)
              say('Copied')
            } catch {
              say('Couldn’t copy. Download Markdown instead.')
            }
          }}
        >
          <Copy size={14} aria-hidden="true" /> {status === 'Copied' ? 'Copied' : 'Copy'}
        </Button>
        <small role="status">{status || 'Review before you send it to anyone.'}</small>
        </>}
      </footer>
    </section>
  )
}
