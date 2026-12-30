import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { api } from './api'
import { InlineText } from './InlineText'
import { SayBox } from './SayBox'
import { CommandCenterCost } from './CommandCenterCost'
import { CommandCenterIcon, PackIcon } from './PackIcon'
import { startVisibleInterval } from './visible-interval'
import type { CommandCenterCostView } from '../runtime/command-center-cost'
import type { DailyHowlArchive, DailyHowlView } from '../runtime/daily-howl'
import './daily-howl.css'

type Target = { pack: string; thread: string; event?: string }
type Card = { id: string; name: string; icon?: string | null }
type Act = Record<string, unknown> & { do: string }
type Press = (id: string, act: Act) => Promise<boolean>
type StoryView = Omit<DailyHowlView['stories'][number], 'asked'> &
  Pick<Partial<DailyHowlView['stories'][number]>, 'asked'>
type Desk = { press: Press; busy: string; failed?: { id: string; message: string }; follow: () => void }

const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`
const dollars = (value: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value)
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const openLink = (url: string) => void api.command('openEvidenceLink', { url }).catch(() => undefined)

const hues = 6
/** Each Pack keeps one colour across the page, so a headline's icon and subject say whose story it is. */
function packHue(packs: Card[], id: string) {
  const at = packs.findIndex((pack) => pack.id === id)
  if (at >= 0) return at % hues
  let hash = 0
  for (const character of id) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0
  return hash % hues
}

function Headline({ story, packs, icon = false }: { story: StoryView; packs: Card[]; icon?: boolean }) {
  const at = story.subject ? story.headline.indexOf(story.subject) : -1
  return (
    <h3 className="howl-headline" data-hue={packHue(packs, story.pack)}>
      {icon && <PackIcon name={packs.find((pack) => pack.id === story.pack)?.icon} size={20} color="var(--howl-hue)" />}
      <span>
        {at < 0 ? (
          story.headline
        ) : (
          <>
            {story.headline.slice(0, at)}
            <span className="howl-subject">{story.subject}</span>
            {story.headline.slice(at + story.subject!.length)}
          </>
        )}
      </span>
    </h3>
  )
}

function Failure({ desk, id }: { desk: Desk; id: string }) {
  return desk.failed?.id === id ? (
    <p className="howl-failed" role="alert">
      {desk.failed.message}
    </p>
  ) : null
}

function Next({ story, desk, drawn = false }: { story: StoryView; desk: Desk; drawn?: boolean }) {
  const links = drawn && story.links.length >= 3 ? [] : story.links
  const settled =
    story.asked === 'working' || story.asked === 'waiting' || story.asked === 'done' || story.asked === 'reported'
  if (!story.next.length && !links.length && !story.asked) return null
  return (
    <>
      <div className="howl-acts">
        {story.asked && (
          <button type="button" className="howl-asked" data-state={story.asked} onClick={desk.follow}>
            {
              {
                working: 'On it. Follow along',
                waiting: 'Waiting. See on what',
                done: 'Done. See the result',
                reported: 'Finished. See the result',
                needs: 'Needs your answer',
                stuck: 'Couldn’t finish. See why',
              }[story.asked]
            }
          </button>
        )}
        {(settled ? [] : story.next).map((next, index) => (
          <button
            type="button"
            key={next.id}
            className={index ? '' : 'howl-go'}
            title={next.does}
            disabled={!!desk.busy}
            onClick={() => void desk.press(story.id, { do: 'story', story: story.id, next: next.id })}
          >
            {desk.busy === story.id && !index ? 'Sending…' : next.label}
          </button>
        ))}
        {links.map((link) => (
          <button type="button" className="howl-link" key={link.url} onClick={() => openLink(link.url)}>
            {link.label}
          </button>
        ))}
      </div>
      <Failure desk={desk} id={story.id} />
    </>
  )
}

function Drawing({ links }: { links: StoryView['links'] }) {
  if (links.length < 3) return null
  const height = links.length * 26 + 8,
    middle = height / 2
  return (
    <svg
      className="howl-drawing"
      viewBox={`0 0 560 ${height}`}
      role="group"
      aria-label={`${links.length} pull requests behind this story`}
    >
      {links.map((link, index) => {
        const y = 17 + index * 26
        return (
          <g key={link.url}>
            <a
              href={link.url}
              aria-label={`Open ${link.label}`}
              onClick={(event) => {
                event.preventDefault()
                openLink(link.url)
              }}
            >
              <text x="0" y={y + 4}>
                {link.label}
              </text>
            </a>
            <path d={`M58 ${y}C230 ${y} 230 ${middle} 400 ${middle}`} />
          </g>
        )
      })}
      <path className="howl-drawing-main" d={`M400 ${middle}H470`} />
      <text x="482" y={middle + 4}>
        Merged
      </text>
    </svg>
  )
}

function Ticker({ jobs, openChat }: { jobs: DailyHowlView['jobs']; openChat: (target: Target) => void }) {
  const running = jobs.filter((job) => job.running).length
  const strip = (copy: boolean) => (
    <ul aria-hidden={copy || undefined}>
      {jobs.map((job) => (
        <li key={job.pack + job.id}>
          <button
            type="button"
            tabIndex={copy ? -1 : undefined}
            data-running={job.running}
            onClick={() => openChat(job)}
          >
            <b>{job.agent}</b> {job.title}{' '}
            <span>
              {job.packName}
              {job.running ? '' : ', waiting'}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
  return (
    <section className="howl-ticker" aria-label="Active jobs">
      <strong>{running ? `${running} working` : jobs.length ? `${jobs.length} waiting` : 'All quiet'}</strong>
      {jobs.length ? (
        <div
          className="howl-ticker-window"
          style={{ '--howl-seconds': Math.max(24, jobs.length * 8) + 's' } as CSSProperties}
        >
          <div className="howl-ticker-track">
            {strip(false)}
            {strip(true)}
          </div>
        </div>
      ) : (
        <p>No agent has a job right now.</p>
      )}
    </section>
  )
}

function Question({
  question,
  desk,
  openChat,
}: {
  question: DailyHowlView['questions'][number]
  desk: Desk
  openChat: (target: Target) => void
}) {
  const [text, setText] = useState('')
  const id = question.card + question.version
  const answer = (value: string) =>
    desk.press(id, {
      do: 'answer',
      pack: question.pack,
      root: question.root,
      card: question.card,
      version: question.version,
      answer: value,
    })
  return (
    <article className="howl-ask">
      <h3>
        <InlineText text={question.headline} />
      </h3>
      {question.story && (
        <p>
          <InlineText text={question.story} />
        </p>
      )}
      {question.headline !== question.asked && (
        <details>
          <summary>{question.agent}’s exact question</summary>
          <p>
            <InlineText text={question.asked} />
          </p>
        </details>
      )}
      <div className="howl-acts">
        {question.choices.map((choice, index) => (
          <button
            type="button"
            key={choice.label}
            className={index ? '' : 'howl-go'}
            title={choice.answer}
            disabled={!!desk.busy}
            onClick={() => void answer(choice.answer)}
          >
            {choice.label}
          </button>
        ))}
        <button
          type="button"
          className={question.choices.length ? '' : 'howl-go'}
          disabled={!!desk.busy}
          title={`Tells ${question.agent} to go with their own recommendation`}
          onClick={() => void answer('Go with your own recommendation and carry it through. Tell me what you chose.')}
        >
          You decide, {question.agent}
        </button>
      </div>
      <form
        className="howl-reply"
        onSubmit={(event) => {
          event.preventDefault()
          if (text.trim())
            void answer(text.trim()).then((sent) => {
              if (sent) setText('')
            })
        }}
      >
        <SayBox
          value={text}
          maxLength={2000}
          onText={setText}
          aria-label={`Answer ${question.agent} in your own words`}
          placeholder="Or say it your way"
        />
        <button type="submit" disabled={!text.trim() || !!desk.busy}>
          Send
        </button>
      </form>
      <Failure desk={desk} id={id} />
      <button type="button" className="howl-link" onClick={() => openChat(question)}>
        {question.agent} in {question.packName}
      </button>
    </article>
  )
}

type Action = DailyHowlView['actions'][number]
const groups = [
  { title: 'Needs you', states: ['needs'] },
  { title: 'On it', states: ['working'] },
  { title: 'Waiting', states: ['waiting'] },
  { title: 'Couldn’t finish', states: ['stuck'] },
  { title: 'Finished', states: ['done', 'reported'] },
] as const
const inGroup = (actions: Action[], states: readonly string[]) =>
  actions.filter((action) => states.includes(action.state))
const ago = (at: number) => {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`
  return plural(Math.floor(minutes / 1440), 'day') + ' ago'
}

