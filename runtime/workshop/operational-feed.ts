import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  catalog,
  toolSpec,
  type Row,
  type Principal,
  type ToolId,
} from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { githubItemLink, githubIssueLinks } from '../toolkit/evidence-url.ts'
import { workshopIdentity, workshopOf } from './workspace.ts'
import { handoffReasons, verifiedHandoffReason } from './handoff-reasons.ts'
import { closeStalledInvestigations, installProblems, observeTool, problemReports, recordUnverifiedHandoff, settleHandoff } from './problem-reports.ts'

// These triggers copy typed operational facts. Chats, tool inputs, provider errors
// and app records stay in the source Pack.
const initialized = new WeakSet<Pack>()
const triggers = {
  queued: `after insert on tasks begin
    insert into dexter_stream(kind,subject,state) values('task',new.id,new.state); end`,
  task: `after update of state on tasks when old.state!=new.state begin
    insert into dexter_stream(kind,subject,state) values('task',new.id,new.state); end`,
  tool: `after update of finished on kit_activity when old.finished is null and new.finished is not null
    and new.actor='agent' and (new.outcome in ('failed','denied','setup_required','unknown') or new.tool='apps.invoke') begin
    insert into dexter_stream(kind,subject,state,operation) values('tool',new.id,new.outcome,new.tool); end`,
  // A success settles only failures by the same member on the same invocation
  // scope. Emit the first such success after a failure.
  tool_scoped_recovery: `after update of finished on kit_activity when old.finished is null and new.finished is not null
    and new.actor='agent' and new.outcome='ok' and new.tool not in ('apps.invoke','team.consult')
    and exists(select 1 from dexter_scopes n where n.invocation=new.id)
    and exists(select 1 from dexter_stream s join kit_activity k on k.id=s.subject join dexter_scopes x on x.invocation=k.id
      where s.kind='tool' and s.operation=new.tool and s.state!='ok' and k.member is new.member
      and x.scope=(select scope from dexter_scopes where invocation=new.id)
      and s.seq>coalesce((select max(o.seq) from dexter_stream o join kit_activity k2 on k2.id=o.subject
        join dexter_scopes x2 on x2.invocation=k2.id where o.kind='tool' and o.operation=new.tool and o.state='ok'
        and k2.member is new.member and x2.scope=x.scope),0)) begin
    insert into dexter_stream(kind,subject,state,operation) values('tool',new.id,'ok',new.tool); end`,
  receipt: `after insert on events when new.kind='text' and json_extract(new.body,'$.message') is not null
    and exists(select 1 from inbox where id=json_extract(new.body,'$.message')) begin
    insert into dexter_stream(kind,subject,state) values('delivery',new.task,'received');
    insert into dexter_stream(kind,subject,state,operation,reference) select 'handoff',key,'received','team.consult',new.task from dexter_targets
    where child=new.task and json_extract(new.body,'$.workBrief')=1; end`,
  source_new: `after insert on app_sources when new.error is not null begin
    insert into dexter_stream(kind,subject,state,operation) values('app-source',new.member||'/'||new.scope,'failed',new.source); end`,
  source_changed: `after update on app_sources when (new.scope=old.scope and (new.error is null)!=(old.error is null)) or (new.scope!=old.scope and new.error is not null) begin
    insert into dexter_stream(kind,subject,state,operation) values('app-source',new.member||'/'||new.scope,
      case when new.error is null then 'recovered' else 'failed' end,new.source); end`,
} as const

