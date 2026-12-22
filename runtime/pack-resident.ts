import type { PackSnapshot } from './pack-snapshot.ts'
import { randomUUID } from 'node:crypto'
import { saveTeammateProfile } from './teammate-profile.ts'
import { packEnvelope as envelope } from './pack-envelope.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { packWorkloadReviews } from './pack-workload.ts'

export const packResidentSchema = `
  CREATE TABLE IF NOT EXISTS pack_resident (
    id INTEGER PRIMARY KEY CHECK(id=1), member TEXT NOT NULL REFERENCES agents,
    thread TEXT NOT NULL REFERENCES threads, enabled INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL, checked INTEGER
  );
  CREATE TABLE IF NOT EXISTS pack_resident_incidents (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL,
    thread TEXT REFERENCES threads, state TEXT NOT NULL,
    observed INTEGER NOT NULL, baseline INTEGER, detail TEXT NOT NULL,
    recovered INTEGER, event TEXT REFERENCES events
  );
  CREATE UNIQUE INDEX IF NOT EXISTS current_pack_incident
    ON pack_resident_incidents(kind,subject) WHERE state IN ('open','retrying');
  CREATE INDEX IF NOT EXISTS resident_review_observations
    ON pack_resident_incidents(subject) WHERE kind='review-reads';
  CREATE TABLE IF NOT EXISTS pack_resident_procedures (
    kind TEXT PRIMARY KEY, save TEXT NOT NULL UNIQUE, document TEXT REFERENCES knowledge_docs
  );`

const role =
  'Keep this Pack operating smoothly. Watch for stalled handoffs and repeated failures, recover safely when the evidence supports it, and share verified wins. Keep technical details available for questions. Turn proven recoveries into procedures the team can reuse. Review the Pack’s effective skills and public candidates when asked. Recommend useful additions with source links, what they would improve, and what to test before adopting them.'
const minute = 60000
const nextScan = new WeakMap<Pack, number>()

export function provisionPackResident(p: Pack, now = Date.now()) {
  if (
    p.rows(
      "select 1 from sqlite_master where type='table' and name='workshop_identity'",
    ).length
  )
    return
  return p.tx(() => {
    const existing = p.rows('select * from pack_resident where id=1')[0]
    if (existing) return existing
    const occupied = new Set(
      p
        .rows('select lower(name) name from active_agents')
        .map((row) => row.name),
    )
    let name = 'Keeper'
    if (occupied.has('keeper')) {
      name = 'Pack Keeper'
      for (let suffix = 2; occupied.has(name.toLowerCase()); suffix++)
        name = 'Pack Keeper ' + suffix
    }
    const configured =
      p.rows(`select a.binding from agents a join active_agents active on active.id=a.id
      where json_extract(a.binding,'$.provider') in ('codex-account','ollama','codex-local')
      order by a.rowid desc limit 1`)[0]
    const binding = configured
      ? JSON.parse(configured.binding)
      : { provider: 'codex-account', model: 'gpt-6.2-sol' }
    const thread = p.agent(name, role, 'K', binding)
    const member = p.one('select owner from threads where id=?', thread).owner
    saveTeammateProfile(
      p,
      member,
      'Pack operations and verified recoveries',
      'Watch handoffs and routines\nRecover interrupted work\nShare verified improvements',
      {
        description:
          'Keeps an eye on Pack operations and tells you when something is fixed.',
        dayToDay:
          'Check stalled assignments and watches\nSave recovery steps the Pack can reuse',
      },
    )
    p.run(
      'insert into pack_resident(id,member,thread,created) values(1,?,?,?)',
      member,
      thread,
      now,
    )
    return p.one('select * from pack_resident where id=1')
  })
}

function identity(p: Pack) {
  return p.rows(`select r.* from pack_resident r join active_threads h on h.id=r.thread
    where not exists(select 1 from sqlite_master where type='table' and name='workshop_identity')`)[0]
}

export function packResidentState(p: Pack): PackSnapshot['resident'] {
  const resident = identity(p)
  if (!resident) return
  const incidents =
    p.rows(`select kind,subject,thread,state,detail,observed,recovered,event
    from pack_resident_incidents where state!='dismissed' order by coalesce(recovered,observed) desc limit 12`) as NonNullable<PackSnapshot['resident']>['incidents']
  const needsAttention = p.one(
    "select count(*) n from pack_resident_incidents where state in ('open','retrying')",
  ).n
  const procedures = p.rows(
    `select p.kind,p.document from pack_resident_procedures p join knowledge_docs d on d.id=p.document where d.active=1`,
  ) as NonNullable<PackSnapshot['resident']>['procedures']
  return {
    member: resident.member,
    thread: resident.thread,
    enabled: !!resident.enabled,
    checked: resident.checked,
    needsAttention,
    incidents,
    procedures,
  }
}

