import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { failedCheck } from '../apps/pr-observation.ts'
import { noteStatusShown } from '../apps/repair-restarts.ts'
import {
  pendingCheck,
  requiredAtObservation,
  workflowGuidance,
  workflowSource,
  type RequiredChecks,
} from '../apps/required-checks.ts'
import { prNext, prProblems, type PrFacts } from '../pr-next.ts'
import type { Pack } from '../store.ts'
import { recordPushCi, recordPushTests, type TestTally } from '../pr-push-tests.ts'
import {
  KitError,
  toolSpec,
  type FailureReason,
  type envelope,
  type Principal,
  type Row,
  type ToolId,
} from './contracts.ts'
import { githubItemLink } from './evidence-url.ts'
import { canReadFullJobLog } from './github-job-log.ts'
import { describeInputError } from './input-errors.ts'
import { earlierDraft, earlierMerge, savedDraftHint } from './pr-drafts.ts'
import { countRows } from './pr-merge-sides.ts'
import { pinRevision, pinnedRevision } from './read-pins.ts'

type Receipt = z.infer<typeof envelope>
/** Runs one of the existing tools with its own permission check, limits and receipt. */
export type RunTool = (tool: ToolId, input: Row) => Promise<Receipt>

type Seen = {
  url: string
  head: string
  base: string
  checks: { name: string; state: string; job?: number; report?: number; url?: string }[]
  threads: { id?: string; url: string; path: string }[]
  more: Partial<Record<'log' | 'read' | 'diff' | 'conflicts', Row>>
  /** What was read to its end, so another request for more is answered instead of refused. */
  ended?: Partial<Record<'log' | 'read' | 'diff' | 'conflicts', Row>>
  /** What the tests of the saved edits showed. */
  tests?: TestTally
  /** Tests that last ran with the target branch merged in. A merge is only published with a test. */
  mergeTests?: string[]
  /** Jobs whose saved edits were dropped or already checked here, so they do not come back. */
  dropped?: string[]
}

const current = 'pr-tool/current'
const subject = (url: string) => 'pr-tool/' + url
const remember = (p: Pack, c: Principal, seen: Seen) => {
  pinRevision(p, c, subject(seen.url), JSON.stringify(seen))
}
const recall = (p: Pack, c: Principal, url: string): Seen | undefined => {
  const saved = pinnedRevision(p, c, subject(url))
  return saved ? JSON.parse(saved) : undefined
}

function chosenPull(p: Pack, c: Principal, given?: string) {
  const assigned = c.care?.url ?? c.batchRepair?.url ?? c.batchReview?.url
  const last = pinnedRevision(p, c, current) ?? assigned
  if (!given) {
    if (last) return last.toLowerCase()
    throw new KitError('failed', 'Say which pull request with pr, as a URL or a #number.')
  }
  const link = githubItemLink(given)
  if (link?.kind === 'PR') return link.url
  const number = /^#?([1-9]\d{0,8})$/.exec(given.trim())?.[1]
  const repo = githubItemLink(last)?.repo
  if (number && repo) return `https://github.com/${repo}/pull/${number}`
  // Before any pull request is known, a number means the Pack's own repository.
  if (number) return Number(number)
  throw new KitError('failed', 'Say which pull request with pr, as a URL or a #number.')
}

// A log page numbers its lines, so the marker GitHub puts on an error is not at the start.
const aroundError = (text: string) => {
  const lines = text.split('\n')
  const last = lines.findLastIndex((line) => line.includes('##[error]'))
  return lines.slice(Math.max(0, (last < 0 ? lines.length : last + 1) - 25), last < 0 ? undefined : last + 1).join('\n')
}

/** That the pull request has a newer commit than the one this log is from. */
const movedIn = (page: Row) => page.items?.find((item: Row) => item.moved)?.moved as string | undefined

const jobOf = (url?: string) => Number(/\/job\/([1-9]\d*)/.exec(url ?? '')?.[1]) || undefined

function pickCheck(seen: Seen, wanted?: string): Seen['checks'][number] | undefined {
  const failing = seen.checks.filter((check) => failedCheck(check.state))
  const index = Number(wanted)
  const text = wanted?.trim().toLowerCase()
  const found = !text
    ? (failing.find((check) => check.job) ?? failing[0])
    : (seen.checks[index - 1] ??
      seen.checks.find((check) => check.name.toLowerCase() === text) ??
      seen.checks.find((check) => check.name.toLowerCase().includes(text)))
  return found
}

const listChecks = (seen: Seen) =>
  seen.checks.length
    ? 'Checks:\n' +
      seen.checks
        .map((check, at) => `${at + 1}. ${check.name}: ${check.state.toLowerCase().replaceAll('_', ' ')}`)
        .join('\n')
    : 'GitHub has reported no checks on this commit.'

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  )
/** The one check that shares the most words with a name nobody has. A tie is no answer. */
function closestCheck(seen: Seen, wanted: string) {
  const asked = words(wanted)
  const ranked = seen.checks
    .map((check) => ({ check, shared: [...words(check.name)].filter((word) => asked.has(word)).length }))
    .sort((a, b) => b.shared - a.shared)
  const [best, next] = ranked
  return best && best.shared * 2 >= asked.size && best.shared > (next?.shared ?? 0) ? best.check : undefined
}