export function installFeed(w: Pack) {
  w.db
    .exec(`create table if not exists dexter_cursors(pack text primary key references dexter_sources(pack) on delete cascade,
    name text not null, cursor integer not null, snapshot text not null, snapshot_seq integer not null default 0, gaps integer not null default 0);
    create table if not exists dexter_observations(pack text references dexter_cursors(pack) on delete cascade,
    seq integer, at integer, kind text, subject text, state text, operation text, reference text, primary key(pack,seq));
    create table if not exists dexter_open_operations(pack text references dexter_cursors(pack) on delete cascade,
      kind text, subject text, operation text, seq integer not null, primary key(pack,kind,subject,operation));
    create table if not exists dexter_investigations(pack text references dexter_cursors(pack) on delete cascade,
      seq integer, task text unique references tasks, diagnosis text, primary key(pack,seq));
    create index if not exists dexter_observation_subject on dexter_observations(pack,kind,subject,operation,seq);
    create table if not exists dexter_handoff_observations(
      pack text not null, seq integer not null, outcome text, reason text not null,
      primary key(pack,seq), foreign key(pack,seq) references dexter_observations(pack,seq) on delete cascade);`)
  installProblems(w)
}

export function startStream(p: Pack) {
  p.db
    .exec(`create table if not exists dexter_targets(child text primary key references tasks, key text not null, issue integer);
    create table if not exists dexter_stream(seq integer primary key autoincrement,at integer not null default (cast(unixepoch('subsec')*1000 as integer)),
    kind text not null, subject text not null, state text not null, operation text, reference text);
    create index if not exists dexter_stream_operation on dexter_stream(kind,operation,seq);
    create table if not exists dexter_scopes(invocation text primary key references kit_activity(id) on delete cascade, scope text not null);
    create table if not exists dexter_scope_key(id integer primary key check(id=1), key text not null);
    create table if not exists dexter_handoff_reasons(
      seq integer primary key references dexter_stream(seq) on delete cascade,
      invocation text not null references toolkit_failures(invocation) on delete cascade,
      reason text not null);`)
  p.db.exec('drop trigger if exists dexter_feed_tool_recovered')
  for (const [name, sql] of Object.entries(triggers))
    p.db.exec('create trigger if not exists dexter_feed_' + name + ' ' + sql)
  p.db
    .exec(`create trigger if not exists dexter_feed_trim after insert on dexter_stream when new.seq % 128=0
    begin delete from dexter_stream where seq<=new.seq-2048; end;`)
  // A surrounding transaction can still roll back the schema upgrade.
  if (!p.db.isTransaction) initialized.add(p)
}

export function stopStream(p: Pack) {
  initialized.delete(p)
  for (const name of [...Object.keys(triggers), 'trim'])
    p.db.exec('drop trigger if exists dexter_feed_' + name)
  p.db.exec(
    'drop table if exists dexter_handoff_reasons; drop table if exists dexter_stream; drop table if exists dexter_targets; drop table if exists dexter_scopes; drop table if exists dexter_scope_key',
  )
}

const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => [k, canonical(x)]))
      : v

// Record what an agent call targeted as a keyed digest of its canonical input.
// The key never leaves the source Pack, so Workshop can compare scopes without
// being able to recover or guess the arguments.
export function recordInvocationScope(p: Pack, c: Principal, tool: ToolId, input: unknown, invocation: string) {
  if (c.actor !== 'agent' || !p.rows("select 1 from sqlite_schema where name='dexter_scopes'").length) return
  try {
    let key = p.rows('select key from dexter_scope_key')[0]?.key
    if (!key) {
      key = randomBytes(32).toString('hex')
      p.run('insert into dexter_scope_key values(1,?)',key)
    }
    const parsed = toolSpec(tool).input.safeParse(input)
    const scope = createHmac('sha256', key).update(JSON.stringify([tool, canonical(parsed.success ? parsed.data : input)])).digest('hex')
    p.run('insert or replace into dexter_scopes values(?,?)', invocation, scope)
  } catch { /* A call without a scope is reported as unverified and never settled. */ }
}

