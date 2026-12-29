import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { trialVersion, type Check, type RepairHistory } from '../../runtime/apps/repair-learning.ts'
import { hasTrialSchema, type Round } from '../../runtime/apps/repair-outcomes.ts'

type Proposal = { key: string; source: number; number: number; threshold: number }
type Observation = { key: string; started: number; at: number; hit: boolean; active?: boolean; treated?: boolean }
export type Evidence = { proposals: Proposal[]; observations: Observation[] }

export function collect(
  db: DatabaseSync,
  pack: string,
  history: RepairHistory,
  rounds: Round[],
  checks: Check[],
  now: number,
  held: boolean,
): Evidence {
  const digest = (x: Check) =>
    createHash('sha256')
      .update(JSON.stringify([pack, x.watch, x.head, x.path]))
      .digest('hex')
  const proposals: Proposal[] = []
  if (!held)
    for (const w of db
      .prepare(
        `select w.id,w.number,json_extract(w.snapshot,'$.head') head
    from github_watches w join watch_care c on c.watch=w.id where w.status='watching' and json_extract(w.snapshot,'$.state')='OPEN'
    ${hasTrialSchema(db) ? `and not exists(select 1 from watch_repair_cohorts a where a.version=${trialVersion} and a.pr=lower(w.repository)||'#'||w.number and a.arm='hint')` : ''}`,
      )
      .all()) {
      const prediction = history.predict(String(w.id), String(w.head), now)
      if (prediction)
        for (const x of prediction.signals)
          proposals.push({ key: digest(x), source: x.at, number: Number(w.number), threshold: prediction.threshold })
    }
  const settled = new Map(rounds.filter((r) => r.started).map((r) => [r.task, r]))
  const observed = new Map<string, Observation>()
  for (const x of checks) {
    if (x.active) {
      const key = digest(x)
      observed.set('active/' + x.task + key + '/' + x.at, { key, started: 0, at: x.at, active: true, hit: false })
      continue
    }
    const r = settled.get(x.task)
    if (!r || x.at < r.started || x.at > r.at || x.head !== r.head || x.watch !== r.watch) continue
    const key = digest(x),
      id = x.task + key
    observed.set(id, {
      key,
      started: r.started,
      at: observed.get(id)?.at ?? x.at,
      treated: r.arm === 'hint',
      hit: x.outcome === 'missing-dependency' && (observed.get(id)?.hit ?? true),
    })
  }
  return { proposals, observations: [...observed.values()] }
}

// A separate private journal. A forecast must be on disk before a new worker starts.
// Never infer a hit from silence or grade the replay as prospective evidence.
export function record(db: DatabaseSync, evidence: Evidence, now: number) {
  db.exec(`create table if not exists forecasts(
    version integer,key text,source integer,number integer,threshold integer,made integer,deadline integer,
    result text,settled integer,primary key(version,key,source));
    create table if not exists runs(version integer,at integer,primary key(version,at));
    begin immediate`)
  try {
    const byKey = new Map<string, Observation[]>()
    for (const o of evidence.observations) {
      const group = byKey.get(o.key) ?? []
      group.push(o)
      byKey.set(o.key, group)
    }
    const finish = db.prepare('update forecasts set result=?,settled=? where rowid=? and result is null')
    for (const f of db.prepare('select rowid,* from forecasts where version=? and result is null').all(trialVersion)) {
      const observation = byKey
        .get(String(f.key))
        ?.filter(
          (o) =>
            (o.active ? o.at : o.started) > Number(f.made) &&
            o.at >= o.started &&
            o.at <= Number(f.deadline) &&
            o.at < now,
        )
        .sort((a, b) => a.at - b.at)[0]
      if (observation?.active) continue
      if (observation) finish.run(observation.treated ? 'excluded' : observation.hit ? 'hit' : 'clear', now, f.rowid)
      else if (Number(f.deadline) <= now) finish.run('expired', now, f.rowid)
    }
    // An in-flight job can refresh the source receipt before an older forecast
    // expires. Do not let one later retest settle two forecasts.
    const add = db.prepare(`insert or ignore into forecasts select ?1,?2,?3,?4,?5,?6,?7,null,null
      where not exists(select 1 from forecasts where version=?1 and key=?2 and result is null)`)
    for (const p of evidence.proposals) {
      const deadline = p.source + 2 * 86400000
      if (p.source < now && deadline > now)
        add.run({
          '?1': trialVersion,
          '?2': p.key,
          '?3': p.source,
          '?4': p.number,
          '?5': p.threshold,
          '?6': now,
          '?7': deadline,
        })
    }
    db.prepare('insert or ignore into runs values(?,?)').run(trialVersion, now)
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  }
  const counts = db
    .prepare(
      `select count(*) issued,count(*) filter(where result='hit') hits,
    count(*) filter(where result='clear') cleared,count(*) filter(where result='expired') expired,
    count(*) filter(where result='excluded') excluded,count(distinct number) filter(where result is null) numbers,
    count(*) filter(where result is null) pending from forecasts where version=?`,
    )
    .get(trialVersion) as Record<string, number>
  const runs = db.prepare('select count(*) runs,min(at) since from runs where version=?').get(trialVersion) as Record<
    string,
    number
  >
  return {
    issued: counts.issued,
    hits: counts.hits,
    cleared: counts.cleared,
    expired: counts.expired,
    pending: counts.pending,
    numbers: counts.numbers,
    excluded: counts.excluded,
    runs: runs.runs,
    since: runs.since,
  }
}

export type Journal = ReturnType<typeof record>
