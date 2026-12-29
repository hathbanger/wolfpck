import { pendingCheck, requiredEntries, requirementMet, type RequiredChecks } from './apps/required-checks.ts'
import { failedCheck } from './apps/pr-observation.ts'

export type PrGroup = 'you' | 'fixing' | 'waiting' | 'ready' | 'done'
export type PrAction = 'answer' | 'approve_run' | 'merge' | 'fix' | 'retry' | 'override' | 'resume'
export type PrNext = { group: PrGroup; line: string; action?: PrAction }

export type PrFacts = {
  state: string
  head: string
  baseBranch?: string
  draft?: boolean
  ci?: string
  review?: string
  mergeable?: string
  threads?: number | null
  failed?: string[]
  checks?: { name: string; state: string }[]
  requiredChecks?: RequiredChecks
}

export type PrWork = {
  /** Set only while an agent looks after this pull request. */
  care?: {
    group: string
    summary: string
    running: boolean
    retryAt?: number | null
    /** What the agent lacked, once it has stopped trying by itself. */
    need?: { text: string; held: boolean }
  }
  merging?: boolean
  mergeDetail?: string | null
  approval?: { name: string } | null
  paused?: boolean
  error?: string | null
}

const count = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)
const checkName = (name: string) => {
  const workflow = /^\.github\/workflows\/([^/]+)\.ya?ml$/.exec(name)?.[1]
  return workflow ? workflow + ' workflow' : /check$/i.test(name) ? name : name + ' check'
}
const named = (names: string[]) => (names.length === 1 ? 'the ' + checkName(names[0]) : count(names.length, 'check'))
const sentence = (text: string) => text[0].toUpperCase() + text.slice(1)
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

const requirementsKnown = ({ requiredChecks: known, head, baseBranch }: PrFacts) =>
  known?.complete === true && known.head === head && known.base === baseBranch

/** What stops this pull request from merging, worst first. Nothing here reads a person's words. */
export function prProblems(s: PrFacts): string[] {
  const required = requiredEntries(s.requiredChecks).filter(
    (check) => !requirementMet(check) && failedCheck(check.state),
  )
  // An optional check cannot hold a merge, but until the required ones are known any failure might.
  const failing = [
    ...new Set([...required.map((check) => check.name), ...(requirementsKnown(s) ? [] : (s.failed ?? []))]),
  ]
  return [
    s.mergeable === 'CONFLICTING' && 'Conflicts with ' + (s.baseBranch ?? 'its target branch'),
    failing.length &&
      sentence(named(failing)) + (failing.length === 1 ? ' failed' : ' failed: ' + failing.slice(0, 3).join(', ')),
    s.review === 'CHANGES_REQUESTED' && 'A reviewer asked for changes',
    s.threads && count(s.threads, 'open review comment'),
  ].filter((line): line is string => !!line)
}

function pendingWork(s: PrFacts): string | undefined {
  const required = requiredEntries(s.requiredChecks).filter((check) => !requirementMet(check))
  const running = required.filter((check) => pendingCheck(check.state)).map((check) => check.name)
  if (running.length) return 'Waiting for ' + named(running)
  if (!requirementsKnown(s) && ['PENDING', 'EXPECTED'].includes(s.ci ?? '')) return 'Checks are running'
  if (s.review === 'REVIEW_REQUIRED') return 'Waiting for a review'
  if (required.length)
    return (
      sentence(named(required.map((check) => check.name))) +
      (required.length === 1 ? ' has' : ' have') +
      ' not passed yet'
    )
  if (!requirementsKnown(s)) return 'Reading the required checks'
  if (s.threads == null) return 'Reading the review comments'
  if (s.mergeable !== 'MERGEABLE') return 'GitHub is working out whether it can merge'
}

/** Who has the next move on a pull request, and why. The owner's screen and the agents' tool both say this. */
export function prNext(s: PrFacts, work: PrWork = {}): PrNext {
  if (s.state === 'MERGED') return { group: 'done', line: 'Merged' }
  if (s.state !== 'OPEN') return { group: 'done', line: 'Closed without merging' }
  const { care } = work
  if (care?.group === 'decision') return { group: 'you', line: care.summary, action: 'answer' }
  if (care && ['attention', 'maintainer'].includes(care.group)) return { group: 'you', line: care.summary }
  if (work.approval)
    return { group: 'you', line: work.approval.name + ' needs your approval to run', action: 'approve_run' }
  if (care?.running) return { group: 'fixing', line: care.summary }
  const problems = prProblems(s)
  if (work.paused)
    return problems.length
      ? { group: 'you', line: problems[0] + ', and following is paused', action: 'resume' }
      : { group: 'waiting', line: 'Following is paused', action: 'resume' }
  if (work.error) return { group: 'waiting', line: 'GitHub could not be read. Trying again soon' }
  if (problems.length) {
    if (!care) return { group: 'you', line: problems[0], action: 'fix' }
    if (care.need)
      return {
        group: 'you',
        line: problems[0] + '. ' + care.need.text,
        action: care.need.held ? 'override' : 'retry',
      }
    const retry = care.retryAt && care.retryAt > Date.now() ? '. Next try at ' + clock(care.retryAt) : ''
    return { group: 'waiting', line: problems[0] + retry, action: 'retry' }
  }
  const pending = pendingWork(s)
  if (pending) return { group: 'waiting', line: pending }
  if (s.draft) return { group: 'waiting', line: 'Everything has passed, but it is still a draft' }
  if (!work.merging) return { group: 'ready', line: 'Everything has passed', action: 'merge' }
  return { group: 'ready', line: work.mergeDetail || 'Everything has passed. Merging next' }
}