export function isPackResident(p: Pack, thread: string, member: string) {
  const resident = identity(p)
  return resident?.member === member && resident.thread === thread
}

export function packResidentContext(p: Pack, thread: string, member: string) {
  const resident = identity(p)
  if (!resident || resident.member !== member || resident.thread !== thread)
    return
  const state = packResidentState(p)
  if (!state) return
  return {
    checked: state.checked,
    monitoring: state.enabled,
    needsAttention: state.needsAttention,
    incidents: state.incidents.map(({ kind, state, detail, recovered }) => ({
      kind,
      state,
      detail,
      recovered,
    })),
    procedures: state.procedures.map(({ kind, document }) => ({
      kind,
      document,
    })),
  }
}

export function setPackResidentMonitoring(p: Pack, enabled: boolean) {
  if (!identity(p)) throw Error('This Pack’s resident is unavailable.')
  p.run('update pack_resident set enabled=? where id=1', Number(enabled))
  if (enabled) nextScan.delete(p)
  return true
}

function observe(
  p: Pack,
  kind: string,
  subject: string,
  thread: string | null,
  baseline: number | null,
  detail: string,
  now: number,
) {
  const prior = p.rows(
    "select id from pack_resident_incidents where kind=? and subject=? and state in ('open','retrying')",
    kind,
    subject,
  )[0]
  if (prior) return prior.id
  const id = randomUUID()
  p.run(
    `insert into pack_resident_incidents(id,kind,subject,thread,state,observed,baseline,detail)
     values(?,?,?,?,'open',?,?,?)`,
    id,
    kind,
    subject,
    thread,
    now,
    baseline,
    detail,
  )
  return id
}

function recover(p: Pack, id: string, text: string, now: number) {
  p.run(
    "update pack_resident_incidents set state='recovered',detail=?,recovered=? where id=? and state in ('open','retrying')",
    text,
    now,
    id,
  )
}

function scanHandoffs(p: Pack, now: number) {
  const stalled = p.rows(
    `select o.id,o.body,t.thread,a.name recipient
    from outbox o join tasks t on t.id=json_extract(o.body,'$.task')
    join roots r on r.id=t.root and r.cancelled=0 join active_threads h on h.id=t.thread
    join active_agents a on a.id=t.owner
    where json_extract(o.body,'$.kind')='question' and o.state in ('awaiting_receipt','unknown')
      and json_extract(o.body,'$.expires')>? and o.queued_at<? and t.state!='cancelled'
      and not exists(select 1 from pack_resident_incidents i where i.kind='handoff' and i.subject=o.id and i.state in ('recovered','dismissed'))
    order by o.queued_at limit 20`,
    now,
    now - minute,
  )
  for (const item of stalled) {
    const id = observe(
      p,
      'handoff',
      item.id,
      item.thread,
      null,
      'Waiting for a handoff receipt from ' + item.recipient + '.',
      now,
    )
    // Accept only the actual receipt committed by the destination in the same
    // transaction as its inbox entry. Never create another assignment.
    const sent = envelope.parse(JSON.parse(item.body))
    const receipt = p.rows(
      `select x.body,destination.peer from outbox x join agents destination on destination.id=?
      join agents sender on sender.id=? join inbox received on received.sender=sender.peer and received.id=?
      join events e on e.task=? and e.thread=? and e.author=sender.id and json_extract(e.body,'$.message')=received.id
      where json_extract(x.body,'$.kind')='receipt' and json_extract(x.body,'$.parent')=?
      and json_extract(x.body,'$.from')=destination.id and json_extract(x.body,'$.to')=sender.id
      and json_extract(x.body,'$.expires')>? limit 1`,
      sent.to,
      sent.from,
      sent.id,
      sent.task,
      sent.thread,
      sent.id,
      now,
    )[0]
    if (receipt?.peer)
      p.receive(
        sent.from,
        receipt.peer,
        envelope.parse(JSON.parse(receipt.body)),
      )
    if (
      p.one('select state from outbox where id=?', item.id).state ===
      'persisted'
    )
      recover(
        p,
        id,
        'Confirmed the handoff to ' +
          item.recipient +
          ' from their saved receipt.',
        now,
      )
  }
  for (const row of p.rows(`select i.id,o.state,o.body,a.name recipient from pack_resident_incidents i
    join outbox o on i.subject=o.id join agents a on a.id=json_extract(o.body,'$.to')
    where i.kind='handoff' and i.state='open'`)) {
    if (row.state === 'persisted')
      recover(
        p,
        row.id,
        'Confirmed the handoff to ' +
          row.recipient +
          ' from their saved receipt.',
        now,
      )
    else if (['expired', 'cancelled'].includes(row.state))
      p.run(
        "update pack_resident_incidents set state='dismissed' where id=?",
        row.id,
      )
  }
}

