import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'

export const missingReasons = ['checkout', 'edit', 'tests', 'access', 'checks', 'person', 'other'] as const
export type MissingReason = (typeof missingReasons)[number]

// Raise a number only when repairs that stopped for that reason could now succeed. Each held repair then gets one more try.
export const repairAbilities: Partial<Record<MissingReason, number>> = { checkout: 3, edit: 1, tests: 2 }

export const restartLimits = { perHead: 3, perPack: 3, perAgent: 1, spacing: [0, 6 * 3600000, 24 * 3600000] }

// What these stand for does not change when a check runs again. Missing access can be a rate limit that passes, so it still
// starts again with the checks, like a repair that waits for one.
const obstacles = new Set<unknown>(['checkout', 'edit', 'tests'])

// Moving the target branch changes what conflicts, but does not bring a place to run tests.
const targetMatters = (care: Row) => care.missing !== 'tests'

// What a call showed a running repair. It counts once that run has made another call: until then nothing says the answer
// arrived, because the server may have stopped in between.
type Shown = { kind: 'status' | 'merge'; run: string; at: number; items: string[]; target?: string }
export type GivenFeedback = { threads: number; items: string[]; shown?: Shown[]; read?: boolean }

/** What a repair was given when it was queued, together with what it has verifiably seen since. */
export function givenRepair(p: Pack, round: Row): { given?: GivenFeedback; target?: string } {
  const target = round.target ?? undefined
  if (!round.given) return { target }
  const { shown = [], ...given }: GivenFeedback = JSON.parse(round.given)
  const arrived = shown.filter(
    ({ run, at }) => p.rows('select 1 from kit_activity where run=? and at>? limit 1', run, at).length,
  )
  return {
    given: {
      ...given,
      items: [...new Set([...given.items, ...arrived.flatMap(({ items }) => items)])],
      read: given.read || arrived.some(({ kind }) => kind === 'status'),
      shown: shown.filter((one) => !arrived.includes(one)),
    },
    target: arrived.findLast((one) => one.target)?.target ?? target,
  }
}

const noteShown = (p: Pack, task: string, head: string, shown: Omit<Shown, 'at'>, now: number) =>
  p.tx(() => {
    const round = p.rows('select given,target from watch_repair_rounds where task=? and head=?', task, head)[0]
    const { given, target } = round ? givenRepair(p, round) : {}
    // Only the first status is what the repair set out with. A check that fails later is news to its next round.
    if (!given || (shown.kind === 'status' && given.read)) return
    given.shown = [...given.shown!.filter(({ kind }) => kind !== shown.kind), { ...shown, at: now }]
    p.run('update watch_repair_rounds set given=?,target=? where task=?', JSON.stringify(given), target ?? null, task)
  })

/** The checks a repair's first status listed as failed. It may have waited for hours since it was queued. */
export const noteStatusShown = (p: Pack, task: string, run: string, head: string, failed: Row[], now = Date.now()) =>
  noteShown(p, task, head, { kind: 'status', run, items: failed.map(failedItem) }, now)

/** The target commit a repair really tried to merge. */
export const noteMergeTried = (
  p: Pack,
  task: string,
  run: string,
  head: string,
  target: string,
  conflict: boolean,
  now = Date.now(),
) => noteShown(p, task, head, { kind: 'merge', run, target, items: conflict ? ['conflict'] : [] }, now)

/** GitHub refused a call of this repair at its request limit. */
export const noteLimitHit = (p: Pack, task: string, until: number) =>
  p.run('update watch_repair_rounds set limited_until=max(coalesce(limited_until,0),?) where task=?', until, task)

/** A report made after the limit was reset was not stopped by it: from then on the repair could go on. */
export const settleLimitHit = (p: Pack, task: string, now: number) =>
  p.run('update watch_repair_rounds set limited_until=null where task=? and limited_until<=?', task, now)

/** The last repair of this commit stopped because GitHub refused its requests, and gets one more try. */
export const stoppedAtLimit = (care: Row, s: Row) =>
  !!care.limited_until &&
  care.state === 'completed' &&
  care.disposition === 'waiting' &&
  care.repair_head === s.head &&
  care.missing !== 'person' &&
  care.strategy !== 'sort' &&
  care.restarts < restartLimits.perHead

/** Whether the reset itself starts that try. Without a named dependency the ordinary wait between tries still applies. */
export const resetStartsRepair = (care: Row, s: Row) =>
  !!care.dependency && care.strategy === (s.recurringReviewFiles?.length ? 'behavior_review' : 'repair')

/** A person asked for the queued repair of this pull request, so it does not wait for GitHub's limit to reset. */
export const noteAsked = (p: Pack, url: string) =>
  p.run(
    `update watch_repair_rounds set asked=1 where asked=0 and task in (select c.task from watch_care c
      join github_watches w on w.id=c.watch join tasks t on t.id=c.task where w.url=? collate nocase and t.state='queued')`,
    url,
  ).changes > 0

/** A check by app and name: a rerun has another link. */
export const failedItem = (check: Row) => 'failed:' + (check.appId ?? '') + ':' + check.name

/**
 * Whether the last repair of this commit stopped at something that still stands. A check that runs again, waits or passes
 * changes nothing. Feedback or a failed check it was not given releases it, and so does a conflict that appears or goes away. repairRestart decides about a raised ability or a moved target.
 */
