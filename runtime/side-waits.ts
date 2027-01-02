import { repairAbilities } from './apps/repair-restarts.ts'
import { sharedName, sharedThings, turnTaken, type Shared } from './side-turns.ts'
import { z } from 'zod'
import { feedbackNote, untoldFeedback } from './apps/merge-queue.ts'
import { failedCheck } from './apps/pr-observation.ts'
import { pendingCheck } from './apps/required-checks.ts'
import { unreadAnswer } from './side-answers.ts'
import { latestVerdict } from './review-verdicts.ts'
import type { Pack } from './store.ts'
import { KitError, type Row } from './toolkit/contracts.ts'
import { pullChanges, type PullChange } from './toolkit/side-tool-input.ts'

// What a side session can sleep on. Every condition is a comparison between facts Wolfpack already saved and the facts
// at the moment the wait was set, so an early event is still seen, a repeated one changes nothing, and a restart
// loses nothing.
export const waitCondition = z.discriminatedUnion('on', [
  z.strictObject({
    on: z.literal('pull_request'),
    watch: z.uuid().describe('Its github.watch ID'),
    changes: z.array(z.enum(pullChanges)).min(1).max(pullChanges.length),
  }),
  z.strictObject({ on: z.literal('job'), task: z.uuid() }),
  z.strictObject({ on: z.literal('message') }),
  z.strictObject({ on: z.literal('turn'), what: z.enum(sharedThings) }),
  z.strictObject({ on: z.literal('time'), at: z.number().int().positive() }),
])
export const waitConditions = z.array(waitCondition).min(1).max(8)
export type WaitCondition = z.infer<typeof waitCondition>

/** The chat the session was started from, and its own. */
export type WaitScope = { member: string; parent: string; thread: string }
type PullFacts = Record<PullChange, string>
export type ArmedCondition =
  | (Extract<WaitCondition, { on: 'pull_request' }> & { facts: PullFacts; signal: number })
  | Extract<WaitCondition, { on: 'job' }>
  | Extract<WaitCondition, { on: 'message' | 'turn' }>
  | Extract<WaitCondition, { on: 'time' }>
  | { on: 'access'; without: string[] }
  | { on: 'ability'; had: Record<string, number> }
export type Woken =
  | { on: 'pull_request'; watch: string; changed: PullChange[] }
  | { on: 'pull_request'; watch: string; ended: true }
  | { on: 'job'; task: string; state: string }
  | { on: 'message'; mainHelp?: true }
  | { on: 'turn'; what: Shared }
  | { on: 'time' }
  | { on: 'access'; gained: string[] }
  | { on: 'ability' }
  | { on: 'alone' }
  | { on: 'feedback'; watch: string; links: string[] }

/** What the owner or the main session wrote in the side session's own chat. Files can come without a word. */
export const messageToSide = `(kind='text' and (author='owner' or json_extract(body,'$.sideMessage')=1)
  or kind='upload' and author='owner' and json_extract(body,'$.captionEvent') is null)`

/** Files the owner sent it that no step has opened. A step opens what was there when it began. */
export const unopenedFiles = (p: Pack, thread: string) =>
  p.rows(
    `select u.id from events u where u.thread=? and u.kind='upload' and u.author='owner'
      and not exists(select 1 from hidden_messages h where h.event in (u.id,json_extract(u.body,'$.captionEvent')))
      and not exists(select 1 from segments s, json_each(s.manifest,'$.openedFiles') f where s.thread=u.thread and f.value=u.id)`,
    thread,
  ).length > 0

const finished = ['completed', 'cancelled', 'failed', 'blocked', 'interrupted']

function pull(p: Pack, scope: WaitScope, watch: string) {
  return p.rows(
    `select w.url,w.status,coalesce(l.snapshot,w.snapshot) snapshot from github_watches w
      left join watch_live l on l.watch=w.id and l.generation=w.generation and l.observed>w.checked
      where w.id=? and (w.member=? and w.thread in (?,?)
        or exists(select 1 from watch_subscribers s where s.watch=w.id and s.thread in (?,?)))`,
    watch,
    scope.member,
    scope.parent,
    scope.thread,
    scope.parent,
    scope.thread,
  )[0]
}

const others = (note: Row | null | undefined) => (note && !note.mine && !note.emptyReview ? String(note.id) : '')

