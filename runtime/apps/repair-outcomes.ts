import type { DatabaseSync } from 'node:sqlite'

export type Round = {
  watch: string
  pr: string
  number: number
  task: string
  head: string
  strategy: string
  state: string
  at: number
  started: number
  arm: 'hint' | 'control' | null
  calls: number
  measured: number
  uncached: number
  paused: number
  pausedInput: number
  pushed: number
  resolved: number
  checks: number
  dependencies: number
  reports: number
  confirmed: number
  signature: string | null
}

export function hasTrialSchema(db: DatabaseSync) {
  return !!db.prepare("select 1 from sqlite_master where type='table' and name='watch_repair_trials'").get()
}

// Include interrupted attempts and jobs that never reached a model. Historical jobs without
// a timestamp or a usage receipt cannot be placed in a time window.
export function repairRounds(db: DatabaseSync, from: number, to: number, version: number, onlyTrial = false) {
  const hasTrials = hasTrialSchema(db)
  if (!hasTrials && onlyTrial) return []
  const assigned = hasTrials ? 'e.assigned' : 'null'
  // A successful update can find nothing to format or merge. Only rounds
  // predating publication tracking need the old activity-based estimate.
  const publication = hasTrials
    ? 'case when e.task is not null then coalesce(e.published is not null and e.published_at<?1,0) end'
    : 'null'
  return db
    .prepare(
      `with jobs as (
    select t.id task,t.state,t.root,j.watch,lower(w.repository)||'#'||w.number pr,w.number,r.head,r.strategy,
      ${hasTrials ? 'tr.arm,e.signature,coalesce(e.confirmed_at<?1,0)' : 'null arm,null signature,0'} confirmed,
      ${publication} publication,coalesce(max(m.at),${assigned},(select max(at) from events where task=t.id)) at,
      coalesce(${assigned},min(m.at-coalesce(m.ms,0))) started,count(m.id) calls,
      count(*) filter(where m.measured=1 and m.input>=m.cached and m.cached>=0) measured,
      sum(case when m.measured=1 and m.input>=m.cached and m.cached>=0 then m.input-m.cached else 0 end) uncached,
      count(i.task) paused,sum(case when i.task is not null and m.measured=1 and m.input>=m.cached and m.cached>=0 then m.input-m.cached else 0 end) pausedInput
    from watch_care_jobs j join watch_repair_rounds r on r.task=j.task join tasks t on t.id=j.task
    join github_watches w on w.id=j.watch left join model_usage m on m.task=j.task
    ${hasTrials ? (onlyTrial ? 'join' : 'left join') + ' watch_repair_trials tr on tr.task=t.id and tr.version=' + Number(version) + ' left join watch_repair_evidence e on e.task=t.id' : ''}
    left join restart_interruptions i on m.outcome='stopped' and i.rowid=(select a.rowid from restart_interruptions a
      where a.task=j.task and a.outcome='paused' and abs(a.at-m.at)<5000 order by a.at desc limit 1)
    where t.state in ('completed','cancelled','failed','blocked','interrupted')
    group by t.id)
    select j.*,
      coalesce(j.publication,max(case when k.outcome='ok' and k.tool='github.pull_request' and s.action='update' then 1 else 0 end)) pushed,
      max(case when k.outcome='ok' and k.tool='github.issue_update' and s.action='resolve_thread' then 1 else 0 end) resolved,
      max(case when k.outcome='ok' and k.tool='github.watch' and s.action='report' then 1 else 0 end) reports,
      (select count(*) from watch_runner_checks x where x.task=j.task and x.head=j.head) checks,
      (select count(*) from watch_runner_checks x where x.task=j.task and x.head=j.head and x.outcome='missing-dependency') dependencies
    from jobs j left join segments g on g.task=j.task left join kit_activity k on k.run=g.id and k.root=j.root
      left join watch_work_steps s on s.invocation=k.id where j.at>=?2 and j.at<?1 group by j.task order by j.at`,
    )
    .all({ '?1': to, '?2': from }) as Round[]
}

export function score(rounds: Round[]) {
  let actions = 0,
    uncached = 0,
    calls = 0,
    measured = 0,
    pauses = 0,
    pausedInput = 0,
    resolved = 0,
    pushed = 0,
    reports = 0,
    missing = 0,
    completed = 0,
    confirmed = 0,
    noCalls = 0
  for (const r of rounds) {
    if (r.resolved || r.pushed) actions++
    resolved += r.resolved
    pushed += r.pushed
    reports += r.reports
    completed += Number(r.state === 'completed')
    missing += Number(r.dependencies > 0)
    confirmed += r.confirmed
    uncached += r.uncached
    noCalls += Number(!r.calls)
    calls += r.calls
    measured += r.measured
    pauses += r.paused
    pausedInput += r.pausedInput
  }
  return {
    jobs: rounds.length,
    actions,
    confirmed,
    resolved,
    pushed,
    reports,
    missing,
    completed,
    uncached,
    calls,
    measured,
    noCalls,
    pauses,
    pausedInput,
    rate: rounds.length ? actions / rounds.length : null,
    recordedPerAction: actions ? Math.round(uncached / actions) : null,
  }
}

export function compareTrial(rounds: Round[]) {
  function arm(label: 'hint' | 'control') {
    const rows = rounds.filter((r) => r.arm === label)
    const prs = new Set(rows.map((r) => r.pr)).size
    const acted = new Set(rows.filter((r) => r.pushed || r.resolved).map((r) => r.pr)).size
    const sustained = new Set(rows.filter((r) => r.confirmed).map((r) => r.pr)).size
    const s = score(rows)
    const incomplete = s.noCalls > 0 || s.measured !== s.calls
    return {
      prs,
      acted,
      sustained,
      incomplete,
      rate: prs ? acted / prs : null,
      perAction: acted && !incomplete ? s.uncached / acted : null,
    }
  }
  const hint = arm('hint'),
    control = arm('control')
  // An early harm stop, never an automatic claim of superiority.
  const enough = Math.min(control.prs, hint.prs) >= 10
  const regression =
    enough &&
    ((hint.rate ?? 0) + 0.1 < (control.rate ?? 0) ||
      (hint.perAction !== null && control.perAction !== null && hint.perAction > control.perAction * 1.25) ||
      hint.sustained / hint.prs + 0.1 < control.sustained / control.prs)
  return { hint, control, enough, regression, incomplete: hint.incomplete || control.incomplete }
}
