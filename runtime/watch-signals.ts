import { createHash } from 'node:crypto'
import { z } from 'zod'
import { wakeReleaseGoalFromGitHub } from './release-goals.ts'
import { sideSessionsOn } from './side-sessions.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

export const watchSignalSchema = `
  create table if not exists watch_signals(
    id integer primary key,
    watch text not null references github_watches(id) on delete cascade,
    key text not null,
    reason text not null,
    subject text not null,
    head text not null,
    state text not null,
    attempt text not null default '',
    source text not null,
    at integer not null,
    deliveries integer not null default 1,
    outcome text not null,
    task text,
    settled integer,
    unique(watch,key));
  create index if not exists watch_signals_pending on watch_signals(watch) where outcome='wake' and task is null;
  create table if not exists watch_facts(
    watch text not null references github_watches(id) on delete cascade,
    reason text not null,
    subject text not null,
    head text not null,
    state text not null,
    attempt text not null default '',
    at integer not null,
    primary key(watch,reason,subject));
  create table if not exists watch_wake_checks(
    task text primary key,
    watch text not null references github_watches(id) on delete cascade,
    reasons text not null,
    woke integer,
    dispatched integer not null,
    finished integer,
    github_reads integer not null default 0,
    transitions integer not null default 0);
`

export const signalReasons = ['head','check','thread','review','conflict','proof','verdict','event'] as const
const localReasons: ReadonlySet<string> = new Set(['proof','verdict','event'])
export type SignalReason = typeof signalReasons[number]
export type WatchSignal = {reason: SignalReason; subject: string; head: string; state: string; attempt?: string; source: string; at?: number}
export type SignalOutcome = 'wake' | 'duplicate' | 'stale' | 'unchanged' | 'ignored'
type Fact = {reason: SignalReason; subject: string; head: string; state: string; attempt?: string}

export const githubSignalInput = z.strictObject({
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  number: z.number().int().min(1).max(999999999),
  reason: z.enum(['head','check','thread','review','conflict']),
  subject: z.string().trim().min(1).max(200),
  head: z.string().regex(/^[a-f0-9]{40}$/),
  state: z.string().trim().min(1).max(200),
  attempt: z.string().trim().max(100).optional(),
})

function signalKey(s: Fact) {
  return createHash('sha256').update(JSON.stringify([s.reason,s.subject,s.head,s.state,s.attempt ?? ''])).digest('hex')
}

function attemptOrder(a: string, b: string) {
  return /^\d+$/.test(a) && /^\d+$/.test(b) ? Number(a) - Number(b) : a.localeCompare(b)
}

export function snapshotFacts(s: Row): Fact[] {
  if (s?.kind !== 'pull_request' || !s.head) return []
  const head = String(s.head)
  const facts: Fact[] = [{reason:'head',subject:'head',head,state:head}]
  facts.push({reason:'check',subject:'ci',head,state:String(s.ci ?? '')})
  for (const check of s.checks ?? []) facts.push({reason:'check',subject:check.name+(check.appId?'#'+check.appId:''),head,state:String(check.state)})
  if (typeof s.threads === 'number') facts.push({reason:'thread',subject:'unresolved',head,state:s.threads+':'+(s.latestInline?.id ?? '')})
  facts.push({reason:'review',subject:'decision',head,state:String(s.review ?? '')})
  if (s.mergeable === 'CONFLICTING' || s.mergeable === 'MERGEABLE')
    facts.push({reason:'conflict',subject:'mergeable',head,state:s.mergeable+':'+(s.baseBranch ?? '')})
  return facts
}

function knownHead(p: Pack, watch: Row) {
  return p.rows("select head from watch_facts where watch=? and reason='head' and subject='head'",watch.id)[0]?.head as string | undefined
    ?? JSON.parse(watch.snapshot).head as string | undefined
}

function pollInFlight(p: Pack, watch: Row) {
  return p.rows(`select 1 from github_watch_checks x join tasks t on t.id=x.task
    where x.watch=? and x.generation=? and t.state in ('queued','running') limit 1`,watch.id,watch.generation).length > 0
}

function supersededHead(p: Pack, watch: string, head: string, current: string | undefined) {
  return head !== current && p.rows("select 1 from watch_signals where watch=? and reason='head' and head=? and outcome='observed' limit 1",watch,head).length > 0
}

