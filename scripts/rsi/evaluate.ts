import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { replySamples } from '../../runtime/reply-samples.ts'
import { contextExpiredFunction } from '../../runtime/source-context.ts'
import { replyCounts, countReplies, feedbackQueue, countQueue } from './reply-outcomes.ts'
import {
  learningWindow,
  RepairHistory,
  runnerEvidence,
  trialVersion,
  type Check,
} from '../../runtime/apps/repair-learning.ts'
import { collect, type Evidence } from './ledger.ts'
import { countQuests, questCounts } from './side-quests.ts'
import { countSignals, signalCounts } from './session-signals.ts'
import { repairRounds, score, compareTrial, hasTrialSchema, type Round } from '../../runtime/apps/repair-outcomes.ts'

export const day = 86400000
type Baseline = { at: number; tested: number; blocked: number }
type Forecast = {
  at: number
  number: number
  head: string
  offered: number
  tested: number
  hits: number
  threshold: number
}

// Predict before the first recorded model attempt. Outcomes become available only at their own timestamps.
// Rechecks that were never made are unscored. One suite cannot earn multiple hits within a job.
export function replay(rounds: Round[], observations: Check[], now: number) {
  const history = new RepairHistory()
  const byTask = new Map<string, Check[]>()
  for (const x of observations) {
    const group = byTask.get(x.task) ?? []
    group.push(x)
    byTask.set(x.task, group)
  }
  let offset = 0
  function advance(until: number) {
    while (offset < observations.length && observations[offset].at < until) history.observe(observations[offset++])
  }
  const forecasts: Forecast[] = [],
    baseline: Baseline[] = []
  for (const r of [...rounds].sort((a, b) => a.started - b.started)) {
    if (
      !r.started ||
      r.arm === 'hint' ||
      !['repair', 'behavior_review'].includes(r.strategy) ||
      r.started >= now ||
      r.at >= now
    )
      continue
    advance(r.started)
    const prediction = history.predict(r.watch, r.head, r.started)
    const outcomes = new Map<string, string>()
    for (const x of byTask.get(r.task) ?? []) {
      if (x.at >= r.started && x.at <= r.at && x.head === r.head && x.watch === r.watch)
        if (!outcomes.has(x.path) || x.outcome !== 'missing-dependency') outcomes.set(x.path, x.outcome)
    }
    const blocked = [...outcomes].filter(([, label]) => label === 'missing-dependency')
    baseline.push({ at: r.at, tested: outcomes.size, blocked: blocked.length })
    if (!prediction) continue
    forecasts.push({
      at: r.at,
      number: r.number,
      head: r.head.slice(0, 8),
      offered: prediction.paths.length,
      tested: prediction.paths.filter((path) => outcomes.has(path)).length,
      hits: blocked.filter(([path]) => prediction.paths.includes(path)).length,
      threshold: prediction.threshold,
    })
  }
  advance(now)
  return { forecasts, baseline, policy: history.policy(now), history }
}