function scanColdAttempts(p: Pack, resident: Row, now: number) {
  // A restarted assignment is eligible only when its root has never reached
  // a model, tool, delegated message, approved action, or other child task.
  const candidates = p.rows(
    `select t.id,t.thread,t.epoch,a.name,
      coalesce((select max(at) from events e where e.task=t.id),?) activity
    from tasks t join roots r on r.id=t.root join active_agents a on a.id=t.owner
    join active_threads h on h.id=t.thread
    where t.state='interrupted' and t.parent is null and t.owner!=? and t.epoch>0 and r.cancelled=0
      and r.requests=0 and r.messages=0
      and exists(select 1 from events where task=t.id and author='owner' and at>=?)
      and not exists(select 1 from tasks sibling where sibling.root=t.root and sibling.id!=t.id)
      and not exists(select 1 from segments where task=t.id)
      and not exists(select 1 from operations where task=t.id)
      and not exists(select 1 from kit_activity where root=t.root)
      and not exists(select 1 from outbox where json_extract(body,'$.root')=t.root)
      and not exists(select 1 from cards where task=t.id)
      and not exists(select 1 from issue_batches where task=t.id)
      and not exists(select 1 from pack_resident_incidents i where i.kind='attempt' and i.subject=t.id)
    order by t.rowid limit 3`,
    now,
    resident.member,
    Math.max(resident.created - 86400000, now - 86400000),
  )
  for (const row of candidates) {
    p.tx(() => {
      const id = observe(
        p,
        'attempt',
        row.id,
        row.thread,
        row.epoch,
        'An assignment for ' + row.name + ' was interrupted before execution.',
        now,
      )
      p.retry(row.id)
      p.run(
        "update pack_resident_incidents set state='retrying' where id=?",
        id,
      )
    })
  }
  for (const row of p.rows(`select i.id,i.subject,i.baseline,t.epoch,t.state,a.name from pack_resident_incidents i
    join tasks t on t.id=i.subject join agents a on a.id=t.owner where i.kind='attempt' and i.state='retrying'`)) {
    if (row.state === 'completed' && row.epoch > row.baseline)
      recover(
        p,
        row.id,
        row.name +
          '’s interrupted assignment finished after I returned it to the queue.',
        now,
      )
    else if (['blocked', 'interrupted', 'cancelled'].includes(row.state))
      p.run(
        'update pack_resident_incidents set state=? where id=?',
        row.state === 'cancelled' ? 'dismissed' : 'open',
        row.id,
      )
  }
}

function scanWorkloadReviews(p: Pack, now: number) {
  const existing = p.rows("select id,subject from pack_resident_incidents where kind='workload-review' and state='open'")
  if (!existing.length && !p.rows("select 1 from tasks where state in ('blocked','interrupted','failed') limit 1").length) return
  const handled = new Set(p.rows(`select t.root from pack_resident_incidents i join tasks t on t.id=i.subject
    where i.kind='attempt' and i.state in ('open','retrying')`).map(row=>row.root))
  const reviews = packWorkloadReviews(p).filter(row=>!handled.has(row.root))
  const current = new Set(reviews.map(row=>row.subject))
  p.tx(() => {
    for (const row of reviews) {
      const detail = `${row.name} has an unresolved ${row.state} assignment. Review its original task and any recorded side effects before retrying or handing it off.`
      const id = observe(p,'workload-review',row.subject,row.thread,null,detail,now)
      p.run('update pack_resident_incidents set thread=?,detail=? where id=? and (thread!=? or detail!=?)',row.thread,detail,id,row.thread,detail)
    }
    for (const row of existing) {
      if (!current.has(row.subject)) p.run("update pack_resident_incidents set state='dismissed' where id=?",row.id)
    }
  })
}