const running = (s: Row) =>
  pendingCheck(String(s.ci ?? '')) || (s.checks ?? []).some((check: Row) => pendingCheck(check.state))

// Teammates review from the owner's account, so GitHub shows their reviews as this account's own. Their saved verdict tells.
function pullFacts(p: Pack, scope: WaitScope, url: string, s: Row): PullFacts {
  const verdict = latestVerdict(p, url, scope.member)
  // Checks count once they have all finished. Until then a rerun looks the same as the result before it.
  // A rerun gets a new job, so the same failure from another run is another result.
  const runs = (s.checks ?? []).flatMap((check: Row) =>
    failedCheck(check.state) ? [check.run ?? check.url ?? ''] : [],
  )
  return {
    checks: running(s) ? '' : JSON.stringify([s.head, s.ci, [...(s.failed ?? [])].sort(), runs.sort()]),
    review: JSON.stringify([s.review ?? '', others(s.latestReview), ...(verdict ? [verdict.review] : [])]),
    comment: JSON.stringify([others(s.latestComment), others(s.latestInline)]),
    head: String(s.head ?? ''),
    // Not the target's own commit: a busy branch would wake the session at every merge. Saved waits have '' there.
    target: JSON.stringify([s.baseBranch ?? '', '', s.mergeable === 'CONFLICTING']),
    merged: String(s.state === 'MERGED'),
    closed: String(s.state === 'CLOSED'),
  }
}

// The watch numbers what it is told about, so a commit or review that came and went between two checks still counts.
const signals: Partial<Record<PullChange, string[]>> = {
  head: ['head'],
  review: ['review', 'thread'],
  comment: ['thread'],
  target: ['conflict'],
}
const lastSignal = (p: Pack, watch: string) =>
  Number(p.one('select coalesce(max(id),0) n from watch_signals where watch=?', watch).n)
const signalled = (p: Pack, armed: Extract<ArmedCondition, { on: 'pull_request' }>, change: PullChange) =>
  !!signals[change] &&
  p.rows(
    `select 1 from watch_signals where watch=? and id>? and outcome in ('wake','observed')
      and reason in (select value from json_each(?)) and (reason!='head' or head!=?) limit 1`,
    armed.watch,
    armed.signal,
    JSON.stringify(signals[change]),
    armed.facts.head,
  ).length > 0

const jobState = (p: Pack, scope: WaitScope, task: string) =>
  p.rows(
    `select t.state from tasks t left join tasks lead on lead.id=t.parent
      where t.id=? and (t.owner=? or lead.owner=?)`,
    task,
    scope.member,
    scope.member,
  )[0]?.state as string | undefined

const denied = (p: Pack, member: string) =>
  p
    .rows(
      'select tool resource from kit_disabled union select resource from kit_denials where member=? order by 1',
      member,
    )
    .map(({ resource }) => String(resource))

/** What always wakes it besides a message: a tool or source it gets, or a Wolfpack version whose repairs can do more. */
export const standingConditions = (p: Pack, member: string, wanted: { on: string }[]): ArmedCondition[] => [
  { on: 'access', without: denied(p, member) },
  ...(wanted.some(({ on }) => on === 'pull_request') ? [{ on: 'ability' as const, had: { ...repairAbilities } }] : []),
]
/** Conditions Wolfpack adds itself. What the session waits for is the rest. */
export const own = ({ on }: { on: string }) => !['message', 'access', 'ability'].includes(on)

/** Checks each condition and notes what it is compared with. Call in the transaction that saves the wait. */
export function armConditions(p: Pack, scope: WaitScope, wanted: WaitCondition[]): ArmedCondition[] {
  return wanted.map((condition) => {
    if (condition.on === 'pull_request') {
      const watch = pull(p, scope, condition.watch)
      const snapshot = watch && JSON.parse(watch.snapshot)
      if (watch?.status !== 'watching' || snapshot.kind !== 'pull_request')
        throw new KitError('failed', 'This chat has no active github.watch with that ID on a pull request.')
      return { ...condition, facts: pullFacts(p, scope, watch.url, snapshot), signal: lastSignal(p, condition.watch) }
    }
    if (condition.on === 'job') {
      const state = jobState(p, scope, condition.task)
      if (!state) throw new KitError('failed', 'That job is not one of yours or one you assigned.')
      if (finished.includes(state)) throw new KitError('stale', `That job has already ended: ${state}.`)
      return condition
    }
    if (condition.on === 'turn' && !turnTaken(p, scope.member, scope.thread, condition.what))
      throw new KitError('stale', `Nobody is using ${sharedName[condition.what]} now. Go on.`)
    return condition
  })
}

