import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { requiredEntries, type RequiredChecks, type RequiredEntry } from './required-checks.ts'

/*
 * A branch rule can start to require a check that has no run on commits that were already there. That is no news about the
 * pull request, and a repair finds no job or log to work on. Such a check stays required everywhere else.
 */

export const checkKey = (check: RequiredEntry) =>
  JSON.stringify([!!check.workflow, check.name, check.appId ?? check.source ?? null])

/** No run at all, so nothing to open. A run that GitHub holds for approval has not reported either, but someone can act on it. */
export const notStarted = (check: RequiredEntry, policy?: RequiredChecks) =>
  check.state === 'EXPECTED' && !check.url && !policy?.workflowApprovals?.runs.some((run) => !run.sentinelReview)

/**
 * Notes which required checks have ever run on this pull request, and which were added after it was first read. `policy`
 * has every requirement, also those the watch leaves for later. Returns true for the first reading.
 */
export function recordRequired(p: Pack, watch: string, s: Row, policy?: RequiredChecks) {
  if (!policy?.complete || policy.head !== s.head || !s.baseBranch) return false
  const known = new Map(
    p
      .rows('select name,ran from watch_required_checks where watch=? and base=?', watch, s.baseBranch)
      .map((row) => [row.name as string, row.ran as number]),
  )
  // Also remember a branch without requirements, so its first one counts as added later.
  if (!known.size) p.run('insert into watch_required_checks values(?,?,?,1,0)', watch, s.baseBranch, '')
  for (const check of requiredEntries(policy)) {
    const key = checkKey(check)
    const ran = check.state !== 'EXPECTED'
    if (known.has(key) && (!ran || known.get(key))) continue
    p.run(
      `insert into watch_required_checks(watch,base,name,ran,added) values(?,?,?,?,?)
        on conflict(watch,base,name) do update set ran=excluded.ran,added=0`,
      watch,
      s.baseBranch,
      key,
      ran ? 1 : 0,
      known.size && !ran ? 1 : 0,
    )
  }
  return !known.size
}

/** Checks that were added to the rules later and have never run on this pull request, on this commit or an earlier one. */
export const addedLater = (p: Pack, watch: string, base: string) =>
  new Set(
    p
      .rows('select name from watch_required_checks where watch=? and base=? and added=1 and ran=0', watch, base)
      .map((row) => row.name as string),
  )

/**
 * For state from before these records existed. Finds the checks without a run that alone tell this state from the one an earlier repair was given. `matches` says
 * whether leaving these out gives that earlier state exactly.
 */
export function onlyNews(
  p: Pack,
  watch: string,
  base: string,
  candidates: RequiredEntry[],
  matches: (left: Set<string>) => boolean,
) {
  const ran = new Set(
    p.rows('select name from watch_required_checks where watch=? and base=? and ran=1', watch, base).map((r) => r.name),
  )
  const keys = candidates.map(checkKey).filter((key) => !ran.has(key))
  if (!keys.length || keys.length > 6 || matches(new Set())) return
  for (let pick = 1; pick < 2 ** keys.length; pick++) {
    const left = new Set(keys.filter((_, at) => pick & (2 ** at)))
    if (matches(left)) return left
  }
}

export const markAdded = (p: Pack, watch: string, base: string, keys: Iterable<string>) => {
  for (const key of keys)
    p.run(
      `insert into watch_required_checks(watch,base,name,ran,added) values(?,?,?,0,1)
        on conflict(watch,base,name) do update set added=1 where ran=0`,
      watch,
      base,
      key,
    )
}

const named = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')

/** For the watch: which required checks have no run on this commit. A new commit gets time to start them. */
export function notStartedText(s: Row, now = Date.now()) {
  if (s.headObservedAt && now - s.headObservedAt < 10 * 60_000) return
  const names = requiredEntries(s.requiredChecks)
    .filter((check) => notStarted(check, s.requiredChecks))
    .map((check) => check.name)
  if (names.length)
    return `Required check${names.length > 1 ? 's' : ''} ${named(names)} ${names.length > 1 ? 'have' : 'has'} not started on this commit`
}

export const notStartedBrief = (checks: RequiredEntry[]) =>
  checks.length
    ? '\nThese required checks have not started on this commit, so there is no job or log to read: ' +
      JSON.stringify(checks.map((check) => check.name)) +
      '. They still block merging, but starting them or waiting for them is not part of this job. Do the rest and report.'
    : ''
