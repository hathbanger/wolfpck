import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Markdown, { type Components } from 'react-markdown'
import type { WorkshopHomeView } from '../runtime/workshop/home'
import { api } from './api'
import { displayTime } from './display-time'
import { CheckCircle2, ClipboardCheck, ChevronDown, Inbox, LayoutGrid, Wrench } from 'lucide-react'
import { Crew, CrewHighlights, Impact, News } from './WorkshopProgress'
import { WorkshopBlueprint } from './WorkshopBlueprint'
import { WorkshopFeedbackCases } from './WorkshopFeedbackCases'
import { WorkshopEvidence } from './WorkshopEvidence'
import { WorkshopDeliverables } from './WorkshopDeliverables'
import { WorkshopRoutines } from './WorkshopRoutines'
import { WorkshopRunRate } from './WorkshopRunRate'
import { SkillDecision } from './agent-apps/SkillDecision'
import type { Row } from './cards'
import { SayBox } from './SayBox'
import { startVisibleRefresh } from './visible-interval'

type Act = Record<string, unknown> & { do: string }
type Lesson = WorkshopHomeView['lessons'][number]
type Question = WorkshopHomeView['questions'][number]
type Fix = WorkshopHomeView['fixes'][number]
type Desk = {
  press: (id: string, act: Act) => Promise<boolean>
  busy: string
  failed?: { id: string; message: string }
}

const times = (worked: number, judged: number) => `Worked ${worked} of ${judged} times`
const names = (list: string[]) =>
  list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '')

function Failure({ desk, id }: { desk: Desk; id: string }) {
  return desk.failed?.id === id ? (
    <p className="shop-failed" role="alert">
      {desk.failed.message}
    </p>
  ) : null
}

/** The old habit crossed out, with the new one written in. */
function Correction({ lesson }: { lesson: Lesson }) {
  if (!lesson.change) return <>{lesson.name}</>
  const { before, was, now, after } = lesson.change
  return (
    <>
      {before} <del>{was}</del> <ins>{now}</ins>
      {/^[.,!?;:]/u.test(after) || !after ? after : ' ' + after}
    </>
  )
}

function Lessons({ lessons, full = false }: { lessons: (Lesson & { steps?: string })[]; full?: boolean }) {
  const result = (lesson: Lesson) =>
    lesson.judged
      ? lesson.state === 'struggling'
        ? `Not helping: worked ${lesson.worked} of ${lesson.judged} times`
        : times(lesson.worked, lesson.judged)
      : lesson.state === 'unused'
        ? 'Never used'
        : 'No result yet'
  return (
    <ul>
      {lessons.map((lesson) => (
        <li key={lesson.id}>
          <details>
            <summary>
              <span>
                <Correction lesson={lesson} />
              </span>
              <small>{result(lesson)}</small>
            </summary>
            <div>
              {lesson.why && <p>{lesson.why}</p>}
              {!lesson.change && lesson.benefit && <p>{lesson.benefit}</p>}
              <p>Who learned it: {lesson.who}</p>
              {full && lesson.steps && (
                <div className="shop-steps">
                  <Markdown disallowedElements={['img', 'a']} unwrapDisallowed>
                    {lesson.steps}
                  </Markdown>
                </div>
              )}
            </div>
          </details>
        </li>
      ))}
    </ul>
  )
}

function Call({ question, desk, chat }: { question: Question; desk: Desk; chat: (thread: string) => void }) {
  const [text, setText] = useState('')
  const id = question.card + question.version
  const answer = (value: string) =>
    desk.press(id, {
      do: 'answer',
      root: question.root,
      card: question.card,
      version: question.version,
      answer: value,
    })
  return (
    <article>
      {question.story && <p>{question.story}</p>}
      {question.headline !== question.asked && (
        <details>
          <summary>{question.agent}’s exact question</summary>
          <p>{question.asked}</p>
        </details>
      )}
      <div className="shop-acts">
        {question.choices.map((choice, index) => (
          <button
            type="button"
            key={choice.label}
            className={index ? 'shop-plain' : 'shop-go'}
            title={choice.answer}
            disabled={!!desk.busy}
            onClick={() => void answer(choice.answer)}
          >
            {choice.label}
          </button>
        ))}
        <button
          type="button"
          className={question.choices.length ? 'shop-link' : 'shop-go'}
          disabled={!!desk.busy}
          title={`Tells ${question.agent} to go with their own recommendation`}
          onClick={() => void answer('Go with your own recommendation and carry it through. Tell me what you chose.')}
        >
          You decide, {question.agent}
        </button>
      </div>
      <form
        className="shop-box shop-reply"
        onSubmit={(event) => {
          event.preventDefault()
          if (text.trim()) void answer(text.trim())
        }}
      >
        <SayBox
          value={text}
          maxLength={2000}
          onText={setText}
          aria-label={`Answer ${question.agent} in your own words`}
          placeholder="Or say it your way"
        />
        <button type="submit" className="shop-plain" disabled={!text.trim() || !!desk.busy}>
          Send
        </button>
      </form>
      <Failure desk={desk} id={id} />
      <button type="button" className="shop-link" onClick={() => chat(question.thread)}>
        Open the chat
      </button>
    </article>
  )
}

