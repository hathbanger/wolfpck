import { AccountSignedOut, ProviderStopped } from './account-errors.ts'
import { automaticResume } from './allowance-notice.ts'
import { AntigravityQuotaError } from './antigravity.ts'
import { CodexRpcTimeout } from './codex.ts'
import { conversationHasUnconfirmedEffects, memberHasUnconfirmedEffects } from './conversation-work.ts'
import { NativeSubscriptionQuotaError } from './provider-errors.ts'
import { restingIdea, retriesSince } from './side-ideas.ts'
import { contextExpired, SourcesChanged } from './source-context.ts'
import type { Pack } from './store.ts'
import { coolingDown, nextRecoveryBinding } from './subscription-recovery.ts'
import type { Row } from './toolkit/contracts.ts'
import { commandHeld, heldWrites, holdUnknownWrites, releasedCommands } from './unknown-writes.ts'

// The one place that decides what happens when a run stops short. Each stop is recorded with its cause, taken from the
// error's type and never from its words. The cause, the recorded attempts and the current state decide the rest.
export type StopCause =
  | 'signed-out'
  | 'usage-limit'
  | 'backup-revoked'
  | 'provider'
  | 'allowance'
  | 'cut-off'
  | 'sources-changed'
  | 'unassigned'
  | 'restart'
  | 'unproven'
  | 'paused'
  | 'other'

const minute = 60_000
const hour = 60 * minute
const recent = 6 * hour
const longestWait = 48 * hour
export const resumeLimits = { allowance: 3, provider: 3, 'cut-off': 2, 'sources-changed': 2, unassigned: 1 } as const
type Counted = keyof typeof resumeLimits
type Waiting = 'signed-out' | 'usage-limit' | 'backup-revoked'
const counted = (cause: StopCause): cause is Counted => Object.hasOwn(resumeLimits, cause)
const waiting = (cause: StopCause): cause is Waiting => ['signed-out', 'usage-limit', 'backup-revoked'].includes(cause)

export function stopCause(e: unknown, how: { budgetLimit: boolean; aborted: boolean; quota?: boolean }): StopCause {
  if (how.budgetLimit) return 'allowance'
  if (how.aborted) return 'cut-off'
  if (e instanceof AccountSignedOut) return 'signed-out'
  if (how.quota || e instanceof NativeSubscriptionQuotaError || e instanceof AntigravityQuotaError) return 'usage-limit'
  if (e instanceof SourcesChanged) return 'sources-changed'
  // Codex may have received the task when only turn/start went unanswered.
  if (e instanceof ProviderStopped || (e instanceof CodexRpcTimeout && e.method !== 'turn/start')) return 'provider'
  return 'other'
}

// A job the owner started in a private chat, or one in any chat that stopped before it began. Builds, PR watches and
// teammates' branches have their own schedulers, and a resting idea waits for a message.
const ownJob = () => `t.parent is null and r.cancelled=0
  and (h.owner=t.owner and h.peer is null and not exists(select 1 from groups where id=t.thread)
    or not exists(select 1 from segments s join tasks x on x.id=s.task where x.root=t.root))
  and not exists(select 1 from conversation_work w where w.task=t.id and w.cancel_requested is not null)
  and not exists(select 1 from issue_build_tasks where task=t.id)
  and not exists(select 1 from issue_batches where task=t.id)
  and not exists(select 1 from watch_care_jobs where task=t.id)
  and not exists(${restingIdea('t')})`

/** Finished steps of a job. The same number after another attempt means that attempt achieved nothing. */
const finishedSteps = (p: Pack, root: string) =>
  p.one(
    `select (select count(*) from kit_activity where root=?1 and outcome='ok')
      +(select count(*) from operations o join tasks t on t.id=o.task where t.root=?1 and o.state='completed') n`,
    root,
  ).n as number