// Store a correlation digest; keep owner wording and GitHub URLs in the source Pack.
export function handoffKey(
  p: Pack,
  root: string,
  recipient: string,
  spec: Record<string, unknown>,
  resolved?: string,
  dispatch?: Record<string, unknown>,
) {
  if (!p.rows("select 1 from sqlite_master where name='dexter_targets'").length)
    return
  const issue = githubItemLink(resolved ?? spec.issueTarget)
  const context =
    issue?.kind === 'Issue' && !(spec.focus === 'recommendation' && typeof spec.topic === 'string' && githubIssueLinks(spec.topic).has(issue.url))
      ? issue.url
      : [
          spec.useOwnerRequest === true ? { useOwnerRequest: true } : spec.topic,
          spec.replyId,
          spec.contextReplyId,
          spec.reviewTarget,
          spec.success,
          spec.sentryIssue,
          spec.answerAs,
          dispatch?.deliveryText,
        ]
  return createHash('sha256')
    .update(
      JSON.stringify([
        root,
        recipient,
        spec.focus,
        context,
        dispatch?.mode === 'assign' || spec.background === true,
      ]),
    )
    .digest('hex')
}

export function recordAgentOperation(
  p: Pack,
  c: Principal,
  tool: ToolId,
  input: unknown,
  invocation: string,
  outcome: string,
  reason?: unknown,
) {
  if (
    c.actor !== 'agent' ||
    c.dexter ||
    !['team.consult', 'apps.invoke'].includes(tool)
  )
    return
  if (!p.rows("select 1 from sqlite_schema where name='dexter_stream'").length)
    return
  const w = workshopOf(p)
  if (!w?.rows('select 1 from dexter_sources where pack=?', p.id).length) return
  // An upgraded source may finish a call before its first scheduled pump.
  if (!initialized.has(p)) startStream(p)
  const failed = [
    'failed',
    'denied',
    'setup_required',
    'stale',
    'unknown',
  ].includes(outcome)
  let subject: string | undefined
  let operation: string = tool
  let kind = 'handoff'
  if (tool === 'team.consult') {
    if (!failed || c.scheduled) return // Recurring issue work has a dedicated incident and recovery monitor.
    const attempt = catalog['team.consult'].input.safeParse(input)
    if (attempt.success && attempt.data.member && !attempt.data.additional?.length) {
      const recipient = attempt.data.member
      const members = c.consultationMembers?.filter(
        (m) =>
          m.id === recipient ||
          m.name.toLowerCase() === recipient.toLowerCase(),
      )
      if (members?.length === 1)
        subject = handoffKey(
          p,
          c.root,
          members[0].id,
          attempt.data,
          undefined,
          attempt.data,
        )
    }
    // An unidentifiable rejection can be investigated, but cannot earn a correlated receipt.
    subject ??= invocation
  } else {
    kind = 'app-call'
    const call = catalog['apps.invoke'].input.safeParse(input)
    if (!call.success) return
    const { app, tool: name, requestId, version } = call.data
    const install = p.rows(
      'select version from app_installs where app=?',
      app,
    )[0]
    if (!install) return
    operation = app
    const release = version ?? install.version
    subject = createHash('sha256')
      .update(
        JSON.stringify([
          c.session,
          app,
          release,
          name,
          requestId ?? c.root,
          call.data.input ?? {},
        ]),
      )
      .digest('hex')
    if (
      !failed &&
      !(
        outcome === 'ok' &&
        requestId &&
        p.rows(
          "select 1 from app_requests where thread=? and app=? and version=? and id=? and json_extract(operation,'$.tool')=?",
          c.session,
          app,
          release,
          requestId,
          name,
        ).length
      )
    )
      return
  }
  const event = p.run(
    'insert into dexter_stream(kind,subject,state,operation,reference) values(?,?,?,?,?)',
    kind,
    subject,
    failed ? 'failed' : 'accepted',
    operation,
    invocation,
  )
  const code = verifiedHandoffReason(reason, outcome)
  if (kind === 'handoff' && code) {
    p.run(
      'insert into dexter_handoff_reasons values(?,?,?)',
      event.lastInsertRowid,
      invocation,
      code,
    )
  }
}