function scanWatches(p: Pack, now: number) {
  const candidates =
    p.rows(`select w.id,w.thread,w.number,w.checked from github_watches w join watch_details d on d.watch=w.id
    join active_threads h on h.id=w.thread where w.status='watching' and d.errors>=3 and w.error is not null
    and not exists(select 1 from pack_resident_incidents i where i.kind='watch' and i.subject=w.id and i.baseline=w.checked)
    order by d.attempt desc limit 20`)
  for (const row of candidates)
    observe(
      p,
      'watch',
      row.id,
      row.thread,
      row.checked,
      'GitHub watch #' + row.number + ' has had repeated read failures.',
      now,
    )
  for (const row of p.rows(`select i.id,i.baseline,w.checked,w.status,w.error,w.number from pack_resident_incidents i
    join github_watches w on w.id=i.subject where i.kind='watch' and i.state='open'`)) {
    if (
      !row.error &&
      row.checked > row.baseline &&
      ['watching', 'finished'].includes(row.status)
    )
      recover(
        p,
        row.id,
        'GitHub watch #' + row.number + ' refreshed successfully again.',
        now,
      )
    else if (['stopped', 'consolidated'].includes(row.status))
      p.run(
        "update pack_resident_incidents set state='dismissed' where id=?",
        row.id,
      )
  }
}

function scanRoutines(p: Pack, now: number) {
  const latest =
    p.rows(`select clock.id,clock.revision,run.rowid seq,t.thread,a.name,run.outcome,
    (select previous.outcome from routine_runs previous where previous.routine=clock.id
     and previous.revision=clock.revision and previous.finished is not null and previous.rowid<run.rowid
     order by previous.rowid desc limit 1) previous
    from routines clock join routine_runs run on run.rowid=(select recent.rowid from routine_runs recent
      where recent.routine=clock.id and recent.revision=clock.revision and recent.finished is not null order by recent.rowid desc limit 1)
    join tasks t on t.id=run.task join active_agents a on a.id=t.owner join active_threads h on h.id=t.thread
    where clock.enabled=1`)
  for (const row of latest) {
    const subject = row.id + '/' + row.revision
    if (row.outcome === 'failed' && row.previous === 'failed')
      observe(
        p,
        'routine',
        subject,
        row.thread,
        row.seq,
        row.name + '’s scheduled check failed twice.',
        now,
      )
    else if (['checked', 'attention'].includes(row.outcome)) {
      const hit = p.rows(
        "select id from pack_resident_incidents where kind='routine' and subject=? and state='open' and baseline<?",
        subject,
        row.seq,
      )[0]
      if (hit)
        recover(
          p,
          hit.id,
          row.name +
            '’s routine completed a fresh check after its earlier failures.',
          now,
        )
    }
  }
}

function scanIssueQueue(p: Pack, now: number) {
  for (const row of p.rows(`select held.batch,held.url,lead.thread from issue_batch_holds held
    join issue_batch_items i on i.batch=held.batch and i.url=held.url
    join tasks lead on lead.id=held.batch join active_threads th on th.id=lead.thread
    where i.closed_at is null and lead.state='waiting_for_teammate' limit 40`)) {
    observe(
      p,
      'issue',
      row.batch + '/' + row.url,
      row.thread,
      null,
      'A GitHub issue is held for follow-up in the backlog.',
      now,
    )
  }
  for (const row of p.rows(`select monitor.id,i.closed_at,t.state from pack_resident_incidents monitor
    join issue_batch_items i on monitor.subject=i.batch||'/'||i.url join tasks t on t.id=i.batch
    where monitor.kind='issue' and monitor.state='open'`)) {
    if (row.closed_at)
      recover(
        p,
        row.id,
        'GitHub verified closure on an issue that had been held.',
        now,
      )
    else if (row.state === 'cancelled')
      p.run(
        "update pack_resident_incidents set state='dismissed' where id=?",
        row.id,
      )
  }
}

