import { archivedReplayPassed, replayOutcome } from './archived-replay.ts'
import { gaugeProfile, personalIdentity, renameFactoryMember } from './crew.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { log } from './skills.ts'
import { workshopIdentity, workshopOf } from './workspace.ts'

const ASSIGN_DEDUP_WINDOW = 24 * 3600000

// A paused monitor or new observation must never hold an unrelated repair.
export function engineeringOwnsRepair(
  source: Pack,
  watch: string,
  signature: string,
) {
  const w = workshopOf(source)
  return !!w?.rows(
    `select 1 from dexter_engineering e join dexter_watch_incidents i on i.id=e.incident
    join dexter_babysitting_sources s on s.pack=i.pack join tasks t on t.id=e.task
    where i.pack=? and i.watch=? and i.resolved is null and e.signature=? and e.state='assigned'
    and t.state in ('running','queued') and (select paused from pack)=0`,
    source.id,
    watch,
    signature,
  ).length
}

const previousEngineerRole = 'Maintain the native Wolfpack runtime. Reproduce operational failures in a disposable Pack, repair them in the Workshop source checkout and verify them through the original entry point. Follow the repository contribution guide.'

export function workshopEngineer(w: Pack) {
  const existing = w.rows(
    'select h.owner,h.id thread from workshop_engineer e join app_threads h on h.owner=e.member where h.peer is null and h.id not in(select id from groups) order by h.id limit 1',
  )[0]
  if (existing) {
    renameFactoryMember(w, existing.owner, 'Steve', gaugeProfile.name)
    if (w.rows('select 1 from agents where id=? and role=?', existing.owner, previousEngineerRole).length) {
      renameFactoryMember(w, existing.owner, 'Forge', gaugeProfile.name)
      w.run('update agents set role=? where id=? and role=?', gaugeProfile.role, existing.owner, previousEngineerRole)
    }
    return existing
  }
  const system = workshopIdentity(w)
  if (!system) throw Error('Set up the Workshop first.')
  return w.tx(() => {
    const adopted = personalIdentity(w, ['Gauge', 'Steve', 'Forge'], [gaugeProfile.role, previousEngineerRole])
    if (adopted) {
      w.run('insert or replace into workshop_engineer values(1,?)', adopted.owner)
      renameFactoryMember(w, adopted.owner, 'Steve', gaugeProfile.name)
      renameFactoryMember(w, adopted.owner, 'Forge', gaugeProfile.name)
      w.run('update agents set role=? where id=? and role=?', gaugeProfile.role, adopted.owner, previousEngineerRole)
      return adopted
    }
    let name = gaugeProfile.name
    for (let n = 2; w.rows('select 1 from agents where name=? collate nocase', name).length; n++) name = gaugeProfile.name + ' ' + n
    const binding = JSON.parse(w.one('select binding from threads where id=?', system.thread).binding)
    const thread = w.agent(name, gaugeProfile.role, 'G', binding)
    const { owner } = w.one('select owner from threads where id=?', thread)
    w.run('insert or replace into workshop_engineer values(1,?)', owner)
    return { owner, thread }
  })
}

// Always protect a live repair, including when a different incident resumes.
// Only new handoffs also wait a day after the last assignment or replay.
function duplicateRepair(w: Pack, incident: Row, signature: string, since: number | null) {
  return w.rows(
    `select 1 from dexter_engineering e
    join dexter_watch_incidents prev on prev.id=e.incident
    join tasks t on t.id=e.task
    where prev.pack=? and prev.watch=? and e.signature=? and e.incident!=?
    and t.state not in ('failed','cancelled') and (
      (e.state='assigned' and t.state in ('queued','running')) or
      (e.checked>=? and (e.state='assigned' or (e.state='verifying' and prev.resolved is null)))
    ) limit 1`,
    incident.pack,
    incident.watch,
    signature,
    incident.id,
    since,
  ).length > 0
}