// Resolve only an exact failure receipt inside the subscribed source database.
// A broad legacy kind (e.g. "permission") does not prove which guard fired.
function observeHandoff(w: Pack, p: Pack, e: Row) {
  const receipt =
    e.operation === 'team.consult'
      ? p.rows(
          `select a.outcome,r.reason from kit_activity a join toolkit_failures f on f.invocation=a.id
    left join dexter_handoff_reasons r on r.seq=? and r.invocation=a.id
    where a.id=? and a.actor='agent' and a.tool='team.consult' and a.finished is not null
    and a.outcome in ('failed','denied','setup_required','stale','unknown')`,
          e.seq,
          e.reference,
        )[0]
      : undefined
  const code = verifiedHandoffReason(receipt?.reason, receipt?.outcome)
  const reason = code ?? (receipt ? 'unclassified-receipt' : 'missing-receipt')
  w.run(
    'insert into dexter_handoff_observations values(?,?,?,?)',
    p.id,
    e.seq,
    receipt?.outcome ?? null,
    reason,
  )
  // Deduplicate only the same cause on the same correlation within an episode.
  // A distinct typed cause or a failure after a receiving receipt is new evidence.
  const correlated = /^[a-f0-9]{64}$/.test(e.subject)
  if (
    correlated &&
    w.rows(
      `select 1 from dexter_observations o join dexter_handoff_observations h using(pack,seq)
      where o.pack=? and o.kind='handoff' and o.subject=? and o.operation='team.consult'
      and h.reason=? and o.seq<? and o.seq>coalesce((select max(seq) from dexter_observations
        where pack=o.pack and kind=o.kind and subject=o.subject and operation=o.operation and state='received'),0)
      limit 1`,
      p.id,
      e.subject,
      reason,
      e.seq,
    ).length
  )
    return

  if (correlated) {
    w.run(
      'insert or ignore into dexter_open_operations values(?,?,?,?,?)',
      p.id,
      e.kind,
      e.subject,
      e.operation,
      e.seq,
    )
  }
  // Without a typed receipt there is nothing to diagnose or ask about. Keep a
  // quiet report that only the recipient's receiving receipt can settle.
  if (!code) return recordUnverifiedHandoff(w, p, e, correlated ? e.subject : null)
  const { dexter, thread } = workshopIdentity(w)!
  const diagnosis = handoffReasons[code][1]
  const investigateFault = code === 'runtime-fault'
  const request = investigateFault
    ? `${diagnosis} Read workshop.activity for Pack ${p.id} with after=${e.seq - 1}; check event ${e.seq}. Check the Workshop checkout independently. Ask the owner only for a specific unresolved decision required to proceed, not for chat text, tool arguments, or a denial message. Record the verified diagnosis in Activity.`
    : diagnosis
  const root = randomUUID()
  w.run(
    'insert into roots(id,objective,request_limit) values(?,?,null)',
    root,
    request,
  )
  const task = w.task(
    root,
    dexter,
    thread,
    request,
    investigateFault ? 'queued' : 'completed',
  )
  w.run(
    'insert into dexter_investigations(pack,seq,task,diagnosis) values(?,?,?,?)',
    p.id,
    e.seq,
    task,
    diagnosis,
  )
}

function snapshot(p: Pack) {
  return JSON.stringify({
    tasks: p.rows(
      `select state,count(*) count from tasks where state not in ('completed','cancelled') group by state order by state`,
    ),
    handoffs:
      p.rows(`select c.child,t.state,a.name recipient from consultations c join tasks t on t.id=c.child
      join agents a on a.id=t.owner where c.answer is null and c.unavailable is null and t.state!='cancelled' order by c.rowid desc limit 40`),
    failedSources: p.rows(
      'select source,member,attempt from app_sources where error is not null order by attempt desc limit 40',
    ),
  })
}

export function initializeCursor(w: Pack, p: Pack) {
  const seq = p.one('select coalesce(max(seq),0) n from dexter_stream').n
  w.run(
    `insert into dexter_cursors(pack,name,cursor,snapshot_seq,snapshot) values(?,?,?,?,?)`,
    p.id,
    p.one('select name from pack').name,
    seq,
    seq,
    snapshot(p),
  )
}