const resumes = (p: Pack, root: string, cause: StopCause) =>
  p.rows(
    `select task,at,steps from run_stops where root=?1 and cause=?2 and resumed is not null
      and position>=${retriesSince('?1')} order by at`,
    root,
    cause,
  )

/** Why a counted cause cannot be continued again, if it cannot. */
function spent(p: Pack, root: string, cause: Counted, steps: number) {
  const before = resumes(p, root, cause)
  if (before.length >= resumeLimits[cause])
    return `Wolfpack already continued it ${before.length} ${before.length === 1 ? 'time' : 'times'}.`
  if (cause === 'allowance' && before.at(-1)?.steps === steps)
    return 'The last extra allowance finished no further step.'
}

function record(p: Pack, t: Row, cause: StopCause, provider: string | null, resumed: number | null, now: number) {
  const steps = finishedSteps(p, t.root)
  p.run(
    `insert into run_stops(task,epoch,root,cause,provider,steps,at,position,resumed) values(?,?,?,?,?,?,?,(select coalesce(max(rowid),0) from events),?)
      on conflict(task,epoch) do update set cause=excluded.cause,provider=excluded.provider,steps=excluded.steps,at=excluded.at,
        position=excluded.position,resumed=excluded.resumed`,
    t.id,
    t.epoch,
    t.root,
    cause,
    provider,
    steps,
    now,
    resumed,
  )
  return steps
}

const waitNotes: Record<Waiting, string> = {
  'signed-out': 'No backup model is free, so this job is waiting. It continues by itself once you sign in.',
  'usage-limit': 'No backup model is free. This job continues by itself when the limit resets.',
  'backup-revoked': 'It continues by itself when its main model is available again.',
}

/** Records why an attempt stopped. Returns what to tell the owner about what happens next. */
export function noteStop(p: Pack, t: Row, cause: StopCause, provider: string | null = null, now = Date.now()) {
  if (p.one('select paused from pack').paused) cause = 'paused'
  const steps = record(p, t, cause, provider, null, now)
  if (
    !p.rows(
      `select 1 from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread where t.id=? and ${ownJob()}`,
      t.id,
    ).length
  )
    return ''
  if (waiting(cause)) return waitNotes[cause]
  if (cause !== 'allowance' && cause !== 'provider') return ''
  const over = spent(p, t.root, cause, steps)
  return over ? over + ' It now waits for you.' : automaticResume
}

/** Whether this attempt only checked if a plan works again. The chat already says what the job is waiting for. */
export const stillWaiting = (p: Pack, t: Row, cause: StopCause) =>
  waiting(cause) &&
  p.rows(
    'select 1 from run_stops where task=? and epoch=? and cause=? and resumed is not null',
    t.id,
    t.epoch - 1,
    cause,
  ).length > 0

/** A run that moved straight to another model. */
export const noteModelChange = (p: Pack, t: Row, cause: StopCause, provider: string, now = Date.now()) =>
  record(p, t, cause, provider, now, now)

const startAgain: Record<'sources-changed' | 'unassigned', string> = {
  'sources-changed': 'A source changed while this was running. Starting again from the current version.',
  unassigned: 'The handoff was refused, so nobody else has this work. Continuing without it.',
}

/** Queues the same task again at once. Call inside the transaction that settles the attempt. */
export function resumeNow(p: Pack, t: Row, cause: 'sources-changed' | 'unassigned', now = Date.now()) {
  if (
    p.one('select paused from pack').paused ||
    p.rows(
      `select 1 from roots r where r.id=? and (r.cancelled=1 or exists(select 1 from task_pauses where task=?)
        or exists(select 1 from conversation_work where task=? and cancel_requested is not null))`,
      t.root,
      t.id,
      t.id,
    ).length ||
    p.one('select count(*) n from run_stops where task=? and cause=? and resumed is not null', t.id, cause).n >=
      resumeLimits[cause] ||
    memberHasUnconfirmedEffects(p, t.root, t.owner) ||
    // The request itself was written from the old version. Running it again gives the same result.
    (cause === 'sources-changed' && contextExpired(p, t.id))
  )
    return false
  record(p, t, cause, null, now, now)
  p.event(t.thread, t.id, 'system', 'outcome', { text: startAgain[cause], deckResumed: t.root })
  p.finish(t, 'queued', false)
  return true
}

