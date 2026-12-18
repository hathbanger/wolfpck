import { reconcileWatchEngineering, verificationTests } from './watch-engineering.ts'
// The monitor shares operational facts from the installed app. It does not need a chat transcript or a GitHub connection.
import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { temporaryGithubRead } from '../apps/github-read.ts'
import type { Row } from '../toolkit/contracts.ts'
import { workshopIdentity, workshopOf } from './workspace.ts'
import { log } from './skills.ts'
import { queueReview } from './reviews.ts'

export function setBabysittingMonitor(w: Pack, source: Pack, enabled: boolean) {
  if (workshopOf(source) !== w) throw Error('Choose a Pack in this Workshop.')
  const had =
    w.rows('select 1 from dexter_babysitting_sources where pack=?', source.id)
      .length > 0
  if (
    had === enabled &&
    (enabled ||
      w.rows('select 1 from dexter_babysitting_paused where pack=?', source.id)
        .length)
  )
    return
  if (enabled) {
    source.one(
      "select 1 from app_installs where app='babysitting' and enabled=1 and version is not null",
    )
    source.db.exec(
      'create table if not exists dexter_babysitting_releases(review text primary key, receipt text not null)',
    )
  }
  w.tx(() => {
    if (enabled) {
      w.run('delete from dexter_babysitting_paused where pack=?', source.id)
      w.run('insert into dexter_babysitting_sources(pack) values(?)', source.id)
    } else {
      w.run(
        'insert or ignore into dexter_babysitting_paused values(?)',
        source.id,
      )
      w.run('delete from dexter_babysitting_sources where pack=?', source.id)
      for (const job of w.rows(`select e.incident,t.root from dexter_engineering e join tasks t on t.id=e.task
        join dexter_watch_incidents i on i.id=e.incident where i.pack=? and i.resolved is null and e.state='assigned'
        and t.state in ('running','queued','blocked','interrupted')`,source.id)) {
        w.cancel(job.root)
        w.run("update dexter_engineering set state='paused' where incident=?",job.incident)
      }
      w.run(
        "update tasks set state='cancelled' where id in(select r.task from improvement_reviews r join dexter_watch_incidents i on i.review=r.id where i.pack=? and r.status='submitted')",
        source.id,
      )
      w.run(
        "update improvement_reviews set status='cancelled' where status='submitted' and id in(select review from dexter_watch_incidents where pack=?)",
        source.id,
      )
      w.run(
        'delete from dexter_watch_incidents where pack=? and review is null',
        source.id,
      )
    }
    log(
      w,
      enabled ? 'babysitting-monitor-enabled' : 'babysitting-monitor-paused',
      source.id,
      source.one('select name from pack').name,
    )
  })
}

const scanEvery = 60_000
const enumeration = (value: unknown, allowed: string[]) =>
  typeof value === 'string' && allowed.includes(value) ? value : null
