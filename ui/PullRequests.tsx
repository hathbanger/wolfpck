import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  GitMerge,
  LoaderCircle,
  Plus,
  Search,
} from 'lucide-react'
import type { BoardRow, pullRequestBoard, pullRequestDetail } from '../runtime/pr-board'
import type { PrAction, PrGroup } from '../runtime/pr-next'
import type { PressFix, PressRefusal } from '../runtime/pr-refusals'
import { api, type Row } from './cards'
import { Button } from './Button'
import { displayTime } from './display-time'
import type { Action } from './Routines'
import { startVisibleInterval } from './visible-interval'
import { AddPullRequest, WatchDetails, WatchPolling } from './WatchDetails'
import './pull-requests.css'

type Board = ReturnType<typeof pullRequestBoard>
type Detail = NonNullable<ReturnType<typeof pullRequestDetail>>
type Section = PrGroup | 'again'
type Blocked = { reason: string; fix: PressFix; ids: string[] }
type Bulk = { ids: string[]; title: string; action: PrAction; failed: string[]; blocked: Blocked[]; sending: boolean }
type Press = {
  section: Section
  action: PrAction
  state: 'working' | 'sent' | 'failed'
  text: string
  at: number
  together?: boolean
  fix?: PressFix
}

const sections: { id: Section; title: string; shown: number }[] = [
  { id: 'you', title: 'Needs you', shown: 20 },
  { id: 'fixing', title: 'Being fixed', shown: 6 },
  { id: 'again', title: 'Not fixed yet', shown: 6 },
  { id: 'waiting', title: 'Waiting on checks or reviewers', shown: 6 },
  { id: 'ready', title: 'Ready to merge', shown: 12 },
  { id: 'done', title: 'Recently landed', shown: 5 },
]
const actions: Record<PrAction, { label: string; working: string; sent: string }> = {
  answer: { label: 'Answer', working: 'Sending your answer', sent: 'Answer sent' },
  approve_run: { label: 'Approve run', working: 'Approving the run on GitHub', sent: 'Run approved' },
  merge: { label: 'Merge', working: 'Asking GitHub to merge', sent: 'Merge requested' },
  fix: { label: 'Fix it', working: 'Handing it to an agent', sent: 'Fix started' },
  retry: { label: 'Fix now', working: 'Handing it to an agent', sent: 'Fix started' },
  override: { label: 'Fix anyway', working: 'Handing it to an agent', sent: 'Fix started' },
  resume: { label: 'Resume', working: 'Resuming', sent: 'Following again' },
}
const strategies: Record<string, string> = {
  repair: 'Repair',
  compare: 'Compared with the target branch',
  formatter: 'Fixed formatting',
  behavior_review: 'Checked behavior',
  scope_review: 'Reviewed the whole change',
  sort: 'Found out why the last repair stopped',
  verify_dependency: 'Checked what it is waiting for',
}
const outcomes: Record<string, string> = {
  queued: 'Queued',
  running: 'Working now',
  cancelled: 'Stopped',
  blocked: 'Blocked',
  failed: 'Failed',
  interrupted: 'Interrupted',
}

const together: Partial<Record<PrAction, { button: string }>> = {
  fix: { button: 'Fix all' },
  retry: { button: 'Fix all' },
  resume: { button: 'Resume all' },
}
const worthTogether = 3

const sectionOf = ({ group, action }: BoardRow['next']): Section =>
  group === 'waiting' && action === 'retry' ? 'again' : group
const fixLabel = (fix: PressFix) => (fix.kind === 'homebase' ? 'Choose project folder' : 'Allow and try again')

class Refused extends Error {
  fix?: PressFix
  constructor({ reason, fix }: PressRefusal) {
    super(reason)
    this.fix = fix
  }
}

const moved = 'This pull request changed a moment ago. Look at where it stands now, then press again.'
const reason = (error: unknown) => String(error).replace(/^.*?Error: (?:Error: )?/, '')
const repoName = (repository: string) => repository.split('/').pop()!

async function advance(pack: string, act: PrAction, rows: BoardRow[]) {
  const { failed }: { failed: ({ id: string } & PressRefusal)[] } = await api.command('advancePullRequests', {
    pack,
    act,
    items: rows.map((row) => ({ id: row.id, revision: row.controlRevision })),
  })
  return failed
}

