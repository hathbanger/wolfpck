import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { requiredAtObservation, requiredEntries, requirementMet } from './apps/required-checks.ts'
import { failedCheck } from './apps/pr-observation.ts'
import { archivedThreadIds, quietWatchCheck } from './task-visibility.ts'
import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

export type TaskForceLaneState = 'ready' | 'moving' | 'blocked'
export type TaskForceBucket = 'ready' | 'ci' | 'threads' | 'changes' | 'failed' | 'conflict' | 'draft'

export interface TaskForceRoutine {
  id: string
  member: string
  memberName: string
  thread: string
  everyMinutes: number
  nextAt: number | null
  paused: boolean
  revision: number
  runs: number
}

export interface TaskForceLaneActivity {
  wolf: string
  text: string
  at: number
  active: boolean
}

export interface TaskForceActivityItem {
  id: string
  prNumber: number
  prUrl: string
  wolf: string
  text: string
  at: number
  state: string
}

export interface TaskForceLane {
  id: string
  number: number
  repo: string
  url: string
  title: string
  base: string
  owner: string
  state: TaskForceLaneState
  bucket: TaskForceBucket
  detail: string
  threads: number
  isDraft: boolean
  lastActivity: TaskForceLaneActivity | null
}

export interface TaskForceQueueItem {
  id: string
  kind: 'approval' | 'review' | 'inbox'
  label: string
  detail: string
  actionLabel: string
  url?: string
  thread?: string
}

export interface TaskForceSquadMember {
  id: string
  name: string
  thread: string | null
  state: 'working' | 'queued' | 'idle'
  running: number
  queued: number
  openPrs: number
}

export interface TaskForceLap {
  slot: number
  taskId: string
  state: string
  title: string
  thread: string
}

export interface TaskForceLinearSnapshot {
  reportedProject?: string
  assignedOpen: number
  closed7d: number
  recentClosed: string[]
  updatedAt: number | null
}

export interface TaskForceCommentsSnapshot {
  total: number
  openThreads: number
  commentSources: number
  threadSources: number
}

export interface TaskForceScorecard {
  merged7d: number
  activeWolves: number
  playbooks: number
  latestPlaybook: string | null
  linear: TaskForceLinearSnapshot | null
  comments: TaskForceCommentsSnapshot
}

export interface TaskForceSnapshot {
  routine: TaskForceRoutine | null
  funnel: {
    total: number
    ready: number
    moving: number
    blocked: number
    active: number
    buckets: Record<TaskForceBucket, number>
    lanes: TaskForceLane[]
  }
  activity: TaskForceActivityItem[]
  queue: TaskForceQueueItem[]
  scorecard: TaskForceScorecard
  squad: TaskForceSquadMember[]
  laps: TaskForceLap[]
}