function describeStatus(issue: Row, policy?: RequiredChecks): { seen: Seen; next: string; text: string } {
  const t: Row = issue.tracking
  const checks = [...(t.checks ?? [])]
    .map((check: Row) => ({
      name: check.name,
      state: check.state,
      required: check.required === true,
      job: jobOf(check.url),
      report: check.run,
      url: check.url,
    }))
    .sort(
      (a, b) => Number(failedCheck(b.state)) - Number(failedCheck(a.state)) || Number(b.required) - Number(a.required),
    )
  const threads = (t.threadExamples ?? []).map((thread: Row) => ({
    id: thread.threadId,
    url: thread.url,
    path: thread.path,
  }))
  const seen: Seen = {
    url: issue.url.toLowerCase(),
    head: t.head,
    base: issue.baseBranch ?? '',
    checks,
    threads,
    more: {},
  }
  const facts = { ...(t as PrFacts), state: issue.state, baseBranch: issue.baseBranch }
  const requiredChecks = requiredAtObservation(facts, policy)
  const next = prNext({ ...facts, requiredChecks })
  const failing = checks.filter((check) => failedCheck(check.state))
  const everyCheck = /^(Check details complete|No reported checks)/.test(t.coverage ?? '')
  // Only a followed pull request has the branch rules on record. Without them, say what was seen instead of a state that never ends.
  const clear =
    issue.state === 'OPEN' &&
    requiredChecks?.complete !== true &&
    everyCheck &&
    t.threads === 0 &&
    t.mergeable === 'MERGEABLE' &&
    t.review !== 'REVIEW_REQUIRED' &&
    !prProblems(facts).length &&
    !checks.some((check) => pendingCheck(check.state)) &&
    !['PENDING', 'EXPECTED', 'FAILURE', 'ERROR'].includes(t.ci)
  const line = !clear
    ? next.line
    : (checks.length ? 'Every check that reported has passed' : 'No checks have reported') +
      ', but the branch rules were not read, so GitHub may still require more'
  const open = checks.length - failing.length
  const text = [
    `${issue.title} (#${issue.number}, ${t.draft ? 'draft, ' : ''}into ${issue.baseBranch}, at ${String(t.head).slice(0, 12)})`,
    'Now: ' + line + '.',
    failing.length
      ? 'Failing checks:\n' +
        failing.map((check, at) => `${at + 1}. ${check.name}${check.required ? ' (required)' : ''}`).join('\n')
      : ['FAILURE', 'ERROR'].includes(t.ci)
        ? 'At least one check failed, but GitHub did not say which.'
        : everyCheck
          ? 'No failing checks.'
          : undefined,
    !everyCheck && 'GitHub did not return every check, so this list may be incomplete. Ask for status again.',
    open > 0 &&
      'Other checks: ' +
        checks
          .slice(failing.length)
          .map((check) => `${check.name} ${check.state.toLowerCase().replaceAll('_', ' ')}`)
          .slice(0, 20)
          .join(', '),
    threads.length
      ? `Open review comments${t.threads > threads.length ? `, the first ${threads.length} of ${t.threads}` : ''}:\n` +
        (t.threadExamples as Row[])
          .map(
            (thread, at) =>
              `${at + 1}. ${thread.path}${thread.line ? ':' + thread.line : ''}${thread.outdated ? ' (outdated)' : ''}, ${thread.author ?? 'unknown'}: ${thread.excerpt}`,
          )
          .join('\n')
      : t.threads === 0
        ? 'No open review comments.'
        : 'GitHub did not return the review comments. Ask for status again.',
  ]
    .filter(Boolean)
    .join('\n')
  return { seen, next: line, text }
}

const jobTask = (p: Pack, c: Principal) =>
  (p.rows('select task from segments where id=?', c.run)[0]?.task ?? '') as string

const savedEdits = (p: Pack, c: Principal, seen: Seen, baseRevision = ''): Row[] => {
  const row = p.rows(
    'select edits from pr_job_drafts where task=? and target=? and revision=? and base_revision=?',
    jobTask(p, c),
    seen.url,
    seen.head,
    baseRevision,
  )[0]
  return row ? JSON.parse(row.edits) : []
}

/** Edits from this job that were made for an earlier commit, or for an earlier target branch when merging. */
const outdatedEdits = (p: Pack, c: Principal, seen: Seen, baseRevision = ''): Row[] => {
  const row = p.rows(
    `select edits from pr_job_drafts where task=? and target=? and (base_revision<>'')=? and not (revision=? and base_revision=?)
      and json_array_length(edits)>0 order by rowid desc limit 1`,
    jobTask(p, c),
    seen.url,
    baseRevision ? 1 : 0,
    seen.head,
    baseRevision,
  )[0]
  return row ? JSON.parse(row.edits) : []
}

const earlierEdits = (p: Pack, c: Principal, seen: Seen, baseRevision = ''): Row[] => {
  const row = earlierDraft(p, jobTask(p, c), {
    repository: githubItemLink(seen.url)!.repo.toLowerCase(),
    target: seen.url,
    revision: seen.head,
    baseRevision,
    without: seen.dropped,
  })
  return row ? JSON.parse(row.edits) : []
}

