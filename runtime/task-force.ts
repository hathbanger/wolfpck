import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

export type TaskForceLaneState = 'ready' | 'moving' | 'blocked'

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

export interface TaskForceLane {
  id: string
  number: number
  repo: string
  url: string
  title: string
  base: string
  owner: string
  state: TaskForceLaneState
  detail: string
  isDraft: boolean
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

export interface TaskForceSnapshot {
  routine: TaskForceRoutine | null
  funnel: {
    total: number
    ready: number
    moving: number
    blocked: number
    lanes: TaskForceLane[]
  }
  queue: TaskForceQueueItem[]
}

const MAX_LANES = 10
const MAX_QUEUE = 5

function safeJson(raw: unknown): Record<string, any> | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, any>)
      : null
  } catch {
    return null
  }
}

function classifyPullRequest(snap: Record<string, any>): {
  state: TaskForceLaneState
  detail: string
  needsHuman: 'approval' | 'review' | null
} {
  const isDraft = snap.isDraft === true || snap.draft === true
  const mergeable = String(snap.mergeable ?? '').toUpperCase()
  const mergeState = String(snap.mergeStateStatus ?? snap.mergeable_state ?? '').toUpperCase()
  const review = String(snap.reviewDecision ?? '').toUpperCase()
  const base = String(snap.baseBranch ?? snap.baseRefName ?? '')

  if (mergeable === 'CONFLICTING' || mergeState === 'DIRTY') {
    return { state: 'blocked', detail: 'Conflict', needsHuman: null }
  }
  if (review === 'CHANGES_REQUESTED') {
    return { state: 'blocked', detail: 'Changes requested', needsHuman: 'review' }
  }
  if (isDraft) {
    return { state: 'moving', detail: 'Draft', needsHuman: null }
  }
  if (mergeState === 'CLEAN' || mergeState === 'UNSTABLE') {
    return {
      state: 'ready',
      detail: mergeState === 'UNSTABLE' ? 'Ready (non-req red)' : 'Ready',
      needsHuman: null,
    }
  }
  if (mergeState === 'BLOCKED') {
    const needsApproval = review === 'REVIEW_REQUIRED' || base === 'main'
    return {
      state: needsApproval ? 'ready' : 'moving',
      detail: needsApproval ? 'Needs approval' : 'Checks / threads',
      needsHuman: needsApproval ? 'approval' : null,
    }
  }
  return { state: 'moving', detail: 'In CI', needsHuman: null }
}

function readTaskForceRoutine(p: Pick<Pack, 'rows'>): TaskForceRoutine | null {
  const rows = p.rows(
    `select r.id, r.member, a.name memberName, r.thread,
       coalesce(c.every_minutes, r.every_minutes) everyMinutes,
       r.next_at nextAt,
       c.paused_next pausedNext,
       coalesce(c.revision, 0) revision,
       (select count(*) from chat_routine_ticks k where k.routine = r.id) runs,
       case when lower(r.instruction) like '%task force%' then 0 else 1 end rank
     from chat_routines r
     join active_agents a on a.id = r.member
     left join chat_routine_controls c on c.routine = r.id
     where r.stopped = 0
       and (r.next_at is not null or c.paused_next is not null)
     order by rank asc, r.first_at desc
     limit 1`,
  )
  const row = rows[0]
  if (!row) return null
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

export function dashboardTaskForce(p: Pick<Pack, 'rows'>): TaskForceSnapshot {
  const routine = readTaskForceRoutine(p)

  const watchRows = p.rows(
    `select w.id, w.url, w.repository, w.number, w.snapshot, w.checked,
       a.name owner
     from github_watches w
     left join roster_agents a on a.id = w.member
     where w.status = 'watching'
       and json_extract(w.snapshot, '$.kind') = 'pull_request'
       and json_extract(w.snapshot, '$.state') = 'OPEN'
     order by w.checked desc, w.number desc`,
  )

  const seen = new Set<string>()
  const allLanes: TaskForceLane[] = []
  const queue: TaskForceQueueItem[] = []
  let ready = 0
  let moving = 0
  let blocked = 0

  for (const row of watchRows) {
    const link = githubItemLink(row.url)
    if (link?.kind !== 'PR' || seen.has(link.url)) continue
    seen.add(link.url)
    const snap = safeJson(row.snapshot) ?? {}
    const { state, detail, needsHuman } = classifyPullRequest(snap)
    if (state === 'ready') ready += 1
    else if (state === 'blocked') blocked += 1
    else moving += 1

    const base = String(snap.baseBranch ?? snap.baseRefName ?? '')
    const title = typeof snap.title === 'string' && snap.title.trim()
      ? snap.title.trim()
      : `PR #${link.number}`

    if (allLanes.length < MAX_LANES) {
      allLanes.push({
        id: String(row.id),
        number: link.number,
        repo: link.repo,
        url: link.url,
        title,
        base,
        owner: typeof row.owner === 'string' && row.owner.trim() ? row.owner.trim() : 'Wolf',
        state,
        detail,
        isDraft: snap.isDraft === true || snap.draft === true,
      })
    }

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

  return {
    routine,
    funnel: {
      total: ready + moving + blocked,
      ready,
      moving,
      blocked,
      lanes: allLanes,
    },
    queue,
  }
}
