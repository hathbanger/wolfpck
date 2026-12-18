import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { agentPrincipal, invoke } from './toolkit/host.ts'
import type { Row } from './toolkit/contracts.ts'
import { externalEvidenceUrl } from './toolkit/evidence-url.ts'

import {
  githubRoutine,
  routineKind,
  routineTitles,
  sentryRoutine,
} from './routine-kinds.ts'
import { checkGithubQueue } from './github-triage.ts'
import { temporaryGithubRead } from './apps/github-read.ts'
import { checkSentryOutcomes } from './sentry-outcome-watch.ts'

export const routineTitle = routineTitles[sentryRoutine]
const config = z.object({
  routine: routineKind,
  member: z.uuid(),
  clock: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  zone: z.string().min(1).max(80),
  weekdays: z.boolean().default(true),
  hourly: z.boolean().default(false),
})
const dayMs = 86400000
const minuteMs = 60_000
const hourMs = 60 * minuteMs
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)

// Find the actual instants matching each candidate wall time. Skipped wall
// times have no match; a repeated time uses its first occurrence.
export function occurrence(
  from: number,
  clock: string,
  zone: string,
  weekdays: boolean,
  direction: 1 | -1 = 1,
) {
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const wall = (ms: number) =>
    fmt.format(ms).replace(',', '').replace(/\s+/g, ' ')
  const localDay = Date.parse(wall(from).slice(0, 10) + 'T00:00:00Z')
  for (let i = 0; i < 10; i++) {
    const day = localDay + i * direction * dayMs,
      dow = new Date(day).getUTCDay()
    if (weekdays && (dow === 0 || dow === 6)) continue
    const wanted = isoDate(day) + ' ' + clock,
      anchor = Date.parse(wanted.replace(' ', 'T') + ':00Z')
    const offsets = new Set(
      [-dayMs, 0, dayMs].map(
        (delta) =>
          Date.parse(wall(anchor + delta).replace(' ', 'T') + ':00Z') -
          anchor -
          delta,
      ),
    )
    const found = [...offsets]
      .map((offset) => anchor - offset)
      .filter((ms) => wall(ms) === wanted)
      .sort((a, b) => a - b)[0]
    if (found !== undefined && (direction === 1 ? found > from : found <= from))
      return found
  }
  throw Error('Choose a valid local time and IANA time zone.')
}

function firstHourlySlot(now: number, clock: string, zone: string) {
  const minute = Number(clock.slice(3))
  const local = new Intl.DateTimeFormat('en', {timeZone: zone, hour:'numeric', minute:'2-digit'})
  const start = (Math.floor(now / minuteMs) + 1) * minuteMs
  for (let at = start; at < start + 2 * hourMs; at += minuteMs) {
    if (Number(local.formatToParts(at).find(part => part.type === 'minute')?.value) === minute)
      return at
  }
  throw Error('Choose a valid hourly schedule.')
}

function presetSlot(r: Row, now: number, direction: 1 | -1 = 1) {
  if (!r.hourly) return occurrence(now, r.clock, r.zone, !!r.weekdays, direction)
  // Keep the original hour grid through restarts, ticks delayed by sleep, and DST.
  const elapsed = Math.floor((now - r.next_at) / hourMs)
  return r.next_at + (elapsed + (direction === 1 ? 1 : 0)) * hourMs
}
// A quiet successful check can resolve an earlier alert without posting a message.
// Use completion evidence from the same routine and conversation.
const receipts = `select r.rowid sequence,r.task,r.routine,r.finished,r.scheduled,r.occurrence,r.outcome,r.summary,r.complete,r.coalesced_through,t.state,t.thread,
  case when r.outcome='failed' then min(case when coalesce(r.complete,r.outcome in ('checked','attention'))=1 then r.finished end)
  over (partition by r.routine,t.thread order by r.rowid rows between 1 following and unbounded following) end recoveredAt
  from routine_runs r join tasks t on t.id=r.task `

// Retry a failed scheduled provider read without moving the owner's daily schedule.
// The occurrence key preserves the attempt across restarts and competing ticks.
function nextReadRetry(run: Row | undefined) {
  if (run?.outcome !== 'failed' || !run.finished) return
  const match = /^retry\/(\d+)\/([1-9]\d*)$/.exec(run.occurrence)
  if (!match && !/^scheduled\/\d+$/.test(run.occurrence)) return
  const attempt = match ? Number(match[2]) : 0
  const delay = [1, 5, 15][attempt] ?? 60
  const message = String(run.summary)
  const transient = message.startsWith('github.issues — ') && temporaryGithubRead(message.slice('github.issues — '.length)) ||
    message.startsWith('sentry.issues — Could not read Sentry issues.') || message === 'sentry.issues — Sentry connection interrupted.'
  if (!transient) return
  return { at: run.finished + delay * 60000, key: 'retry/' + (match?.[1] ?? run.scheduled) + '/' + (attempt + 1) }
}