function met(p: Pack, scope: WaitScope, armed: ArmedCondition, now: number): Woken | undefined {
  if (armed.on === 'time') return armed.at <= now ? { on: 'time' } : undefined
  if (armed.on === 'turn') return turnTaken(p, scope.member, scope.thread, armed.what, now) ? undefined : armed
  if (armed.on === 'access') {
    const still = new Set(denied(p, scope.member))
    const gained = armed.without.filter((resource) => !still.has(resource))
    return gained.length ? { on: 'access', gained } : undefined
  }
  if (armed.on === 'ability')
    return Object.entries(repairAbilities).some(([what, version]) => version > (armed.had[what] ?? 0))
      ? { on: 'ability' }
      : undefined
  if (armed.on === 'job') {
    const state = jobState(p, scope, armed.task) ?? 'removed'
    return state === 'removed' || finished.includes(state) ? { on: 'job', task: armed.task, state } : undefined
  }
  const answer = armed.on === 'message' && unreadAnswer(p, scope.thread)
  if (answer) return { on: 'job', task: answer.task, state: answer.state }
  if (armed.on === 'message' && unopenedFiles(p, scope.thread)) return { on: 'message' }
  if (armed.on === 'message')
    return p.rows(
      `select 1 from events where thread=? and ${messageToSide}
        and rowid>(select heard from side_sessions where thread=?) limit 1`,
      scope.thread,
      scope.thread,
    ).length
      ? { on: 'message' }
      : undefined
  const watch = pull(p, scope, armed.watch)
  const facts = watch && pullFacts(p, scope, watch.url, JSON.parse(watch.snapshot))
  const changed = facts
    ? armed.changes.filter(
        (change) =>
          signalled(p, armed, change) ||
          (facts[change] !== armed.facts[change] && !(change === 'checks' && !facts.checks)),
      )
    : []
  if (changed.length) return { on: 'pull_request', watch: armed.watch, changed }
  // Nothing reads the pull request any more, so no later change would arrive.
  if (watch?.status !== 'watching' && watch?.status !== 'paused')
    return { on: 'pull_request', watch: armed.watch, ended: true }
}

/** Every condition that holds now. The first check that returns any of them ends the wait. */
export const metConditions = (p: Pack, scope: WaitScope, armed: ArmedCondition[], now = Date.now()) =>
  armed.flatMap((condition) => met(p, scope, condition, now) ?? [])

/** This many times in a row with nothing new, and time alone is no longer a good reason to look again. */
export const fruitless = 2

/** The condition once it was told what happened: compared with the facts of now, or nothing when it cannot happen again. */
export function rearm(p: Pack, scope: WaitScope, armed: ArmedCondition, now = Date.now()): ArmedCondition | undefined {
  if (armed.on !== 'pull_request') return met(p, scope, armed, now) ? undefined : armed
  const watch = pull(p, scope, armed.watch)
  if (watch?.status !== 'watching' && watch?.status !== 'paused') return
  return {
    ...armed,
    facts: pullFacts(p, scope, watch.url, JSON.parse(watch.snapshot)),
    signal: lastSignal(p, armed.watch),
  }
}

export function describeWoken(woken: Woken) {
  if (woken.on === 'time') return 'The time you set has come.'
  if (woken.on === 'message') return 'There is a message for you.'
  if (woken.on === 'turn') return `It is your turn with ${sharedName[woken.what]}.`
  if (woken.on === 'access') return `You can now use ${woken.gained.join(', ')}.`
  if (woken.on === 'ability')
    return 'Wolfpack was updated and can do more on a pull request now. Try again what it could not do.'
  if (woken.on === 'alone')
    return 'Your main session could not help. Do not repeat what your record shows. Find a different approach, or hand the blocked part to a teammate. If only the owner can settle it, ask them one clear question.'
  if (woken.on === 'feedback') return feedbackNote(woken.links)
  if (woken.on === 'job') return `Job ${woken.task} ended: ${woken.state}.`
  return 'ended' in woken
    ? 'The watch on the pull request ended.'
    : 'The pull request changed: ' + woken.changed.join(', ') + '.'
}