const MAX_QUEUE = 5
const MAX_ACTIVITY = 6
const ACTIVE_WINDOW_MS = 2 * 60 * 60_000
const ACTIVITY_LOOKBACK_MS = 24 * 60 * 60_000
// A bare #number must identify a single watched PR across the Pack.
const PR_REF_RE =
  /(?<![\w./-])(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/|(?:([\w.-]+\/[\w.-]+))?#)([1-9]\d*)\b/gi

const BUCKET_ORDER: Record<TaskForceBucket, number> = {
  ready: 0,
  ci: 1,
  threads: 2,
  changes: 3,
  failed: 4,
  conflict: 5,
  draft: 6,
}

function emptyBuckets(): Record<TaskForceBucket, number> {
  return { ready: 0, ci: 0, threads: 0, changes: 0, failed: 0, conflict: 0, draft: 0 }
}

function failedLabel(names: string[]) {
  if (names.length === 0) return 'Checks failed'
  return names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`
}

function checkName(check: { name?: string; path?: string }) {
  return (check.name ?? check.path ?? '').trim()
}

function rawFailedNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) =>
      typeof item === 'string' ? item : item && typeof item === 'object' ? (item.name ?? item.context ?? '') : '',
    )
    .map((s) => String(s).trim())
    .filter(Boolean)
}

function safeJson(raw: unknown): Record<string, any> | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, any>) : null
  } catch {
    return null
  }
}

function classifyPullRequest(snap: Record<string, any>): {
  state: TaskForceLaneState
  bucket: TaskForceBucket
  detail: string
  threads: number
  needsHuman: 'approval' | 'review' | null
} {
  const isDraft = snap.isDraft === true || snap.draft === true
  const mergeable = String(snap.mergeable ?? '').toUpperCase()
  const mergeState = String(snap.mergeStateStatus ?? snap.mergeable_state ?? '').toUpperCase()
  // The PR watcher stores the tracking snapshot, not GitHub's raw pull request.
  const review = String(snap.review ?? snap.reviewDecision ?? '').toUpperCase()
  const ci = String(snap.ci ?? '').toUpperCase()
  const base = snap.baseBranch ?? snap.baseRefName
  const threads = typeof snap.threads === 'number' && snap.threads > 0 ? snap.threads : 0

  if (mergeable === 'CONFLICTING' || snap.conflicted || mergeState === 'DIRTY') {
    return { state: 'blocked', bucket: 'conflict', detail: 'Conflict', threads, needsHuman: null }
  }
  if (isDraft) return { state: 'moving', bucket: 'draft', detail: 'Draft', threads, needsHuman: null }
  if (review === 'CHANGES_REQUESTED') {
    return { state: 'blocked', bucket: 'changes', detail: 'Changes requested', threads, needsHuman: 'review' }
  }
  const policy = snap.requiredChecks
  const currentPolicy = Boolean(snap.head && base && policy?.head === snap.head && policy.base === base)
  const hasCompletePolicy = currentPolicy && policy.complete === true
  const required = hasCompletePolicy ? requiredEntries(policy) : []
  const requiredFailed = required.filter((check) => failedCheck(check.state))
  if (requiredFailed.length > 0) {
    return {
      state: 'blocked',
      bucket: 'failed',
      detail: failedLabel(requiredFailed.map(checkName).filter(Boolean)),
      threads,
      needsHuman: null,
    }
  }
  // When required-check policy is complete for this head/base, ignore non-required check failures (e.g., License compliance check).
  if (!hasCompletePolicy && (failedCheck(ci) || snap.failed?.length)) {
    return {
      state: 'blocked',
      bucket: 'failed',
      detail: failedLabel(rawFailedNames(snap.failed)),
      threads,
      needsHuman: null,
    }
  }
  if (threads > 0) {
    return {
      state: 'blocked',
      bucket: 'threads',
      detail: threads === 1 ? '1 thread' : `${threads} threads`,
      threads,
      needsHuman: null,
    }
  }
  if (required.some((check) => !requirementMet(check))) {
    return { state: 'moving', bucket: 'ci', detail: 'In CI', threads, needsHuman: null }
  }
  if (!hasCompletePolicy && (ci === 'PENDING' || ci === 'EXPECTED')) {
    return { state: 'moving', bucket: 'ci', detail: 'In CI', threads, needsHuman: null }
  }

  const incomplete = currentPolicy && !hasCompletePolicy
  const allRequiredMet = hasCompletePolicy ? required.every((check) => requirementMet(check)) : ci === 'SUCCESS'
  const checked = !incomplete && mergeable === 'MERGEABLE' && allRequiredMet && snap.threads === 0
  if (review === 'REVIEW_REQUIRED') {
    return checked && base === 'main'
      ? { state: 'ready', bucket: 'ready', detail: 'Needs approval', threads, needsHuman: 'approval' }
      : { state: 'moving', bucket: 'ci', detail: 'Waiting for review', threads, needsHuman: null }
  }
  if (
    mergeState === 'CLEAN' ||
    (checked && (review === 'APPROVED' || (hasCompletePolicy && base !== 'main')) && mergeState !== 'BLOCKED')
  ) {
    return { state: 'ready', bucket: 'ready', detail: 'Ready', threads, needsHuman: null }
  }
  return { state: 'moving', bucket: 'ci', detail: 'Waiting for checks or review', threads, needsHuman: null }
}

// The existing schedule starts with a Task Force Lap heading, optionally prefixed by the Pack name.
// A reference to the Task Force in an unrelated instruction must not expose controls for that job.
function taskForceHeading(instruction: string, packName: string) {
  const text = instruction.trimStart().toLowerCase()
  const prefix = packName.trim().toLowerCase() + ' '
  const matches = (value: string) =>
    /^task force(?: lap)?(?:\s*\([^()]*\))?\.?$/.test(value.split(/[\r\n:]/, 1)[0].trim())
  return matches(text) || (text.startsWith(prefix) && matches(text.slice(prefix.length)))
}

function readTaskForceRoutine(p: Pick<Pack, 'rows'>): TaskForceRoutine | null {
  const rows = p
    .rows(
      `select r.id, r.member, a.name memberName, r.thread,
       coalesce(c.every_minutes, r.every_minutes) everyMinutes,
       r.next_at nextAt,
       c.paused_next pausedNext,
       coalesce(c.revision, 0) revision,
       (select count(*) from chat_routine_ticks k where k.routine = r.id) runs, r.instruction, (select name from pack) packName
     from chat_routines r
     join active_agents a on a.id = r.member
     join active_threads t on t.id = r.thread and t.owner = r.member and t.peer is null
     left join chat_routine_controls c on c.routine = r.id
     where r.stopped = 0
       and (r.next_at is not null or c.paused_next is not null)
       and lower(r.instruction) like '%task force%'
       and not exists(select 1 from groups g where g.id = r.thread)
       and not exists(select 1 from work_watches w where w.routine = r.id)
       and not exists(select 1 from slack_report_routines s where s.routine = r.id)`,
    )
    .filter((r) => taskForceHeading(r.instruction, r.packName))
  // Never pick an arbitrary schedule for Run lap, Pause or Resume.
  if (rows.length !== 1) return null
  const row = rows[0]
  return {
    id: String(row.id),
    member: String(row.member),
    memberName: String(row.memberName ?? 'Host'),
    thread: String(row.thread),
    everyMinutes: Number(row.everyMinutes ?? 0),
    nextAt: row.nextAt == null ? null : Number(row.nextAt),
    paused: row.pausedNext != null,
    revision: Number(row.revision ?? 0),
    runs: Number(row.runs ?? 0),
  }
}

const OPEN_ISSUES_RE = /^Verified (\d+) (?:unique )?open ([A-Z][A-Z0-9]*|Linear) issues? assigned to \S/

function readLinearSnapshot(p: Pack, routine: TaskForceRoutine | null): TaskForceLinearSnapshot | null {
  let snapshot: TaskForceLinearSnapshot | null = null
  const file = join(p.dir, 'task-force-linear.json')
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (Number.isSafeInteger(parsed?.assignedOpen) && parsed.assignedOpen >= 0) {
        snapshot = {
          assignedOpen: parsed.assignedOpen,
          closed7d: Number.isSafeInteger(parsed.closed7d) && parsed.closed7d >= 0 ? parsed.closed7d : 0,
          recentClosed: Array.isArray(parsed.recentClosed)
            ? parsed.recentClosed.filter((item: unknown) => typeof item === 'string' && item.trim()).slice(0, 6)
            : [],
          updatedAt: Number.isSafeInteger(parsed.updatedAt) && parsed.updatedAt > 0 ? parsed.updatedAt : null,
        }
      }
    } catch {
      // A new snapshot may still be in the process of being written.
    }
  }

  // Scope text reports to completed runs of the same routine as the controls.
  // An issue count in ordinary chat does not identify a project or assignee.
  if (!routine) return snapshot
  const latest = p.rows(
    `select u.text, u.at from chat_routine_ticks k
     join tasks t on t.id = k.task
     join task_public_updates u on u.task = t.id
     where k.routine = ? and t.thread = ? and t.owner = ? and t.state = 'completed'
       and u.at > ? and u.text like 'Verified %'
     order by u.at desc, u.id desc
     limit 20`,
    routine.id,
    routine.thread,
    routine.member,
    snapshot?.updatedAt ?? 0,
  )
  for (const row of latest) {
    const m = OPEN_ISSUES_RE.exec(row.text)
    if (m && Number.isSafeInteger(Number(m[1]))) {
      return {
        assignedOpen: Number(m[1]),
        reportedProject: m[2],
        closed7d: 0,
        recentClosed: [],
        updatedAt: row.at,
      }
    }
  }
  return snapshot
}

export function dashboardTaskForce(p: Pack): TaskForceSnapshot {
  const routine = readTaskForceRoutine(p)

  // Match watchObservation's generation and freshness checks in one query for the whole Pack.
  const watchRows = p.rows(
    `select w.id, w.member, w.url, w.snapshot, l.snapshot live, l.observed, a.name owner
     from github_watches w
     left join watch_live l on l.watch=w.id and l.generation=w.generation and l.observed>w.checked
     left join roster_agents a on a.id = w.member
     where w.status = 'watching'
       and json_extract(coalesce(l.snapshot,w.snapshot), '$.kind') = 'pull_request'
       and json_extract(coalesce(l.snapshot,w.snapshot), '$.state') = 'OPEN'
     order by coalesce(l.observed,w.checked) desc, w.number desc`,
  )

  const byMember = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const allLanes: TaskForceLane[] = []
  const queue: TaskForceQueueItem[] = []
  let ready = 0
  let moving = 0
  let blocked = 0
  let commentSources = 0
  let threadSources = 0
  let totalComments = 0
  let openThreads = 0
  const buckets = emptyBuckets()

  for (const row of watchRows) {
    const link = githubItemLink(row.url)
    if (link?.kind !== 'PR') continue
    const urls = byMember.get(row.member) ?? new Set<string>()
    urls.add(link.url)
    byMember.set(row.member, urls)
    if (seen.has(link.url)) continue
    seen.add(link.url)
    const baseline = safeJson(row.snapshot) ?? {}
    const snap = safeJson(row.live) ?? baseline
    if (snap !== baseline) {
      snap.requiredChecks =
        requiredAtObservation(snap, baseline.requiredChecks, row.observed) ?? baseline.requiredChecks
    }
    const { state, bucket, detail, threads, needsHuman } = classifyPullRequest(snap)
    if (state === 'ready') ready += 1
    else if (state === 'blocked') blocked += 1
    else moving += 1
    buckets[bucket] += 1
    // Comments and unresolved review threads are separate GitHub counts. A list of
    // recent comments can be truncated and cannot stand in for the total.
    if (Number.isSafeInteger(snap.totalComments) && snap.totalComments >= 0) {
      commentSources++
      totalComments += snap.totalComments
    }
    if (Number.isSafeInteger(snap.threads) && snap.threads >= 0) {
      threadSources++
      openThreads += snap.threads
    }

    const base = String(snap.baseBranch ?? snap.baseRefName ?? '')
    const title = typeof snap.title === 'string' && snap.title.trim() ? snap.title.trim() : `PR #${link.number}`

    allLanes.push({
      id: String(row.id),
      number: link.number,
      repo: link.repo,
      url: link.url,
      title,
      base,
      owner: typeof row.owner === 'string' && row.owner.trim() ? row.owner.trim() : 'Wolf',
      state,
      bucket,
      detail,
      threads,
      isDraft: snap.isDraft === true || snap.draft === true,
      lastActivity: null,
    })

    if (needsHuman && queue.length < MAX_QUEUE) {
      queue.push({
        id: `pr-${link.repo}-${link.number}`,
        kind: needsHuman,
        label: needsHuman === 'approval' ? `Approve #${link.number}` : `Review #${link.number}`,
        detail: `${base || 'branch'} · ${title}`.slice(0, 88),
        actionLabel: 'Open PR',
        url: link.url,
      })
    }
  }

  const mergedCutoff = Date.now() - 7 * 86_400_000
  const mergedRow = p.rows(
    `select count(distinct url) n from github_watches
     where status = 'finished'
       and json_extract(snapshot, '$.kind') = 'pull_request'
       and json_extract(snapshot, '$.state') = 'MERGED'
       and checked >= ?`,
    mergedCutoff,
  )[0]
  const pubRows = p.rows(`select name from memory_publications order by rowid desc`)
  const squadRows = p.rows(
    `select a.id, a.name,
       (select h.id from app_threads h where h.owner = a.id and h.peer is null
          and not exists (select 1 from groups g where g.id = h.id) limit 1) thread,
       (select count(*) from tasks t where t.owner = a.id and t.state = 'running') running,
       (select count(*) from tasks t where t.owner = a.id and t.state = 'queued') queued
     from roster_agents a
     order by a.name asc`,
  )
  const active = squadRows
    .map((r) => {
      const running = Number(r.running ?? 0)
      const queued = Number(r.queued ?? 0)
      const openPrs = byMember.get(r.id)?.size ?? 0
      return {
        id: String(r.id),
        name: String(r.name),
        thread: r.thread == null ? null : String(r.thread),
        state: running > 0 ? ('working' as const) : queued > 0 ? ('queued' as const) : ('idle' as const),
        running,
        queued,
        openPrs,
      }
    })
    .filter((m) => m.running > 0 || m.queued > 0 || m.openPrs > 0)
    .sort((a, b) => b.running - a.running || b.openPrs - a.openPrs || b.queued - a.queued)
  const squad = active.slice(0, 8)
  const activeWolves = active.filter((m) => m.running > 0 || m.openPrs > 0).length

  const laps: TaskForceLap[] = routine
    ? p
        .rows(
          `select k.slot, k.task taskId, t.state, t.display_title title, t.thread
           from chat_routine_ticks k
           join tasks t on t.id = k.task
           where k.routine = ?
           order by k.slot desc
           limit 5`,
          routine.id,
        )
        .map((r) => ({
          slot: Number(r.slot),
          taskId: String(r.taskId),
          state: String(r.state),
          title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : `Lap ${r.slot}`,
          thread: String(r.thread),
        }))
    : []

  const laneByNumber = new Map<number, TaskForceLane | null>()
  const laneByRef = new Map<string, TaskForceLane>()
  for (const lane of allLanes) {
    laneByNumber.set(lane.number, laneByNumber.has(lane.number) ? null : lane)
    laneByRef.set(`${lane.repo}#${lane.number}`, lane)
  }

  const now = Date.now()
  const updateRows = allLanes.length
    ? p.rows(
        `select u.id, u.at, u.text, t.state, a.name wolf
     from task_public_updates u
     join tasks t on t.id = u.task
     join roster_agents a on a.id = t.owner
     where u.at >= ?
       and t.thread in (select id from active_threads)
       and t.thread not in (select value from json_each(?))
       and not ${quietWatchCheck}
     order by u.at desc, u.id desc
     limit 200`,
        now - ACTIVITY_LOOKBACK_MS,
        JSON.stringify([...archivedThreadIds(p)]),
      )
    : []

  const activity: TaskForceActivityItem[] = []
  for (const row of updateRows) {
    const text = typeof row.text === 'string' ? row.text.trim().replace(/\s+/g, ' ') : ''
    if (!text) continue
    const wolf = typeof row.wolf === 'string' && row.wolf.trim() ? row.wolf.trim() : 'Wolf'
    const at = Number(row.at ?? 0)
    const state = String(row.state ?? '')
    const isRunning = state === 'running' || state === 'queued' || state === 'waiting_for_teammate'
    const seenInRow = new Set<string>()
    for (const match of text.matchAll(PR_REF_RE)) {
      const repo = (match[1] ?? match[2])?.toLowerCase()
      const prNum = Number(match[3])
      const lane = repo ? laneByRef.get(`${repo}#${prNum}`) : laneByNumber.get(prNum)
      if (!lane || seenInRow.has(lane.id)) continue
      seenInRow.add(lane.id)
      const shortText = text.length > 160 ? `${text.slice(0, 159)}…` : text
      if (!lane.lastActivity) {
        lane.lastActivity = {
          wolf,
          text: shortText,
          at,
          active: isRunning || now - at <= ACTIVE_WINDOW_MS,
        }
      }
      if (activity.length < MAX_ACTIVITY) {
        activity.push({
          id: `${row.id}-${lane.id}`,
          prNumber: prNum,
          prUrl: lane.url,
          wolf,
          text: shortText,
          at,
          state,
        })
      }
    }
  }

  const activeCount = allLanes.filter((lane) => lane.lastActivity?.active).length
  allLanes.sort(
    (a, b) =>
      Number(Boolean(b.lastActivity?.active)) - Number(Boolean(a.lastActivity?.active)) ||
      BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] ||
      b.number - a.number,
  )

  return {
    routine,
    funnel: {
      total: ready + moving + blocked,
      ready,
      moving,
      blocked,
      active: activeCount,
      buckets,
      lanes: allLanes,
    },
    activity,
    queue,
    scorecard: {
      merged7d: Number(mergedRow?.n ?? 0),
      activeWolves,
      playbooks: pubRows.length,
      latestPlaybook: pubRows[0]?.name ? String(pubRows[0].name) : null,
      linear: readLinearSnapshot(p, routine),
      comments: {
        total: totalComments,
        openThreads,
        commentSources,
        threadSources,
      },
    },
    squad,
    laps,
  }
}