function assign(
  w: Pack,
  i: Row,
  care: Row,
  dependency: boolean,
  now: number,
  previous?: Row,
) {
  if (duplicateRepair(w, i, care.signature, previous ? null : now - ASSIGN_DEDUP_WINDOW)) return
  const { owner, thread } = workshopEngineer(w)
  const facts = JSON.parse(i.facts)
  const input = [
    'Dexter assigned a native Babysitting repair in the Wolfpack homebase.',
    'Source observation: ' + JSON.stringify(facts) + '.',
    'Dexter’s diagnosis (evidence): ' + i.reason,
    dependency
      ? 'The assigned PR worker repeatedly failed to run the test suite in its isolated checkout. Inspect runtime/toolkit/pull-request.ts. Reproduce its dependency and test-framework setup in a disposable Pack. Implement and verify the smallest fix that runs the selected suite with the repository dependencies while preserving the test sandbox.'
      : 'Reproduce the observed failure in a disposable Pack and trace it to the responsible Wolfpack code.',
    previous
      ? 'The source worker still encountered the blocker after the previous handoff. Check the earlier repair and exercise the runtime version that actually runs.'
      : '',
    'Implement locally using the Workshop homebase tools. Give the changed files, checks and remaining blockers in your reply. The source Pack owns GitHub writes and will verify the result on its watch.',
  ]
    .filter(Boolean)
    .join('\n')
  const root = randomUUID()
  w.run(
    'insert into roots(id,objective,request_limit) values(?,?,null)',
    root,
    input,
  )
  const task = w.task(root, owner, thread, input)
  w.event(thread, task, workshopIdentity(w)!.dexter, 'text', { text: input })
  w.run(
    `insert into dexter_engineering values(?,?,?,?,?,?,'assigned',1,?)
    on conflict(incident) do update set task=excluded.task,source_task=excluded.source_task,signature=excluded.signature,state='assigned',attempts=attempts+1,checked=excluded.checked`,
    i.id,
    task,
    care.task,
    care.task,
    now,
    care.signature,
    now,
  )
  log(
    w,
    'engineering-assigned',
    i.review,
    'PR #' +
      facts.watchNumber +
      ' · ' +
      w.one('select name from agents where id=?', owner).name,
  )
}

// Keep repository paths in the source Pack. Only the initiating watch receives the selectors.
function blockedTests(
  p: Pack,
  watch: string,
  originTask: string,
  opened: number,
): string[] {
  return p
    .rows(
      `select distinct x.path from watch_runner_checks x join watch_care_jobs j on j.task=x.task
    where j.watch=? and x.head=(select head from watch_repair_rounds where task=?) and x.outcome='missing-dependency' and x.at<=? order by x.path`,
      watch,
      originTask,
      opened,
    )
    .map((x) => x.path)
}

export function verificationTests(p: Pack, watch: string, now = Date.now()): string[] {
  const w = workshopOf(p)
  if (!w) return []
  const tickets = w.rows(
    `select e.origin_task,e.opened,e.source_task,e.checked from dexter_engineering e join dexter_watch_incidents i on i.id=e.incident
    join dexter_babysitting_sources s on s.pack=i.pack where i.pack=? and i.watch=? and i.resolved is null and e.state='verifying'
    and (select paused from pack)=0`,
    p.id,
    watch,
  )
  if(!tickets.length)return []
  const head=p.rows("select json_extract(snapshot,'$.head') head from github_watches where id=?",watch)[0]?.head
  return [
    ...new Set(
      tickets.flatMap((row) =>
        blockedTests(p, watch, row.origin_task, row.opened).filter(path=>
          replayOutcome(p,watch,head,path,row.origin_task,row.source_task,row.checked,now)!=='passed'),
      ),
    ),
  ]
}

