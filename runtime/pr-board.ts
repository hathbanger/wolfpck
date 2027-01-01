import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { externalEvidenceUrl } from './toolkit/evidence-url.ts'
import { careRecord, carePresentation } from './apps/watch-care.ts'
import { heldRepairNeed } from './apps/repair-restarts.ts'
import { packPolling } from './apps/watch-policy.ts'
import { failedCheck } from './apps/pr-observation.ts'
import { pendingCheck, requiredEntries, requirementMet } from './apps/required-checks.ts'
import type { WatchThread } from './apps/watch-threads.ts'
import { prNext, prProblems, type PrAction, type PrGroup } from './pr-next.ts'
import { pullRequestMergeRevision, sentinelApproval, watchControlRevision, watchObservation } from './github-watches.ts'

const landedFor = 7 * 86400_000
const landedShown = 30

const watchRows = (p: Pack, where: string, ...args: (string | number)[]): Row[] =>
  p.rows(
    `select w.*,a.name owner,m.consent,m.base merge_base,m.detail merge_detail,m.head merge_head,
      (select t.state from github_watch_checks x join tasks t on t.id=x.task
        where x.watch=w.id and x.generation=w.generation and t.state in ('queued','running') limit 1) pollState
      from github_watches w join active_agents a on a.id=w.member left join watch_merge m on m.watch=w.id
      where json_extract(w.snapshot,'$.kind')='pull_request' and ${where}`,
    ...args,
  )

type Repair = { state: 'queued' | 'running'; agent: string; ahead: number }
type Ask = { line: string; label: string; url: string }

/** Repairs under way, with how many of the same agent's repairs come first. An agent works on one at a time. */
function repairs(p: Pack) {
  const ahead = new Map<string, number>()
  return new Map<string, Repair>(
    p
      .rows(
        `select t.id,t.owner,t.state,a.name from watch_care c join tasks t on t.id=c.task join agents a on a.id=t.owner
          where t.state in ('queued','running') order by t.state='running' desc,t.rowid`,
      )
      .map((task) => {
        const place = ahead.get(task.owner) ?? 0
        ahead.set(task.owner, place + 1)
        return [task.id, { state: task.state, agent: task.name, ahead: place }]
      }),
  )
}

function repairLine(repair: Repair, problem?: string) {
  const what = problem ?? 'There is new feedback'
  if (repair.state === 'running') return `${what}. ${repair.agent} is working on it now`
  if (!repair.ahead) return `${what}. ${repair.agent} is on it next`
  return `${what}. ${repair.agent} gets to it after ${repair.ahead === 1 ? 'one other' : repair.ahead + ' others'}`
}

/** Work only someone with more access on GitHub can do, and the page where they do it. */
function outsideAsk(w: Row, s: ReturnType<typeof watchObservation>['snapshot']): Ask | undefined {
  const thread = s.openThreads?.find((item: WatchThread) => item.disposition === 'access')
  if (thread)
    return {
      line: `A repository maintainer has to change ${thread.path}. Agents can't edit that file`,
      label: 'Open comment',
      url: thread.url,
    }
  const runs = s.requiredChecks?.workflowApprovals?.runs.filter((run) => run.status === 'admin-needed') ?? []
  if (runs.length === 1)
    return { line: `A repository admin has to approve the “${runs[0].name}” run`, label: 'Open run', url: runs[0].url }
  if (runs.length)
    return {
      line: `A repository admin has to approve ${runs.length} workflow runs`,
      label: 'Open checks',
      url: w.url + '/checks',
    }
}

/** Reads one watch from the store and says who has the next move on it. */
export function pullRequestNext(
  p: Pack,
  w: Row,
  packPaused = !!p.one('select paused from pack').paused,
  underWay = repairs(p),
) {
  const { snapshot: s, checked } = watchObservation(p, w)
  const care = w.status === 'watching' ? careRecord(p, w.id) : undefined
  const shown = care && carePresentation(care, w, s, packPaused, w.thread)
  const repair = packPaused ? undefined : underWay.get(care?.task)
  const ask = shown?.group === 'maintainer' ? outsideAsk(w, s) : undefined
  const held = care ? sentinelApproval(p, w.id, s) : undefined
  const approval = held?.status === 'sent' ? undefined : held
  const next = prNext(s, {
    ...(care &&
      shown && {
        care: {
          group: shown.group,
          summary:
            ask?.line ?? (repair && shown.group !== 'decision' ? repairLine(repair, prProblems(s)[0]) : shown.summary),
          running: !!repair,
          retryAt: care.next_work,
          need: heldRepairNeed(care, s),
        },
      }),
    merging: !!w.merge_base,
    mergeDetail: w.merge_head && w.merge_head === s.head ? w.merge_detail : null,
    approval: approval && { name: 'Sentinel' },
    paused: w.status === 'paused',
    error: w.error,
  })
  return { next, snapshot: s, checked, care, approval, repair, ask: ask?.line === next.line ? ask : undefined }
}