const plainText = (text: string) => text.replace(/\[([^\]]*)\]\([^)\s]*[)…]?/gu, '$1').replace(/[*_`#]+/gu, '')

function Told({ text, open }: { text: string; open: () => void }) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) =>
        href?.startsWith('#owner-page/') ? (
          <button
            type="button"
            className="howl-link"
            title="Opens the chat, where you can read this page"
            onClick={open}
          >
            {children}
          </button>
        ) : href?.startsWith('https://') ? (
          <button type="button" className="howl-link" onClick={() => openLink(href)}>
            {children}
          </button>
        ) : (
          <>{children}</>
        ),
    }),
    [open],
  )
  return (
    <div className="howl-told">
      <Markdown disallowedElements={['img']} components={components}>
        {text}
      </Markdown>
    </div>
  )
}

function Tracked({ action, desk, openChat }: { action: Action; desk: Desk; openChat: (target: Target) => void }) {
  const [note, setNote] = useState('')
  const target = useRef(action)
  target.current = action
  const open = useMemo(() => () => openChat(target.current), [openChat])
  const again = () => desk.press(action.id, { do: 'again', id: action.id, note: note.trim() })
  const waiting = action.state === 'needs' || action.state === 'stuck'
  const steps = action.steps ?? []
  const tries = action.ids.length
  return (
    <li>
      <h3>{action.title}</h3>
      <small>
        {action.label}, {ago(action.at)}
        {tries > 1 ? `, asked ${tries} times` : ''}
      </small>
      {action.stage && <Stages stage={action.stage} />}
      {action.quiet && (
        <p className="howl-quiet">
          <strong>Nothing new for {ago(action.quiet.at).replace(' ago', '')}.</strong>
          {!steps.some((step) => step.busy) && ` ${action.quiet.who} has it.`}
          {action.quiet.held && ' ' + action.quiet.held}
        </p>
      )}
      {action.result && action.state !== 'working' && <Told text={action.result} open={open} />}
      {action.note && <p className="howl-step">{action.note}</p>}
      {steps.map((step) => (
        <div className="howl-step" key={step.pack + step.who}>
          <button type="button" className="howl-link" onClick={() => openChat(step)}>
            {step.who}
          </button>{' '}
          {action.quiet && step.state === 'queued' ? 'hasn’t started yet' : step.does}
          {step.busy && step.at > 0 && !action.quiet ? `, last heard from ${ago(step.at)}` : ''}.
          {step.said && <p>“{plainText(step.said)}”</p>}
        </div>
      ))}
      {waiting && (
        <form
          className="howl-reply"
          onSubmit={(event) => {
            event.preventDefault()
            if (note.trim() || action.state === 'stuck') void again()
          }}
        >
          <SayBox
            value={note}
            maxLength={2000}
            onText={setNote}
            aria-label={action.state === 'needs' ? `Answer about ${action.title}` : `Say how to finish ${action.title}`}
            placeholder={action.state === 'needs' ? 'Your answer' : 'Say what to do differently, or just try again'}
          />
          <button type="submit" disabled={(action.state === 'needs' && !note.trim()) || !!desk.busy}>
            {desk.busy === action.id ? 'Sending…' : action.state === 'needs' || note.trim() ? 'Send' : 'Try again'}
          </button>
        </form>
      )}
      <div className="howl-acts">
        <button type="button" className="howl-link" onClick={open}>
          {waiting ? 'Open the reply' : action.state === 'working' ? 'Chat with Chief' : 'Open chat'}
        </button>
        {action.state !== 'working' && (
          <button
            type="button"
            className="howl-link"
            disabled={!!desk.busy}
            aria-label={`Clear ${action.title}`}
            onClick={() => void desk.press(action.id, { do: 'dismiss', ids: action.ids })}
          >
            Clear
          </button>
        )}
      </div>
      <Failure desk={desk} id={action.id} />
    </li>
  )
}

const stages = [
  ['sent', 'Sent'],
  ['working', 'Working'],
  ['checking', 'Checking'],
  ['done', 'Done'],
] as const
function Stages({ stage }: { stage: string }) {
  const now = stages.findIndex(([id]) => id === stage)
  return (
    <ol className="howl-stages" aria-label="Progress">
      {stages.map(([id, name], index) => (
        <li key={id} data-past={index < now || undefined} aria-current={index === now ? 'step' : undefined}>
          {name}
        </li>
      ))}
    </ol>
  )
}

const shownFirst = 6
function Tracker({ actions, desk, openChat }: { actions: Action[]; desk: Desk; openChat: (target: Target) => void }) {
  const [open, setOpen] = useState<string[]>([])
  if (!actions.length)
    return (
      <section className="howl-tracker" aria-label="Tracker">
        <p>Nothing to track yet. Press a button on any story and you can follow it here until it’s finished.</p>
      </section>
    )
  return (
    <section className="howl-tracker" aria-label="Tracker">
      {groups.map(({ title, states }) => {
        const rows = inGroup(actions, states)
        if (!rows.length) return null
        const clearing = 'clear ' + title
        return (
          <section key={title} aria-label={title}>
            <header>
              <h2>{title}</h2>
              <span>{rows.length}</span>
              {title !== 'On it' && rows.length > 1 && (
                <button
                  type="button"
                  className="howl-link"
                  disabled={!!desk.busy}
                  onClick={() =>
                    void desk.press(clearing, {
                      do: 'dismiss',
                      ids: rows.flatMap((row) => row.ids).slice(0, 200),
                    })
                  }
                >
                  {desk.busy === clearing ? 'Clearing…' : `Clear all ${rows.length}`}
                </button>
              )}
            </header>
            <Failure desk={desk} id={clearing} />
            <ul>
              {(title === 'On it' || open.includes(title) ? rows : rows.slice(0, shownFirst)).map((action) => (
                <Tracked key={action.id} action={action} desk={desk} openChat={openChat} />
              ))}
            </ul>
            {title !== 'On it' && rows.length > shownFirst && !open.includes(title) && (
              <button type="button" className="howl-link" onClick={() => setOpen((titles) => [...titles, title])}>
                Show {rows.length - shownFirst} older
              </button>
            )}
          </section>
        )
      })}
    </section>
  )
}

function Following({ actions, see }: { actions: Action[]; see: () => void }) {
  if (!actions.length) return null
  const counts = groups.flatMap(({ title, states }) => {
    const count = inGroup(actions, states).length
    return count ? [{ title, count }] : []
  })
  const latest = actions.reduce((a, b) => (b.at > a.at ? b : a))
  const said = {
    working: 'On it',
    waiting: 'Waiting',
    done: 'Done',
    reported: 'Finished',
    needs: 'Needs you',
    stuck: 'Couldn’t finish',
  }[latest.state]
  return (
    <section aria-label="What you asked for">
      <button type="button" className="howl-following" onClick={see}>
        <span aria-live="polite">
          <b>{said}:</b> {latest.title}
        </span>
        <span>{counts.map(({ title, count }) => `${count} ${title.toLowerCase()}`).join(', ')}</span>
      </button>
    </section>
  )
}

function Money({ view, desk, openChat }: { view: DailyHowlView; desk: Desk; openChat: (target: Target) => void }) {
  const [cost, setCost] = useState<CommandCenterCostView>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const load = () =>
      void api
        .command('commandCenterCost')
        .then((value: CommandCenterCostView) => {
          if (live) {
            setCost(value)
            setError('')
          }
        })
        .catch(() => {
          if (live) setError('Cost information is unavailable right now.')
        })
    load()
    const stop = startVisibleInterval(load, 300_000, { refreshOnWake: true })
    return () => {
      live = false
      stop()
    }
  }, [])
  const known = cost && cost.entryCount > 0 && !cost.error
  const change = known ? cost.pool.runRateMonthly - cost.priorPool.runRateMonthly : 0
  const used = cost?.evidence?.coverage.current.apiReferenceUsd,
    before = cost?.evidence?.coverage.previous.apiReferenceUsd
  const leaders = cost?.evidence?.leaders ?? [],
    most = Math.max(1, ...leaders.map((leader) => leader.apiReferenceUsd ?? 0))
  return (
    <>
      {error && (
        <p className="howl-failed" role="alert">
          {error}
        </p>
      )}
      {!cost && !error && <p role="status">Loading costs…</p>}
      {cost && (
        <div className="howl-front">
          <div>
            <section className="howl-lead">
              <h2>
                {known
                  ? `Your Packs cost about ${dollars(cost.pool.runRateMonthly)} a month to run`
                  : 'Your running costs aren’t recorded yet'}
              </h2>
              <p>
                {known
                  ? Math.abs(change) < 1
                    ? 'That’s the same as last week.'
                    : `That’s ${dollars(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than last week.`
                  : 'Ask Meter to record your plans and bills.'}
                {used != null &&
                  ` This week’s AI work would have cost ${dollars(used)} at list prices${before ? `, compared with ${dollars(before)} the week before` : ''}. That’s a measure of how much they used, not a bill.`}
              </p>
            </section>
            {!!leaders.length && (
              <section className="howl-spenders" aria-labelledby="howl-spenders">
                <h2 id="howl-spenders">Who used the most this week</h2>
                <ol>
                  {leaders.map((leader) => (
                    <li key={leader.pack + leader.member}>
                      <span>
                        <b>{leader.member}</b> {leader.pack}
                      </span>
                      <span>{dollars(leader.apiReferenceUsd ?? 0)}</span>
                      <i aria-hidden="true" style={{ transform: `scaleX(${(leader.apiReferenceUsd ?? 0) / most})` }} />
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
          <aside className="howl-desk" aria-labelledby="howl-savings">
            <h2 id="howl-savings">
              {view.money.length ? `${plural(view.money.length, 'thing')} worth fixing` : 'Nothing to fix right now'}
            </h2>
            <p>
              {view.money.length
                ? 'From Meter, who watches what the agents use.'
                : 'Meter will post here when something looks wasteful.'}
            </p>
            {view.money.map((change) => (
              <article className="howl-ask" key={change.id}>
                <h3>{change.headline}</h3>
                <p>{change.story}</p>
                <div className="howl-acts">
                  <button
                    type="button"
                    className="howl-go"
                    disabled={!!desk.busy || change.taken}
                    title="Chief has the right agent confirm the cause, make the change if it’s safe and easy to undo, and compare the numbers."
                    onClick={() => void desk.press(change.id, { do: 'money', id: change.id })}
                  >
                    {change.taken ? 'On it' : desk.busy === change.id ? 'Sending…' : 'Look into it'}
                  </button>
                </div>
                <Failure desk={desk} id={change.id} />
              </article>
            ))}
            {cost.meter && (
              <button type="button" className="howl-link" onClick={() => openChat(cost.meter!.target)}>
                Chat with Meter
              </button>
            )}
          </aside>
        </div>
      )}
      <details className="howl-ledger">
        <summary>All the numbers</summary>
        <CommandCenterCost openChat={openChat} />
      </details>
    </>
  )
}

function BackIssues({ desk, packs }: { desk: Desk; packs: Card[] }) {
  const [stories, setStories] = useState<DailyHowlArchive>()
  const [error, setError] = useState('')
  const [find, setFind] = useState('')
  useEffect(() => {
    let live = true
    void api
      .command('dailyHowlArchive')
      .then((value: DailyHowlArchive) => {
        if (live) setStories(value)
      })
      .catch(() => {
        if (live) setError('Back issues are unavailable right now.')
      })
    return () => {
      live = false
    }
  }, [])
  const wanted = find.trim().toLowerCase()
  const shown = (stories ?? []).filter(
    (story) => !wanted || [story.headline, story.story, story.packName].join(' ').toLowerCase().includes(wanted),
  )
  const days = Map.groupBy(shown, (story) =>
    new Date(story.at).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }),
  )
  return (
    <section className="howl-back" aria-label="Back issues">
      {error && (
        <p className="howl-failed" role="alert">
          {error}
        </p>
      )}
      {!stories && !error && <p role="status">Loading back issues…</p>}
      {!!stories?.length && (
        <input
          type="search"
          value={find}
          onChange={(event) => setFind(event.target.value)}
          aria-label="Search every article"
          placeholder={`Search ${plural(stories.length, 'article')}`}
        />
      )}
      {stories && !shown.length && (
        <p>{wanted ? 'No article matches that.' : 'Every article will be kept here for 30 days.'}</p>
      )}
      {[...days].map(([day, list]) => (
        <div key={day}>
          <h2>{day}</h2>
          <div>
            {list.map((story) => (
              <article key={story.id + story.at}>
                <Headline story={story} packs={packs} icon />
                <p>{story.story}</p>
                <p>
                  {story.packName}, {clock(story.at)}
                </p>
                <Next story={story} desk={desk} />
              </article>
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}

export function DailyHowl({
  view,
  packs,
  reload,
  openChat,
  openPack,
  chief,
  tools,
}: {
  view: DailyHowlView
  packs: Card[]
  reload: () => Promise<void>
  openChat: (target: Target) => void
  openPack: (id: string) => void
  chief: ReactNode
  tools: ReactNode
}) {
  const [page, setPage] = useState<'front' | 'tracker' | 'money' | 'back'>('front')
  const [busy, setBusy] = useState('')
  const [failed, setFailed] = useState<Desk['failed']>()
  const [ask, setAsk] = useState('')
  const attempt = useRef<{ act: string; key: string }>(undefined)
  const top = useRef<HTMLDivElement>(null)
  const press: Press = async (id, act) => {
    const wanted = JSON.stringify(act)
    if (attempt.current?.act !== wanted) attempt.current = { act: wanted, key: crypto.randomUUID() }
    setBusy(id)
    setFailed(undefined)
    try {
      await api.command('dailyHowlAct', { key: attempt.current.key, act })
      attempt.current = undefined
      await reload()
      return true
    } catch (error) {
      setFailed({ id, message: (error as Error).message })
      return false
    } finally {
      setBusy('')
    }
  }
  const follow = () => {
    setPage('tracker')
    top.current?.scrollIntoView({ block: 'start' })
  }
  const desk: Desk = { press, busy, failed, follow }
  const send = (event: FormEvent) => {
    event.preventDefault()
    if (ask.trim() && !busy)
      void press('ask', { do: 'ask', text: ask.trim() }).then((sent) => {
        if (sent) setAsk('')
      })
  }
  const needs = view.questions.length
  const sections = packs.map((pack) => ({
    pack,
    stories: view.stories.filter((story) => story.pack === pack.id),
    merged: view.merged[pack.id] ?? [],
  }))
  const other = view.stories.filter((story) => !packs.some((pack) => pack.id === story.pack))
  return (
    <div className="howl" ref={top}>
      <header className="howl-mast">
        <CommandCenterIcon size={50} />
        <h1 id="command-center-title">The Daily Howl</h1>
        <p>
          {new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
          <br />
          {view.written ? `Updated ${clock(view.written)}` : 'Writing the first edition'}
        </p>
      </header>
      <Ticker jobs={view.jobs} openChat={openChat} />
      <nav className="howl-pages" aria-label="Pages">
        <button type="button" aria-current={page === 'front' ? 'page' : undefined} onClick={() => setPage('front')}>
          Front page
        </button>
        <button type="button" aria-current={page === 'tracker' ? 'page' : undefined} onClick={() => setPage('tracker')}>
          Tracker
        </button>
        <button type="button" aria-current={page === 'money' ? 'page' : undefined} onClick={() => setPage('money')}>
          Money
        </button>
        <button type="button" aria-current={page === 'back' ? 'page' : undefined} onClick={() => setPage('back')}>
          Back issues
        </button>
        <span />
        {chief}
      </nav>
      <form className="howl-box" onSubmit={send}>
        <SayBox
          value={ask}
          maxLength={8000}
          onText={setAsk}
          aria-label="Ask or tell your Packs anything"
          placeholder="Ask or tell your Packs anything"
        />
        <button type="submit" disabled={!ask.trim() || !!busy}>
          {busy === 'ask' ? 'Sending…' : 'Send'}
        </button>
      </form>
      <Failure desk={desk} id="ask" />
      {page !== 'tracker' && <Following actions={view.actions} see={() => setPage('tracker')} />}
      {page === 'tracker' ? (
        <Tracker actions={view.actions} desk={desk} openChat={openChat} />
      ) : page === 'back' ? (
        <BackIssues desk={desk} packs={packs} />
      ) : page === 'money' ? (
        <Money view={view} desk={desk} openChat={openChat} />
      ) : (
        <>
          <div className="howl-front">
            <div>
              <section className="howl-lead" key={view.lead?.id}>
                <h2>
                  {view.lead?.headline ?? (view.written ? 'A quiet day so far' : 'The first edition is on its way')}
                </h2>
                <p>
                  {view.lead?.story ??
                    (view.written
                      ? 'Nothing big has finished since yesterday.'
                      : 'An agent is reading what your Packs did since yesterday. This page fills itself in.')}
                </p>
                {view.lead && (
                  <>
                    <Drawing links={view.lead.links} />
                    <Next story={view.lead} desk={desk} drawn />
                  </>
                )}
              </section>
              {!!view.trouble.length && (
                <section className="howl-trouble" aria-labelledby="howl-trouble">
                  <h2 id="howl-trouble">What went wrong</h2>
                  <div>
                    {view.trouble.map((story) => (
                      <article key={story.id}>
                        <Headline story={story} packs={packs} icon />
                        <p>{story.story}</p>
                        <Next story={story} desk={desk} />
                      </article>
                    ))}
                  </div>
                </section>
              )}
            </div>
            <aside className="howl-desk" aria-labelledby="howl-needs">
              <h2 id="howl-needs">
                {needs ? `${plural(needs, 'thing')} ${needs === 1 ? 'needs' : 'need'} you` : 'Nothing needs you'}
              </h2>
              {!needs && <p>Your Packs have what they need.</p>}
              {view.questions.map((question) => (
                <Question key={question.card + question.version} question={question} desk={desk} openChat={openChat} />
              ))}
              {!!view.settled.length && (
                <details className="howl-ask">
                  <summary>{plural(view.settled.length, 'question')} already settled</summary>
                  <ul>
                    {view.settled.map((item) => (
                      <li key={item.card}>
                        <b>{item.asked}</b>
                        <span>Everything it asks about has merged. {item.agent} is still waiting to hear that.</span>
                        <div className="howl-acts">
                          <button
                            type="button"
                            disabled={!!busy}
                            onClick={() =>
                              void press(item.card, {
                                do: 'answer',
                                pack: item.pack,
                                root: item.root,
                                card: item.card,
                                version: item.version,
                                answer:
                                  'This is already done: those pull requests have merged. Check that, then carry on from there.',
                              })
                            }
                          >
                            Tell {item.agent} it’s done
                          </button>
                        </div>
                        <Failure desk={desk} id={item.card} />
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {!!view.stopped.length && (
                <div className="howl-ask">
                  <h3>{plural(view.stopped.length, 'job')} stopped partway</h3>
                  <p>
                    Chief can check which still matter, get those finished, and drop the rest. You can undo a drop in
                    Clear the deck.
                  </p>
                  <div className="howl-acts">
                    <button
                      type="button"
                      className={needs ? '' : 'howl-go'}
                      disabled={!!busy}
                      onClick={() => void press('sweep', { do: 'sweep' })}
                    >
                      {busy === 'sweep'
                        ? 'Sending…'
                        : view.stopped.length > view.sweep
                          ? `Sort out the newest ${view.sweep}`
                          : 'Sort them all out'}
                    </button>
                  </div>
                  <Failure desk={desk} id="sweep" />
                  <details>
                    <summary>See each one</summary>
                    <ul>
                      {view.stopped.map((item) => (
                        <li key={item.pack + item.root}>
                          <b>{item.ask}</b>
                          <span>
                            {item.agent} in {item.packName}. {item.reason}
                          </span>
                          <div className="howl-acts">
                            <button
                              type="button"
                              disabled={!!busy}
                              onClick={() => void press(item.root, { do: 'stopped', pack: item.pack, root: item.root })}
                            >
                              Sort it out
                            </button>
                            <button
                              type="button"
                              className="howl-link"
                              aria-label={`Drop ${item.ask}`}
                              disabled={!!busy}
                              onClick={() => void press(item.root, { do: 'drop', pack: item.pack, root: item.root })}
                            >
                              Drop it
                            </button>
                            <button type="button" className="howl-link" onClick={() => openChat(item)}>
                              Open chat
                            </button>
                          </div>
                          <Failure desk={desk} id={item.root} />
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
            </aside>
          </div>
          <section className="howl-packs" aria-label="Packs">
            {sections.map(({ pack, stories, merged }) => (
              <article key={pack.id} data-busy={stories.length > 2 || undefined} data-hue={packHue(packs, pack.id)}>
                <h2>
                  <button type="button" aria-label={pack.name} onClick={() => openPack(pack.id)}>
                    <PackIcon name={pack.icon ?? undefined} size={26} color="var(--howl-hue)" />
                    {pack.name}
                  </button>
                </h2>
                <p>
                  {merged.length
                    ? `${plural(merged.length, 'change')} merged since yesterday`
                    : 'No changes merged since yesterday'}
                </p>
                {stories.map((story) => (
                  <div key={story.id}>
                    <Headline story={story} packs={packs} />
                    <p>{story.story}</p>
                    <Next story={story} desk={desk} />
                  </div>
                ))}
                {!!merged.length && (
                  <details>
                    <summary>Every merged change</summary>
                    <ul>
                      {merged.map((change) => (
                        <li key={change.url}>
                          <button type="button" className="howl-link" onClick={() => openLink(change.url)}>
                            {change.label}
                          </button>{' '}
                          {change.title}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </article>
            ))}
            {!!other.length && (
              <article>
                <h2>Workshop</h2>
                {other.map((story) => (
                  <div key={story.id}>
                    <Headline story={story} packs={packs} />
                    <p>{story.story}</p>
                    <Next story={story} desk={desk} />
                  </div>
                ))}
              </article>
            )}
          </section>
        </>
      )}
      <footer className="howl-foot">{tools}</footer>
    </div>
  )
}
