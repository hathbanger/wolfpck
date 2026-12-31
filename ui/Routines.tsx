import { startVisibleInterval } from './visible-interval'
import { displayTime } from './display-time'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  PauseCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Eye,
  MessageCircle,
  Plus,
  Repeat2,
  Sprout,
} from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { copyText } from './clipboard'
import { PullRequests } from './PullRequests'
import { WatchDetails } from './WatchDetails'
import './routines.css'
import { CurrentRoutines } from './CurrentRoutines'
import { chatStatus, steadyOrder, watchCadence } from './routine-order'
import { Instruction, RoutineDay, dayWindow, firstSentence } from './RoutineDay'
import type { RoutineRun } from '../runtime/routine-day'
import {
  codeGardenInstruction,
  githubRoutine,
  sentryRoutine,
  routineTitles,
} from '../runtime/routine-kinds'

export function AssistantConnection({ pack }: { pack: string }) {
  const [state, S] = useState<Row>(),
    [error, E] = useState(''),
    [copied, C] = useState(false)
  useEffect(() => {
    let live = true
    api
      .command('managementConnection', { pack })
      .then((s) => {
        if (live) S(s)
      })
      .catch(() => {
        if (live) E('Could not read the connection.')
      })
    return () => {
      live = false
    }
  }, [pack])
  async function change() {
    try {
      S(
        await api.command('managementConnection', {
          pack,
          enable: !state?.enabled,
        }),
      )
      C(false)
      E('')
    } catch {
      E('Could not update the local connection.')
    }
  }
  const json = JSON.stringify(
    { mcpServers: { wolfpack: state?.config } },
    null,
    2,
  )
  return (
    <section
      className="pack-management-card routine-panel"
      aria-label="Assistant connection"
    >
      <h2>Assistant connection</h2>
      <p>
        Let a local MCP client build your team and manage routines in this Pack.
      </p>
      {state?.enabled && (
        <details>
          <summary>MCP configuration</summary>
          <p>
            A local client with this grant file can manage this Pack while
            Wolfpack is running.
          </p>
          <pre>{json}</pre>
          <Button
            onClick={async () => {
              C(false)
              E('')
              try {
                await copyText(json)
                C(true)
              } catch {
                E('Couldn’t copy. Select and copy the configuration above.')
              }
            }}
          >
            {copied ? <Check size={14} /> : <Clipboard size={14} />}{' '}
            {copied ? 'Copied' : 'Copy configuration'}
          </Button>
        </details>
      )}
      <Button disabled={!state} onClick={change}>
        {state?.enabled
          ? 'Disconnect assistant access'
          : 'Enable assistant access'}
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

type Preset = keyof typeof routineTitles
const presets = [sentryRoutine, githubRoutine] as const
export type Overview = {
  selected?: string
  presets: Record<Preset, { routine: Row | null; runs: Row[] }>
  chatRoutines: Row[]
  watches: Row[]
  day?: { from: number; to: number; now: number; runs: RoutineRun[] }
}
export type Listing = {
  id: string
  title: string
  kind: 'chat' | 'watch' | Preset
  record: Row
  cadence: string
  next?: number
  status?: string
  past?: boolean
}
const presetDescriptions = {
  [sentryRoutine]:
    'Find unresolved Sentry issues without a linked pull request.',
  [githubRoutine]:
    'Surface priority issues, requests for input and unassigned work on GitHub.',
}
function everyLabel(minutes: number) {
  for (const [size, one, many] of [[10080, 'week', 'weeks'], [1440, 'day', 'days'], [60, 'hour', 'hours']] as const)
    if (minutes % size === 0) return minutes === size ? 'Every ' + one : 'Every ' + minutes / size + ' ' + many
  return minutes === 1 ? 'Every minute' : 'Every ' + minutes + ' min'
}
const onPullRequest = (item: Listing) => item.kind === 'watch' && !item.past && /\/pull\/\d+$/.test(item.record.url)
/** Waits for something to happen, instead of running at a set time. */
const isWatch = (item: Listing) => item.kind === 'watch' || !!item.record.watchTitle
type View = 'current' | 'watches' | 'past'
const viewOf = (item: Listing): View => (item.past ? 'past' : isWatch(item) ? 'watches' : 'current')
export function routineList(data: Overview): Listing[] {
  const rows: Listing[] = []
  for (const kind of presets) {
    const r = data.presets[kind].routine
    if (r)
      rows.push({
        kind,
        record: r,
        id: kind,
        title: routineTitles[kind],
        cadence: r.hourly ? 'Hourly' : r.weekdays ? 'Weekdays' : 'Daily',
        next: r.enabled && r.available ? r.next_at : undefined,
        status: !r.available
          ? 'Needs an agent'
          : !r.enabled
            ? 'Paused'
            : undefined,
      })
  }
  for (const r of data.chatRoutines) {
    const past = !['scheduled', 'finishing', 'paused', 'watching'].includes(r.status)
    rows.push({
      id: r.id,
      kind: 'chat',
      record: r,
      title: r.title || firstSentence(r.instruction, 64),
      cadence: r.watchTitle ? watchCadence(r) : everyLabel(r.everyMinutes),
      next: r.nextAt,
      past,
      status: chatStatus({ ...r, status: r.status }),
    })
  }
  for (const r of data.watches) {
    const past = !['watching', 'paused'].includes(r.status)
    rows.push({
      id: r.id,
      kind: 'watch',
      record: r,
      title: '#' + r.url.split('/').pop() + ' · ' + r.title,
      cadence: r.minutes + ' min watch',
      next: r.next,
      past,
      status: past
        ? r.status === 'finished'
          ? 'Finished'
          : 'Stopped'
        : r.status === 'paused'
          ? 'Paused'
          : r.error
            ? 'Check failed'
            : undefined,
    })
  }
  return steadyOrder(rows)
}

export type Action = (
  command: string,
  args: Row,
  confirmation?: string | ((result: any) => string),
) => Promise<boolean>
type Props = {
  pack: string
  agents: Row[]
  personalThreads: Row[]
  chat: (thread: string) => void
  paused: boolean
  addAgent: () => void
  initial?: string
  pulls: boolean
  open: (page: string, section?: string) => void
}
export function Routines({
  pack,
  agents,
  personalThreads,
  paused,
  chat,
  addAgent,
  initial,
  pulls: showsPulls,
  open: openPage,
}: Props) {
  const [data, setData] = useState<Overview>()
  const [limit, setLimit] = useState(12)
  const [find, setFind] = useState('')
  const [view, setView] = useState<View>(initial === 'past' || initial === 'watches' ? initial : 'current')
  const past = view === 'past'
  const watching = view === 'watches'
  const [chosen, setSchedule] = useState(!initial)
  const schedule = chosen && !showsPulls
  const [offset, setOffset] = useState(0)
  const day = useRef(offset)
  day.current = offset
  const [selected, select] = useState(initial)
  const [creating, create] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const opening = useRef(showsPulls || initial === 'past' || initial === 'watches' ? undefined : initial)
  const scrollTarget = useRef<string>(undefined)
  const version = useRef(0)
  const mounted = useRef(false)
  const refresh = useCallback(async () => {
    const request = ++version.current
    try {
      const next: Overview = await api.command('routineState', {
        pack,
        overview: true,
        day: dayWindow(day.current),
        delivery: opening.current?.startsWith('delivery/')
          ? opening.current.slice(9)
          : undefined,
      })
      if (request !== version.current) return
      if (opening.current) {
        const list = routineList(next)
        const item = list.find(
          (r) => r.id === (next.selected ?? opening.current),
        )
        select(item?.id)
        scrollTarget.current = item?.id
        if (item && onPullRequest(item)) return openPage('Pull requests', item.id)
        if (item) setView(viewOf(item))
        if (item)
          setLimit(
            Math.max(
              12,
              list.filter((r) => viewOf(r) === viewOf(item) && !onPullRequest(r)).indexOf(item) + 1,
            ),
          )
        opening.current = undefined
      }
      setData(next)
      setLoadError('')
    } catch {
      if (request === version.current)
        setLoadError('Could not load routines. Retrying shortly.')
    }
  }, [pack])
  useEffect(() => {
    mounted.current = true
    void refresh()
    const stopPolling = startVisibleInterval(refresh, 10000, { pack })
    return () => {
      mounted.current = false
      stopPolling()
      ++version.current
    }
  }, [refresh, pack])
  useEffect(() => {
    void refresh()
  }, [offset, refresh])
  const act: Action = async (command, args, confirmation) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await api.command(command, { pack, ...args })
      if (result === false) {
        await refresh()
        throw Error('This changed since it was loaded. Check it and try again.')
      }
      if (!mounted.current) return false
      await refresh()
      if (!mounted.current) return false
      if (confirmation) setNotice(typeof confirmation === 'string' ? confirmation : confirmation(result))
      return true
    } catch (e) {
      if (mounted.current)
        setError(String(e).replace(/^.*?Error: (?:Error: )?/, ''))
      return false
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (scrollTarget.current) {
      document
        .getElementById('routine-' + scrollTarget.current)
        ?.scrollIntoView({ block: 'nearest' })
      scrollTarget.current = undefined
    }
  }, [data])
  const rows = useMemo(() => (data ? routineList(data) : []), [data])
  const current = !schedule && !showsPulls && view === 'current'
  const listed = rows.filter((r) => viewOf(r) === view && !onPullRequest(r))
  const pulls = rows.filter(onPullRequest)
  const wanted = find.trim().toLowerCase()
  const visible = wanted ? listed.filter((r) => (r.title + ' ' + (r.record.instruction ?? '') + ' ' + (r.record.url ?? '') + ' ' + r.record.name).toLowerCase().includes(wanted)) : listed
  // The day view shows the instruction itself.
  const details = (item: Listing, instruction = false) =>
    item.kind === 'chat' ? (
      <ChatRoutineDetails item={item} act={act} busy={busy} chat={chat}>
        {instruction && <Instruction item={item} act={act} busy={busy} />}
      </ChatRoutineDetails>
    ) : item.kind === 'watch' ? (
      <WatchDetails pack={pack} item={item} act={act} busy={busy} chat={chat} paused={paused} loaded={data!} />
    ) : (
      <TriageDetails
        kind={item.kind}
        routine={item.record}
        runs={data!.presets[item.kind].runs}
        agents={agents}
        act={act}
        busy={busy}
        chat={chat}
        history={initial === item.kind}
        notify={setNotice}
      />
    )
  function toggle(id?: string) {
    select(id)
    create(false)
    setNotice('')
    setError('')
  }
  function changeView(value: View) {
    setView(value)
    setFind('')
    setLimit(12)
    toggle()
  }
  return (
    <article className="routine-page" data-schedule={schedule || undefined} data-current={current || undefined} aria-label={showsPulls ? 'Pack pull requests' : 'Pack routines'}>
      <header className="routine-toolbar">
        <div className="routine-tabs" role="group" aria-label="Routine view">
          <button
            aria-pressed={schedule}
            onClick={() => {
              setSchedule(true)
              create(false)
              setError('')
              setNotice('')
              if (showsPulls) openPage('Routines')
            }}
          >
            Schedule
          </button>
          {([
            ['pulls', 'Pull requests', pulls.length],
            ['watches', 'Watches', rows.filter((r) => viewOf(r) === 'watches').length - pulls.length],
            ['current', 'Routines', rows.filter((r) => viewOf(r) === 'current').length],
            ['past', 'Past', rows.filter((r) => r.past).length],
          ] as const).map(([id, label, count]) => (
            <button
              key={id}
              aria-pressed={(showsPulls ? 'pulls' : schedule ? '' : view) === id}
              onClick={() => {
                setSchedule(false)
                if (id === 'pulls') openPage('Pull requests')
                else if (showsPulls) openPage('Routines', id)
                else changeView(id)
              }}
            >
              {label} {data && <small>{count}</small>}
            </button>
          ))}
        </div>
        {!showsPulls && <Button
          variant="default"
          aria-expanded={creating}
          disabled={!data}
          onClick={() => {
            create(!creating)
            select(undefined)
            setError('')
            setNotice('')
          }}
        >
          <Plus size={14} /> New routine
        </Button>}
      </header>
      {showsPulls ? (
        <PullRequests pack={pack} agents={agents} chat={chat} chooseProject={() => openPage('Edit Pack')} initial={initial} />
      ) : (<>
      {loadError && <p role="alert">{loadError}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {creating && data && (
        <NewRoutine
          data={data}
          agents={agents}
          personalThreads={personalThreads}
          chat={chat}
          addAgent={addAgent}
          act={act}
          busy={busy}
          saved={(id) => {
            setView('current')
            setSchedule(false)
            select(id || undefined)
            create(false)
            if (id) setNotice('Routine created.')
          }}
        />
      )}
      {!data && !loadError && <p role="status">Loading routines…</p>}
      {!current && !schedule && (listed.length > 12 || find) && !creating && (
        <input
          type="search"
          className="routine-find"
          aria-label={watching ? 'Find a watch' : 'Find a routine'}
          placeholder="Find by title, number or agent"
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
      )}
      {data && !current && !schedule && wanted && !visible.length && <p role="status">Nothing matches.</p>}
      {data && schedule && (
        <RoutineDay
          pack={pack}
          data={data}
          rows={rows}
          agents={agents}
          offset={offset}
          setOffset={setOffset}
          act={act}
          busy={busy}
          paused={paused}
          detail={details}
          create={() => create(true)}
        />
      )}
      {data && !schedule && !listed.length && !creating && (
        <div className="routine-empty">
          <Repeat2 size={20} />
          <strong>{past ? 'Nothing here yet' : watching ? 'Nothing is being watched' : 'No current routines'}</strong>
          <span>
            {past
              ? 'Finished and stopped routines and watches appear here.'
              : watching
              ? 'Ask an agent in chat to keep an eye on something. It tells you when it changes.'
              : 'Create a routine here or ask an agent in chat.'}
          </span>
        </div>
      )}
      {data && current && paused && (
        <div className="rq-paused" role="status">
          <PauseCircle size={16} aria-hidden /> This Pack is paused. Resume it in Tasks to run routines.
        </div>
      )}
      {data && current && listed.length > 0 && (
        <CurrentRoutines
          key={creating ? 'creating' : 'current'}
          items={listed}
          agents={agents}
          day={data.day}
          selected={selected}
          toggle={toggle}
          details={(item) => details(item, true)}
        />
      )}
      {!current && !schedule && visible.length > 0 && (
        <ul
          className="routine-list"
          aria-label={past ? 'Past routines and watches' : 'Watches'}
        >
          {visible.slice(0, limit).map((item) => {
            const open = selected === item.id
            const Icon = isWatch(item) ? Eye : MessageCircle
            const r = item.record
            return (
              <li key={item.id} id={'routine-' + item.id}>
                <button
                  className="routine-row"
                  aria-expanded={open}
                  aria-label={item.title}
                  aria-describedby={'cadence-' + item.id + ' next-' + item.id}
                  onClick={() => toggle(open ? undefined : item.id)}
                >
                  <span className="routine-symbol">
                    <Icon size={17} />
                  </span>
                  <span className="routine-name">
                    <strong title={item.title}>{item.title}</strong>
                    <small id={'cadence-' + item.id}>
                      {r.name} · {item.cadence}
                    </small>
                  </span>
                  <span className="routine-when" id={'next-' + item.id}>
                    {item.status ||
                      (item.next ? 'Next · ' + displayTime(item.next) : '')}
                  </span>
                  {open ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                </button>
                {open && (
                  <section
                    className="routine-detail"
                    aria-label={item.title + ' details'}
                  >
                    {details(item, true)}
                  </section>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {!current && !schedule && visible.length > limit && (
        <Button variant="ghost" onClick={() => setLimit(limit + 12)}>
          Show more
        </Button>
      )}
      {data && (schedule || !past) && !(current && paused) && (
        <footer>
          {paused
            ? 'This Pack is paused. Resume it in Tasks to run routines.'
            : 'Runs while Wolfpack is open and this Mac is awake.'}
        </footer>
      )}
      </>)}
    </article>
  )
}

function ScheduleForm({
  kind,
  routine,
  agents,
  act,
  busy,
  saved,
}: {
  kind: Preset
  routine?: Row
  agents: Row[]
  act: Action
  busy: boolean
  saved: () => void
}) {
  const [member, setMember] = useState<string>(
    agents.some((a) => a.id === routine?.member)
      ? routine!.member
      : (agents[0]?.id ?? ''),
  )
  const [clock, setClock] = useState<string>(routine?.clock ?? '09:00')
  const [zone, setZone] = useState<string>(
    routine?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  )
  const [repeat, setRepeat] = useState(routine?.hourly ? 'hourly' : routine && !routine.weekdays ? 'daily' : 'weekdays')
  const [minute, setMinute] = useState(() => clock.slice(3))
  const hourly = repeat === 'hourly'
  return (
    <form
      className="schedule-form"
      onSubmit={async (e) => {
        e.preventDefault()
        if (
          await act('routineSave', {
            settings: {
              member,
              clock: hourly ? clock.slice(0, 3) + String(Number(minute)).padStart(2, '0') : clock,
              zone,
              weekdays: repeat === 'weekdays',
              hourly,
              routine: kind,
            },
          })
        )
          saved()
      }}
    >
      <label>
        Agent
        <select
          required
          value={member}
          onChange={(e) => setMember(e.target.value)}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Repeat
        <select
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
        >
          <option value="weekdays">Weekdays</option>
          <option value="daily">Every day</option>
          <option value="hourly">Every hour</option>
        </select>
      </label>
      {hourly ? (
        <label>
          Minute of the hour
          <input type="number" min="0" max="59" required value={minute}
            onChange={(e) => setMinute(e.target.value)} />
        </label>
      ) : <label>
        Time
        <input
          type="time"
          required
          value={clock}
          onChange={(e) => {
            setClock(e.target.value)
            setMinute(e.target.value.slice(3))
          }}
        />
      </label>}
      <label>
        Time zone
        <input
          required
          value={zone}
          onChange={(e) => setZone(e.target.value)}
        />
      </label>
      <Button variant="default" disabled={!member || busy}>
        {routine ? 'Save schedule' : 'Create routine'}
      </Button>
    </form>
  )
}
function TriageDetails({
  kind,
  routine,
  runs,
  agents,
  act,
  busy,
  chat,
  history,
  notify,
}: {
  kind: Preset
  routine: Row
  runs: Row[]
  agents: Row[]
  act: Action
  busy: boolean
  chat: Props['chat']
  history: boolean
  notify: (message: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [showHistory, setHistory] = useState(history)
  return (
    <>
      <p>{presetDescriptions[kind]}</p>
      <div className="routine-actions">
        <Button
          disabled={busy || !routine.available}
          onClick={() =>
            act(
              'routineRun',
              { routine: kind, request: crypto.randomUUID() },
              'Check requested.',
            )
          }
        >
          Run now
        </Button>
        <Button
          disabled={busy || (!routine.enabled && !routine.available)}
          onClick={() =>
            act('routinePause', { routine: kind, paused: !!routine.enabled })
          }
        >
          {routine.enabled ? 'Pause' : 'Resume'}
        </Button>
        <Button aria-expanded={editing} onClick={() => setEditing(!editing)}>
          {editing ? 'Cancel edit' : 'Edit schedule'}
        </Button>
        <Button
          aria-expanded={showHistory}
          onClick={() => setHistory(!showHistory)}
        >
          Recent checks
        </Button>
      </div>
      {editing && (
        <ScheduleForm
          kind={kind}
          routine={routine}
          agents={agents}
          act={act}
          busy={busy}
          saved={() => {
            setEditing(false)
            notify('Schedule saved.')
          }}
        />
      )}
      {showHistory && (
        <div className="routine-receipts">
          {!runs.length && <small>No checks yet.</small>}
          {runs.map((v) => (
            <div key={v.task}>
              <small>
                {displayTime(v.scheduled, new Date(), routine.zone)} ·{' '}
                {v.recoveredAt
                  ? 'Recovered ' + displayTime(v.recoveredAt)
                  : (v.outcome ?? v.state)}
              </small>
              {v.recoveredAt ? (
                <details>
                  <summary>Original error</summary>
                  <p>{v.summary}</p>
                </details>
              ) : (
                <p>{v.summary ?? 'Waiting for the check to finish.'}</p>
              )}
              {v.coalesced_through != null && (
                <p>Overlapping time slots combined through {displayTime(v.coalesced_through, new Date(), routine.zone)}.</p>
              )}
              {(v.outcome === 'attention' ||
                (v.outcome === 'failed' && !v.recoveredAt)) && (
                <Button onClick={() => chat(v.thread)}>Open chat</Button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

const units = { hours: 60, days: 1440, weeks: 10080 } as const
function ChatRoutineDetails({ item, act, busy, chat, children }: { item: Listing; act: Action; busy: boolean; chat: Props['chat']; children?: ReactNode }) {
  const r = item.record
  const [editing, setEditing] = useState(false)
  const paused = r.status === 'paused'
  const editable = r.watchStatus !== 'done' && (r.status === 'scheduled' || paused)
  return <>
    {r.watchTitle ? <p>Finish when {r.watchCondition}</p> : children}
    {r.watchTitle && !item.past && <p>{watchCadence(r)}{r.status === 'watching' && !r.watchWakes?.length && '. It stops after three days. Use Check now, or ask its agent to wait for something else'}.</p>}
    {r.watchObservation && <p>{r.watchObservation}</p>}
    <small>
      {r.watchCheckedAt ? 'Checked ' + displayTime(r.watchCheckedAt) : r.watchTitle ? 'Not checked yet' : r.occurrences
        ? r.occurrences + ' scheduled'
        : 'Repeats until stopped'}
      {r.lastRun && ' · ' + (r.lastRun === 'waiting_for_input' ? 'Current run needs your input'
        : r.lastRun === 'waiting_for_approval' ? 'Current run needs approval'
        : r.lastRun === 'running' ? 'Current run in progress'
        : 'Last run ' + r.lastRun.replaceAll('_', ' '))}
    </small>
    <div className="routine-actions">
      <Button onClick={() => chat(r.thread)}>Open chat</Button>
      {editable && <>
        {/* Keep keyboard focus while the status and filter results refresh. */}
        <Button disabled={editing} aria-disabled={busy || editing} onClick={() => {
          if (busy || editing) return
          void act('chatRoutineControl', {
            id: r.id, control: { action: paused ? 'resume' : 'pause', revision: r.scheduleRevision },
          }, paused ? 'Routine resumed.' : 'Routine paused.')
        }}>{paused ? 'Resume' : 'Pause'}</Button>
        <Button aria-expanded={editing} onClick={() => setEditing(!editing)}>
          {editing ? 'Cancel edit' : 'Edit schedule'}
        </Button>
      </>}
      {r.watchTitle && ['scheduled','watching'].includes(r.status) && <Button disabled={busy} onClick={() =>
        act('workWatchCheckNow', { id:r.id, thread:r.thread }, 'Check queued.')
      }>Check now</Button>}
      {!item.past && <Button disabled={busy} onClick={() =>
        act('chatRoutineStop', { id: r.id }, r.watchTitle ? 'Watch stopped.' : 'Routine stopped. You can find it in Past.')
      }>{r.watchTitle ? 'Stop watch' : 'Stop routine'}</Button>}
    </div>
    {editable && editing && <EditTaskRoutineSchedule routine={r} act={act} busy={busy} saved={() => setEditing(false)} />}
  </>
}

const editUnits = { minutes: 1, ...units } as const
function EditTaskRoutineSchedule({ routine, act, busy, saved }: { routine: Row; act: Action; busy: boolean; saved: () => void }) {
  const [revision] = useState<number>(routine.scheduleRevision)
  const [unit, setUnit] = useState<keyof typeof editUnits>(() =>
    (['weeks', 'days', 'hours', 'minutes'] as const).find(unit => routine.everyMinutes % editUnits[unit] === 0) ?? 'minutes')
  const [every, setEvery] = useState<number>(() => routine.everyMinutes / editUnits[unit])
  const [next, setNext] = useState(() => localInput(Math.max(routine.nextAt ?? routine.pausedNextAt, Date.now() + 120_000)))
  const once = routine.occurrences === 1
  return <form aria-label="Edit task routine schedule" onSubmit={async event => {
    event.preventDefault()
    if (await act('chatRoutineControl', { id: routine.id, control: {
      action: 'edit', revision, nextAt: new Date(next).getTime(),
      ...(!once && {everyMinutes: every * editUnits[unit]}),
    } }, 'Schedule saved.')) saved()
  }}>
    <div className="routine-cadence">
      {!once && <>
        <label>
          Every
          <input type="number" min={1} max={Math.floor(525600 / editUnits[unit])} required
            value={every} onChange={(event) => setEvery(Number(event.target.value))} />
        </label>
        <label>
          Unit
          <select value={unit} onChange={(event) => setUnit(event.target.value as keyof typeof editUnits)}>
            {Object.keys(editUnits).map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      </>}
      <label>
        Next run
        <input type="datetime-local" value={next} required onChange={(event) => setNext(event.target.value)} />
      </label>
    </div>
    <Button variant="default" disabled={busy || !next}>Save schedule</Button>
  </form>
}

const taskPresets = [{ label: 'Code garden round', every: 1, unit: 'weeks' as const, instruction: codeGardenInstruction }]
function localInput(ms: number) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
  return d.toISOString().slice(0, 16)
}
function nextMonday(hour: number) {
  const d = new Date()
  d.setHours(hour, 0, 0, 0)
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7))
  return d.getTime()
}
function TaskRoutineForm({ agents, act, busy, saved }: { agents: Row[]; act: Action; busy: boolean; saved: (id: string) => void }) {
  const [member, setMember] = useState<string>(agents[0]?.id ?? '')
  const [instruction, setInstruction] = useState('')
  const [every, setEvery] = useState(1)
  const [unit, setUnit] = useState<keyof typeof units>('days')
  const [first, setFirst] = useState(() => localInput(Date.now() + 3600000))
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (await act('routineCreate', { routine: { member, instruction: instruction.trim(), everyMinutes: every * units[unit], firstAt: new Date(first).getTime() } }, 'Routine scheduled.'))
          saved('')
      }}
    >
      <div className="routine-presets" role="group" aria-label="Task presets">
        {taskPresets.map((t) => (
          <Button
            key={t.label}
            type="button"
            aria-pressed={instruction === t.instruction}
            onClick={() => {
              setInstruction(t.instruction)
              setEvery(t.every)
              setUnit(t.unit)
              setFirst(localInput(nextMonday(9)))
            }}
          >
            <Sprout size={14} /> {t.label}
          </Button>
        ))}
      </div>
      <label>
        Agent
        <select value={member} onChange={(e) => setMember(e.target.value)}>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        What should the agent do each time?
        <textarea
          value={instruction}
          maxLength={2000}
          placeholder="Summarize yesterday’s merged pull requests and post the open risks."
          onChange={(e) => setInstruction(e.target.value)}
          required
        />
      </label>
      <div className="routine-cadence">
        <label>
          Every
          <input type="number" min={1} max={unit === 'hours' ? 672 : unit === 'days' ? 28 : 4} value={every} onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))} />
        </label>
        <label>
          Unit
          <select value={unit} onChange={(e) => setUnit(e.target.value as keyof typeof units)}>
            {Object.keys(units).map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>
        <label>
          First run
          <input type="datetime-local" value={first} onChange={(e) => setFirst(e.target.value)} required />
        </label>
      </div>
      <Button variant="default" disabled={busy || !member || !instruction.trim() || !first}>
        Schedule for {agents.find((a) => a.id === member)?.name ?? 'agent'}
      </Button>
    </form>
  )
}

function NewRoutine({
  data,
  agents,
  personalThreads,
  chat,
  addAgent,
  act,
  busy,
  saved,
}: Pick<Props, 'agents' | 'personalThreads' | 'chat' | 'addAgent'> & {
  data: Overview
  act: Action
  busy: boolean
  saved: (id: string) => void
}) {
  const [kind, setKind] = useState<Preset | 'chat' | 'task'>('task')
  const [member, setMember] = useState<string>(agents[0]?.id ?? '')
  const [request, setRequest] = useState('')
  const key = useRef(crypto.randomUUID())
  const thread = personalThreads.find((t) => t.owner === member)?.id
  return (
    <section className="routine-create" aria-label="New routine">
      {!agents.length ? (
        <>
          <p>Add an agent to run this Pack’s first routine.</p>
          <Button onClick={addAgent}>Add agent</Button>
        </>
      ) : (
        <>
          <label>
            Routine type
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              <option value="task">Scheduled task</option>
              <option value="chat">Ask an agent</option>
              {presets
                .filter((k) => !data.presets[k].routine)
                .map((k) => (
                  <option key={k} value={k}>
                    {routineTitles[k]}
                  </option>
                ))}
            </select>
          </label>
          {kind === 'task' ? (
            <TaskRoutineForm agents={agents} act={act} busy={busy} saved={saved} />
          ) : kind === 'chat' ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (
                  thread &&
                  request.trim() &&
                  (await act('message', {
                    thread,
                    text: request.trim(),
                    key: key.current,
                  }))
                )
                  chat(thread)
              }}
            >
              <label>
                Agent
                <select
                  value={member}
                  onChange={(e) => {
                    setMember(e.target.value)
                    key.current = crypto.randomUUID()
                  }}
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                What should happen, and when?
                <textarea
                  value={request}
                  placeholder="Send me a different joke every five minutes for an hour."
                  onChange={(e) => {
                    setRequest(e.target.value)
                    key.current = crypto.randomUUID()
                  }}
                  required
                />
              </label>
              <Button
                variant="default"
                disabled={busy || !thread || !request.trim()}
              >
                Send to {agents.find((a) => a.id === member)?.name ?? 'agent'}
              </Button>
            </form>
          ) : (
            <>
              <p>{presetDescriptions[kind]}</p>
              <ScheduleForm
                key={kind}
                kind={kind}
                agents={agents}
                act={act}
                busy={busy}
                saved={() => saved(kind)}
              />
            </>
          )}
        </>
      )}
    </section>
  )
}