const said: Record<Fix['state'], string> = {
  working: 'On it',
  waiting: 'Waiting',
  done: 'Fixed',
  reported: 'Finished',
  needs: 'Needs you',
  stuck: 'Couldn’t fix it',
}

function FixCopy({ fix, components }: { fix: Fix; components: Components }) {
  const title = (
    <>
      <strong>{said[fix.state]}:</strong> {fix.title}
    </>
  )
  const result = fix.result && fix.state !== 'working' && (
    <Markdown disallowedElements={['img']} components={components}>
      {fix.result}
    </Markdown>
  )
  if (fix.state !== 'done')
    return (
      <>
        {title}
        {result}
      </>
    )

  const count = fix.ids.length
  const summary = (
    <span>
      {title}
      <small>{count === 1 ? '1 report' : `${count} reports`}</small>
    </span>
  )
  return result ? (
    <details>
      <summary className="shop-fix-summary">
        <ChevronDown size={14} aria-hidden="true" />
        {summary}
      </summary>
      {result}
    </details>
  ) : (
    summary
  )
}

function Fixes({ fixes, desk, chat }: { fixes: Fix[]; desk: Desk; chat: (thread: string, event?: string) => void }) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) =>
        href?.startsWith('https://') ? (
          <button
            type="button"
            className="shop-link"
            onClick={() => void api.command('openEvidenceLink', { url: href }).catch(() => undefined)}
          >
            {children}
          </button>
        ) : (
          <>{children}</>
        ),
    }),
    [],
  )
  if (!fixes.length) return null
  return (
    <ul className="shop-fixes" aria-label="Your fixes" aria-live="polite">
      {fixes.map((fix) => (
        <li key={fix.id} data-state={fix.state}>
          <div>
            <FixCopy fix={fix} components={components} />
          </div>
          <button type="button" className="shop-link" onClick={() => chat(fix.thread, fix.event)}>
            Open chat
          </button>
          {fix.state !== 'working' && (
            <button
              type="button"
              className="shop-link"
              disabled={!!desk.busy}
              aria-label={`Clear ${fix.title}`}
              onClick={() => void desk.press(fix.id, { do: 'dismiss', ids: fix.ids })}
            >
              Clear
            </button>
          )}
          <Failure desk={desk} id={fix.id} />
        </li>
      ))}
    </ul>
  )
}