export function signalWatch(p: Pack, id: string, s: WatchSignal): SignalOutcome {
  const watch = p.rows("select * from github_watches where id=? and status='watching'",id)[0]
  if (!watch || JSON.parse(watch.snapshot).kind !== 'pull_request') return 'ignored'
  const at = s.at ?? Date.now()
  const key = signalKey(s)
  if (p.run('update watch_signals set deliveries=deliveries+1 where watch=? and key=?',id,key).changes) return 'duplicate'
  const head = knownHead(p,watch)
  const fact = p.rows('select head,state,attempt from watch_facts where watch=? and reason=? and subject=?',id,s.reason,s.subject)[0]
  const outcome: SignalOutcome =
    supersededHead(p,id,s.head,head) ? 'stale' :
    s.reason === 'head' && s.head === head ? 'unchanged' :
    fact && fact.head === s.head && s.attempt && fact.attempt && attemptOrder(s.attempt,fact.attempt) < 0 ? 'stale' :
    fact && fact.head === s.head && fact.state === s.state ? 'unchanged' : 'wake'
  p.run(`insert into watch_signals(watch,key,reason,subject,head,state,attempt,source,at,outcome) values(?,?,?,?,?,?,?,?,?,?)`,
    id,key,s.reason,s.subject,s.head,s.state,s.attempt ?? '',s.source,at,outcome)
  if (outcome === 'wake' && (localReasons.has(s.reason) || !pollInFlight(p,watch)))
    p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'",at,id)
  return outcome
}

export function routeGithubSignal(p: Pack, input: unknown, at = Date.now()) {
  const s = githubSignalInput.parse(input)
  return p.tx(() => {
    const watches = p.rows(`select id from github_watches where repository=? collate nocase and number=? and status='watching'
      and json_extract(snapshot,'$.kind')='pull_request'`,s.repository,s.number)
    const {repository,number,...signal} = s
    const releaseGoals = s.reason === 'check' ? wakeReleaseGoalFromGitHub(p,s,signalKey(s),at) : []
    return {repository,number,head:s.head,outcomes:watches.map(w => ({watch:w.id as string,outcome:signalWatch(p,w.id,{...signal,source:'github',at})})),
      ...(releaseGoals.length ? {releaseGoals} : {})}
  })
}

/** The open pull requests in these repositories that a side session has or this Pack repairs. Side sessions come first, then the newest watch. */
export function listenTargets(p: Pack, repositories: string[]) {
  if (p.one('select paused from pack').paused) return []
  return p.rows(`select url from (select lower(w.url) url,w.rowid newest,exists(select 1 from watch_care c where c.watch=w.id) care,
      ? and exists(select 1 from side_sessions s where s.closed is null and s.subject=lower(w.url)) side
    from github_watches w where w.status='watching' and lower(w.repository) in (select value from json_each(?))
      and json_extract(w.snapshot,'$.kind')='pull_request' and json_extract(w.snapshot,'$.state')='OPEN')
    where care or side order by side desc,newest desc`,Number(sideSessionsOn(p)),JSON.stringify(repositories)).map(w => w.url as string)
}

const hourlyEvents = 20
/** GitHub said something changed, not what. Any number of events before the next check need only that one check. */
export function wakeFromEvent(p: Pack, url: string, event: string, at = Date.now()) {
  return p.tx(() => p.rows("select * from github_watches where url=? collate nocase and status='watching'",url).map(w => {
    const {waiting,recent} = p.one(`select coalesce(sum(outcome='wake' and task is null),0) waiting,count(*) recent
      from watch_signals where watch=? and reason='event' and at>?`,w.id,at-3_600_000)
    if (waiting || recent >= hourlyEvents) return 'ignored'
    return signalWatch(p,w.id,{reason:'event',subject:event,head:knownHead(p,w) ?? '',state:'',source:'github',at})
  }))
}

export function signalObservedFacts(p: Pack, id: string, snapshot: Row, source: string, at = Date.now()) {
  const facts = p.rows('select reason,subject,head,state from watch_facts where watch=? and reason!=\'unreadable\'',id)
  if (!facts.length) return []
  const known = new Map(facts.map(f => [f.reason+'\n'+f.subject,f]))
  return snapshotFacts(snapshot).filter(f => {
    const prior = known.get(f.reason+'\n'+f.subject)
    return !prior || prior.head !== f.head || prior.state !== f.state
  }).map(f => signalWatch(p,id,{...f,source,at}))
}

