import { requestedTier, routineTask, type RateLimits } from './model-usage.ts'
import type { Pack } from './store.ts'
import { nativeModelReview } from './workshop/model-finding.ts'

const nearLimit = 90
const routineSpacingMs = 60_000

type Task = NonNullable<ReturnType<Pack['claim']>>

function pressuredProviders(p: Pack, now: number): Set<string> {
  const providers = new Set<string>()
  for (const row of p.rows('select provider,body from model_rate_limits where at<=?', now)) {
    const limits = JSON.parse(row.body) as RateLimits
    const windows = limits.windows.filter((window) => !window.resetsAt || window.resetsAt * 1000 > now)
    // Exhaustion belongs to the provider's existing quota recovery path. Without a
    // reset time, a high reading cannot safely steer the queue indefinitely.
    if (windows.some((window) => window.usedPercent >= 100)) continue
    if (windows.some((window) => window.resetsAt && window.usedPercent >= nearLimit)) providers.add(row.provider)
  }
  return providers
}

function routineProvider(p: Pack, task: Task): string | undefined {
  if (task.executionBinding || task.issue_build || task.scoped_review || task.build_consultation) return
  if (task.parent) {
    if (
      !routineTask(p, task) ||
      nativeModelReview(p, task.id) ||
      p.rows('select 1 from model_evaluation_workers where task=?', task.id).length
    )
      return
  } else {
    if (
      requestedTier(p, task.id) !== 'auto' ||
      !p.rows(
        `select 1 from chat_routine_ticks t
      join work_watches w on w.routine=t.routine where t.task=?
      and not exists(select 1 from manual_work_watch_checks m where m.task=t.task)`,
        task.id,
      ).length
    )
      return
  }
  const row = p.one(
    `select case when g.id is not null and h.owner!=a.id then a.binding else h.binding end binding
    from threads h join agents a on a.id=? left join groups g on g.id=h.id where h.id=?`,
    task.owner,
    task.thread,
  )
  return JSON.parse(row.binding).provider
}

export class RoutineQuotaPacer {
  private readonly starts = new WeakMap<Pack, Map<string, number>>()

  claim(
    p: Pack,
    active: string[],
    ordinary: boolean,
    builds: boolean,
    now = Date.now(),
    sides = true,
    elsewhere = 0,
    repairs = true,
    github = true,
    checks = true,
  ) {
    const pressure = ordinary && pressuredProviders(p, now)
    if (!pressure || !pressure.size)
      return p.tx(() => p.claim(active, ordinary, builds, undefined, sides, elsewhere, repairs, github, checks))
    const starts = this.starts.get(p) ?? new Map<string, number>()
    let admittedProvider: string | undefined
    const task = p.tx(() =>
      p.claim(
        active,
        ordinary,
        builds,
        (candidate) => {
          if (candidate.epoch !== 0) return true
          const provider = routineProvider(p, candidate)
          if (!provider || !pressure.has(provider)) return true
          const lastStart = starts.get(provider)
          if (lastStart !== undefined && now - lastStart < routineSpacingMs) return false
          admittedProvider = provider
          return true
        },
        sides,
        elsewhere,
        repairs,
        github,
        checks,
      ),
    )
    // Claim commits before charging a slot. Deferred tasks stay queued with no new attempt.
    if (task && admittedProvider) {
      starts.set(admittedProvider, now)
      this.starts.set(p, starts)
    }
    return task
  }
}