async function press(pack: string, row: BoardRow, answer?: string): Promise<string | undefined> {
  const advanceRow = async (act: PrAction) => {
    const [failed] = await advance(pack, act, [row])
    if (failed) throw new Refused(failed)
  }
  const explained = async (command: string, args: Row) => {
    const { result, refused } = await api.command(command, { pack, explain: true, ...args })
    if (refused) throw new Refused(refused)
    if (result === false) throw Error(moved)
    return result
  }
  switch (row.next.action) {
    case 'answer':
      await api.command('answerInput', { pack, id: row.question!.id, version: row.question!.version, answer })
      return
    case 'approve_run':
      return (await explained('approvePullRequestRun', { id: row.id, revision: row.mergeRevision, ...row.approval }))
        .detail
    case 'merge':
      if (!row.followed) await advanceRow('fix')
      await explained('setPullRequestWatchMerge', { id: row.id, revision: row.mergeRevision, enabled: true })
      return
    default:
      await advanceRow(row.next.action!)
  }
}

async function allow(pack: string, fix: PressFix) {
  if (fix.kind !== 'allow') return
  for (const item of fix.switches) await api.command('toolkitAccess', { pack, ...item, enabled: true })
}

function StatusIcon({ group, press }: { group: PrGroup; press?: Press }) {
  if (press?.state === 'failed') return <CircleAlert size={16} />
  if (press?.state === 'working' || group === 'fixing') return <LoaderCircle size={16} className="pr-spin" />
  if (group === 'you') return <CircleAlert size={16} />
  if (group === 'ready') return <Check size={16} />
  if (group === 'done') return <GitMerge size={16} />
  return <CircleDot size={16} />
}