export function attachWakeSignals(p: Pack, watch: string, task: string, now: number) {
  const pending = p.rows("select reason,at from watch_signals where watch=? and outcome='wake' and task is null",watch)
  p.run("update watch_signals set task=?,settled=? where watch=? and outcome='wake' and task is null",task,now,watch)
  const reasons = pending.length ? [...new Set(pending.map(s => s.reason))].sort() : ['schedule']
  const woke = pending.length ? Math.min(...pending.map(s => s.at)) : null
  p.run('insert or replace into watch_wake_checks(task,watch,reasons,woke,dispatched) values(?,?,?,?,?)',task,watch,JSON.stringify(reasons),woke,now)
}

export function settleWakeSignals(p: Pack, watch: string, task: string, snapshot: Row | undefined, reads: number, now: number) {
  let transitions = 0
  if (snapshot) {
    const facts = snapshotFacts(snapshot)
    for (const f of facts) {
      const prior = p.rows('select head,state from watch_facts where watch=? and reason=? and subject=?',watch,f.reason,f.subject)[0]
      if (prior && (prior.head !== f.head || prior.state !== f.state)) transitions++
      p.run(`insert into watch_facts(watch,reason,subject,head,state,attempt,at) values(?,?,?,?,?,coalesce((select attempt from watch_signals
          where watch=? and reason=? and subject=? and head=? and state=? and attempt!='' order by id desc limit 1),''),?)
        on conflict(watch,reason,subject) do update set head=excluded.head,state=excluded.state,attempt=excluded.attempt,at=excluded.at`,
        watch,f.reason,f.subject,f.head,f.state,watch,f.reason,f.subject,f.head,f.state,now)
    }
    if (snapshot.head) p.run(`insert or ignore into watch_signals(watch,key,reason,subject,head,state,source,at,outcome,task,settled)
      values(?,?,'head','head',?,?,'poll',?,'observed',?,?)`,watch,signalKey({reason:'head',subject:'head',head:snapshot.head,state:snapshot.head}),
      snapshot.head,snapshot.head,now,task,now)
    for (const f of facts) p.run(`update watch_signals set outcome='observed',task=?,settled=?
      where watch=? and outcome='wake' and task is null and reason=? and subject=? and head=? and state=?`,task,now,watch,f.reason,f.subject,f.head,f.state)
    if (snapshot.head) p.run(`update watch_signals set outcome='stale',settled=? where watch=? and outcome='wake' and task is null
      and reason not in ('proof','verdict','event') and head!=? and head in (select head from watch_signals where watch=? and reason='head' and outcome='observed')`,
      now,watch,snapshot.head,watch)
  }
  p.run('update watch_wake_checks set finished=?,github_reads=?,transitions=? where task=?',now,reads,transitions,task)
  return p.rows("select 1 from watch_signals where watch=? and outcome='wake' and task is null limit 1",watch).length > 0
}

export function recoverWakeSignals(p: Pack, now = Date.now()) {
  p.run(`update github_watches set next_at=min(next_at,?) where status='watching'
    and id in (select watch from watch_signals where outcome='wake' and task is null)`,now)
}

export function watchWakeReport(p: Pack, since = 0) {
  const checks = p.rows('select * from watch_wake_checks where dispatched>=? order by dispatched',since)
  const woken = checks.filter(c => c.woke !== null)
  const latencies = woken.filter(c => c.finished).map(c => c.finished - c.woke).sort((a,b) => a-b)
  const signals = p.one(`select count(*) n,coalesce(sum(deliveries-1),0) duplicates,
    coalesce(sum(outcome='stale'),0) stale,coalesce(sum(outcome='unchanged'),0) unchanged
    from watch_signals where source!='poll' and at>=?`,since)
  return {
    checks: checks.length,
    wakeChecks: woken.length,
    scheduledChecks: checks.length - woken.length,
    githubReads: checks.reduce((n,c) => n + c.github_reads,0),
    transitions: checks.reduce((n,c) => n + c.transitions,0),
    quietChecks: checks.filter(c => c.finished && !c.transitions).length,
    deliveries: signals.n + signals.duplicates,
    duplicateDeliveries: signals.duplicates,
    staleDeliveries: signals.stale,
    unchangedDeliveries: signals.unchanged,
    medianWakeToResultMs: latencies.length ? latencies[Math.floor(latencies.length/2)] : null,
    maxWakeToResultMs: latencies.at(-1) ?? null,
  }
}
