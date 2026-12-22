import { createHash, randomUUID } from 'node:crypto'
import { catalog, type Row } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { workshopIdentity } from './workspace.ts'

// A closed vocabulary keyed by the failure kind the host records at the
// rejection site. Error text, tool input and provider output stay in the
// source Pack; a report carries only the operation, the typed class, counts
// and stream positions.
export const problemClasses = {
  transient: ['retry', 'A temporary provider, rate or timeout condition. Retry after a short wait; no owner action is needed.'],
  unconfirmed: ['retry', 'The tool could not confirm its effect. Read the destination before retrying; do not repeat a write blindly. A later success does not settle an uncertain write.'],
  dependency: ['setup', 'A required connection, credential or local resource was unavailable. Connecting it is a setup step; Workshop investigates only if it keeps failing and asks the owner only for a step only they can take.'],
  runtime: ['investigate', 'The operation failed unexpectedly in the runtime. Reproduce it in a disposable Pack from the typed observation.'],
  grant: ['decision', 'A Toolkit grant or scope blocked the call. No access was changed. Granting it is the owner’s decision, only if the work still needs it.'],
  unverified: ['record', 'No exact failure receipt or invocation scope was available. Nothing was inferred, and it is not settled by a later success.'],
} as const
export type ProblemClass = keyof typeof problemClasses

// Routine and setup faults escalate to an investigation only when they recur
// within one open episode. A runtime fault escalates when the same operation
// fails the same way three times in a day, for any members and targets.
export const recurrenceThreshold = 3
const day = 24 * 3600000
const idle = new Set(['queued', 'waiting_for_input', 'waiting_for_event', 'blocked', 'interrupted'])
const handledElsewhere = new Set(['team.consult', 'apps.invoke'])

export function classifyFailure(kind: unknown): ProblemClass | undefined {
  if (kind === 'input') return // The agent can correct its own input.
  if (kind === 'transient' || kind === 'unconfirmed' || kind === 'dependency' || kind === 'runtime') return kind
  if (kind === 'permission' || kind === 'grant' || kind === 'context') return 'grant'
  return 'unverified'
}

export function installProblems(w: Pack) {
  w.db.exec(`create table if not exists dexter_problems(
    pack text not null references dexter_cursors(pack) on delete cascade,
    fingerprint text not null, operation text not null, class text not null, member text,
    state text not null check(state in ('open','recovered')), outcome text not null,
    occurrences integer not null, episodes integer not null default 1,
    first_seq integer not null, last_seq integer not null, first_at integer not null, last_at integer not null,
    task text references tasks, recovered_seq integer, recovered_at integer,
    primary key(pack,fingerprint));
    create index if not exists dexter_problem_operation on dexter_problems(pack,operation,state);`)
  const columns = new Set(w.rows('pragma table_info(dexter_problems)').map(c => c.name))
  // Reports written before scopes existed cannot be matched to a success.
  if (!columns.has('scope')) w.db.exec('alter table dexter_problems add column scope text')
  if (!columns.has('investigated_at')) w.db.exec('alter table dexter_problems add column investigated_at integer')
  if (!columns.has('settles')) w.db.exec('alter table dexter_problems add column settles integer not null default 0')
}

const alike = (w: Pack, problem: Row) => w.rows(`select p.*,t.state taskState from dexter_problems p left join tasks t on t.id=p.task
  where p.pack=? and p.operation=? and p.class=?`, problem.pack, problem.operation, problem.class)

function request(w: Pack, problem: Row, group: Row[]) {
  const occurrences = group.reduce((n, x) => n + x.occurrences, 0), first = Math.min(...group.map(x => x.first_seq))
  const name = w.one('select name from dexter_cursors where pack=?', problem.pack).name
  return `${problemClasses[problem.class as ProblemClass][1]} Operation ${problem.operation} in ${name} (Pack ${problem.pack}) ` +
    `returned ${occurrences} typed ${problem.class} failures for ${group.length === 1 ? 'one member and target' : `${group.length} member and target pairs`} since sequence ${first}. ` +
    `Read workshop.activity for Pack ${problem.pack} with after=${first - 1}. Reproduce in the Workshop checkout before changing anything. ` +
    'If that checkout is unavailable, call team.ask_owner with the failed call as sourceBlocker; do not ask the owner to approve it. ' +
    (group.every(x => x.settles) ? 'The report closes on its own when each member next succeeds on the same target. ' : '') +
    'Ask the owner only for a specific decision only they can make, never for error text or tool arguments. Record the verified diagnosis in Activity.'
}

