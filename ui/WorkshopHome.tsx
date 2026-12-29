import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Markdown, { type Components } from 'react-markdown'
import type { WorkshopHomeView } from '../runtime/workshop/home'
import { api } from './api'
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

function Call({
  question,
  more,
  desk,
  chat,
}: {
  question: Question
  more: number
  desk: Desk
  chat: (thread: string) => void
}) {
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
      <h2>
        {question.agent} needs an answer{more ? `, then ${more} more` : ''}
      </h2>
      <h3>{question.headline}</h3>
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
            <strong>{said[fix.state]}:</strong> {fix.title}
            {fix.result && fix.state !== 'working' && (
              <Markdown disallowedElements={['img']} components={components}>
                {fix.result}
              </Markdown>
            )}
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

export function WorkshopHome({
  pack,
  dexter,
  alpha,
  news,
  refresh,
  go,
  chat,
}: {
  pack: string
  dexter?: string
  alpha?: string
  news: number
  refresh: () => Promise<unknown>
  go: (page: string) => void
  chat: (thread: string, event?: string) => void
}) {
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
      const next: WorkshopHomeView = await api.command('workshopHome', { pack })
      if (current() && read === latest.current) {
        setView(next)
        setOffline(false)
      }
    } catch {
      if (current() && read === latest.current) setOffline(true)
    }
  }
  useEffect(() => startVisibleRefresh(load, 10_000, { pack, refreshOnWake: true }), [pack, turn])
  const press: Desk['press'] = async (id, act) => {
    const wanted = JSON.stringify(act)
    if (attempt.current?.act !== wanted) attempt.current = { act: wanted, key: crypto.randomUUID() }
    setBusy(id)
    setFailed(undefined)
    try {
      await api.command('workshopAct', { pack, key: attempt.current.key, act })
      if (act.do === 'markUpdatesRead') await refresh()
      else await load(() => true)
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
  const { lead, lessons, questions, slips, stalled, week, working } = view
  const [question] = questions
  const send = (event: FormEvent) => {
    event.preventDefault()
    if (wrong.trim() && !busy)
      void press('fix', { do: 'fix', text: wrong.trim() }).then((sent) => {
        if (sent) setWrong('')
      })
  }
  return (
    <section className="shop" aria-label="Workshop">
      <h1>
        {lead ? (
          <Correction lesson={lead} />
        ) : view.learned ? (
          'Your agents are trying out what they learned.'
        ) : (
          'Your agents learn from their mistakes here.'
        )}
      </h1>
      <p className="shop-proof">
        {lead && `Agents say this worked ${lead.worked} of ${lead.judged} times. `}
        {week.judged
          ? `This week they put what they’ve learned to use ${week.judged.toLocaleString()} times, and say it worked ${week.worked.toLocaleString()} times.`
          : 'When an agent gets something wrong, the crew works out why and teaches it a better way.'}
      </p>
      {news > 0 && (
        <section aria-label="Unread Workshop updates">
          <button
            type="button"
            className="shop-plain"
            disabled={!!busy || offline}
            onClick={() => void press('updates', { do: 'markUpdatesRead' })}
          >
            {busy === 'updates' ? 'Marking updates read…' : `Mark ${news} Workshop updates read`}
          </button>
        </section>
      )}
      <Failure desk={desk} id="updates" />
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

      <div className="shop-two">
        <section className="shop-call" aria-label="Needs you">
          {question ? (
            <Call
              key={question.card + question.version}
              question={question}
              more={questions.length - 1}
              desk={desk}
              chat={chat}
            />
          ) : (
            <article>
              <h2>Nothing needs you</h2>
              <h3>The crew has what it needs.</h3>
            </article>
          )}
        </section>
        <section className="shop-slips" aria-label="Still going wrong">
          <h2>Still going wrong</h2>
          {!slips.length && !stalled.count && <p>Nothing keeps going wrong right now.</p>}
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
                <button
                  type="button"
                  className="shop-plain"
                  disabled={!!busy}
                  onClick={() => void press('restart', { do: 'restart' })}
                >
                  {busy === 'restart' ? 'Starting…' : stalled.count === 1 ? 'Start it' : 'Start them'}
                </button>
                <Failure desk={desk} id="restart" />
              </li>
            )}
            {slips.map((slip) => (
              <li key={slip.id}>
                <span>
                  <strong>{slip.headline}</strong>
                  <small>{slip.count}</small>
                </span>
                {slip.busy ? (
                  <em>On it</em>
                ) : (
                  <button
                    type="button"
                    className="shop-plain"
                    disabled={!!busy}
                    aria-label={`Fix it: ${slip.headline}`}
                    onClick={() => void press(slip.id, { do: 'slip', id: slip.id })}
                  >
                    {busy === slip.id ? 'Sending…' : 'Fix it'}
                  </button>
                )}
                <Failure desk={desk} id={slip.id} />
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="shop-learned" aria-label="What your agents do differently now">
        <h2>What your agents do differently now</h2>
        {everything ? (
          <Everything pack={pack} />
        ) : lessons.length ? (
          <Lessons lessons={lessons} />
        ) : (
          <p>
            {lead
              ? 'More will show up here as other lessons prove themselves.'
              : 'A lesson shows up here once agents have used it successfully three times.'}
          </p>
        )}
        {view.learned > 0 && (
          <button type="button" className="shop-link" onClick={() => setEverything((shown) => !shown)}>
            {everything ? 'Show less' : `See everything they’ve learned`}
          </button>
        )}
      </section>

      <footer>
        <span role="status">
          {offline
            ? 'Reconnecting. This may be out of date.'
            : view.paused
              ? 'The Workshop is paused.'
              : working.length
                ? `${names(working)} ${working.length === 1 ? 'is' : 'are'} working right now.`
                : 'Nobody is working right now.'}
        </span>
        {dexter && (
          <button type="button" className="shop-link" onClick={() => chat(dexter)}>
            {news > 0 ? `Improvements, ${news > 99 ? '99+' : news} new` : 'Improvements'}
          </button>
        )}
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