export type BoardRow = {
  id: string
  title: string
  number: number
  repository: string
  url: string
  agent: string
  thread: string
  status: string
  base?: string
  checked: number
  followed: boolean
  problem?: string
  repair?: 'queued' | 'running'
  link?: { label: string; url: string }
  merging: boolean
  next: { group: PrGroup; line: string; action?: PrAction }
  controlRevision?: string
  mergeRevision?: string
  approval?: { url: string; attempt: number }
  question?: { id: string; version: number; text: string }
}

export function pullRequestBoard(p: Pack, now = Date.now()) {
  const paused = !!p.one('select paused from pack').paused
  const open = watchRows(p, "w.status in ('watching','paused') order by w.number desc")
  const landed = watchRows(
    p,
    `w.status='finished' and json_extract(w.snapshot,'$.state')='MERGED' and w.checked>? order by w.checked desc limit ${landedShown}`,
    now - landedFor,
  )
  const underWay = repairs(p)
  const rows = [...open, ...landed].map((w): BoardRow => {
    const { next, snapshot: s, checked, care, approval, repair, ask } = pullRequestNext(p, w, paused, underWay)
    const card =
      next.action === 'answer' &&
      p.rows(
        "select id,version,scope from cards where task=? and kind='input' and state='pending' and json_extract(scope,'$.checking') is null",
        care!.task,
      )[0]
    const live = s.state === 'OPEN'
    return {
      id: w.id,
      title: s.title,
      number: w.number,
      repository: w.repository,
      url: w.url,
      agent: w.owner,
      thread: w.thread,
      status: w.status,
      base: s.baseBranch,
      checked,
      followed: !!care,
      problem: prProblems(s)[0],
      merging: !!w.merge_base,
      ...(repair && { repair: repair.state }),
      ...(ask && { link: { label: ask.label, url: ask.url } }),
      next: next.action === 'answer' && !card ? { group: next.group, line: next.line } : next,
      ...(live && { controlRevision: watchControlRevision(w), mergeRevision: pullRequestMergeRevision(w, s) }),
      ...(approval && { approval: { url: approval.url, attempt: approval.attempt } }),
      ...(card && { question: { id: card.id, version: card.version, text: JSON.parse(card.scope).question } }),
    }
  })
  return { paused, pollMinutes: packPolling(p), rows }
}

export function pullRequestDetail(p: Pack, id: string) {
  const w = watchRows(p, 'w.id=?', id)[0]
  if (!w) return null
  const { snapshot: s } = watchObservation(p, w)
  const required = requiredEntries(s.requiredChecks)
  const steps = new Map(required.map((check) => [check.name, check.failedSteps]))
  const checks = new Map<string, { name: string; state: string; url?: string; required: boolean }>()
  for (const check of s.checks ?? []) checks.set(check.name, { ...check, required: steps.has(check.name) })
  for (const check of required)
    if (!checks.has(check.name) || !requirementMet(check)) checks.set(check.name, { ...check, required: true })
  const rank = (state: string) => (failedCheck(state) ? 0 : pendingCheck(state) || state === 'EXPECTED' ? 1 : 2)
  const safe = (url?: string) => (url && externalEvidenceUrl(url) ? { url } : {})
  return {
    id,
    checks: [...checks.values()]
      .map((check) => ({
        name: check.name,
        result: (['failed', 'pending', 'passed'] as const)[rank(check.state)],
        required: check.required,
        steps: failedCheck(check.state) ? (steps.get(check.name) ?? []) : [],
        ...safe(check.url),
      }))
      .sort(
        (a, b) =>
          ['failed', 'pending', 'passed'].indexOf(a.result) - ['failed', 'pending', 'passed'].indexOf(b.result) ||
          a.name.localeCompare(b.name),
      ),
    threads: (s.openThreads ?? []).map((thread) => ({
      path: thread.path,
      ...safe(thread.url),
      waitsOn: thread.disposition === 'access' ? 'maintainer' : undefined,
    })),
    openThreads: s.threads ?? null,
    attempts: p.rows(
      `select r.strategy,r.note,r.dependency,t.state,a.name agent from watch_repair_rounds r
        join watch_care_jobs j on j.task=r.task join tasks t on t.id=r.task left join agents a on a.id=t.owner
        where j.watch=? order by r.rowid desc limit 5`,
      id,
    ) as { strategy: string; note: string | null; dependency: string | null; state: string; agent: string }[],
    followers: p.rows(
      `select u.thread,a.name from watch_subscribers u join active_threads h on h.id=u.thread
        join active_agents a on a.id=h.owner where u.watch=? and u.thread!=? order by a.name`,
      id,
      w.thread,
    ) as { thread: string; name: string }[],
  }
}
