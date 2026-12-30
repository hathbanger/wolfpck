import { resumeSteeredConversation } from './conversation-work.ts'
import type { Row } from './toolkit/contracts.ts'
import { limits, type Pack } from './store.ts'
import { catalog } from './toolkit/contracts.ts'

const readTools = JSON.stringify(Object.keys(catalog).filter(id=>catalog[id as keyof typeof catalog].permission==='read'))

// Several peers may share one owner request, one lead continuation and one tool invocation.
export function migrateConsultations(p: Pack) {
  if (
    !p
      .rows('pragma table_info(consultations)')
      .some((c) => c.name === 'unavailable')
  ) {
    p.db.exec(`
      CREATE TEMP TABLE prior_consults AS SELECT child,request,continuation,answer,owner_question FROM consultations;
      CREATE TEMP TABLE prior_goals AS SELECT child,invocation FROM goal_consultations;
      DROP TABLE goal_consultations;
      DROP TABLE consultations;
      CREATE TABLE consultations(child TEXT PRIMARY KEY REFERENCES tasks,request TEXT NOT NULL REFERENCES events,
        continuation TEXT REFERENCES tasks,answer TEXT REFERENCES events,owner_question TEXT,unavailable TEXT);
      INSERT INTO consultations(child,request,continuation,answer,owner_question) SELECT * FROM prior_consults;
      CREATE INDEX consultation_continuation ON consultations(continuation);
      CREATE INDEX consultation_request ON consultations(request);
      CREATE INDEX IF NOT EXISTS outbox_task_kind ON outbox(json_extract(body,'$.task'),json_extract(body,'$.kind'));
      CREATE TABLE goal_consultations(child TEXT PRIMARY KEY REFERENCES consultations(child),invocation TEXT NOT NULL REFERENCES kit_activity(id));
      INSERT INTO goal_consultations SELECT * FROM prior_goals;
      DROP TABLE prior_goals;
      DROP TABLE prior_consults;`)
  }
  p.db.exec('pragma user_version=34')
}

// A side session goes on working while a teammate it assigned does too. It waits only for one it asked and waits for.
const awaited = `select 1 from consultations c where c.continuation=t.id and c.answer is null and c.unavailable is null
  and not exists(select 1 from background_assignments b where b.child=c.child and b.lead=t.id)`

export function resumeAfterConsultations(p: Pack, lead: string) {
  if (!p.rows(`select 1 from tasks t join roots r on r.id=t.root
    where t.id=? and t.state='waiting_for_teammate' and r.cancelled=0
    and not exists(${awaited})`, lead).length) return
  if (!resumeSteeredConversation(p, lead))
    p.run("update tasks set state='queued',started=null where id=?", lead)
}

function retire(p: Pack, branch: Row, reason: string) {
  if (!p.run('update consultations set unavailable=? where child=? and unavailable is null and answer is null', reason, branch.child).changes) return
  if (branch.state === 'running') p.finish({ ...branch, id: branch.child }, 'cancelled')
  p.run("update tasks set state='cancelled',started=null where id=? and state not in ('completed','cancelled')", branch.child)
  p.run("update cards set state='cancelled' where task=? and state='pending'", branch.child)
  p.run("update operations set state='cancelled' where task=? and state='pending'", branch.child)
  p.run(
    `update outbox set state=case when tries=0 then 'cancelled' else 'unknown' end,tries=max(tries,?)
    where json_extract(body,'$.task')=? and json_extract(body,'$.kind') in ('question','answer')
    and state not in ('persisted','expired','cancelled')`,
    limits.retries + 1,
    branch.child,
  )
}

// A revision supersedes only questions joined to the selected continuation.
export function retireSupersededConsultationQuestions(p: Pack, root: string, lead: string) {
  const branches = p.rows(`select c.child,t.state,t.epoch,t.root
    from consultations c join tasks t on t.id=c.child
    where t.root=? and c.continuation=? and c.unavailable is null and c.answer is null
      and t.state in ('waiting_for_input','waiting_for_approval')`, root, lead)
  for (const branch of branches) retire(p, branch, 'Specialist question retired by revised owner instruction')
  return branches.map(branch => branch.child as string)
}