/** Names what changed under a request, when running it again cannot help. */
export function changedSource(p: Pack, task: string) {
  const name = p.rows(
    `select s.name from source_context s left join knowledge_docs d on d.id=s.doc and d.active=1
      where s.context=? and s.doc not like 'memory/%' and s.doc not like 'listed/%' and d.head is not s.version limit 1`,
    task,
  )[0]?.name
  return name && `This request was written from an earlier version of “${name}”. Ask again to use the current one.`
}

export function noteRestartResume(p: Pack, t: Row, now = Date.now()) {
  record(p, t, 'restart', null, now, now)
}

function due(p: Pack, job: Row, cause: StopCause, now: number): 'now' | 'later' | 'never' {
  // These two continue inside the attempt that hit them, or not at all.
  if (cause === 'sources-changed' || cause === 'unassigned') return 'never'
  if (counted(cause)) {
    if (now - job.last > recent || spent(p, job.root, cause, finishedSteps(p, job.root))) return 'never'
    if (
      cause === 'cut-off' &&
      !p.rows("select 1 from kit_activity where root=? and outcome='unknown'", job.root).length
    )
      return 'never'
    return now - job.last < minute * 4 ** resumes(p, job.root, cause).length ? 'later' : 'now'
  }
  if (!waiting(cause)) return 'never'
  const tries = p.rows(
    `select at from run_stops where task=? and cause=?
      and at>coalesce((select max(at) from events where task=? and author='owner' and kind='text'),0) order by at`,
    job.id,
    cause,
    job.id,
  )
  const binding = JSON.parse(job.binding)
  const limit = p.one(
    'select max(until) until from subscription_quota_cooldowns where provider=?',
    binding.provider,
  ).until
  if (now - Math.max(tries[0]?.at ?? job.at, cause === 'usage-limit' ? (limit ?? 0) : 0) > longestWait) return 'never'
  if (nextRecoveryBinding(p, job.owner, binding, 'work')) return 'now'
  if (coolingDown(p, job.owner, binding.provider, now)) return 'later'
  return now - job.at < Math.min(hour, 5 * minute * 2 ** (tries.length - 1)) ? 'later' : 'now'
}

const notes: Partial<Record<StopCause, string>> = {
  allowance: 'This job used up its allowance. Continuing it with a fresh one.',
  provider: 'The model stopped before finishing. Trying again.',
}
const checkFirst = 'An action was cut off before it reported back. Continuing without repeating it.'

/** Stopped jobs that nothing else holds, or only the given one. */
const stoppedJobs = (p: Pack, id: string | null = null) =>
  p.rows(
    `select t.*,s.cause,s.provider stopped_on,s.at,h.binding,(select max(e.at) from events e where e.task=t.id) last
      from run_stops s join tasks t on t.id=s.task and t.epoch=s.epoch join roots r on r.id=t.root
        join active_threads h on h.id=t.thread
      where s.resumed is null and t.state in ('blocked','interrupted') and ${ownJob()}
        and not exists(select 1 from task_pauses where task=t.id)
        and not exists(select 1 from restart_interruptions i where i.task=t.id and i.epoch=t.epoch and coalesce(i.outcome,'held')='held')
        and not exists(select 1 from tasks x where x.root=t.root and x.state in ('running','queued','waiting_for_teammate'))
        and not exists(select 1 from cards c join tasks x on x.id=c.task where x.root=t.root and c.state='pending'
          and coalesce(json_extract(c.scope,'$.assignmentQuestion'),0)=0)
        and not exists(select 1 from operations o join tasks x on x.id=o.task where x.root=t.root and o.state in ('pending','unknown','executing'))
        -- Anything the owner wrote in this chat since then may be about this job, so a person decides.
        and not exists(select 1 from events e where e.thread=t.thread and e.author='owner' and e.kind='text' and e.rowid>s.position)
        and (?1 is null or t.id=?1)
      order by s.at`,
    id,
  )