// One investigation covers an operation and failure class for a day.
function escalate(w: Pack, problem: Row, e: Row) {
  const related = alike(w, problem)
  const active = related.find(x => x.task && !['completed', 'cancelled'].includes(x.taskState))
  if (active) {
    w.run('update dexter_problems set task=?,investigated_at=? where pack=? and fingerprint=?', active.task, active.investigated_at, problem.pack, problem.fingerprint)
    return
  }
  if (related.some(x => x.investigated_at > e.at - day)) return
  const group = problem.class === 'runtime'
    ? related.filter(x => x.state === 'open' && !x.task && x.last_at > e.at - day)
    : [problem]
  if (group.reduce((n, x) => n + x.occurrences, 0) >= recurrenceThreshold) investigate(w, problem, group, e)
}

function investigate(w: Pack, problem: Row, group: Row[], e: Row) {
  const { dexter, thread } = workshopIdentity(w)!
  const objective = request(w, problem, group)
  const root = randomUUID()
  w.run('insert into roots(id,objective,request_limit) values(?,?,null)', root, objective)
  const task = w.task(root, dexter, thread, objective)
  w.run('insert into dexter_investigations(pack,seq,task,diagnosis) values(?,?,?,?)', problem.pack, e.seq, task,
    problemClasses[problem.class as ProblemClass][1])
  for (const x of group)
    w.run('update dexter_problems set task=?,investigated_at=? where pack=? and fingerprint=?', task, e.at, x.pack, x.fingerprint)
}

// One report per operation, class, member and invocation scope. Returns the
// stored report, or nothing for a replayed observation.
function upsert(w: Pack, pack: string, e: Row, operation: string, cls: ProblemClass, member: string | null, scope: string | null, settles: boolean) {
  const fingerprint = createHash('sha256').update(JSON.stringify([operation, cls, member, scope])).digest('hex')
  const existing = w.rows('select * from dexter_problems where pack=? and fingerprint=?', pack, fingerprint)[0]
  if (existing && e.seq <= existing.last_seq) return
  if (existing?.state === 'open') {
    w.run('update dexter_problems set occurrences=occurrences+1,last_seq=?,last_at=?,outcome=? where pack=? and fingerprint=?',
      e.seq, e.at, e.state, pack, fingerprint)
  } else if (existing) {
    w.run(`update dexter_problems set state='open',occurrences=1,episodes=episodes+1,first_seq=?,last_seq=?,first_at=?,last_at=?,
      outcome=?,task=null,recovered_seq=null,recovered_at=null where pack=? and fingerprint=?`, e.seq, e.seq, e.at, e.at, e.state, pack, fingerprint)
  } else {
    w.run(`insert into dexter_problems(pack,fingerprint,operation,class,member,scope,settles,state,outcome,occurrences,first_seq,last_seq,first_at,last_at)
      values(?,?,?,?,?,?,?,'open',?,1,?,?,?,?)`, pack, fingerprint, operation, cls, member, scope, settles ? 1 : 0, e.state, e.seq, e.seq, e.at, e.at)
  }
  return w.one('select * from dexter_problems where pack=? and fingerprint=?', pack, fingerprint)
}

const scoped = (p: Pack) => p.rows("select 1 from sqlite_schema where name='dexter_scopes'").length > 0

// Called inside the feed transaction for each tool observation.
export function observeTool(w: Pack, p: Pack, e: Row) {
  if (handledElsewhere.has(e.operation)) return
  const call = p.rows(`select a.member,f.kind,f.invocation is not null receipt,${scoped(p) ? 's.scope' : 'null scope'} from kit_activity a
    left join toolkit_failures f on f.invocation=a.id ${scoped(p) ? 'left join dexter_scopes s on s.invocation=a.id' : ''}
    where a.id=? and a.actor='agent'`, e.subject)[0]
  if (e.state === 'ok') return call?.scope ? settle(w, p, e, call.member, call.scope) : undefined
  const typed = call?.receipt ? classifyFailure(call.kind) : 'unverified'
  if (!typed) return
  const cls: ProblemClass = call?.scope ? typed : 'unverified'
  // A later success cannot show that an uncertain write landed; only a read can be retried safely.
  const settles = cls !== 'unverified' && (cls !== 'unconfirmed' || catalog[e.operation as keyof typeof catalog]?.permission === 'read')
  const problem = upsert(w, p.id, e, e.operation, cls, call?.member ?? null, call?.scope ?? null, settles)
  if (!problem) return
  const route = problemClasses[cls][0]
  if (!problem.task && (route === 'investigate' || ((route === 'retry' || route === 'setup') && problem.occurrences >= recurrenceThreshold)))
    escalate(w, problem, e)
}