// Agent Apps report their own faults as input too, so an app receipt alone cannot
// show that the agent can fix the call. Require the nested tool call it repeats.
function correctable(p: Pack, invocation: string) {
  return p.rows(
    `select 1 from kit_activity a join toolkit_failures f on f.invocation=a.id
      join kit_activity n on n.run=a.run and n.member=a.member and n.session=a.session and n.id!=a.id
        and n.tool!=a.tool and n.at>=a.at and n.finished<=a.finished
      join toolkit_failures g on g.invocation=n.id and g.kind='input' and g.detail=f.detail
      where a.id=? and f.kind='input' limit 1`,
    invocation,
  ).length > 0
}

function investigate(w: Pack, p: Pack, event: Row) {
  const { seq, kind, subject, state, operation: source } = event
  const pack = p.id
  const { dexter, thread } = workshopIdentity(w)!
  const key = [pack, kind, subject, source]
  const handoff = kind === 'handoff'
  const appCall = kind === 'app-call'
  if (state === 'failed') {
    if (handoff) return observeHandoff(w, p, event)
    if (appCall && correctable(p, event.reference)) return
    if (
      !w.run(
        'insert or ignore into dexter_open_operations values(?,?,?,?,?)',
        ...key,
        seq,
      ).changes
    )
      return
    const request =
      (appCall
        ? 'Investigate the failed operation in ' + source
        : 'Investigate the failed Agent App source refresh for ' + source) +
      ' in the subscribed Pack. Read workshop.activity for sequence ' +
      seq +
      ' in Pack ' +
      pack +
      ' and inspect associated receipts and failures. Reproduce recurring Wolfpack faults in the Workshop checkout and verify any fix. Record the diagnosis in Activity.'
    const root = randomUUID()
    w.run(
      'insert into roots(id,objective,request_limit) values(?,?,null)',
      root,
      request,
    )
    const task = w.task(root, dexter, thread, request)
    w.run(
      'insert into dexter_investigations(pack,seq,task) values(?,?,?)',
      pack,
      seq,
      task,
    )
  } else {
    if (handoff) settleHandoff(w, p, event)
    if (
      !w.run(
        'delete from dexter_open_operations where pack=? and kind=? and subject=? and operation=?',
        ...key,
      ).changes
    )
      return
    const recipient =
      handoff &&
      p.rows(
        'select a.name,x.issue from dexter_targets x join tasks t on t.id=x.child join agents a on a.id=t.owner where x.child=? and x.key=?',
        event.reference,
        subject,
      )[0]
    const title = recipient
      ? recipient.name +
        ' received ' +
        (recipient.issue ? '#' + recipient.issue : 'the assignment')
      : appCall
        ? source + ' accepted the retried operation'
        : source + ' refresh recovered'
    const detail =
      (handoff
        ? 'I verified the assignment receipt in the recipient’s conversation in '
        : appCall
          ? 'I verified the saved miniapp receipt in '
          : 'A new refresh succeeded in ') +
      w.one('select name from dexter_cursors where pack=?', pack).name +
      '.'
    const news = w.event(thread, null, dexter, 'text', {
      text: title + '. ' + detail,
      skillRelease: title,
      releaseDetail: detail,
    })
    w.run('insert into dexter_watch_recoveries values(?)', news)
  }
}