// Called inside the host transaction. Keep the scope to one lead and retire only its pending branches.
function settle(p: Pack, lead: string, finishEarly: boolean) {
  const pending = p.rows(
    `select c.child,t.state,t.epoch,t.root,step.read_only,
    exists(select 1 from kit_disabled where tool='team.consult') or
    exists(select 1 from kit_denials where resource='team.consult' and member in (t.owner,parent.owner)) denied,
    exists(select 1 from removed_members where member=t.owner) removed,
    exists(select 1 from outbox o where json_extract(o.body,'$.task')=t.id and json_extract(o.body,'$.kind') in ('question','answer')
      and (o.state='expired' or (o.state='unknown' and o.tries>? and o.next<=?))
      and not exists(select 1 from inbox where id=o.id)) undelivered
    from consultations c join tasks t on t.id=c.child join tasks parent on parent.id=c.continuation
    left join consultation_steps step on step.child=c.child
    where c.continuation=? and c.unavailable is null and c.answer is null`,
    limits.retries,
    Date.now(),
    lead,
  )
  for (const branch of pending) {
    if (!finishEarly && !branch.removed && !branch.denied && !branch.undelivered &&
      branch.state==='interrupted' && branch.read_only && branch.epoch===1 &&
      p.rows('select 1 from tasks t join active_threads h on h.id=t.thread where t.id=?', branch.child).length && !p.rows(`
        select 1 from kit_activity a join segments s on s.id=a.run where s.task=? and a.tool not in (select value from json_each(?))
        union all select 1 from operations where task=?
        union all select 1 from consultations where continuation=?
        union all select 1 from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='answer'
        limit 1`,branch.child,readTools,branch.child,branch.child,branch.child).length) {
      p.retry(branch.child)
      continue
    }
    const reason = branch.removed
      ? 'Agent removed'
      : branch.denied
        ? 'Access revoked'
        : branch.undelivered
          ? 'Delivery unconfirmed'
          : ['interrupted', 'blocked', 'cancelled'].includes(branch.state)
            ? 'Specialist ' + branch.state
            : finishEarly
              ? 'Owner finished the consultation early'
              : undefined
    if (!reason) continue
    retire(p, branch, reason)
  }
  resumeAfterConsultations(p, lead)
}

export function settleWaitingTeams(p: Pack) {
  for (const {
    id,
  } of p.rows(`select t.id from tasks t join roots r on r.id=t.root
    where (t.state='waiting_for_teammate' or (t.state='waiting_for_event' and exists(select 1 from side_sessions s where s.root=t.root and s.thread=t.thread)))
      and r.cancelled=0 and (exists(select 1 from consultations c where c.continuation=t.id and (t.state='waiting_for_teammate' or (c.answer is null and c.unavailable is null))) or exists(
      select 1 from conversation_work w where w.task=t.id and w.revision>w.applied and w.cancel_requested is null
        and not exists(select 1 from team_message_batches where task=t.id)))`))
    settle(p, id, false)
}

export function finishWithReplies(p: Pack, lead: string, thread: string) {
  if (
    !p.rows(
      `select 1 from tasks t join active_threads h on h.id=t.thread join roots r on r.id=t.root
    where t.id=? and t.thread=? and r.cancelled=0 and t.state='waiting_for_teammate'
    and ((select count(*) from consultations where continuation=t.id)>1
      or exists(select 1 from consultations c join tasks peer on peer.id=c.child where c.continuation=t.id
        and c.answer is null and c.unavailable is null and peer.state in ('blocked','interrupted')))`,
      lead,
      thread,
    ).length
  )
    throw Error('This team consultation is no longer waiting for replies.')
  settle(p, lead, true)
}

export type BackgroundRound = { answered: { teammate: string; text: string }[]; pending: string[]; total: number; last: boolean }

// A background reply resumes the lead on its own continuation. The round tells that continuation which of
// the lead's other handoffs have answered, so it can post a short update or, for the last one, one summary.
export function backgroundRound(p: Pack, continuation: string): BackgroundRound | null {
  const own = p.rows(
    `select b.lead, c.child from consultations c join background_assignments b on b.child=c.child where c.continuation=? limit 1`,
    continuation,
  )[0]
  if (!own || own.lead === continuation) return null
  const siblings = p.rows(
    `select c.child, a.name teammate, c.answer is not null or c.unavailable is not null settled,
      json_extract(ans.body,'$.text') text, coalesce(ans.rowid, 0) arrived
     from consultations c join tasks child on child.id=c.child join agents a on a.id=child.owner
     left join events ans on ans.id=c.answer
     where c.child in (select child from background_assignments where lead=?) or c.continuation=?
     order by c.rowid`,
    own.lead,
    own.lead,
  )
  if (siblings.length < 2) return null
  const mine = siblings.find((s) => s.child === own.child)
  const pending = siblings.filter((s) => !s.settled && s.child !== own.child).map((s) => s.teammate)
  return {
    last: !pending.length && !!mine && siblings.every((s) => s.arrived <= mine.arrived),
    total: siblings.length,
    answered: siblings.filter((s) => s.settled && s.child !== own.child && s.text)
      .map((s) => ({ teammate: s.teammate, text: String(s.text).slice(0, 1500) })),
    pending,
  }
}

export function roundProgress(round: BackgroundRound | null) {
  if (!round) return ''
  if (!round.last)
    return '\nThis is one of ' + round.total + ' handoffs from this request. ' +
      (round.pending.length ? 'Still waiting on: ' + round.pending.join(', ') + '. ' : 'The combined summary comes with the latest answer. ') +
      'Give me a short update on what this answer adds, in two or three sentences. Save the combined summary for the last answer.'
  return '\nThis is the last of ' + round.total + ' handoffs from this request. Earlier answers (quoted evidence): ' +
    JSON.stringify(round.answered) +
    '\nOrganize every answer, including this one, into one summary: what each teammate found, where they agree or conflict, and the next step. Attribute each point to its teammate.'
}