function Everything({ pack }: { pack: string }) {
  const [all, setAll] = useState<NonNullable<WorkshopHomeView['all']>>()
  const [failed, setFailed] = useState(false)
  const [find, setFind] = useState('')
  useEffect(() => {
    let live = true
    void api
      .command('workshopHome', { pack, all: true })
      .then((view: WorkshopHomeView) => {
        if (live) setAll(view.all ?? [])
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [pack])
  const wanted = find.trim().toLowerCase()
  const shown = (all ?? []).filter(
    (row) =>
      !wanted ||
      [row.name, row.benefit, row.why, row.who, row.change?.before, row.change?.was, row.change?.now, row.change?.after]
        .join(' ')
        .toLowerCase()
        .includes(wanted),
  )
  if (failed) return <p role="alert">Couldn’t load the full list. Close it and try again.</p>
  if (!all) return <p role="status">Loading…</p>
  return (
    <>
      <div className="shop-box">
        <input
          type="search"
          value={find}
          onChange={(event) => setFind(event.target.value)}
          aria-label="Search everything they’ve learned"
          placeholder={`Search ${all.length} lessons`}
        />
      </div>
      {shown.length ? <Lessons lessons={shown} full /> : <p>No lesson matches that.</p>}
    </>
  )
}

function PendingSkill({
  pack,
  thread,
  id,
  finished,
}: {
  pack: string
  thread: string
  id: string
  finished: () => void
}) {
  const [data, setData] = useState<Row>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [canary, setCanary] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    setError('')
    void api
      .command('workshopState', { pack, thread })
      .then((result: Row) => {
        if (active) setData(result)
      })
      .catch(() => {
        if (active) setError('Couldn’t load the proposal.')
      })
    return () => {
      active = false
    }
  }, [pack, thread, attempt])
  const proposal = data?.proposals.find((r: Row) => r.id === id && r.status === 'pending')
  async function act(run: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await run()
      finished()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Review failed. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="shop-proposal">
      {proposal && data ? (
        <SkillDecision
          proposal={proposal}
          data={data}
          busy={busy}
          act={act}
          submit={(args) => api.command('workshopDecide', { ...args, pack, thread })}
          note={note}
          setNote={setNote}
          canary={canary}
          setCanary={setCanary}
        />
      ) : (
        !error && <p>{data ? 'Already decided.' : 'Loading evidence…'}</p>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          {!data && (
            <button type="button" className="shop-link" onClick={() => retry(attempt + 1)}>
              Retry
            </button>
          )}
        </p>
      )}
    </div>
  )
}

function Proposal({
  proposal,
  pack,
  dexter,
  finished,
}: {
  proposal: WorkshopHomeView['proposals'][number]
  pack: string
  dexter: string
  finished: () => void
}) {
  const [opened, open] = useState(false)
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) open(true)
      }}
    >
      <summary>
        <span>
          <small>{proposal.pack || 'Workshop'} · Review skill</small>
          <b>{proposal.name}</b>
        </span>
        <ChevronDown size={16} />
      </summary>
      {opened && <PendingSkill id={proposal.id} pack={pack} thread={dexter} finished={finished} />}
    </details>
  )
}
export function WorkshopHome({
  member,
  pack,
  dexter,
  alpha,
  news,
  refresh,
  go,
  chat,
}: {
  pack: string
  member: (id: string) => Row | undefined
  dexter?: string
  alpha?: string
  news: number
  refresh: () => Promise<unknown>
  go: (page: string) => void
  chat: (thread: string, event?: string) => void
}) {
  const [deliverables, setDeliverables] = useState(false)
  const [blueprint, setBlueprint] = useState<false | 'grid' | 'list' | { review: string }>(false)
  const [days, setDays] = useState(7)
  const [view, setView] = useState<WorkshopHomeView>()
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState('')
  const [failed, setFailed] = useState<Desk['failed']>()
  const [wrong, setWrong] = useState('')
  const [everything, setEverything] = useState(false)
  const [turn, setTurn] = useState(0)
  const attempt = useRef<{ act: string; key: string }>(undefined)
  const latest = useRef(0)
  const load = async (current: () => boolean) => {
    const read = ++latest.current
    try {
      const next: WorkshopHomeView = await api.command('workshopHome', { pack, days })
      if (current() && read === latest.current) {
        setView(next)
        setOffline(false)
      }
    } catch {
      if (current() && read === latest.current) setOffline(true)
    }
  }
  useEffect(() => startVisibleRefresh(load, 10_000, { pack, refreshOnWake: true }), [pack, turn, days])
  const press: Desk['press'] = async (id, act) => {
    const wanted = JSON.stringify(act)
    if (attempt.current?.act !== wanted) attempt.current = { act: wanted, key: crypto.randomUUID() }
    setBusy(id)
    setFailed(undefined)
    try {
      await api.command('workshopAct', { pack, key: attempt.current.key, act })
      if (act.do === 'markUpdatesRead') await refresh()
      await load(() => true)
      attempt.current = undefined
      return true
    } catch (error) {
      setFailed({ id, message: error instanceof Error ? error.message : 'That didn’t go through. Try again.' })
      setTurn((n) => n + 1)
      return false
    } finally {
      setBusy('')
    }
  }
  const desk: Desk = { press, busy, failed }
  if (!view)
    return (
      <p className="shop-loading" role="status">
        {offline ? 'Couldn’t open the Workshop. Trying again…' : 'Opening the Workshop…'}
      </p>
    )
  if (deliverables && view.deliverables)
    return <WorkshopDeliverables pack={pack} key={pack} back={() => setDeliverables(false)} />
  if (blueprint && view.blueprints)
    return (
      <WorkshopBlueprint
        review={typeof blueprint === 'object' ? blueprint.review : undefined}
        initialGrid={blueprint === 'grid'}
        key={pack}
        pack={pack}
        back={() => setBlueprint(false)}
      />
    )
  // Older servers can still handle questions, fixes and the Improvements drawer.
  const { lead, lessons, questions, slips, stalled, working, progress, proposals = [], decisions = [] } = view
  const count = questions.length + proposals.length + decisions.length
  const send = (event: FormEvent) => {
    event.preventDefault()
    if (wrong.trim() && !busy)
      void press('fix', { do: 'fix', text: wrong.trim() }).then((sent) => {
        if (sent) setWrong('')
      })
  }
  return (
    <section className="shop" aria-label="Workshop">
      <div className="shop-heading">
        <h1>Workshop</h1>
        <span className="shop-running" title={names(working)}>
          {offline
            ? 'Reconnecting · Showing saved data'
            : view.paused
              ? 'Paused'
              : working.length
                ? `${working.length} working`
                : 'Up to date'}
        </span>
        {progress && (
          <div className="shop-switch" role="group" aria-label="Time range">
            {[7, 14, 28].map((n) => (
              <button type="button" key={n} aria-pressed={n === days} onClick={() => setDays(n)}>
                {n} days
              </button>
            ))}
          </div>
        )}
        {view.deliverables && (
          <button type="button" className="shop-go" onClick={() => setDeliverables(true)}>
            <Inbox size={15} /> Deliverables
          </button>
        )}
        {view.blueprints && (
          <>
            <button className="shop-go" type="button" onClick={() => setBlueprint('grid')}>
              <LayoutGrid size={15} /> Wolf tuner
            </button>
            <button className="shop-plain" type="button" onClick={() => setBlueprint('list')}>
              Agent blueprints
            </button>
          </>
        )}
        {dexter && (
          <button className="shop-plain" type="button" onClick={() => chat(dexter)}>
            Improvements
          </button>
        )}
      </div>
      {progress && <CrewHighlights progress={progress} member={member} chat={chat} />}
      <div className="shop-two">
        <div className="shop-main">
          {progress ? (
            <>
              <Impact progress={progress} />
              {view.runRate && <WorkshopRunRate rate={view.runRate} />}
              {view.evidenceXP && <WorkshopFeedbackCases key={pack} pack={pack} />}
              {view.routines && <WorkshopRoutines routines={view.routines} days={progress.days} now={progress.now} />}
              {view.evidenceXP && (
                <WorkshopEvidence
                  review={(review) => setBlueprint({ review })}
                  key={pack + progress.days}
                  pack={pack}
                  days={progress.days}
                />
              )}
              <Crew progress={progress} member={member} chat={chat} />
            </>
          ) : (
            <p className="shop-panel" role="status">
              Trends will appear after the Workshop server updates.
            </p>
          )}
        </div>
        <div className="shop-side">
          <section className="shop-panel shop-call" aria-label="Needs you">
            <h2>
              <ClipboardCheck size={18} />
              Approvals &amp; questions <span className="shop-count">{count}</span>
            </h2>
            {!count && (
              <div className="shop-clear">
                <CheckCircle2 size={16} />
                <h3>Nothing needs you</h3>
              </div>
            )}
            {proposals.map(
              (p) =>
                dexter && (
                  <Proposal
                    key={p.id}
                    proposal={p}
                    pack={pack}
                    dexter={dexter}
                    finished={() => setTurn((n) => n + 1)}
                  />
                ),
            )}
            {decisions.map((d) => (
              <div className="shop-decision" key={d.id}>
                <span>
                  <small>
                    {d.agent} · {d.kind === 'approval' ? 'Approval' : 'Review'}
                  </small>
                  <b>{d.title || 'Review in chat'}</b>
                </span>
                <button type="button" className="shop-plain" onClick={() => chat(d.thread, d.id)}>
                  Review
                </button>
              </div>
            ))}
            {questions.map((question, i) => (
              <details key={question.card + question.version} open={i === 0 && proposals.length === 0}>
                <summary>
                  <span>
                    <small>{question.agent} · Question</small>
                    <b>{question.headline}</b>
                  </span>
                  <ChevronDown size={16} />
                </summary>
                <Call question={question} desk={desk} chat={chat} />
              </details>
            ))}
          </section>
          <section className="shop-panel shop-slips" aria-label="Still going wrong">
            <h2>
              <Wrench size={17} />
              Fixes <span className="shop-count">{slips.length + stalled.count}</span>
            </h2>
            {slips.length + stalled.count > 0 && (
              <p className="shop-auto">
                These start on their own. You hear about one only if your agents can’t fix it.
              </p>
            )}
            <ul>
              {stalled.count > 0 && (
                <li>
                  <span>
                    <strong>
                      {stalled.agents.length === 1
                        ? `${stalled.agents[0]} got an answer but never started again`
                        : `${stalled.agents.length} agents got answers but never started again`}
                    </strong>
                    <small>{stalled.count === 1 ? '1 job' : `${stalled.count} jobs`}</small>
                  </span>
                  <em>Starting again</em>
                </li>
              )}
              {slips.map((slip) => {
                const mine = slip.stage === 'you' && !slip.busy
                const waiting = slip.stage === 'waiting' && !slip.busy
                const who = slip.stage === 'engineer' ? 'The engineer' : 'The Workshop'
                return (
                  <li key={slip.id} data-stage={mine ? 'you' : slip.stage}>
                    <span>
                      <strong>{slip.headline}</strong>
                      <small>
                        {slip.count}
                        {slip.tried > 0 && ` · ${slip.tried === 1 ? '1 fix' : `${slip.tried} fixes`} tried`}
                      </small>
                    </span>
                    <em>
                      {waiting ? 'Waiting for merge' : mine ? 'Needs you' : slip.busy ? `${who} is on it` : 'Starting'}
                    </em>
                    {(slip.trail?.length ?? 0) > 0 && (
                      <ol className="shop-trail" aria-label={`Steps so far for ${slip.headline}`}>
                        {slip.trail!.map((step, i) => {
                          const going = step.state === 'working' || step.state === 'waiting'
                          return (
                            <li key={i} data-state={going ? 'going' : step.state === 'done' ? 'done' : 'failed'}>
                              <span>
                                <b>{step.role === 'engineer' ? 'Engineer' : 'Workshop'}</b>
                                {step.who && ` · ${step.who}`}
                                {' · '}
                                {going ? 'working now' : displayTime(step.at)}
                              </span>
                              <p>
                                {step.text}{' '}
                                <button type="button" className="shop-link" onClick={() => chat(step.thread)}>
                                  {going ? 'Watch' : 'Open chat'}
                                </button>
                              </p>
                            </li>
                          )
                        })}
                        {mine && (
                          <li data-state="you">
                            <span>
                              <b>You</b> · the agents couldn’t fix it
                            </span>
                          </li>
                        )}
                      </ol>
                    )}
                  </li>
                )
              })}
            </ul>
            <form className="shop-box shop-ask" onSubmit={send}>
              <SayBox
                value={wrong}
                maxLength={4000}
                onText={setWrong}
                aria-label="What are your agents getting wrong?"
                placeholder="What are your agents getting wrong?"
              />
              <button type="submit" className="shop-go" disabled={!wrong.trim() || !!busy}>
                {busy === 'fix' ? 'Sending…' : 'Fix it'}
              </button>
            </form>
            <Failure desk={desk} id="fix" />
            <Fixes fixes={view.fixes} desk={desk} chat={chat} />
          </section>
          {progress && (
            <News
              view={view}
              member={member}
              chat={chat}
              unread={news}
              busy={!!busy || offline}
              mark={() => void press('updates', { do: 'markUpdatesRead' })}
            />
          )}
        </div>
      </div>
      <Failure desk={desk} id="updates" />
      <section className="shop-panel shop-learned" aria-label="What your agents do differently now">
        <h2>What your agents do differently now</h2>
        {lead && !everything && (
          <div className="shop-correction">
            <strong>
              <Correction lesson={lead} />
            </strong>
            <span>
              Agents say this worked {lead.worked} of {lead.judged} times.
            </span>
          </div>
        )}
        {everything ? (
          <Everything pack={pack} />
        ) : lessons.length ? (
          <Lessons lessons={lessons} />
        ) : (
          !lead && <p>Lessons appear after three successful uses.</p>
        )}
        {view.learned > 0 && (
          <button type="button" className="shop-link" onClick={() => setEverything((shown) => !shown)}>
            {everything ? 'Show less' : `See everything they’ve learned`}
          </button>
        )}
      </section>

      <footer>
        {alpha && (
          <button type="button" className="shop-link" onClick={() => chat(alpha)}>
            Set up a Pack
          </button>
        )}
        <button type="button" className="shop-link" onClick={() => go('Network')}>
          Crew
        </button>
        <button type="button" className="shop-link" onClick={() => go('Tasks')}>
          Jobs
        </button>
      </footer>
    </section>
  )
}