function scanReviewReads(p: Pack, resident: Row, now: number) {
  // Count successful calls in the final attempt of a managed PR review.
  // Summed duration measures tool work even when the calls overlapped.
  // Start with managed reviews so a large Pack does not scan all historical tasks.
  const reviews = p.rows(`
    select t.id,t.thread,a.name,w.url,r.head,count(*) reads,sum(k.finished-k.at) elapsed
    from issue_batch_reviews r cross join tasks t on t.id=r.task
    join github_watches w on w.id=r.watch join active_agents a on a.id=t.owner
    join active_threads h on h.id=t.thread join kit_activity k on k.root=t.root
    where r.phase='triage' and t.state='completed' and t.started>=?
      and k.member=t.owner and k.actor='agent' and k.tool='github.repository' and k.outcome='ok'
      and k.at>=t.started and k.finished>=k.at and k.finished<=?
      and not exists(select 1 from pack_resident_incidents i where i.kind='review-reads' and i.subject=t.id)
    group by t.id having count(*)>=4 and sum(k.finished-k.at)>=?
    order by max(k.finished) desc limit 2`, now-24*60*minute,now,minute)
  for (const review of reviews) {
    const pr = githubItemLink(review.url)
    if (pr?.kind!=='PR' || !/^[a-f0-9]{40}$/.test(review.head)) continue
    const detail = review.name+'’s review of [PR #'+pr.number+']('+pr.url+') at `'+review.head.slice(0,8)+
      '` made '+review.reads+' successful repository reads totaling '+Math.round(review.elapsed/1000)+
      ' seconds of tool time. For similar reviews, provide the PR, commit, and proof receipt together. Reuse earlier checks that still apply.'
    p.tx(()=>{
      const event=p.event(resident.thread,null,resident.member,'text',{
        text:detail,residentObservation:true,sourceThread:review.thread,
      })
      p.run(`insert into pack_resident_incidents(id,kind,subject,thread,state,observed,baseline,detail,event)
        values(?,'review-reads',?,?,'observed',?,?,?,?)`,
        randomUUID(),review.id,review.thread,now,review.reads,detail,event)
    })
  }
}

const procedures: Record<string, { name: string; text: string }> = {
  handoff: {
    name: 'pack-handoff-recovery.md',
    text: '# Recover a stalled teammate handoff\n\nCheck the original task and delivery ID. Confirm the destination recorded that exact handoff. Use the existing receipt to reconcile the delivery and keep the original assignment. Report receipt confirmation and leave execution progress to the receiving wolf.\n',
  },
  attempt: {
    name: 'pack-interrupted-work-recovery.md',
    text: '# Recover an interrupted assignment\n\nCheck the original task and its execution ledger. Requeue the original assignment once when its root has no model call, tool action, delegation, or approval recorded. Verify completion in the original conversation. An uncertain action requires reconciliation before a retry.\n',
  },
  watch: {
    name: 'pack-watch-recovery.md',
    text: '# Verify a recovered GitHub watch\n\nUse the existing watch and its scheduled retry. Compare the last successful check and current error. Confirm recovery after a fresh successful GitHub read.\n',
  },
}

function publishWins(p: Pack, resident: Row) {
  const recovered = p.rows(
    "select * from pack_resident_incidents where state='recovered' and event is null order by recovered,rowid limit 8",
  )
  for (const item of recovered) {
    const procedure = procedures[item.kind]
    let newProcedure: string | null = null
    if (procedure) {
      const existing = p.rows(
        'select * from pack_resident_procedures where kind=?',
        item.kind,
      )[0]
      if (!existing?.document) {
        const key = existing?.save ?? randomUUID()
        if (!existing)
          p.run(
            'insert into pack_resident_procedures(kind,save) values(?,?)',
            item.kind,
            key,
          )
        const taken = p.knowledge
          .list()
          .documents.some((doc) => doc.name === procedure.name)
        if (
          !taken ||
          p.rows('select 1 from knowledge_edits where id=?', key).length
        ) {
          const saved = p.knowledge.save({
            key,
            name: procedure.name,
            base: null,
            text: procedure.text,
          })
          if (saved.status === 'saved' && saved.doc) {
            p.run(
              'update pack_resident_procedures set document=? where kind=?',
              saved.doc,
              item.kind,
            )
            newProcedure = saved.doc
          }
        }
      }
    }
    p.tx(() => {
      if (
        p.one('select event from pack_resident_incidents where id=?', item.id)
          .event
      )
        return
      const id = p.event(resident.thread, null, resident.member, 'text', {
        text:
          item.detail +
          (newProcedure
            ? ' I saved the recovery steps in Pack Knowledge.'
            : ''),
        residentWin: true,
        sourceThread: item.thread,
        procedure: newProcedure,
      })
      p.run(
        'update pack_resident_incidents set event=? where id=?',
        id,
        item.id,
      )
    })
  }
}

export function scanPackResident(p: Pack, now = Date.now(), force = false) {
  const resident = identity(p)
  if (
    !resident ||
    p.one('select paused from pack').paused ||
    (!force && !resident.enabled)
  )
    return
  if (!force && (nextScan.get(p) ?? 0) > now) return
  nextScan.set(p, now + minute)
  scanHandoffs(p, now)
  scanColdAttempts(p, resident, now)
  scanWorkloadReviews(p, now)
  scanWatches(p, now)
  scanRoutines(p, now)
  scanIssueQueue(p, now)
  scanReviewReads(p, resident, now)
  publishWins(p, resident)
  p.run('update pack_resident set checked=? where id=1', now)
}