export function routineChatState(p: Pack) {
  const notices = p.rows(
    `select task,thread,routine,outcome,summary,recoveredAt from (${receipts})
    where outcome in ('attention','failed') and thread in (select id from active_threads)`,
  )
  const retries = p.rows(`select x.*,t.thread,t.state,r.next_at from routines r join routine_runs x on x.rowid=(
    select max(rowid) from routine_runs where routine=r.id and revision=r.revision)
    join tasks t on t.id=x.task,pack where r.enabled=1 and pack.paused=0`)
  for (const run of retries) {
    const next = nextReadRetry(run)
    const retrying = run.occurrence.startsWith('retry/') && ['queued','running'].includes(run.state)
    if (!next && !retrying) continue
    for (const notice of notices) {
      if (notice.outcome !== 'failed' || notice.recoveredAt || notice.thread !== run.thread || notice.routine !== run.routine) continue
      if (retrying) notice.retryState = run.state
      else if (next) notice.retryAt = Math.min(next.at,run.next_at)
    }
  }
  const target = p.rows(
    "select target from kit_integrations where tool='sentry.issues' and not exists(select 1 from kit_disabled where tool='sentry.issues')",
  )[0]?.target
  return {
    notices: Object.fromEntries(notices.map((row) => [row.task, row])),
    dashboard: externalEvidenceUrl(target) ? target : null,
  }
}
export function routineState(p: Pack, kind?: unknown) {
  const id = routineKind.parse(kind)
  const routine =
    p.rows(
      'select r.*,a.name,exists(select 1 from active_agents where id=r.member) available from routines r join agents a on a.id=r.member where r.id=?',
      id,
    )[0] ?? null
  const runs = p.rows(
    `select * from (${receipts}) where routine=? order by sequence desc limit 12`,
    id,
  )
  return { routine, runs }
}
export function saveRoutine(p: Pack, input: unknown, now = Date.now()) {
  const a = config.parse(input)
  const weekdays = !a.hourly && a.weekdays
  if (!p.rows('select id from active_agents where id=?', a.member).length)
    throw Error('Select an active agent from this Pack.')
  let next: number
  try {
    next = a.hourly
      ? firstHourlySlot(now, a.clock, a.zone)
      : occurrence(now, a.clock, a.zone, weekdays)
  } catch {
    throw Error(
      'Choose a valid clock time and IANA time zone, such as America/Mazatlan.',
    )
  }
  const id = a.routine
  const old = routineState(p, id).routine
  if (
    old &&
    old.member === a.member &&
    old.clock === a.clock &&
    old.zone === a.zone &&
    !!old.weekdays === weekdays &&
    !!old.hourly === a.hourly
  )
    return routineState(p, id)
  p.run(
    'insert into routines(id,member,clock,zone,weekdays,enabled,next_at,revision,hourly) values(?,?,?,?,?,1,?,1,?) on conflict(id) do update set member=excluded.member,clock=excluded.clock,zone=excluded.zone,weekdays=excluded.weekdays,hourly=excluded.hourly,next_at=excluded.next_at,revision=revision+1',
    id,
    a.member,
    a.clock,
    a.zone,
    +weekdays,
    next,
    +a.hourly,
  )
  return routineState(p, id)
}
export function pauseRoutine(
  p: Pack,
  pause: boolean,
  now = Date.now(),
  kind?: unknown,
) {
  const id = routineKind.parse(kind)
  const r = p.one('select * from routines where id=?', id)
  p.run(
    'update routines set enabled=?,next_at=? where id=?',
    +!pause,
    presetSlot(r, now),
    id,
  )
  return routineState(p, id)
}
export function dispatchRoutine(
  p: Pack,
  now = Date.now(),
  manual?: string,
  kind?: unknown,
) {
  const id = routineKind.parse(kind)
  const latest = (revision: number) => p.rows('select * from routine_runs where routine=? and revision=? order by rowid desc limit 1',id,revision)[0]
  if (!manual) {
    const r = p.rows('select r.next_at,r.revision from routines r,pack where r.id=? and r.enabled=1 and pack.paused=0',id)[0]
    if (!r || (r.next_at > now && (nextReadRetry(latest(r.revision))?.at ?? Infinity) > now)) return
  }
  return p.tx(() => {
    const r = p.rows(
      'select r.* from routines r,pack where r.id=? and pack.paused=0', id,
    )[0]
    if (!r) {
      if (manual) throw Error('Resume the Pack before running this check.')
      return
    }
    if (!manual && !r.enabled) return
    const scheduledDue = !manual && r.next_at <= now
    let retry: ReturnType<typeof nextReadRetry>
    if (!manual && !scheduledDue) {
      retry = nextReadRetry(latest(r.revision))
      if (!retry || retry.at > now) return
    }
    const scheduled = scheduledDue ? presetSlot(r, now, -1) : now
    const key = manual
      ? 'manual/' + z.uuid().parse(manual)
      : retry?.key ?? 'scheduled/' + scheduled
    if (scheduledDue)
      p.run(
        'update routines set next_at=? where id=?',
        presetSlot(r, now),
        id,
      )
    const previous = p.rows(
      'select task from routine_runs where routine=? and occurrence=?',
      id,
      key,
    )[0]
    if (previous) return previous.task as string
    const active = p.rows(
      "select t.id from routine_runs x join tasks t on x.task=t.id where x.routine=? and t.state in ('running','queued')",
      id,
    )[0]
    if (active) {
      if (scheduledDue && r.hourly)
        p.run('update routine_runs set coalesced_through=? where task=?', scheduled, active.id)
      return active.id as string
    }
    const thread = p.rows(
      'select h.id,h.root from app_threads h where owner=? and peer is null and id not in(select id from groups) limit 1',
      r.member,
    )[0]
    if (!thread) {
      if (manual) throw Error('Select an active agent for this routine.')
      return
    }
    const root = randomUUID()
    p.run(
      'insert into roots(id,objective,context_root) values(?,?,(select coalesce(context_root,id) from roots where id=?))',
      root,
      routineTitles[id],
      thread.root,
    )
    const task = p.task(root, r.member, thread.id, routineTitles[id])
    p.run(
      'insert into routine_runs(task,routine,occurrence,scheduled,revision) values(?,?,?,?,?)',
      task,
      id,
      key,
      scheduled,
      r.revision,
    )
    return task
  })
}
export function recoverRoutines(p: Pack) {
  p.run(
    "update tasks set state='queued' where state='interrupted' and id in(select x.task from routine_runs x join routines r on r.id=x.routine where x.outcome is null and r.enabled=1 and r.member=tasks.owner) and owner in(select id from active_agents) and root in(select id from roots where cancelled=0)",
  )
}
type Item = { title: string; url: string; detail: string; status?: string }
type Finding = { title: string; url: string; reason?: string }
const inactiveSentryStates = new Set(['resolved','resolvedInNextRelease','ignored','archived','muted'])
type Pull = {
  title: string
  url: string
  excerpt: string
  references?: string[]
}
function escapeMarkdown(text: string) {
  return text.replace(/[\r\n]/g, ' ').replace(/([\\`*_\[\]<>])/g, '\\$1')
}
export function matchPull(issue: Item, prs: Pull[]) {
  const short = issue.title.split(' · ')[0]
  const id = /^[\w-]+-[a-z0-9]+$/i.test(short)
    ? new RegExp('(?:^|[^a-z0-9_-])' + short + '(?:$|[^a-z0-9_-])', 'i')
    : undefined
  const issuePath = issue.url.replace(/\/$/, '')
  return prs.find((pr) => {
    const body = [pr.title, pr.excerpt, ...(pr.references ?? [])].join(' ')
    return (
      id?.test(body) ||
      (issuePath &&
        body
          .split(/[\s<>()\[\],]+/)
          .some((w) => w.replace(/[/.;!]+$/, '') === issuePath))
    )
  })
}
type RoutineCheck = {
  outcome: string
  summary: string
  message: string
  complete?: boolean
  body?: Row
  persist?: () => void
}
type Read = (
  tool: 'github.issues' | 'sentry.issues',
  input: Row,
) => Promise<Row>

async function enrichSentryFinding(url: string, get: Read, signal: AbortSignal) {
  try {
    const result = await get('sentry.issues', { issue: url })
    const canonical = url.replace(/\/$/, '')
    const exact = (result.items as Item[]).find(item => item.url.replace(/\/$/, '') === canonical)
    if (exact) return { inactive: inactiveSentryStates.has(exact.status ?? ''), reason: exact.detail }
  } catch {
    signal.throwIfAborted()
  }
  return { inactive:false, reason:'Exact issue details could not be read.' }
}

async function checkSentry(p: Pack, t: Row, get: Read, signal: AbortSignal): Promise<RoutineCheck> {
  const id = sentryRoutine
  let outcome = 'checked',
    summary = '',
    message = ''
  let digest:
    | {
        issues: Finding[]
        pulls: number
        limitation: string
      }
    | undefined
  const marks: { key: string; covered: boolean }[] = []
  const last = p.rows(
    "select max(x.finished) at from routine_runs x join tasks t on t.id=x.task where x.routine=? and t.owner=? and coalesce(x.complete,x.outcome in ('checked','attention'))=1",
    id,
    t.owner,
  )[0].at
  const days = last
    ? Math.max(1, Math.min(14, Math.ceil((Date.now() - last) / dayMs)))
    : undefined
  const sentry = await get('sentry.issues', {
    query: 'is:unresolved',
    limit: 50,
    ...(days ? { lookbackDays: days } : {}),
  })
  const issues = sentry.items as Item[]
  const prs = new Map<string, Pull>()
  const requested = new Set<string>()
  let cursor: string | undefined,
    repo = ''
  for (let page = 0; page < 20; page++) {
    if (cursor) requested.add(cursor)
    const result = await get('github.issues', {
      kind: 'pull_request',
      ...(cursor ? { cursor } : {}),
    })
    if (repo && result.repository !== repo) throw Error('The GitHub repository changed during the Sentry check.')
    repo = result.repository
    for (const pr of result.issues as Pull[]) prs.set(pr.url, pr)
    cursor = result.next
    if (!cursor || requested.has(cursor)) break
  }
  const scope = sentry.scope.split(' · ')[0] + '|' + repo
  const openPulls = [...prs.values()]
  const fresh: Finding[] = []
  let exactReads = 0, noLongerOpen = 0
  for (const issue of issues) {
    const key = createHash('sha256')
      .update(scope + '|' + (issue.url || issue.title.split(' · ')[0]))
      .digest('hex')
    const prior = p.rows(
      'select covered from routine_seen where routine=? and member=? and issue=?',
      id,
      t.owner,
      key,
    )[0]
    const covered = !!matchPull(issue, openPulls)
    // A matched PR is positive evidence even when pages are missing.
    // Only a complete comparison can establish the absence of a match.
    if (!covered && cursor) continue
    if (!covered && (!prior || prior.covered)) {
      const finding: Finding = { title:issue.title, url:issue.url }
      if (exactReads < 3 && externalEvidenceUrl(issue.url)) {
        exactReads++
        const detail = await enrichSentryFinding(issue.url, get, signal)
        if (detail.inactive) {
          noLongerOpen++
          continue
        }
        finding.reason = detail.reason
      }
      fresh.push(finding)
    }
    marks.push({ key, covered })
  }
  const coverage = prs.size + ' open PR' + (prs.size === 1 ? '' : 's')
  summary =
    (issues.length - noLongerOpen) +
    ' unresolved · ' +
    coverage +
    ' checked · ' +
    fresh.length +
    ' newly flagged.'
  const limitation = [
    cursor ? 'PR comparison limited to ' + prs.size + ' results. Checks without a match are still pending.' : '',
    issues.length >= 50 ? 'Sentry returned the 50-issue limit.' : '',
  ]
    .filter(Boolean)
    .join(' ')
  if (limitation) summary += ' ' + limitation
  if (noLongerOpen) summary += ' ' + noLongerOpen + (noLongerOpen === 1 ? ' issue no longer open' : ' issues no longer open') + ' on exact read.'
  if (fresh.length) {
    outcome = 'attention'
    digest = {
      issues: fresh,
      pulls: prs.size,
      limitation,
    }
    message =
      fresh.length +
      ' newly flagged Sentry issue' +
      (fresh.length === 1 ? ' has' : 's have') +
      ' no explicit reference in the ' +
      coverage +
      ' checked.\n\n' +
      fresh
        .slice(0, 3)
        .map((i) => {
          const label = escapeMarkdown(i.title)
          return '• ' + (i.url ? '[' + label + '](' + i.url + ')' : label)
        })
        .join('\n\n')
    if (fresh.length > 3)
      message += '\n\n' + (fresh.length - 3) + ' more in this check.'
    if (limitation) message += ' ' + limitation
  } else if (limitation) {
    outcome = 'partial'
    message = limitation + ' Check the provider for remaining items.'
  }
  return {
    outcome,
    summary,
    message,
    complete: !limitation,
    body: digest && { digest },
    persist() {
      for (const m of marks)
        p.run(
          'insert into routine_seen values(?,?,?,?,?) on conflict(routine,member,issue) do update set covered=excluded.covered,seen=excluded.seen',
          id,
          t.owner,
          m.key,
          +m.covered,
          Date.now(),
        )
      p.run('delete from routine_seen where seen<?', Date.now() - 90 * dayMs)
    },
  }
}

export async function runTriage(
  p: Pack,
  t: Row,
  signal: AbortSignal,
  read = invoke,
) {
  const id = routineKind.parse(
    p.one('select routine from routine_runs where task=?', t.id).routine,
  )
  const seg = randomUUID(),
    ch = p.one('select binding from threads where id=?', t.thread)
  p.run(
    'insert into segments values(?,?,?,?,NULL,NULL,NULL,?)',
    seg,
    t.thread,
    t.id,
    ch.binding,
    JSON.stringify({ routine: id }),
  )
  const c = agentPrincipal(p, t, seg)
  let check: RoutineCheck
  try {
    const get = async (tool: 'sentry.issues' | 'github.issues', input: Row) => {
      const listedAt = Date.now()
      const revision = tool === 'sentry.issues' && !input.issue
        ? p.rows("select revision from kit_integrations where tool='sentry.issues'")[0]?.revision : undefined
      const result = await read(p, c, tool, input, signal)
      if (result.outcome !== 'ok')
        throw Error(tool + ' — ' + (result.summary || result.outcome))
      const data = result.data as Row
      if (revision)
        await checkSentryOutcomes(p, revision, data.items, url => get('sentry.issues', { issue:url }), signal, listedAt)
      return data
    }
    if (id === githubRoutine) {
      const result = await checkGithubQueue(p, t.owner, (input) =>
        get('github.issues', input),
      )
      check = { ...result, body: { githubDigest: result.digest } }
    } else {
      check = await checkSentry(p, t, get, signal)
    }
  } catch (error) {
    signal.throwIfAborted()
    const summary =
      error instanceof Error
        ? error.message
        : 'Check the provider connection in Edit Pack.'
    check = {
      outcome: 'failed',
      summary,
      message: routineTitles[id] + ' needs attention. ' + summary,
    }
  }
  p.tx(() => {
    c.guard()
    const { outcome, summary, message } = check
    const previous = p.rows(
      'select x.outcome,x.summary from routine_runs x join tasks t on x.task=t.id where x.routine=? and t.owner=? and x.finished is not null order by x.finished desc limit 1',
      id,
      t.owner,
    )[0]
    const duplicate =
      previous?.outcome === outcome &&
      previous?.summary === summary &&
      (outcome === 'failed' || outcome === 'partial')
    const run = p.one('select occurrence,scheduled from routine_runs where task=?',t.id)
    const retry = nextReadRetry({ ...run, outcome, summary, finished:Date.now() })
    const persistent = retry && run.occurrence.startsWith('retry/') && run.occurrence.endsWith('/3')
    const previousAlert = persistent && p.rows(`select 1 from routine_runs f join events e on e.task=f.task
      where f.routine=? and e.thread=? and e.kind='text' and f.outcome='failed' and f.summary=?
      and f.rowid>coalesce((select max(x.rowid) from routine_runs x join tasks t on t.id=x.task
        where x.routine=f.routine and t.thread=e.thread and coalesce(x.complete,x.outcome in ('checked','attention'))=1),0) limit 1`,
      id,t.thread,summary).length
    if (message && (retry ? persistent && !previousAlert : !duplicate)) {
      p.event(t.thread, t.id, t.owner, 'text', {
        text: persistent ? message+' The routine will retry hourly.' : message,
        routine: routineTitles[id],
        ...check.body,
        segment: seg,
        defaultView: 'full',
      })
      p.run(
        'update threads set root=? where id=? and root is null',
        t.root,
        t.thread,
      )
    }
    check.persist?.()
    p.run(
      'update routine_runs set outcome=?,summary=?,finished=?,complete=? where task=?',
      outcome,
      summary,
      Date.now(),
      check.complete === undefined ? null : +check.complete,
      t.id,
    )
    p.finish(t, outcome === 'failed' ? 'blocked' : 'completed')
  })
}