const activeWindow = new WeakMap<Pack, { since: number; last: number }>()
const nextDiscovery = new WeakMap<Pack, number>()
export function scanBabysitting(w: Pack, packs: Set<Pack>, now: number) {
  if ((nextDiscovery.get(w) ?? 0) <= now) {
    for (const p of packs) {
      if (
        p.rows(
          "select 1 from app_installs where app='babysitting' and enabled=1 and version is not null",
        ).length &&
        !w.rows(
          'select 1 from dexter_babysitting_sources where pack=? union all select 1 from dexter_babysitting_paused where pack=?',
          p.id,
          p.id,
        ).length
      )
        setBabysittingMonitor(w, p, true)
    }
    nextDiscovery.set(w, now + scanEvery)
  }
  for (const config of w.rows(
    'select pack from dexter_babysitting_sources where next_scan<=?',
    now,
  )) {
    const p = [...packs].find((p) => p.id === config.pack)
    if (!p) continue
    const app = p.rows(
      "select i.version from app_installs i,pack where pack.paused=0 and i.app='babysitting' and i.enabled=1 and i.version is not null",
    )[0]
    w.tx(() => {
      if (app) {
        // Allow queued checks to catch up after sleep, app startup, or a Pack pause.
        const previous = activeWindow.get(p)
        const since =
          previous && now - previous.last <= 2 * scanEvery
            ? previous.since
            : now
        activeWindow.set(p, { since, last: now })
        reconcileWatchEngineering(w, p, now)
        recordRecoveries(w, p, now)
        const rows = p.rows(
          `select w.id,w.number,w.checked,w.next_at,w.generation,w.error,w.snapshot,d.attempt,d.errors,d.minutes,c.signature,c.attempts,c.disposition,t.state taskState,r.strategy,r.head repairHead,
          (select min(attempt.at) from github_watch_checks x join tasks job on job.id=x.task join watch_attempts attempt on attempt.task=x.task where x.watch=w.id and x.generation=w.generation and job.state in ('queued','running')) pollingSince
          from github_watches w join watch_care c on c.watch=w.id left join watch_details d on d.watch=w.id left join tasks t on t.id=c.task left join watch_repair_rounds r on r.task=c.task
          where w.status='watching' and (d.errors>=3 or c.attempts>=3 or (w.next_at>0 and w.next_at<?))`,
          now - 15 * 60_000,
        )
        for (const row of rows) {
          const s = JSON.parse(row.snapshot)
          const signals: [string, string][] = []
          if (row.errors >= 3 && row.error)
            signals.push(['Repeated poll failures', String(row.checked)])
          if (
            row.signature &&
            row.attempts >= 3 &&
            row.repairHead === s.head &&
            ['blocked', 'failed', 'interrupted', 'completed'].includes(
              row.taskState,
            ) &&
            row.disposition !== 'handled' &&
            row.disposition !== 'needs_decision'
          )
            signals.push([
              'Repeated repairs on unchanged evidence',
              row.signature,
            ])
          const grace = Math.max(15 * 60_000, (row.minutes ?? 1) * 120_000)
          const due = row.pollingSince ?? row.next_at
          if (due > 0 && now - Math.max(since, due) > grace)
            signals.push([
              row.pollingSince
                ? 'Watch poll stalled'
                : 'Watch overdue for a poll',
              String(row.checked),
            ])
          for (const [kind, episode] of signals) {
            const key = createHash('sha256')
              .update(JSON.stringify([row.id, row.generation, kind, episode]))
              .digest('hex')
            if (
              w.rows(
                'select 1 from dexter_watch_incidents where pack=? and episode=?',
                p.id,
                key,
              ).length
            )
              continue
            const rounds = p
              .rows(
                "select r.strategy,t.state,length(coalesce(r.dependency,''))>0 dependency from watch_repair_rounds r join watch_care_jobs j on j.task=r.task join tasks t on t.id=j.task where j.watch=? and r.head=? order by r.rowid desc limit 4",
                row.id,
                s.head ?? '',
              )
              .map((r) => ({
                strategy: enumeration(r.strategy, [
                  'repair',
                  'compare',
                  'verify_dependency',
                  'formatter',
                  'scope_review',
                  'behavior_review',
                ]),
                state: r.state,
                recordedDependency: !!r.dependency,
              }))
            const failedTools = p.rows(
              `select k.tool,k.outcome,count(*) occurrences from kit_activity k join segments s on s.id=k.run where s.task in
              (select r.task from watch_repair_rounds r join watch_care_jobs j on j.task=r.task where j.watch=? and r.head=? order by r.rowid desc limit 4)
              and k.outcome in ('failed','stale','denied','setup_required') and k.tool in ('github.issues','github.repository','github.pull_request','github.watch','github.issue_update')
              group by k.tool,k.outcome order by occurrences desc limit 6`,
              row.id,
              s.head ?? '',
            )
            const facts = {
              failedTools,
              watchNumber: row.number,
              kind,
              consecutivePollFailures: row.errors ?? 0,
              readFailure: row.error
                ? temporaryGithubRead(row.error)
                  ? 'temporary GitHub read failure'
                  : 'GitHub read failed'
                : null,
              repairAttempts: row.attempts,
              disposition: enumeration(row.disposition, [
                'waiting',
                'critical',
                'handled',
                'needs_decision',
              ]),
              recentRounds: rounds,
              ci: enumeration(s.ci, [
                'SUCCESS',
                'FAILURE',
                'ERROR',
                'PENDING',
                'EXPECTED',
                'CANCELLED',
                'TIMED_OUT',
              ]),
              lastSuccessfulPoll: row.checked || null,
              lastAttempt: row.attempt ?? null,
              pendingPollSince: row.pollingSince,
              nextPoll: row.next_at,
              repairOnObservedHead: !!s.head && row.repairHead === s.head,
            }
            w.run(
              'insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected) values(?,?,?,?,?,?,?)',
              randomUUID(),
              p.id,
              key,
              row.id,
              app.version,
              JSON.stringify(facts),
              now,
            )
          }
        }
      }
      w.run(
        'update dexter_babysitting_sources set next_scan=?,checked=case when ? then ? else checked end where pack=?',
        now + scanEvery,
        Number(!!app),
        now,
        p.id,
      )
    })
  }
}