/** A merge prepared earlier, here or in an earlier job, for another state of the two branches. */
const olderMerge = (p: Pack, c: Principal, seen: Seen, baseRevision = '') =>
  earlierMerge(p, jobTask(p, c), {
    repository: githubItemLink(seen.url)!.repo.toLowerCase(),
    target: seen.url,
    revision: seen.head,
    baseRevision,
    without: seen.dropped,
  })

/** Leaves out what other jobs have saved on this pull request so far, for a merge or for ordinary work. */
const leaveOthersOut = (p: Pack, c: Principal, seen: Seen, merging: boolean) => {
  const jobs = p.rows(
    "select distinct task||case when base_revision='' then '' else '/merge' end job from pr_job_drafts where target=? and task<>? and (base_revision<>'')=?",
    seen.url,
    jobTask(p, c),
    merging ? 1 : 0,
  )
  seen.dropped = [...new Set([...jobs.map((row) => row.job as string), ...(seen.dropped ?? [])])]
}

/** Removes this job's saved edits, for a merge or for ordinary work. With a commit, only that one's or all the others'. */
function dropEdits(p: Pack, c: Principal, seen: Seen, merging: boolean, only?: 'this' | 'others', baseRevision = '') {
  p.run(
    `delete from pr_job_drafts where task=? and target=? and (base_revision<>'')=?
      and (? is null or (revision=? and base_revision=?)=?)`,
    jobTask(p, c),
    seen.url,
    merging ? 1 : 0,
    only ?? null,
    seen.head,
    baseRevision,
    only === 'this' ? 1 : 0,
  )
}

const savedMergeOnly = (p: Pack, c: Principal, seen: Seen) => {
  const saved = p.rows(
    `select base_revision merge from pr_job_drafts where task=? and target=? and revision=? and json_array_length(edits)>0`,
    jobTask(p, c),
    seen.url,
    seen.head,
  )
  return saved.length > 0 && saved.every(({ merge }) => merge)
}

const editKey = (edit: Row) => JSON.stringify([edit.path, edit.before, edit.after])
/** Leaves out edits that are already saved, unless a later saved edit undid them. */
function newEdits(saved: Row[], sent: Row[] = []) {
  const keys = saved.map(editKey)
  const sending = new Set(sent.map(editKey))
  return sent.filter((edit) => {
    const undo = editKey({ path: edit.path, before: edit.after, after: edit.before })
    const at = keys.lastIndexOf(editKey(edit))
    return at < 0 || (keys.indexOf(undo, at + 1) >= 0 && !sending.has(undo))
  })
}

const editCount = (n: number) => (n === 1 ? '1 edit' : n + ' edits')
function savedNote(p: Pack, c: Principal, seen: Seen) {
  const saved = savedEdits(p, c, seen).length
  if (saved) return `${editCount(saved)} saved and not pushed yet.`
  const old = outdatedEdits(p, c, seen).length
  if (old)
    return `${editCount(old)} saved for an earlier commit. try applies them to this one; startOver=true drops them.`
  const earlier = earlierEdits(p, c, seen).length
  if (earlier) return `${editCount(earlier)} saved by your earlier job. try picks them up; startOver=true drops them.`
  const merge = olderMerge(p, c, seen)
  if (merge && merge.task !== jobTask(p, c))
    return 'Your earlier job left an unfinished merge. try with mergeTarget=true checks which of it still holds; startOver=true with it drops it.'
}

const whileChecksRun = (c: Principal) =>
  c.care
    ? 'Wolfpack is following this pull request and starts you again when its checks finish, so report now instead of waiting here.'
    : c.side === 'side'
      ? 'Checks take minutes, so do not wait here. Follow it with github.watch start and care=false, then use work.side wait on its checks.'
      : 'Checks take minutes, so do not wait here. github.watch start follows them and brings the result back; care=true also repairs what fails.'

class Stopped extends Error {
  readonly receipt: Receipt
  constructor(receipt: Receipt) {
    super(receipt.summary)
    this.receipt = receipt
  }
}

const reasonOf = (p: Pack, receipt: Receipt) =>
  p.rows('select reason from toolkit_failure_reasons where invocation=?', receipt.id)[0]?.reason as
    FailureReason | undefined

/** The tools underneath keep their own receipts. This records the one call the agent made. */
export async function runPrTool(
  p: Pack,
  c: Principal,
  input: unknown,
  allowed: () => void,
  run: RunTool,
): Promise<Receipt> {
  const started = Date.now()
  let steps = 0
  const result = await callActions(p, c, input, allowed, (tool, args) => (steps++, run(tool, args)))
  const action = toolSpec('github.pr').input.shape.action.safeParse((input as Row | undefined)?.action)
  // A test that ran and failed is an answer about the change, not a fault of the tool.
  const reason = result.outcome === 'failed' ? reasonOf(p, result) : undefined
  const outcome =
    reason === 'test-failed'
      ? 'tests_failed'
      : reason === 'test-denied' || reason === 'test-port-blocked' || reason === 'test-blocked'
        ? 'tests_blocked'
        : reason === 'type-errors'
          ? 'types_failed'
          : result.outcome
  p.run(
    'insert into pr_tool_calls(root,action,outcome,steps,ms,at) values(?,?,?,?,?,?)',
    c.root,
    action.success ? action.data : 'unknown',
    outcome,
    steps,
    Date.now() - started,
    started,
  )
  return result
}