// A handoff without an exact typed receipt is recorded quietly. Only the
// recipient's receiving receipt on the same correlation settles it.
export function recordUnverifiedHandoff(w: Pack, p: Pack, e: Row, correlation: string | null) {
  upsert(w, p.id, e, 'team.consult', 'unverified', null, correlation, !!correlation)
}

export function settleHandoff(w: Pack, p: Pack, e: Row) {
  w.run(`update dexter_problems set state='recovered',recovered_seq=?,recovered_at=? where pack=? and operation='team.consult'
    and state='open' and settles=1 and scope=? and first_seq<?`, e.seq, e.at, p.id, e.subject, e.seq)
}

function settle(w: Pack, p: Pack, e: Row, member: string | null, scope: string) {
  const open = w.rows(`select * from dexter_problems where pack=? and operation=? and state='open' and settles=1
    and member is ? and scope=? and first_seq<?`, p.id, e.operation, member, scope, e.seq)
  for (const problem of open) {
    w.run("update dexter_problems set state='recovered',recovered_seq=?,recovered_at=? where pack=? and fingerprint=?",
      e.seq, e.at, p.id, problem.fingerprint)
    const job = problem.task && w.rows('select root,state from tasks where id=?', problem.task)[0]
    if (!job || job.state === 'cancelled') continue
    // Other calls covered by the same investigation can still be failing.
    if (w.rows("select 1 from dexter_problems where task=? and state='open' limit 1", problem.task).length) continue
    // Work that has not started, or stopped before a diagnosis, needs no further attention.
    if (idle.has(job.state)) { w.cancel(job.root); continue }
    const occurrences = w.one('select sum(occurrences) n from dexter_problems where task=?', problem.task).n
    if (occurrences < recurrenceThreshold) continue
    const { dexter, thread } = workshopIdentity(w)!
    const name = w.one('select name from dexter_cursors where pack=?', p.id).name
    const title = problem.operation + ' recovered'
    const detail = `Every failing ${problem.operation} call has since succeeded in ${name}, after ${occurrences} typed ${problem.class} failures.`
    const news = w.event(thread, null, dexter, 'text', { text: title + '. ' + detail, skillRelease: title, releaseDetail: detail })
    w.run('insert into dexter_watch_recoveries values(?)', news)
  }
}

// An automatic investigation that stopped is not the owner's work to restart.
// The report stays open, so a recurring failure can start a fresh one.
export function closeStalledInvestigations(w: Pack, now = Date.now()) {
  const stalled = w.rows(`select distinct t.root from dexter_investigations i join tasks t on t.id=i.task join roots r on r.id=t.root
    where t.state in ('blocked','interrupted') and r.cancelled=0
      and max(coalesce((select max(at) from events where task=t.id),0),
        coalesce((select max(k.at) from kit_activity k where k.root=t.root),0),
        coalesce((select o.at from dexter_observations o where o.pack=i.pack and o.seq=i.seq),0))<?`, now - day)
  for (const { root } of stalled) w.cancel(root)
  return stalled.length
}

export function problemReports(w: Pack, pack?: string) {
  return w.rows(`select p.pack,c.name,p.operation,p.class,p.member,p.state,p.outcome,p.occurrences,p.episodes,p.first_seq,p.last_seq,
      p.first_at,p.last_at,p.recovered_seq,p.recovered_at,p.settles,t.state taskState
    from dexter_problems p join dexter_cursors c using(pack) join dexter_sources s using(pack) left join tasks t on t.id=p.task
    where (? is null or p.pack=?) order by p.state='open' desc,p.last_at desc limit 40`, pack ?? null, pack ?? null)
    .map((r): Row => ({ ...r, settles: !!r.settles, route: problemClasses[r.class as ProblemClass][0], recovery: problemClasses[r.class as ProblemClass][1] }))
}