/** Whether a stopped job is still going to continue by itself, now or later. */
export const continuesItself = (p: Pack, id: string, now = Date.now()) =>
  p.rows(
    `select 1 from restart_interruptions i join tasks t on t.id=i.task and t.epoch=i.epoch
      where t.id=? and t.state='interrupted' and i.outcome is null and not exists(${restingIdea('t')})`,
    id,
  ).length > 0 || stoppedJobs(p, id).some((job) => due(p, job, job.cause, now) !== 'never')

/** Continues stopped jobs whose cause has passed. Runs on every maintenance pass. */
export function resumeStopped(p: Pack, now = Date.now()) {
  if (p.one('select paused from pack').paused) return 0
  const jobs = stoppedJobs(p)
  let resumed = 0
  const probed = new Set<string>()
  for (const job of jobs) {
    if (due(p, job, job.cause, now) !== 'now') continue
    // The first job back shows whether a plan works again before the others follow.
    if (waiting(job.cause)) {
      if (probed.has(job.stopped_on)) continue
      probed.add(job.stopped_on)
    }
    try {
      p.tx(() => {
        if (!holdUnknownWrites(p, job.root, { commands: job.cause === 'cut-off' }, now))
          throw Error('This action has to be checked by a person.')
        if (conversationHasUnconfirmedEffects(p, job.root)) throw Error('Another action is unconfirmed.')
        p.run('update run_stops set resumed=? where task=? and epoch=?', now, job.id, job.epoch)
        p.retry(job.id, true)
        const text = heldWrites(p, job.root).length ? checkFirst : notes[job.cause as StopCause]
        if (text) p.event(job.thread, job.id, 'system', 'outcome', { text, deckResumed: job.root })
      })
      resumed++
    } catch {
      continue
    }
  }
  return resumed
}

const guidance: Partial<Record<StopCause, string>> = {
  allowance:
    'This assignment used a full allowance and Wolfpack gave it another. Continue from the work already done and do not repeat it. Finish the most important remaining step first. If the same step keeps failing, change the approach or report exactly what is left.',
  provider: 'The previous attempt ended because the model provider stopped. Continue from the work already done.',
  unassigned:
    'Your handoff was refused, so no teammate has this work. Do it yourself with the tools you have. If a part truly needs someone else, finish the rest and name that part.',
}

/** Tells the resumed agent why it is running. It adds no permission, and a newer owner message replaces it. */
export function resumeContext(p: Pack, task: Row) {
  const row = p.rows(
    `select cause from run_stops s where task=? and resumed is not null and not exists(select 1 from events e
      where e.task=s.task and e.author='owner' and e.kind='text' and e.at>s.resumed) order by at desc limit 1`,
    task.id,
  )[0]
  const sent = heldWrites(p, task.root).some((tool) => tool.startsWith('github.'))
  const stopped = p.rows('select at from run_stops where task=? and epoch=?', task.id, task.epoch - 1)[0]
  return [
    row && guidance[row.cause as StopCause],
    sent &&
      'A comment or issue was cut off while it was being sent. If you still need it, make the call again: Wolfpack looks for the first one before sending another.',
    commandHeld(p, task.root) &&
      'A command was cut off and may have worked. Only read-only commands run now, through computer.run. Find out what it did, finish what needs no command, and report what you found. Commands run again when the owner chooses Retry on this job.',
    stopped &&
      releasedCommands(p, task.root, stopped.at) &&
      'An earlier command was cut off and may have worked. The owner chose Retry, so commands run again. Inspect what it changed before you repeat it.',
  ]
    .filter(Boolean)
    .map((text) => '\n' + text)
    .join('')
}