export function pumpFeed(w: Pack, p: Pack) {
  if (
    workshopOf(p)?.id !== w.id ||
    !w.rows('select 1 from dexter_sources where pack=?', p.id).length
  )
    return false
  // Upgrade Packs that opted in before the feed existed.
  if (!initialized.has(p)) startStream(p)
  if (!w.rows('select 1 from dexter_cursors where pack=?', p.id).length) {
    initializeCursor(w, p)
  }
  const { cursor } = w.one(
    'select cursor from dexter_cursors where pack=?',
    p.id,
  )
  const batch = p.rows(
    'select * from dexter_stream where seq>? order by seq limit 128',
    cursor,
  )
  if (!batch.length) return false
  const { high, current } = p.tx(() => ({
    high: p.one('select max(seq) n from dexter_stream').n,
    current: snapshot(p),
  }))
  w.tx(() => {
    if (
      w.rows('select cursor from dexter_cursors where pack=?', p.id)[0]
        ?.cursor !== cursor
    )
      return
    if (batch[0].seq !== cursor + 1) {
      w.run('delete from dexter_observations where pack=?', p.id)
      w.run('delete from dexter_open_operations where pack=?', p.id)
      w.run('update dexter_cursors set gaps=gaps+1 where pack=?', p.id)
    }
    for (const e of batch) {
      w.run(
        'insert into dexter_observations values(?,?,?,?,?,?,?,?)',
        p.id,
        e.seq,
        e.at,
        e.kind,
        e.subject,
        e.state,
        e.operation,
        e.reference,
      )
      if (e.kind === 'tool') observeTool(w, p, e)
      else if (['app-source', 'handoff', 'app-call'].includes(e.kind))
        investigate(w, p, e)
    }
    closeStalledInvestigations(w)
    const last = batch.at(-1)!.seq
    w.run(
      'update dexter_cursors set cursor=?,snapshot=?,snapshot_seq=? where pack=?',
      last,
      current,
      high,
      p.id,
    )
    w.run(
      'delete from dexter_observations where pack=? and seq<=?',
      p.id,
      last - 2048,
    )
  })
  const tasks = batch
    .filter(
      (e) =>
        e.kind === 'delivery' ||
        (e.kind === 'task' &&
          ['completed', 'blocked', 'interrupted'].includes(e.state)),
    )
    .map((e) => e.subject)
  return (
    tasks.length > 0 &&
    !!p.rows(
      `select 1 from chat_routine_ticks tick join tasks t on t.id=tick.task or t.parent=tick.task
    where t.id in(select value from json_each(?)) limit 1`,
      JSON.stringify(tasks),
    ).length
  )
}

export function operationalActivity(w: Pack, pack?: string, after?: number) {
  const sources = w
    .rows(
      `select c.* from dexter_cursors c join dexter_sources s using(pack) where (? is null or pack=?) order by name`,
      pack ?? null,
      pack ?? null,
    )
    .map((c): Row => ({ ...c, snapshot: JSON.parse(c.snapshot) }))
  const events = w.rows(
    `select e.*,c.name,h.reason handoffReason,h.outcome handoffOutcome from dexter_observations e
    join dexter_cursors c using(pack) join dexter_sources s using(pack)
    left join dexter_handoff_observations h on h.pack=e.pack and h.seq=e.seq
    where (? is null or e.pack=?) and e.seq>? order by ` +
      (after === undefined ? 'e.at desc,e.seq desc' : 'e.seq asc') +
      ' limit 100',
    pack ?? null,
    pack ?? null,
    after ?? 0,
  )
  const first =
    pack &&
    w.rows('select min(seq) n from dexter_observations where pack=?', pack)[0]
      ?.n
  const resync =
    after !== undefined &&
    sources.length > 0 &&
    (after > sources[0].snapshot_seq ||
      after < (first ?? sources[0].cursor + 1) - 1)
  const investigations = w.rows(
    `select i.pack,i.seq,i.diagnosis,t.state,c.name,h.reason handoffReason from dexter_investigations i join tasks t on t.id=i.task
    join dexter_cursors c on c.pack=i.pack join dexter_sources s on s.pack=i.pack
    left join dexter_handoff_observations h on h.pack=i.pack and h.seq=i.seq where (? is null or i.pack=?) order by i.rowid desc limit 20`,
    pack ?? null,
    pack ?? null,
  )
  return { sources, events: resync ? [] : events, resync, investigations, problems: problemReports(w, pack) }
}