export function reviewQueue(rows: Round[]) {
  const groups = new Map<string, Round[]>()
  for (const row of rows) {
    if (!/^[a-f0-9]{40}$/.test(row.head)) continue
    const key = row.watch + '/' + row.head
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return [...groups.values()]
    .flatMap((group) => {
      const missed = group.filter((r) => !r.pushed && !r.resolved)
      if (missed.length < 2) return []
      const { number, head } = group[0]
      return [
        {
          number,
          head: head.slice(0, 8),
          rounds: group.length,
          actions: group.length - missed.length,
          repeated: missed.filter(
            (r) => r.signature && group.some((other) => other.signature === r.signature && other.at < r.at),
          ).length,
          unconfirmed: missed.length,
          uncached: missed.reduce((n, r) => n + r.uncached, 0),
          missing: missed.filter((r) => r.dependencies).length,
        },
      ]
    })
    .sort((a, b) => b.uncached - a.uncached)
    .slice(0, 6)
}

function ownerJobs(db: DatabaseSync, from: number, to: number) {
  // Match harness-scorecard's owner-initiated roots with tool activity and unscreened input cards.
  const row = db
    .prepare(
      `with jobs as (select t.root,min(t.state='completed') done from tasks t
    join events e indexed by events_by_task_kind on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
    where t.parent is null and e.at>=?1 and e.at<?2 and exists(select 1 from kit_activity k where k.root=t.root and k.at>=?1 and k.at<?2)
    group by t.root), asked as (select distinct t.root from cards c join tasks t on t.id=c.task join events e on e.task=t.id
    and e.kind='card' and json_extract(e.body,'$.id')=c.id where c.kind='input' and json_extract(c.scope,'$.screen.decision') is null and e.at>=?1 and e.at<?2)
    select count(*) jobs,count(*) filter(where done=1 and asked.root is null) completed,
    count(asked.root) asked from jobs left join asked using(root)`,
    )
    .get({ '?1': from, '?2': to })
  return row as { jobs: number; completed: number; asked: number }
}

function workshop(db: DatabaseSync, sources: Set<string>) {
  const states = db.prepare('select state,count(*) n from dexter_engineering group by state').all()
  const totals = Object.fromEntries(states.map((r) => [String(r.state), Number(r.n)])) as Record<string, number>
  const pending = db
    .prepare(
      `select count(*) n from dexter_replay_blockers b join dexter_engineering e using(incident) where e.state='verifying'`,
    )
    .get()!
  const skills = db
    .prepare(
      `select count(*) applied,count(*) filter(where outcome='failed') failed from skill_uses where outcome in ('applied','failed')`,
    )
    .get()!
  const waiting = db
    .prepare(
      `select i.resolved,i.pack from dexter_engineering e join dexter_watch_incidents i
    on i.id=e.incident where e.state='verifying'`,
    )
    .all()
  const closed = waiting.filter((row) => row.resolved !== null).length
  const unavailable = waiting.filter((row) => row.resolved === null && !sources.has(String(row.pack))).length
  return {
    closed,
    unavailable,
    active: waiting.length - closed - unavailable,
    engineering: totals,
    blockedReplays: Number(pending.n),
    judged: Number(skills.applied),
    failed: Number(skills.failed),
  }
}

export function evaluate(packs: string, now = Date.now(), evidence?: Evidence) {
  const dirs = readdirSync(packs, { withFileTypes: true }).filter(
    (d) => d.isDirectory() && existsSync(join(packs, d.name, 'state.sqlite')),
  )
  const ids = new Set(dirs.map((d) => d.name))
  const all: Round[] = [],
    trials: Round[] = [],
    forecasts: Forecast[] = [],
    baseline: Baseline[] = []
  const policies: { threshold: number; hits: number; sample: number; name: string; held: boolean }[] = []
  const queue = feedbackQueue()
  const windows = [1, 7].map((days) => ({
    days,
    conflictHolds: null as number | null,
    quests: [questCounts(), questCounts()],
    sessions: [signalCounts(), signalCounts()],
    feedback: [replyCounts(), replyCounts()],
    owners: [
      { jobs: 0, completed: 0, asked: 0 },
      { jobs: 0, completed: 0, asked: 0 },
    ],
  }))
  let sources = 0,
    workshopStats: ReturnType<typeof workshop> | undefined
  for (const dir of dirs) {
    const file = join(packs, dir.name, 'state.sqlite')
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
    try {
      db.exec('pragma query_only=ON; begin')
      const name = String(db.prepare('select name from pack').get()!.name)
      const table = (n: string) => !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(n)
      if (table('workshop_identity')) workshopStats = workshop(db, ids)
      const rounds = repairRounds(db, now - 14 * day, now, trialVersion)
      const trial = repairRounds(db, 0, now, trialVersion, true)
      all.push(...rounds)
      trials.push(...trial)
      if (rounds.length) {
        const observations = runnerEvidence(db, now - 16 * day - learningWindow, now)
        const result = replay(rounds, observations, now)
        forecasts.push(...result.forecasts)
        baseline.push(...result.baseline)
        const comparison = compareTrial(trial)
        const held =
          comparison.incomplete ||
          comparison.regression ||
          (hasTrialSchema(db) && !!db.prepare('select 1 from watch_repair_stops where version=?').get(trialVersion))
        policies.push({ name, ...result.policy, held })
        if (evidence) {
          const sample = collect(db, dir.name, result.history, rounds, observations, now, held)
          evidence.proposals.push(...sample.proposals)
          evidence.observations.push(...sample.observations)
        }
      }
      db.function('context_expired', contextExpiredFunction(db))
      const replies = table('reply_feedback') ? replySamples(db, 0, now) : null
      if (replies) countQueue(db, replies, queue)
      for (const window of windows) {
        const { days, owners } = window
        if (table('watch_conflict_holds')) {
          const held = db
            .prepare('select count(*) n from watch_conflict_holds where at>=? and at<?')
            .get(now - days * day, now)!
          window.conflictHolds = (window.conflictHolds ?? 0) + Number(held.n)
        }
        for (const [i, total] of owners.entries()) {
          const to = now - i * days * day
          if (replies) countReplies(db, replies, to - days * day, to, window.feedback[i])
          countQuests(db, to - days * day, to, window.quests[i])
          countSignals(db, to - days * day, to, window.sessions[i])
          const row = ownerJobs(db, to - days * day, to)
          total.jobs += row.jobs
          total.completed += row.completed
          total.asked += row.asked
        }
      }
      sources++
    } finally {
      db.close()
    }
  }
  if (!sources) throw Error('No Pack databases found.')
  const periods = windows.map(({ days, owners, conflictHolds, sessions, feedback, quests }) => {
    const start = now - days * day,
      active = all.filter((r) => r.at >= start)
    const eligible = baseline.filter((x) => x.at >= start)
    const blocked = eligible.reduce((n, x) => n + x.blocked, 0)
    const checked = eligible.reduce((n, x) => n + x.tested, 0)
    const predicted = forecasts.filter((f) => f.at >= start)
    const rechecked = predicted.reduce((s, f) => s + f.tested, 0)
    const hits = predicted.reduce((s, f) => s + f.hits, 0)
    return {
      days,
      owners,
      conflictHolds,
      sessions,
      quests,
      feedback,
      score: score(active),
      previous: score(all.filter((r) => r.at >= start - days * day && r.at < start)),
      predictions: {
        blocked,
        checked,
        jobs: predicted.length,
        paths: predicted.reduce((s, f) => s + f.offered, 0),
        rechecked,
        hits,
      },
      queue: reviewQueue(active),
      recent: predicted
        .filter((f) => f.tested)
        .sort((a, b) => b.at - a.at)
        .slice(0, 6),
    }
  })
  const trend = Array.from({ length: 14 }, (_, i) => {
    const from = now - (14 - i) * day
    const summary = score(all.filter((r) => r.at >= from && r.at < from + day))
    return {
      from,
      actions: summary.actions,
      jobs: summary.jobs,
      uncached: summary.uncached,
      measured: summary.measured,
      calls: summary.calls,
    }
  })
  return {
    at: now,
    sources,
    periods,
    feedbackQueue: queue,
    trend,
    policies,
    trial: compareTrial(trials),
    workshop: workshopStats,
  }
}

export type Evaluation = ReturnType<typeof evaluate>