export function queueBabysittingIncident(w: Pack, p: Pack, i: Row) {
  const system = workshopIdentity(w)!,
    facts = JSON.parse(i.facts)
  const id = randomUUID(),
    source = 'babysitting/' + i.id,
    packName = p.one('select name from pack').name
  const active = p.rows(
    "select version from app_installs where app='babysitting' and enabled=1",
  )[0]
  const snapshot = {
    pack: p.id,
    packName,
    agentName: 'Babysitting',
    session: null,
    task: null,
    incident: facts,
    catalog: [],
    catalogOrigin: 'Operational observation',
    calls: [],
    messages: [
      {
        id: i.id,
        kind: 'observation',
        author: 'Babysitting',
        at: i.detected,
        text: JSON.stringify(facts),
      },
    ],
    metrics: {},
    apps: [{ id: 'babysitting', title: 'Babysitting', version: i.version }],
  }
  w.tx(() => {
    const task = queueReview(
      w,
      system,
      'Investigate Babysitting operational incident ' +
        id +
        '. Read review-execution, use sessions.inspect and skills.list. The evidence comes from the running miniapp. Inspect the affected package with apps.improve. If a specific change to its view or a handler addresses observed friction, test and publish it to that installation. Separate external CI or provider waits from defects in Babysitting. For a native watch or test-runner defect use skills.propose with decision=engineering, citing the observation and the verification needed. Dexter will assign a Workshop engineer and have the source babysitter verify the repair. For external or already handled causes, record no-change with evidence. Never claim that presentation changes repaired a watch.',
      true,
    )
    w.run(
      'insert into improvement_reviews values(?,?,?,?,?,?,?,?,?)',
      id,
      p.id,
      source,
      system.dexter,
      i.episode,
      JSON.stringify(snapshot),
      task,
      'submitted',
      Date.now(),
    )
    w.run('update dexter_watch_incidents set review=? where id=?', id, i.id)
    if (active?.version !== i.version) {
      w.run("update improvement_reviews set status='superseded' where id=?", id)
      w.run("update tasks set state='cancelled' where id=?", task)
    }
    log(w, 'babysitting-incident', id, packName + ' · ' + facts.kind)
  })
}

// Confirm recovery against a newer successful provider observation. An elapsed timeout alone is insufficient.
function recordRecoveries(w: Pack, p: Pack, now: number) {
  const open = w.rows(
    "select id,watch,detected,json_extract(facts,'$.kind') kind from dexter_watch_incidents where pack=? and resolved is null",
    p.id,
  )
  const recovered = new Map<string, string[]>()
  for (const i of open) {
    const row = p.rows(
      `select w.number,w.checked,w.status,w.error,w.next_at,json_extract(w.snapshot,'$.state') state,json_extract(w.snapshot,'$.ci') ci,
      json_extract(w.snapshot,'$.threads') threads,c.attempts,c.task from github_watches w left join watch_care c on c.watch=w.id where w.id=?`,
      i.watch,
    )[0]
    if (!row || ['stopped', 'paused', 'consolidated'].includes(row.status)) {
      w.run(
        'update dexter_watch_incidents set resolved=? where id=?',
        now,
        i.id,
      )
      continue
    }
    if (row.error || row.checked <= i.detected) continue
    const closed =
      row.status === 'finished' && ['MERGED', 'CLOSED'].includes(row.state)
    const recoveredRead =
      i.kind === 'Repeated poll failures' ||
      (['Watch overdue for a poll', 'Watch poll stalled'].includes(i.kind) &&
        row.next_at > now)
    const recoveredCare =
      i.kind === 'Repeated repairs on unchanged evidence' &&
      row.attempts === 0 &&
      !row.task &&
      row.ci === 'SUCCESS' && row.threads === 0 &&
      !verificationTests(p, i.watch).length
    if (!closed && !recoveredRead && !recoveredCare) continue
    w.run('update dexter_watch_incidents set resolved=? where id=?', now, i.id)
    // A successful read resolves monitor health; it is not news about the PR.
    if (!closed && !recoveredCare) continue
    const observations = recovered.get(i.watch) ?? []
    observations.push(
      'PR #' +
        row.number +
        ' · ' +
        (closed
          ? 'The watched item closed and its watch finished.'
          : 'CI passed and the repeated repair cleared.'),
    )
    recovered.set(i.watch, observations)
  }
  const system = workshopIdentity(w)!
  for (const observations of recovered.values()) {
    const name = p.one('select name from pack').name,
      title =
        (observations.some((s) => s.includes('watch finished'))
          ? 'Watch completed in '
          : 'Babysitting recovered in ') + name,
      detail = [...new Set(observations)].join(' ')
    const event = w.event(system.thread, null, system.dexter, 'text', {
      text: title + '. ' + detail,
      skillRelease: title,
      releaseDetail: detail,
    })
    w.run('insert into dexter_watch_recoveries values(?)', event)
    log(w, 'babysitting-recovered', event, name + ' · ' + detail)
  }
}