function PullRequestDetail({ pack, row, stamp, act }: { pack: string; row: BoardRow; stamp: Board; act: Action }) {
  const [detail, setDetail] = useState<Detail>()
  const [problem, setProblem] = useState('')
  const [all, setAll] = useState(false)
  useEffect(() => {
    let live = true
    api
      .command('pullRequestBoard', { pack, id: row.id })
      .then((result) => {
        if (!live) return
        setDetail(result ?? undefined)
        setProblem('')
      })
      .catch(() => live && setProblem('Could not load the checks and reviews. Retrying shortly.'))
    return () => {
      live = false
    }
  }, [pack, row.id, stamp])
  if (!detail) return <p role="status">{problem || 'Loading…'}</p>
  const open = (url: string) =>
    void api.command('openEvidenceLink', { url }).catch((error) => setProblem(reason(error)))
  const link = (text: string, url?: string) =>
    url ? (
      <button type="button" className="pr-link" onClick={() => open(url)}>
        {text}
      </button>
    ) : (
      <span>{text}</span>
    )
  const passed = detail.checks.filter((check) => check.result === 'passed')
  const listed = all ? detail.checks : detail.checks.filter((check) => check.result !== 'passed')
  return (
    <>
      {problem && <p role="alert">{problem}</p>}
      <section aria-label="Checks">
        <h4>Checks</h4>
        {!detail.checks.length && <p>No checks have reported yet.</p>}
        <ul>
          {listed.map((check) => (
            <li key={check.name} data-result={check.result}>
              {link(check.name, check.url)}
              <small>
                {check.result === 'failed' ? 'Failed' : check.result === 'pending' ? 'Running' : 'Passed'}
                {check.steps.length > 0 && ' at ' + check.steps.join(', ')}
                {!check.required && check.result !== 'passed' && ' · optional'}
              </small>
            </li>
          ))}
        </ul>
        {passed.length > 0 && (
          <button type="button" className="pr-more" onClick={() => setAll(!all)}>
            {all ? 'Hide passed checks' : passed.length + ' passed'}
          </button>
        )}
      </section>
      {(detail.threads.length > 0 || !!detail.openThreads) && (
        <section aria-label="Open review comments">
          <h4>Open review comments</h4>
          <ul>
            {detail.threads.map((thread, i) => (
              <li key={thread.url ?? i}>
                {link(thread.path, thread.url)}
                {thread.waitsOn && <small>Needs a repository maintainer</small>}
              </li>
            ))}
          </ul>
          {detail.openThreads! > detail.threads.length && (
            <p>{detail.openThreads! - detail.threads.length} more on GitHub.</p>
          )}
        </section>
      )}
      {detail.attempts.length > 0 && (
        <section aria-label="What was tried">
          <h4>What was tried</h4>
          <ul>
            {detail.attempts.map((attempt, i) => (
              <li key={i}>
                <span>
                  {strategies[attempt.strategy] ?? 'Repair'}
                  {attempt.agent && ' · ' + attempt.agent}
                  {outcomes[attempt.state] && ' · ' + outcomes[attempt.state]}
                </span>
                {(attempt.note || attempt.dependency) && <small>{attempt.note ?? attempt.dependency}</small>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {detail.followers.length > 0 && (
        <section aria-label="Also following">
          <h4>Also following</h4>
          <ul>
            {detail.followers.map((follower) => (
              <li key={follower.thread}>
                <span>{follower.name}</span>
                <button
                  type="button"
                  className="pr-more"
                  onClick={() =>
                    void act(
                      'unfollowPullRequest',
                      { id: row.id, thread: follower.thread },
                      follower.name + ' no longer follows this pull request.',
                    )
                  }
                >
                  Stop following
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

export function PullRequests({
  pack,
  agents,
  chat,
  chooseProject,
  initial,
}: {
  pack: string
  agents: Row[]
  chat: (thread: string) => void
  chooseProject: () => void
  initial?: string
}) {
  const [board, setBoard] = useState<Board>()
  const [loadError, setLoadError] = useState('')
  const [presses, setPresses] = useState<Record<string, Press>>({})
  const [bulks, setBulks] = useState<Partial<Record<Section, Bulk>>>({})
  const [notices, setNotices] = useState<Record<string, { text: string; bad?: boolean }>>({})
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(initial)
  const [answering, setAnswering] = useState<string>()
  const [answer, setAnswer] = useState('')
  const [find, setFind] = useState('')
  const [repo, setRepo] = useState('')
  const [expanded, setExpanded] = useState<Section[]>([])
  const [adding, setAdding] = useState(false)
  const version = useRef(0)
  const mounted = useRef(true)
  const scrolled = useRef(false)

  const refresh = useCallback(async () => {
    const request = ++version.current
    try {
      const next: Board = await api.command('pullRequestBoard', { pack })
      if (request !== version.current) return
      setBoard(next)
      setLoadError('')
    } catch {
      if (request === version.current) setLoadError('Could not load pull requests. Retrying shortly.')
    }
  }, [pack])
  const following =
    Object.keys(bulks).length > 0 ||
    Object.values(presses).some((item) => item.state === 'sent' && Date.now() - item.at < 180_000)
  useEffect(() => {
    mounted.current = true
    void refresh()
    const stop = startVisibleInterval(refresh, following ? 4000 : 10_000, { pack })
    return () => {
      mounted.current = false
      stop()
      ++version.current
    }
  }, [refresh, pack, following])
  useEffect(() => {
    if (!board || !initial || scrolled.current) return
    scrolled.current = true
    document.getElementById('pull-' + initial)?.scrollIntoView({ block: 'nearest' })
  }, [board, initial])

  async function start(row: BoardRow, text?: string, fix?: PressFix) {
    const action = row.next.action!
    const mark = (state: Press['state'], message: string, next?: PressFix) =>
      setPresses((all) => ({
        ...all,
        [row.id]: {
          section: all[row.id]?.section ?? sectionOf(row.next),
          action,
          state,
          text: message,
          at: Date.now(),
          fix: next,
        },
      }))
    mark('working', actions[action].working)
    setAnswering(undefined)
    try {
      if (fix) await allow(pack, fix)
      const detail = await press(pack, row, text)
      if (!mounted.current) return
      setAnswer('')
      await refresh()
      mark('sent', detail || actions[action].sent)
    } catch (error) {
      if (!mounted.current) return
      await refresh()
      mark('failed', reason(error), error instanceof Refused ? error.fix : undefined)
    }
  }

  async function startAll(section: Section, action: PrAction, title: string, rows: BoardRow[], fix?: PressFix) {
    const ids = rows.map((row) => row.id)
    const previous = fix ? bulks[section] : undefined
    const base: Bulk = {
      ids: [...new Set([...(previous?.ids ?? []), ...ids])],
      title,
      action,
      failed: previous?.failed ?? [],
      blocked: (previous?.blocked ?? []).filter((item) => !item.ids.some((id) => ids.includes(id))),
      sending: false,
    }
    const set = (bulk: Partial<Bulk>) => setBulks((all) => ({ ...all, [section]: { ...base, ...bulk } }))
    set({ sending: true })
    let failed: ({ id: string } & PressRefusal)[]
    try {
      if (fix) await allow(pack, fix)
      failed = await advance(pack, action, rows)
    } catch (error) {
      failed = ids.map((id) => ({ id, reason: reason(error) }))
    }
    if (!mounted.current) return
    await refresh()
    const blocked = new Map<string, Blocked>()
    const alone: typeof failed = []
    for (const item of failed) {
      if (!item.fix) {
        alone.push(item)
        continue
      }
      const key = JSON.stringify(item.fix)
      const same = blocked.get(key) ?? { reason: item.reason, fix: item.fix, ids: [] }
      same.ids.push(item.id)
      blocked.set(key, same)
    }
    setPresses((all) => ({
      ...all,
      ...Object.fromEntries(
        alone.map(({ id, reason: text }) => [
          id,
          { section, action, state: 'failed' as const, text, at: Date.now(), together: true },
        ]),
      ),
    }))
    set({ failed: [...base.failed, ...alone.map((item) => item.id)], blocked: [...base.blocked, ...blocked.values()] })
  }

  function bulkLine(bulk: Bulk) {
    if (bulk.sending) return 'Starting…'
    const held = [...bulk.failed, ...bulk.blocked.flatMap((item) => item.ids)]
    const rows = bulk.ids.filter((id) => !held.includes(id)).map((id) => board!.rows.find((row) => row.id === id))
    const working = rows.filter((row) => row?.repair === 'running').length
    const waiting = rows.filter((row) => row?.repair === 'queued').length
    const rest = rows.length - working - waiting
    return (
      [
        working && working + ' being worked on now',
        waiting && waiting + ' waiting their turn',
        rest && rest + ' done with this try',
        held.length && held.length + ' could not start',
      ]
        .filter(Boolean)
        .join(', ') + '.'
    )
  }

  const act =
    (id: string): Action =>
    async (command, args, confirmation) => {
      setBusy(true)
      const say = (text: string, bad = false) =>
        mounted.current && setNotices((all) => ({ ...all, [id]: { text, bad } }))
      try {
        const result = await api.command(command, { pack, ...args })
        await refresh()
        if (result === false) throw Error(moved)
        if (confirmation) say(typeof confirmation === 'string' ? confirmation : confirmation(result))
        return true
      } catch (error) {
        say(reason(error), true)
        return false
      } finally {
        if (mounted.current) setBusy(false)
      }
    }

  const repos = useMemo(() => [...new Set(board?.rows.map((row) => row.repository))].sort(), [board])
  const wanted = find.trim().toLowerCase()
  const matches = useMemo(
    () =>
      (board?.rows ?? []).filter(
        (row) =>
          (!repo || row.repository === repo) &&
          (!wanted || `${row.title} #${row.number} ${row.repository} ${row.agent}`.toLowerCase().includes(wanted)),
      ),
    [board, repo, wanted],
  )
  const placed = (row: BoardRow) => presses[row.id]?.section ?? sectionOf(row.next)

  function renderRow(row: BoardRow) {
    const pressed = presses[row.id]
    const { group, line, action } = row.next
    const isOpen = open === row.id
    const fix = pressed?.state === 'failed' ? pressed.fix : undefined
    const offered = action && pressed?.state !== 'working' && !(pressed?.state === 'sent' && pressed.action === action)
    const settled = pressed && pressed.state !== 'working'
    const notice = notices[row.id]
    return (
      <li key={row.id} id={'pull-' + row.id} data-group={group} data-press={pressed?.state}>
        <div className="pr-row" data-long={row.title.length > 40 || undefined}>
          <span className="pr-status" aria-hidden="true">
            <StatusIcon group={group} press={pressed} />
          </span>
          <button
            type="button"
            className="pr-open"
            aria-expanded={isOpen}
            aria-label={`#${row.number} ${row.title}`}
            aria-describedby={'pull-line-' + row.id}
            onClick={() => setOpen(isOpen ? undefined : row.id)}
          >
            <strong title={row.title}>{row.title}</strong>
            <span id={'pull-line-' + row.id} className="pr-line">
              {pressed?.state === 'failed' ? pressed.text : pressed ? pressed.text : line}
              {!pressed &&
                action === 'merge' &&
                !row.followed &&
                `. ${row.agent} will also fix problems until it lands`}
            </span>
            <small>
              {repoName(row.repository)} #{row.number} · {row.agent}
              {settled ? ' · ' + line : group === 'done' ? ' · ' + displayTime(row.checked) : ''}
            </small>
          </button>
          {row.link && !pressed && (
            <Button asChild>
              <a
                href={row.link.url}
                onClick={(event) => {
                  event.preventDefault()
                  void api
                    .command('openEvidenceLink', { url: row.link!.url })
                    .catch((error) => setNotices((all) => ({ ...all, [row.id]: { text: reason(error), bad: true } })))
                }}
              >
                {row.link.label} ↗
              </a>
            </Button>
          )}
          {offered && (
            <Button
              variant={group === 'you' || group === 'ready' ? 'default' : 'outline'}
              disabled={board!.paused && action !== 'answer'}
              aria-expanded={action === 'answer' ? answering === row.id : undefined}
              aria-label={`${fix ? fixLabel(fix) : actions[action].label} #${row.number}`}
              onClick={() => {
                if (fix?.kind === 'homebase') return chooseProject()
                if (action !== 'answer') return void start(row, undefined, fix)
                setAnswering(answering === row.id ? undefined : row.id)
                setAnswer('')
              }}
            >
              {fix ? fixLabel(fix) : actions[action].label}
            </Button>
          )}
          <span className="pr-chevron" aria-hidden="true">
            {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </span>
        </div>
        {answering === row.id && row.question && (
          <form
            className="pr-answer"
            onSubmit={(event) => {
              event.preventDefault()
              if (answer.trim()) void start(row, answer.trim())
            }}
          >
            <label>
              <span>{row.question.text}</span>
              <textarea
                autoFocus
                required
                maxLength={2000}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </label>
            <Button variant="default" disabled={!answer.trim()}>
              Send answer
            </Button>
          </form>
        )}
        {isOpen && (
          <section className="routine-detail pr-detail" aria-label={`#${row.number} details`}>
            {notice && <p role={notice.bad ? 'alert' : 'status'}>{notice.text}</p>}
            <PullRequestDetail pack={pack} row={row} stamp={board!} act={act(row.id)} />
            <WatchDetails
              pack={pack}
              item={{
                past: !['watching', 'paused'].includes(row.status),
                record: { ...row, name: row.agent },
              }}
              act={act(row.id)}
              busy={busy}
              chat={chat}
              paused={board!.paused}
              loaded={board!}
            />
          </section>
        )}
      </li>
    )
  }

  return (
    <section className="pr-page" aria-label="Pull requests">
      <div className="pr-tools">
        <label className="pr-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            aria-label="Find a pull request"
            placeholder="Find by title, number or agent"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        </label>
        {repos.length > 1 && (
          <select aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)}>
            <option value="">All repositories</option>
            {repos.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <Button aria-expanded={adding} disabled={!agents.length} onClick={() => setAdding(!adding)}>
          <Plus size={14} /> Add
        </Button>
      </div>
      {adding && (
        <div className="routine-create">
          {notices.add && <p role={notices.add.bad ? 'alert' : 'status'}>{notices.add.text}</p>}
          <AddPullRequest agents={agents} act={act('add')} busy={busy} saved={() => setAdding(false)} />
        </div>
      )}
      {loadError && <p role="alert">{loadError}</p>}
      {!board && !loadError && <p role="status">Loading pull requests…</p>}
      {board?.paused && <p role="status">This Pack is paused, so nothing here moves until you resume it in Tasks.</p>}
      {board && (
        <nav className="pr-summary" aria-label="Summary">
          {(
            [
              ['you', (n: number) => (n === 1 ? '1 needs you' : (n || 'Nothing') + (n ? ' need you' : ' needs you'))],
              ['fixing', (n: number) => n + ' being fixed'],
              ['ready', (n: number) => n + ' ready to merge'],
            ] as const
          ).map(([id, words]) => {
            const count = board.rows.filter((row) => row.next.group === id).length
            return (
              <button
                key={id}
                type="button"
                disabled={!count}
                onClick={() =>
                  document.getElementById('pulls-' + id)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                }
              >
                {words(count)}
              </button>
            )
          })}
        </nav>
      )}
      {board &&
        sections.map(({ id, title, shown }) => {
          const here = matches.filter((row) => placed(row) === id)
          const refused = (row: BoardRow) => presses[row.id]?.together && presses[row.id].state === 'failed'
          const rows = [...here.filter(refused), ...here.filter((row) => !refused(row))]
          const count = matches.filter((row) => sectionOf(row.next) === id).length
          const bulk = bulks[id]
          if (!rows.length && !bulk && id !== 'you') return null
          const held = new Set(bulk?.blocked.flatMap((item) => item.ids))
          const alike = new Map<string, BoardRow[]>()
          for (const row of rows)
            if (
              row.next.action &&
              together[row.next.action] &&
              row.controlRevision &&
              !presses[row.id] &&
              !held.has(row.id)
            ) {
              const key = row.next.action + ' ' + (row.problem ?? row.next.line)
              alike.set(key, [...(alike.get(key) ?? []), row])
            }
          const full = !!wanted || expanded.includes(id)
          const visible = full ? rows : rows.filter((row, i) => i < shown || row.id === open || presses[row.id])
          return (
            <section key={id} id={'pulls-' + id} className="pr-group" aria-label={title}>
              <h3>
                {title} <small>{count}</small>
              </h3>
              {bulk && (
                <div className="pr-bulk" role="status">
                  <span>
                    <strong>{bulk.title}</strong> · {bulkLine(bulk)}
                  </span>
                  {!bulk.sending && (
                    <button
                      type="button"
                      className="pr-more"
                      onClick={() => setBulks(({ [id]: _, ...others }) => others)}
                    >
                      Hide
                    </button>
                  )}
                </div>
              )}
              {bulk?.blocked.map((item) => {
                const stuck = item.ids.flatMap((rowId) => board.rows.find((row) => row.id === rowId) ?? [])
                return (
                  <div key={JSON.stringify(item.fix)} className="pr-bulk" role="alert">
                    <span>
                      <strong>{item.reason}</strong> · {stuck.length} pull request{stuck.length === 1 ? '' : 's'}
                    </span>
                    <Button
                      variant="default"
                      disabled={board.paused || bulk.sending}
                      onClick={() =>
                        item.fix.kind === 'homebase'
                          ? chooseProject()
                          : void startAll(id, bulk.action, bulk.title, stuck, item.fix)
                      }
                    >
                      {fixLabel(item.fix)}
                    </Button>
                  </div>
                )
              })}
              {[...alike.values()]
                .filter((same) => same.length >= worthTogether)
                .sort((a, b) => b.length - a.length)
                .map((same) => {
                  const { action } = same[0].next
                  const line = same[0].problem ?? same[0].next.line
                  return (
                    <div key={action! + line} className="pr-bulk">
                      <span>
                        <strong>{line}</strong> · {same.length} pull requests
                      </span>
                      <Button
                        disabled={board.paused || bulk?.sending}
                        aria-label={`${together[action!]!.button} ${same.length}: ${line}`}
                        onClick={() => void startAll(id, action!, line, same)}
                      >
                        {together[action!]!.button} {same.length}
                      </Button>
                    </div>
                  )
                })}
              {!rows.length && id !== 'you' ? null : !rows.length ? (
                <p className="pr-clear">
                  {wanted || repo ? 'Nothing that matches needs you.' : 'Nothing needs you right now.'}
                </p>
              ) : (
                <ul className="pr-list">{visible.map(renderRow)}</ul>
              )}
              {!wanted && rows.length > shown && (
                <button
                  type="button"
                  className="pr-more"
                  onClick={() => setExpanded(full ? expanded.filter((item) => item !== id) : [...expanded, id])}
                >
                  {full ? 'Show fewer' : `Show all ${rows.length}`}
                </button>
              )}
            </section>
          )
        })}
      {board && <WatchPolling minutes={board.pollMinutes} act={act('polling')} busy={busy} />}
      {notices.polling && <p role={notices.polling.bad ? 'alert' : 'status'}>{notices.polling.text}</p>}
    </section>
  )
}