/** Feedback on a pull request it has that it was not told about. It deals with that itself, whatever it waits for. */
export const feedbackFor = (p: Pack, side: string): Woken[] =>
  Object.entries(Object.groupBy(untoldFeedback(p, side), ({ watch }) => watch)).map(([watch, some]) => ({
    on: 'feedback',
    watch,
    links: some!.map(({ link }) => link),
  }))

/** Why nothing it waits for can arrive any more. A time it set always comes. */
export function nothingComes(p: Pack, armed: ArmedCondition[], quiet: boolean) {
  const awaited = armed.filter(own)
  if (awaited.some(({ on }) => on === 'time')) return
  const paused = (condition: ArmedCondition) =>
    condition.on === 'pull_request' &&
    p.rows("select 1 from github_watches where id=? and status='paused'", condition.watch).length > 0
  if (awaited.length && awaited.every(paused)) return 'The watch on the pull request is paused.'
  if (quiet) return 'Nothing it waits for has happened for a day.'
}

/**
 * What there is to act on. Two equal results mean nothing the session waits for has changed, whatever woke it. A target
 * branch that only moved on is left out, because it changes all the time without helping.
 */
export function progressMark(p: Pack, scope: WaitScope, armed: ArmedCondition[]) {
  const pulls = armed.flatMap((condition) => {
    const watch = condition.on === 'pull_request' && pull(p, scope, condition.watch)
    if (!watch) return []
    const snapshot = JSON.parse(watch.snapshot)
    const { target: _, ...facts } = pullFacts(p, scope, watch.url, {
      ...snapshot,
      checks: [],
      ...(running(snapshot) && { ci: 'PENDING' }),
    })
    return [[condition.watch, facts, snapshot.mergeable === 'CONFLICTING', snapshot.baseBranch ?? '']]
  })
  // Its own writes count only where no pull request shows their effect.
  const sent = pulls.length
    ? 0
    : p.one(
        `select count(*) n from side_calls c join side_sessions s on s.id=c.side
          where s.thread=? and c.outcome='ok' and c.effect in ('publish','send','change')`,
        scope.thread,
      ).n
  return JSON.stringify([pulls, sent])
}

/** The saved state of the pull requests a session works on: its subject, what it waited for and what its results name. */
export function savedPulls(p: Pack, side: { id: string; member: string; parent: string; thread: string }) {
  const scope = { member: side.member, parent: side.parent, thread: side.thread }
  return p
    .rows(
      `with urls(url) as (select subject from side_sessions where id=?1 and subject is not null
          union select lower(r.value) from side_calls c join kit_provenance v on v.invocation=c.invocation, json_each(v.refs) r where c.side=?1),
        waited(id) as (select json_extract(x.value,'$.watch') from side_waits w, json_each(w.conditions) x where w.side=?1)
        select w.id,w.url,w.number from github_watches w where lower(w.url) in (select url from urls) or w.id in (select id from waited)
          or w.thread=(select thread from side_sessions where id=?1) order by w.rowid desc limit 24`,
      side.id,
    )
    .flatMap(({ id, url, number }) => describePull(p, scope, id).map((facts) => ({ url, number, ...facts })))
    .filter(({ state }) => typeof state === 'string')
}

/** The open ones a wait can follow, with what could change them. */
export const followable = (p: Pack, side: Parameters<typeof savedPulls>[1]): WaitCondition[] =>
  savedPulls(p, side)
    .filter(
      ({ state, watch }) =>
        state === 'OPEN' && p.one('select status from github_watches where id=?', watch).status === 'watching',
    )
    .slice(0, 5)
    .map(({ watch }) => ({
      on: 'pull_request',
      watch,
      changes: ['checks', 'review', 'comment', 'head', 'merged', 'closed'],
    }))

export function describePull(p: Pack, scope: WaitScope, watch: string) {
  const saved = pull(p, scope, watch)
  if (!saved) return []
  const s = JSON.parse(saved.snapshot)
  const verdict = latestVerdict(p, saved.url, scope.member)
  return [
    {
      watch,
      state: s.state,
      head: s.head,
      target: s.baseBranch,
      checks: s.ci,
      failed: s.failed ?? [],
      review: s.review,
      ...(verdict && {
        teammateReview: { by: verdict.reviewer, verdict: verdict.verdict, head: verdict.head, link: verdict.link },
      }),
      openThreads: s.threads,
      mergeable: s.mergeable,
    },
  ]
}