// The caller runs inside the Workshop transaction. A source wake-up can safely replay:
// it is conditional on the original task, after which a new polling task owns the watch.
export function reconcileWatchEngineering(w: Pack, p: Pack, now: number) {
  // Only an opted-in source scan calls this function. Do not copy paths, repository
  // names or source transcripts into the Workshop. A closed watch is not a pass.
  for (const e of w.rows(`select e.incident,e.origin_task,e.source_task,e.checked,e.opened,i.watch,i.resolved,i.review,i.facts from dexter_engineering e
    join dexter_watch_incidents i on i.id=e.incident where i.pack=? and e.state='verifying' and e.checked<=?`,p.id,now-48*3600000)) {
    const source = p.rows(`select w.status, json_extract(w.snapshot,'$.head') head,
      (select r.head from watch_repair_rounds r join watch_care_jobs j on j.task=r.task where j.watch=w.id and r.task=?) origin
      from github_watches w where w.id=?`,e.origin_task,e.watch)[0]
    if (source && /^[a-f0-9]{40}$/.test(source.origin ?? '') && (e.resolved || source.status === 'stopped') &&
        archivedReplayPassed(p,e.watch,source.head,blockedTests(p,e.watch,e.origin_task,e.opened),e.origin_task,e.source_task,e.checked,now)) {
      w.run("update dexter_engineering set state='verified' where incident=?",e.incident)
      const identity = workshopIdentity(w)!, title = 'Babysitting verified an archived replay'
      const detail = 'PR #' + JSON.parse(e.facts).watchNumber + ' · The retained source results cover every blocked suite on the final observed revision.'
      const event = w.event(identity.thread,null,identity.dexter,'text',{text:title+'. '+detail,skillRelease:title,releaseDetail:detail})
      w.run('insert into dexter_watch_recoveries values(?)',event)
      log(w,'engineering-verified',e.review,detail)
      continue
    }
    const reason = !source?.origin ? 'Recover the original source watch task and revision before replay.'
      : e.resolved || source.status !== 'watching' ? 'The original watch is no longer active. Recover its receiving receipt or record a supported supersession.'
      : !source.head || !blockedTests(p,e.watch,e.origin_task,e.opened).length ? 'Recover the original blocked suite and current source revision before replay.'
      : 'Replay the outstanding suites on the current source head in a different task; retain the receiving results.'
    w.run(`insert into dexter_replay_blockers values(?,?) on conflict(incident) do update set reason=excluded.reason where reason!=excluded.reason`,e.incident,reason)
  }
  for (const i of w.rows(
    `select i.*,r.status decision,
      (select json_extract(l.detail,'$.reason') from improvement_log l where l.subject=r.id and l.kind in ('no-change','engineering-requested') order by l.id desc limit 1) reason
    from dexter_watch_incidents i join improvement_reviews r on r.id=i.review
    where i.pack=? and i.resolved is null and r.status in ('engineering','no-change')`,
    p.id,
  )) {
    const care = p.rows(
      `select c.*,w.generation,json_extract(w.snapshot,'$.head') head from github_watches w join watch_care c on w.id=c.watch
      where w.id=? and w.status='watching'`,
      i.watch,
    )[0]
    if (!care) continue
    const facts = JSON.parse(i.facts)
    const ticket = w.rows(
      'select e.*,t.state task_state from dexter_engineering e join tasks t on t.id=e.task where incident=?',
      i.id,
    )[0]
    const sameEpisode =
      createHash('sha256')
        .update(
          JSON.stringify([
            i.watch,
            care.generation,
            facts.kind,
            care.signature,
          ]),
        )
        .digest('hex') === i.episode
    const missing = p.rows(
      `select x.path from watch_runner_checks x join watch_care_jobs j on j.task=x.task
      where j.watch=? and x.head=? and x.outcome='missing-dependency' order by x.at desc limit 1`,
      i.watch,
      care.head,
    )[0]
    // Older installations recorded free-text dependencies. Require corroborating failed PR-tool calls
    // and repeated dependency reports on the observed revision before adopting an old diagnosis.
    const oldRunner =
      sameEpisode &&
      facts.failedTools?.some(
        (f: Row) => f.tool === 'github.pull_request' && f.outcome === 'failed',
      ) &&
      p.one(
        `select count(*) n from watch_repair_rounds r join watch_care_jobs j on j.task=r.task
        where j.watch=? and r.head=? and r.strategy='verify_dependency' and lower(r.dependency) like '%dependenc%'
        and (lower(r.dependency) like '%checkout%' or lower(r.dependency) like '%installed%')`,
        i.watch,
        care.head,
      ).n >= 2
    if (!ticket) {
      if (
        (i.decision === 'engineering' &&
          (facts.kind !== 'Repeated repairs on unchanged evidence' ||
            sameEpisode)) ||
        (sameEpisode && (missing || oldRunner))
      )
        assign(w, i, care, !!missing || oldRunner, now)
      continue
    }
    if ((ticket.state==='verifying' || (ticket.state==='assigned' && ticket.task_state==='completed')) &&
        !blockedTests(p,i.watch,ticket.origin_task,ticket.opened).length) {
      // A completed handoff cannot supply a missing test selector. Make the hold visible now.
      w.run(`insert or ignore into dexter_replay_blockers values(?,?)`,i.id,
        'Recover the original blocked suite and current source revision before replay.')
    }
    if (ticket.state === 'assigned' && ticket.task_state === 'completed') {
      if (
        care.signature === ticket.signature &&
        care.task === ticket.source_task
      )
        p.run(
          "update watch_care set next_work=0 where watch=? and task=? and disposition='waiting'",
          i.watch,
          care.task,
        )
      p.run(
        "update github_watches set next_at=min(next_at,?) where id=? and status='watching'",
        now,
        i.watch,
      )
      w.run(
        "update dexter_engineering set state='verifying',checked=? where incident=?",
        now,
        i.id,
      )
      log(
        w,
        'engineering-verifying',
        i.review,
        'PR #' + facts.watchNumber + ' · Babysitting will verify the repair.',
      )
    } else if (ticket.state === 'verifying') {
      const paths = blockedTests(p, i.watch, ticket.origin_task, ticket.opened)
      const outcomes = paths.map(path =>
        replayOutcome(p,i.watch,care.head,path,ticket.origin_task,ticket.source_task,ticket.checked,now))
      if (paths.length && outcomes.every((outcome) => outcome === 'passed')) {
        w.run(
          "update dexter_engineering set state='verified' where incident=?",
          i.id,
        )
        const title = 'Babysitting ran its blocked test',
          detail =
            'PR #' +
            facts.watchNumber +
            ' · The source worker ran the previously blocked suite successfully.'
        const identity = workshopIdentity(w)!
        const event = w.event(identity.thread, null, identity.dexter, 'text', {
          text: title + '. ' + detail,
          skillRelease: title,
          workshopWin: `PR #${facts.watchNumber} got its blocked tests passing again.`,
          releaseDetail: detail,
        })
        w.run('insert into dexter_watch_recoveries values(?)', event)
        log(w, 'engineering-verified', i.review, detail)
      } else if (outcomes.includes('missing-dependency') && ticket.attempts < 3)
        assign(w, i, care, true, now, ticket)
      else if (outcomes.includes('missing-dependency'))
        w.run(
          "update dexter_engineering set state='blocked' where incident=?",
          i.id,
        )
    } else if (ticket.state === 'paused') {
      assign(w, i, care, !!missing || oldRunner, now, ticket)
    } else if (
      ticket.state === 'assigned' &&
      ['failed', 'cancelled'].includes(ticket.task_state)
    ) {
      w.run(
        "update dexter_engineering set state='blocked' where incident=?",
        i.id,
      )
    } else if (
      ticket.state === 'assigned' &&
      ['blocked', 'interrupted'].includes(ticket.task_state) &&
      ticket.attempts < 3 &&
      now - ticket.checked >= 300000 &&
      !w.rows(
        "select 1 from operations where task=? and state='unknown'",
        ticket.task,
      ).length &&
      w.rows(
        'select 1 from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread where t.id=? and r.cancelled=0',
        ticket.task,
      ).length
    ) {
      if (duplicateRepair(w, i, ticket.signature, null)) continue
      w.retry(ticket.task)
      w.run(
        'update dexter_engineering set attempts=attempts+1,checked=? where incident=?',
        now,
        i.id,
      )
    } else if (
      ticket.state === 'assigned' &&
      ['blocked', 'interrupted'].includes(ticket.task_state) &&
      ticket.attempts >= 3
    ) {
      w.run(
        "update dexter_engineering set state='blocked' where incident=?",
        i.id,
      )
    }
  }
}