async function callActions(p: Pack, c: Principal, input: unknown, allowed: () => void, run: RunTool): Promise<Receipt> {
  let last: Receipt | undefined
  const step = async (tool: ToolId, args: Row): Promise<Row> => {
    last = await run(tool, args)
    if (last.outcome !== 'ok') throw new Stopped(last)
    return last.data as Row
  }
  const answer = (url: string, next: string, text: string, outcome: Receipt['outcome'] = 'ok'): Receipt => ({
    id: last?.id ?? randomUUID(),
    outcome,
    summary: next.slice(0, 600),
    data: { url, next, text },
    artifacts: last?.artifacts ?? [],
    provenance: last?.provenance?.length ? last.provenance : [url],
    next: null,
  })
  const look = async (url: string) => {
    const link = githubItemLink(url)!
    const data = await step('github.issues', { number: link.number, evidence: true, expectedRepository: link.repo })
    const issue = (data.issues as Row[])?.find((item) => item.number === link.number)
    if (issue?.kind !== 'pull_request' || !issue.tracking?.head)
      throw new KitError('failed', 'GitHub did not return this pull request. Check its number.')
    // A followed pull request already has the branch's required checks on record.
    const watch = p.rows(
      "select snapshot from github_watches where lower(url)=? and status='watching' order by rowid desc limit 1",
      url,
    )[0]
    const policy: RequiredChecks | undefined = watch && JSON.parse(watch.snapshot).requiredChecks
    // Required workflows and code scanning keep the state of the last poll, so a policy with either cannot say it is clear now.
    const status = describeStatus(issue, policy?.workflows?.length || policy?.protections?.length ? undefined : policy)
    if (policy?.workflows?.length && policy.head === status.seen.head && policy.base === status.seen.base) {
      const sources = policy.workflows.map(workflowSource)
      status.text +=
        '\nRequired workflow sources at the last watch check (locations only): ' +
        JSON.stringify(sources) +
        '. ' +
        workflowGuidance(sources)
    }
    const before = recall(p, c, url)
    if (before?.head === status.seen.head) status.seen.mergeTests = before.mergeTests
    status.seen.dropped = before?.dropped
    if (before?.head === status.seen.head) status.seen.tests = before.tests
    remember(p, c, status.seen)
    recordPushCi(p, url, issue.tracking)
    const note = savedNote(p, c, status.seen)
    return {
      ...status,
      text: note ? status.text + '\n' + note : status.text,
      checks: (issue.tracking.checks ?? []) as Row[],
    }
  }
  // Its text lists every failed check, so call this only where the agent gets that text.
  const shown = (status: Awaited<ReturnType<typeof look>>) => {
    if (c.care?.url.toLowerCase() === status.seen.url)
      noteStatusShown(
        p,
        c.care.task,
        c.run,
        status.seen.head,
        status.checks.filter((check) => failedCheck(check.state)),
      )
    return status
  }
  const conflicts = async (seen: Seen, args: Row) => {
    // github.pr_check takes no path or offset, so this uses the tool behind it.
    // An earlier merge was checked or dropped before this, so it is left out here.
    const page = await step('github.pull_request', { action: 'check', reuseDraft: false, ...args })
    seen.ended = { ...seen.ended, conflicts: page.nextOffset ? undefined : args }
    seen.more.conflicts = page.nextOffset ? { ...args, path: page.path, offset: page.nextOffset } : undefined
    remember(p, c, seen)
    return answer(
      seen.url,
      page.unresolved?.length && !page.path
        ? 'Every conflict left is in a protected file'
        : page.path
          ? 'Conflicts in ' + page.path + (page.nextOffset ? ' · more=true for the next page' : '')
          : 'The target branch merges cleanly. Push with mergeTarget=true and a test to publish it',
      [...(page.checks ?? []), page.text].filter(Boolean).join('\n'),
    )
  }
  try {
    allowed()
    const spec = toolSpec('github.pr')
    const parsed = spec.input.safeParse(input)
    if (!parsed.success)
      throw new KitError(
        'failed',
        'Correct github.pr input (' + describeInputError(spec.input, parsed.error, input) + ').',
      )
    const a = parsed.data as Row
    const chosen = chosenPull(p, c, a.pr)
    let url = String(chosen)
    if (typeof chosen === 'number') {
      const found = await step('github.issues', { number: chosen, evidence: true })
      const item = (found.issues as Row[])?.find((one) => one.number === chosen)
      if (item?.kind !== 'pull_request')
        throw new KitError(
          'failed',
          `#${chosen} is not a pull request in ${found.configuredRepository ?? 'this Pack’s repository'}. For another repository, use the full URL.`,
        )
      url = item.url.toLowerCase()
    }
    pinRevision(p, c, current, url)
    if (a.action === 'status') {
      const status = shown(await look(url))
      const running = status.seen.checks.some((check) => pendingCheck(check.state))
      return answer(url, status.next, status.text + (running ? '\n' + whileChecksRun(c) : ''))
    }
    const known = recall(p, c, url)
    let seen = known ?? (await look(url)).seen
    // After a push, or once a check fails later, what this job remembers says nothing about failures.
    const reading = a.action === 'log' && (seen.more.log || seen.ended?.log)
    const stale = !seen.checks.length || (!a.check && !seen.checks.some((check) => failedCheck(check.state)))
    if (known && !(a.more && reading) && ['log', 'rerun'].includes(a.action) && stale) seen = (await look(url)).seen

    if (a.action === 'log') {
      let check = pickCheck(seen, a.check)
      if (a.check && !check && known && !stale) {
        seen = (await look(url)).seen
        check = pickCheck(seen, a.check)
      }
      const guessed = a.check && !check ? closestCheck(seen, a.check) : undefined
      check ??= guessed
      const source = check?.job ?? check?.report
      const note = guessed ? `No check is called “${a.check}”. This is the closest: ${guessed.name}` : ''
      const same = (page?: Row) => page && (!a.check || page.job === source) && (!a.find || page.find === a.find)
      const previous = a.more && same(seen.more.log) ? seen.more.log : undefined
      if (a.more && !previous && same(seen.ended?.log))
        return answer(url, 'That was the end of the log', 'There is no further page.')
      if (!previous && !check)
        return answer(
          url,
          a.check ? `No check is called “${a.check}”. Name one of these` : 'No check has failed',
          listChecks(seen),
        )
      const failing = seen.checks
        .filter((check) => failedCheck(check.state) && (check.job || check.report))
        .sort((a, b) => Number(!!b.job) - Number(!!a.job))
      if (!canReadFullJobLog(c)) {
        if (a.more) return answer(url, 'Job diagnostics are a single page', 'There is no further page.')
        const checks = !a.check && !a.find && failing.length ? failing.slice(0, 3) : [check!]
        const parts = []
        for (const check of checks) {
          if (!check.job) {
            parts.push(check.name + ' has no Actions job. ' + (check.url ?? ''))
            continue
          }
          const page = await step('github.repository', { action: 'job_diagnostics', job: check.job })
          // The tool's own note, such as that the pull request has moved, is no search result and always shows.
          const lines = (page.items ?? [])
            .map((item: Row) => JSON.stringify(item))
            .filter((line: string) => !a.find || line.toLowerCase().includes(a.find.toLowerCase()))
          const found = lines.join('\n').slice(0, 3000) || 'No matching diagnostics.'
          parts.push([check.name, page.text, found].filter(Boolean).join('\n'))
        }
        return answer(
          url,
          'Job diagnostics only. Full logs are unavailable in this assignment.',
          [note, ...parts].filter(Boolean).join('\n\n'),
        )
      }
      if (!previous && !a.check && !a.find && failing.length > 1) {
        const parts: string[] = []
        const moved = new Set<string>()
        let read = 0
        let unread: Stopped | undefined
        for (const check of failing.slice(0, 3)) {
          const title = `${seen.checks.indexOf(check) + 1}. ${check.name}\n`
          try {
            const page = await step('github.repository', { action: 'job_log', job: check.job ?? check.report })
            const note = movedIn(page)
            if (note) moved.add(note)
            parts.push(title + aroundError(page.text ?? ''))
            read++
          } catch (error) {
            if (!(error instanceof Stopped) || error.receipt.outcome !== 'failed') throw error
            unread = error
            parts.push(title + error.receipt.summary)
          }
        }
        if (!read) throw unread!
        if (failing.length > 3)
          parts.push(
            'Also failing: ' +
              failing
                .slice(3)
                .map((check) => check.name)
                .join(', '),
          )
        return answer(
          url,
          `Where ${read === 1 ? '1 check' : read + ' checks'} failed. Name a check for more of its log`,
          [...moved, ...parts].join('\n\n'),
        )
      }
      if (!previous && check && !source)
        return answer(
          url,
          `${check.name}: ${check.state.toLowerCase().replaceAll('_', ' ')}. It left no log or report on GitHub`,
          [note, check.url ? 'Its own page: ' + check.url : 'GitHub has no link to it either.']
            .filter(Boolean)
            .join('\n'),
        )
      const args: Row = previous ?? { action: 'job_log', job: source, ...(a.find && { find: a.find }) }
      let page: Row
      try {
        page = await step('github.repository', args)
      } catch (error) {
        if (!(error instanceof Stopped) || reasonOf(p, error.receipt) !== 'job-running') throw error
        return answer(
          url,
          (check?.name ?? 'This check') + ' is still running',
          [note, error.receipt.summary, whileChecksRun(c)].filter(Boolean).join('\n'),
        )
      }
      seen.more.log = page.next == null ? undefined : { ...args, offset: page.next }
      seen.ended = { ...seen.ended, log: page.next == null ? args : undefined }
      remember(p, c, seen)
      return answer(
        url,
        ((!previous && check?.name) || 'Log') + (seen.more.log ? ' · more=true for the next page' : ''),
        [note, movedIn(page), page.text || 'No lines matched.'].filter(Boolean).join('\n'),
      )
    }
    if (a.action === 'read') {
      const asked: Row = {
        ...(a.fromTarget ? { base: seen.base } : { target: url }),
        ...(a.path && !/^\.?\/*$/.test(a.path) && { path: a.path }),
      }
      const same = (page?: Row) =>
        page && (!a.path || page.path === asked.path) && (!a.fromTarget || page.base === asked.base)
      const previous = a.more && same(seen.more.read) ? seen.more.read : undefined
      if (a.more && !previous && same(seen.ended?.read))
        return answer(url, 'That was the end of ' + (seen.ended!.read!.path ?? 'the list'), 'There is no further page.')
      if (a.more && !previous && !a.path) throw new KitError('failed', 'Say which file to read with path.')
      const args = previous ?? asked
      let page: Row
      try {
        page = await step('github.pr_inspect', args)
      } catch (error) {
        if (!(error instanceof Stopped) || reasonOf(p, error.receipt) !== 'path-absent') throw error
        return answer(url, args.path + ' does not exist at this commit', error.receipt.summary)
      }
      seen.more.read = page.nextOffset ? { ...args, offset: page.nextOffset } : undefined
      seen.ended = { ...seen.ended, read: page.nextOffset ? undefined : args }
      remember(p, c, seen)
      return answer(
        url,
        (args.path ?? 'Files') + (seen.more.read ? ' · more=true for the next page' : ''),
        [...(page.checks ?? []), page.text].join('\n'),
      )
    }
    if (a.action === 'diff') {
      const previous = a.more ? seen.more.diff : undefined
      if (a.more && !previous && seen.ended?.diff)
        return answer(url, 'That was the end of the diff', 'There is no further page.')
      const page = await step('github.issue_update', previous ?? { action: 'diff', target: url })
      seen.more.diff = page.nextPage
        ? { action: 'diff', target: url, revision: page.revision, page: page.nextPage, offset: page.nextOffset }
        : undefined
      seen.ended = { ...seen.ended, diff: page.nextPage ? undefined : { target: url } }
      remember(p, c, seen)
      return answer(url, seen.more.diff ? 'Diff · more=true for the next page' : 'End of the diff', page.text ?? '')
    }
    if (a.action === 'try' || a.action === 'push') {
      if (!known)
        return answer(
          url,
          'Nothing was changed. This is the pull request now; send the edits again once you have checked it.',
          shown(await look(url)).text,
          'stale',
        )
      if (a.format && (a.edits || a.mergeTarget))
        throw new KitError('failed', 'Send format on its own. Files you edit are formatted for you.')
      if (a.action === 'push' && !a.title) throw new KitError('failed', 'Give the commit a title.')
      if (a.startOver) {
        dropEdits(p, c, seen, !!a.mergeTarget)
        leaveOthersOut(p, c, seen, !!a.mergeTarget)
        remember(p, c, seen)
      }
      if (a.more) {
        if (!seen.more.conflicts)
          return answer(
            url,
            seen.ended?.conflicts ? 'That was the end of the conflict' : 'No conflict is open here',
            'Use try with mergeTarget=true to see the conflicts, or add path to read one file.',
          )
        return await conflicts(seen, seen.more.conflicts)
      }
      // What this job prepared last may be a merge. A plain push then means that merge.
      if (a.action === 'push' && a.mergeTarget === undefined && !a.edits && !a.format && savedMergeOnly(p, c, seen))
        a.mergeTarget = true
      let baseRevision: string | undefined
      if (a.mergeTarget) {
        const now = await step('github.pr_inspect', { target: url })
        baseRevision = now.baseRevision
        if (!baseRevision) throw new KitError('failed', 'GitHub did not return the target branch. Try again.')
      }
      // Wolfpack can stop between saving edits on this commit and dropping the earlier copy. The longer list is the whole one.
      const interrupted = outdatedEdits(p, c, seen, baseRevision).length
      const present = savedEdits(p, c, seen, baseRevision).length
      if (interrupted && present && !a.format)
        dropEdits(p, c, seen, !!baseRevision, present >= interrupted ? 'others' : 'this', baseRevision)
      const own = savedEdits(p, c, seen, baseRevision)
      const outdated = own.length || a.format || baseRevision ? [] : outdatedEdits(p, c, seen)
      const earlier = own.length || outdated.length || a.format ? [] : earlierEdits(p, c, seen, baseRevision)
      const older = baseRevision && !own.length && !earlier.length ? olderMerge(p, c, seen, baseRevision) : undefined
      const olderRows: Row[] = older ? JSON.parse(older.edits) : []
      const untested = outdated.length || earlier.length || olderRows.length
      if (a.action === 'push' && untested)
        throw new KitError(
          'failed',
          `Nothing was pushed. ${older ? countRows(olderRows) : editCount(untested)} saved ${
            older
              ? 'for an earlier commit or target branch'
              : outdated.length
                ? 'for an earlier commit'
                : 'by your earlier job'
          } ${untested === 1 ? 'has' : 'have'} not been tested here. Use try first, or startOver=true to drop them.`,
        )
      const choosing = a.takeTarget || a.takePr || a.fromDraft
      if (a.action === 'push' && choosing)
        throw new KitError('failed', 'Nothing was pushed. Use try first, so you see what each choice drops.')
      if ((a.takeTarget || a.takePr) && !a.mergeTarget)
        throw new KitError(
          'failed',
          'Nothing was tried. takeTarget and takePr settle a merge, so add mergeTarget=true.',
        )
      if (a.mergeTarget && a.path && (a.edits || choosing))
        throw new KitError(
          'failed',
          'Nothing was tried. Send path on its own to read a conflict, or edits without path.',
        )
      if (older && !a.path) {
        // The branches moved since. What still holds is saved for them first, and what does not is an open conflict again.
        seen.tests = seen.mergeTests = undefined
        remember(p, c, seen)
        const page = await step('github.pr_check', {
          target: url,
          revision: seen.head,
          baseRevision,
          reuseDraft: true,
        })
        const saved = savedEdits(p, c, seen, baseRevision)
        const open = page.unresolved?.length ?? 0
        seen.more.conflicts = page.nextOffset
          ? { target: url, revision: seen.head, baseRevision, path: page.path, offset: page.nextOffset }
          : undefined
        // Checked once is enough, whatever was kept. A check that failed or was cut off never gets here, so it runs again.
        p.tx(() => {
          dropEdits(p, c, seen, true, 'others', baseRevision)
          leaveOthersOut(p, c, seen, true)
          remember(p, c, seen)
        })
        const notTried = a.edits || choosing || a.tests
        return answer(
          url,
          `${saved.length ? `Kept ${countRows(saved)} from your earlier merge` : 'Nothing from your earlier merge was kept'}. ${
            open ? `${open === 1 ? '1 conflict' : open + ' conflicts'} left` : 'No conflicts left'
          }${notTried ? '. What you sent with this call was not tried: send it again' : ''}`,
          [...(page.checks ?? []), page.text].filter(Boolean).join('\n'),
        )
      }
      if (
        a.mergeTarget &&
        a.action === 'try' &&
        (a.path || !(a.edits || choosing || own.length || earlier.length || a.tests))
      )
        return await conflicts(seen, {
          target: url,
          revision: seen.head,
          baseRevision,
          ...(a.path && { path: a.path }),
        })
      const reuse = own.length ? own : earlier
      const again = new Set([...(a.takeTarget ?? []), ...(a.takePr ?? [])])
      const edits = [
        ...outdated,
        ...newEdits(
          [...reuse, ...outdated].filter((edit) => !again.has(edit.path)),
          a.edits,
        ),
      ]
      const choices: Row = {
        ...(a.takeTarget && { takeTarget: a.takeTarget }),
        ...(a.takePr && { takePr: a.takePr }),
        ...(a.fromDraft && { fromDraft: a.fromDraft }),
      }
      const tests = a.tests ?? (a.action === 'push' && a.mergeTarget ? seen.mergeTests : undefined)
      const args: Row = {
        target: url,
        revision: seen.head,
        ...(baseRevision && { baseRevision }),
        ...(a.format && { formatPaths: [] }),
        ...(reuse.length && !a.format && { reuseDraft: true }),
        ...(baseRevision && a.action === 'try' && !reuse.length && { reuseDraft: false }),
        ...(edits.length && { edits }),
        ...(tests && { tests }),
        ...(a.reviewFix && { reviewFix: a.reviewFix }),
      }
      if (a.action === 'push') {
        if (!reuse.length && !edits.length && !a.format && !baseRevision)
          throw new KitError('failed', 'Nothing is saved to push. Use try with edits first, or send the edits here.')
        const done = await step('github.pr_update', { ...args, title: a.title })
        if (done.revision === seen.head)
          return answer(
            url,
            'Nothing was pushed, because the pull request already has this',
            [...done.checks, 'No new checks will start.'].join('\n'),
          )
        // Edits sent with the push replace what earlier tests showed.
        const tally = done.tests ?? (edits.length ? undefined : seen.tests)
        recordPushTests(p, c.root, url, done.revision, tally ?? { passed: 0, left: 0 })
        remember(p, c, {
          ...seen,
          head: done.revision,
          checks: [],
          more: {},
          ended: undefined,
          tests: undefined,
          mergeTests: undefined,
        })
        const left = savedNote(p, c, { ...seen, head: done.revision })
        return answer(
          url,
          'Pushed ' + String(done.revision).slice(0, 12),
          [
            ...done.checks,
            left,
            'New checks start on this commit. Reply to any comments it fixes. ' + whileChecksRun(c),
          ]
            .filter(Boolean)
            .join('\n'),
        )
      }
      const carried = async () => {
        // One call takes 16 edits, so a longer list is saved in parts first and then tested whole.
        let rest = edits
        for (let first = true; rest.length > 16; first = false) {
          const part = rest.slice(0, 16)
          await step('github.pr_check', {
            target: url,
            revision: seen.head,
            ...(baseRevision && { baseRevision }),
            ...((reuse.length || !first) && { reuseDraft: true }),
            edits: part,
            ...(first && choices),
            ...(first && a.fromDraft && !baseRevision && { tests }),
            ...(a.reviewFix && { reviewFix: a.reviewFix }),
          })
          rest = rest.slice(16)
        }
        return rest.length < edits.length ? { ...args, reuseDraft: true, edits: rest } : { ...args, ...choices }
      }
      // Until these edits pass, what earlier tests showed says nothing about them.
      if (edits.length || a.startOver || a.format) seen.tests = undefined
      remember(p, c, seen)
      let done: Row | undefined
      try {
        done = await step('github.pr_check', await carried())
      } finally {
        // The edits now belong to this commit even if their test failed. Until all of them do, the earlier copy stays.
        if (outdated.length)
          dropEdits(
            p,
            c,
            seen,
            !!baseRevision,
            // A merge that is already in the branch succeeds without saving, and its edits are no longer needed.
            savedEdits(p, c, seen, baseRevision).length >= outdated.length || (done && baseRevision)
              ? 'others'
              : 'this',
            baseRevision,
          )
      }
      if (done!.unresolved?.length)
        return answer(
          url,
          `${done!.unresolved.length === 1 ? '1 conflict' : done!.unresolved.length + ' conflicts'} left. The rest is saved; send the others with mergeTarget=true`,
          [...done!.checks, done!.text].filter(Boolean).join('\n'),
        )
      if (a.mergeTarget && a.tests) seen.mergeTests = a.tests
      seen.tests = done!.tests ?? seen.tests
      remember(p, c, seen)
      const kept = a.format ? [] : savedEdits(p, c, seen, baseRevision)
      return answer(
        url,
        kept.length
          ? `Tried ${countRows(kept)}, saved and ready to push`
          : a.format
            ? 'Formatting works. Push with format=true to publish it'
            : a.mergeTarget
              ? 'The target branch merges cleanly. Push with mergeTarget=true and a test to publish it'
              : 'This ran on the pull request as it is. Nothing was changed',
        [...done!.checks, done!.text].filter(Boolean).join('\n'),
      )
    }
    if (a.action === 'reply') {
      const thread = a.comment ? seen.threads[a.comment - 1] : undefined
      if (a.comment && !thread)
        throw new KitError(
          'failed',
          seen.threads.length
            ? `Choose a comment from 1 to ${seen.threads.length}.`
            : 'No open review comments were listed. Use status first.',
        )
      if (a.resolve && !thread) throw new KitError('failed', 'Choose the comment to resolve.')
      if (!a.body && !a.resolve) throw new KitError('failed', 'Say what to reply.')
      const posted = a.body
        ? await step('github.issue_update', { action: 'comment', target: thread?.url ?? url, body: a.body })
        : undefined
      if (a.resolve) {
        try {
          await step('github.issue_update', {
            action: 'resolve_thread',
            target: thread!.url,
            revision: seen.head,
            ...(thread!.id && { threadId: thread!.id }),
          })
        } catch (error) {
          if (!(error instanceof Stopped) || !posted) throw error
          return answer(
            url,
            'Reply posted, but the comment is still open: ' + error.receipt.summary,
            'Do not post the reply again. Use reply with resolve=true and no body.',
            'partial',
          )
        }
      }
      return answer(
        url,
        [posted && 'Reply posted', a.resolve && 'comment resolved'].filter(Boolean).join(', '),
        posted?.comment ?? thread?.url ?? '',
      )
    }
    const check = pickCheck(seen, a.check)
    if (!check) throw new KitError('failed', (a.check ? 'No such check. ' : 'No check has failed. ') + listChecks(seen))
    if (!a.body)
      throw new KitError('failed', 'Read the log first, then say in body why this change did not cause the failure.')
    if (!check.job)
      throw new KitError(
        'failed',
        `${check.name} does not run on GitHub Actions, so it cannot be restarted from here. Use log to read what it reported.`,
      )
    const failure = await step('github.repository', { action: 'job_diagnostics', job: check.job })
    const log = (failure.items as Row[]).flatMap((item) => item.jobLog ?? item.run ?? [])[0]
    if (!log?.runId || !log.attempt)
      throw new KitError('failed', 'GitHub did not return the failed run for this check.')
    const retried = await step('github.watch', {
      action: 'rerun_failed',
      target: url,
      revision: seen.head,
      runId: log.runId,
      attempt: log.attempt,
      note: a.body.slice(0, 240),
    })
    return answer(url, retried.confirmation ?? 'Checks restarted', check.name)
  } catch (error) {
    if (error instanceof Stopped) {
      const hint = [savedDraftHint(true), savedDraftHint(false)].find((text) => error.receipt.summary.includes(text))
      return hint
        ? {
            ...error.receipt,
            summary: error.receipt.summary.replace(
              hint,
              ' These edits are saved: more edits add to them, and startOver=true drops them.',
            ),
          }
        : error.receipt
    }
    if (!(error instanceof KitError)) throw error
    return {
      id: randomUUID(),
      outcome: error.outcome as Receipt['outcome'],
      summary: error.message.slice(0, 600),
      data: null,
      artifacts: [],
      provenance: [],
      next: null,
    }
  }
}