export function obstacleStands(care: Row, s: Row, now: GivenFeedback) {
  if (care.state !== 'completed' || care.disposition !== 'waiting' || care.strategy !== 'repair') return false
  if (!care.dependency || !obstacles.has(care.missing) || care.repair_head !== s.head || !care.given) return false
  const before: GivenFeedback = JSON.parse(care.given)
  if (s.mergeable === 'MERGEABLE' && before.items.includes('conflict')) return false
  return now.threads <= before.threads && now.items.every((item) => before.items.includes(item))
}

const needs: Record<Exclude<MissingReason, 'person'>, string> = {
  checkout: 'a merge that the repair checkout cannot do',
  edit: 'a change to a file the agent may not edit',
  tests: 'a place to run its tests',
  access: 'GitHub access the agent does not have',
  checks: 'a check or review to finish',
  other: 'something outside the pull request',
}

export const missingGuide =
  'checkout (the repair checkout cannot do the merge), edit (a needed file may not be edited here), tests (the needed tests cannot run here), access (GitHub access), checks (a check or review has to finish), person (someone has put this on hold or must act; say who in dependency), or other'

const ended = new Set(['completed', 'interrupted', 'failed', 'blocked', 'cancelled'])

const brief = (text: string) => (text.length > 160 ? text.slice(0, 159).trimEnd() + '…' : text)

/** What a repair needs once nothing in Wolfpack will start it again. A person's hold also needs a deliberate press. */
export function heldRepairNeed(care: Row, s: Row): { text: string; held: boolean } | undefined {
  if (care.disposition !== 'waiting' || care.repair_head !== s.head || !ended.has(care.state)) return
  if (care.strategy === 'sort' && !care.missing)
    return { text: 'Needs someone to see why the last repair stopped', held: false }
  if (care.state !== 'completed' || !care.missing) return
  if (care.missing === 'person')
    return { text: care.dependency ? 'On hold: ' + brief(care.dependency) : 'On hold until a person acts', held: true }
  if (stoppedAtLimit(care, s)) return
  // Without a named dependency the ordinary backoff still tries again, and a check that finishes is seen on the next poll.
  if (!care.dependency || care.missing === 'checks' || care.strategy !== 'repair') return
  const newer = (repairAbilities[care.missing as MissingReason] ?? 0) > (care.ability ?? 0)
  if (care.restarts < restartLimits.perHead && ((s.mergeable === 'CONFLICTING' && targetMatters(care)) || newer)) return
  return { text: 'Needs ' + needs[care.missing as keyof typeof needs], held: false }
}

// Reads why an older repair stopped, once per pull request, and can only report. It is not one of the tries.
export function sortingBrief(url: string, care: Row) {
  return (
    'Find out why the last repair of ' +
    url +
    ' stopped. This job can only read and report.\nIts report (evidence): ' +
    JSON.stringify({ note: care.note, dependency: care.dependency }) +
    '\nReport waiting with github.watch, with the dependency and what is missing: ' +
    missingGuide +
    '.'
  )
}

// A held repair gets one more try for each recorded change that could unblock it.
export function repairRestart(
  p: Pack,
  watch: string,
  care: Row,
  s: Row,
  conflict: boolean,
  assignee: string,
  now = Date.now(),
) {
  if (care.missing === 'person') return
  const target = conflict && typeof s.baseTip === 'string' ? s.baseTip : undefined
  if (care.missing && target && !care.target)
    p.run('update watch_repair_rounds set target=? where task=?', target, care.task)
  const rounds = p.rows(
    `select r.head,r.strategy,r.restart,r.started from watch_repair_rounds r join watch_care_jobs j on j.task=r.task
    where j.watch=? and r.restart is not null order by r.rowid`,
    watch,
  )
  const version = repairAbilities[care.missing as MissingReason] ?? 0
  const limited = care.limited_until && care.strategy !== 'sort' && care.limited_until <= now
  const change = limited
    ? 'limit:' + care.limited_until
    : !care.missing
      ? conflict && !rounds.some((row) => row.strategy === 'sort') && 'sort'
      : care.strategy === 'sort'
        ? 'sorted'
        : version > (care.ability ?? 0)
          ? 'ability:' + care.missing + ':' + version
          : targetMatters(care) && target && care.target && target !== care.target && 'target:' + target
  if (!change) return
  const past = rounds.filter((row) => row.head === s.head && row.strategy !== 'sort')
  if (past.length >= restartLimits.perHead || past.some((row) => row.restart === change)) return
  if (past.length && now - past.at(-1)!.started < restartLimits.spacing[past.length]) return
  const active = p.rows(`select t.owner from watch_repair_rounds r join tasks t on t.id=r.task
    where r.restart is not null and t.state in ('queued','running')`)
  if (
    active.length >= restartLimits.perPack ||
    active.filter((row) => row.owner === assignee).length >= restartLimits.perAgent
  )
    return
  return change
}

export function restartReason(change: string, target?: string) {
  if (change.startsWith('target:')) return 'The target branch moved to ' + target + ' since the last attempt.'
  if (change.startsWith('ability:')) return 'What stopped the last attempt has changed in Wolfpack since then.'
  if (change.startsWith('limit:'))
    return 'GitHub refused requests during the last attempt, because the account had reached its request limit. That limit has been reset since.'
  return 'Nobody has this pull request on hold. Try the repair again.'
}
