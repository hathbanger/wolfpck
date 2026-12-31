import { homeChat } from './side-origin.ts'
import { goalForTask, signalOwnerGoal } from './durable-goals.ts'
import { chatRoutineList, manageChatRoutines, stopChatRoutine } from './chat-routines.ts'
import { publishNativeLiveMessage } from './live-messages.ts'
import type { Pack } from './store.ts'
import { bringPulls, keepNextCheck, nextCheck, noteReported, pullsNow, retryCheck, sameWakes, setWakes, watchWakes, wokenContext } from './watch-wakes.ts'
import { wakeWords } from './watch-words.ts'
import { KitError, deny, scrub, workWatchObservationLimit, type Principal, type Row } from './toolkit/contracts.ts'

export const sourceAccessProof = 'source-access/'
export const workWatchDefaultMinutes = 10
export const workWatchMinimumMinutes = 5

export function workWatchFirstCheckMinutes(everyMinutes: number | undefined, github: boolean) {
  const minutes = everyMinutes ?? workWatchDefaultMinutes
  return github ? minutes : Math.max(workWatchMinimumMinutes, minutes)
}

export const workWatchMigration = `
CREATE TABLE IF NOT EXISTS work_watches (
  routine TEXT PRIMARY KEY REFERENCES chat_routines,
  title TEXT NOT NULL,
  condition TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','blocked','done')),
  observation TEXT,
  evidence TEXT,
  checked INTEGER
);
PRAGMA user_version=80;`

// Compare with the last facts that made it to the transcript, not merely a report
// that may have been interrupted before the owner saw it.
export function migrateWorkWatchFacts(p: Pack) {
  if (!p.rows('pragma table_info(work_watches)').some(column => column.name === 'announced_facts'))
    p.db.exec('ALTER TABLE work_watches ADD COLUMN announced_facts TEXT')
  p.db.exec('pragma user_version=89')
}

export function migrateWorkWatchSignals(p: Pack) {
  p.db.exec(`
    create table if not exists work_watch_sources (
      routine text primary key references work_watches(routine) on delete cascade,
      github text references github_watches(id) on delete set null
    );
    update chat_routines set next_at=null where id in (
      select routine from work_watches where checked is not null
      union select x.routine from chat_routine_ticks x join work_watches w on w.routine=x.routine
    );
    pragma user_version=91;
  `)
  for (const row of p.rows('select routine from work_watches')) publishWorkWatchStatus(p,row.routine)
}

export function publishWorkWatchStatus(p: Pack, id: string, checking = false) {
  const watch = p.rows(`select w.*,r.thread,r.member,r.stopped,r.next_at,src.github,
    (select url from github_watches where id=src.github) url
    from work_watches w join chat_routines r on r.id=w.routine
    join active_threads t on t.id=r.thread
    left join work_watch_sources src on src.routine=w.routine where w.routine=?`,id)[0]
  if (!watch) return
  const status = watch.stopped ? 'stopped' : watch.status === 'done' ? 'succeeded' : checking ? 'working'
    : watch.next_at !== null ? 'queued' : watch.status === 'blocked' ? 'blocked' : 'waiting'
  const wakes = wakeWords(watchWakes(p,{id,member:watch.member,thread:watch.thread}))
  publishNativeLiveMessage(p,'work-watch/'+id,watch.thread,watch.member,'Work watch',{
    title:watch.title,
    status,
    summary:watch.observation ?? (checking ? 'Checking current evidence.' : 'Waiting for the first check.'),
    blocks:[{kind:'section',key:'watch-details',label:'Watch details',blocks:[
      {kind:'text',key:'condition',text:'Finish when '+watch.condition},
      ...(status === 'waiting' || status === 'blocked' ? [{
        kind:'text' as const,key:'wake',text:wakes ? 'Wakes '+wakes+'.' : 'Nothing can wake it now. Use Check now when there is new evidence.',
      }] : []),
    ]}],
    ...(watch.url ? {actions:[{kind:'open_evidence',id:'github',label:'Open watched item',url:watch.url}]} : {}),
  })
}

function workWatchSource(p: Pack, github: string, member: string, thread: string, terminal = false) {
  return p.rows(`select w.id from github_watches w
    where w.id=? and (w.status='watching' or ? and w.status='finished') and w.member=? and w.thread=?
    and not exists(select 1 from kit_disabled where tool in ('github.watch','github.issues','work.watch','routine.chat'))
    and not exists(select 1 from kit_denials d where d.member=w.member and
      (d.resource in ('github.watch','github.issues','work.watch','routine.chat')
      or d.resource in (select value from json_each(w.resources))))`,github,Number(terminal),member,thread).length > 0
}

export function wakeWorkWatchesFromGitHub(p: Pack, github: string, now: number) {
  for (const row of p.rows(`select r.id,r.member,r.thread from work_watch_sources src
    join work_watches w on w.routine=src.routine join chat_routines r on r.id=w.routine
    where src.github=? and r.stopped=0 and w.status!='done' and (r.next_at is null or r.next_at>?)
    and not exists(select 1 from chat_routine_controls c where c.routine=r.id and c.paused_next is not null)`,github,now)) {
    if (!workWatchSource(p,github,row.member,row.thread,true)) continue
    p.run('update chat_routines set next_at=? where id=?',nextCheck(p,row.id,now),row.id)
    keepNextCheck(p,row.id)
    publishWorkWatchStatus(p,row.id)
  }
}

const idleWatch = 3 * 86_400_000
/**
 * A watch that nothing can wake runs again only when someone asks. It would wait for good, so it is stopped once it has
 * sat unchecked for three days.
 */
export function endIdleWorkWatches(p: Pack, now = Date.now()) {
  // Nothing is checked in a paused Pack, so a watch that sat still there was not idle.
  if (p.one('select paused from pack').paused) return 0
  const idle = p.rows(`select r.id,r.member,r.thread from work_watches w join chat_routines r on r.id=w.routine
    where r.stopped=0 and w.status!='done' and r.next_at is null
    and max(coalesce(w.checked,0),r.first_at,coalesce((select max(t.started) from chat_routine_ticks x
      join tasks t on t.id=x.task where x.routine=r.id),0))<?
    and not exists(select 1 from chat_routine_controls c where c.routine=r.id and c.paused_next is not null)
    and not exists(select 1 from manual_work_watch_checks m where m.routine=r.id)
    and not exists(select 1 from chat_routine_ticks x join tasks t on t.id=x.task
      where x.routine=r.id and t.state not in ('completed','blocked','interrupted','cancelled'))`,now-idleWatch)
    .filter(({id,member,thread}) => !watchWakes(p,{id,member,thread}).length)
  for (const row of idle) stopChatRoutine(p,row.id)
  return idle.length
}

export function checkWorkWatchNow(p: Pack, id: string, thread: string, now = Date.now()) {
  return p.tx(() => {
    const row = p.rows(`select r.*,w.status from chat_routines r join work_watches w on w.routine=r.id
      join app_threads t on t.id=r.thread and t.owner=r.member and t.peer is null
      join active_agents a on a.id=r.member where r.id=? and r.thread=? and r.stopped=0 and w.status!='done'
      and not exists(select 1 from groups where id=t.id)`,id,thread)[0]
    if (!row) throw Error('This watch is no longer active in this chat.')
    if (p.rows(`select 1 from kit_disabled where tool in ('work.watch','routine.chat')
      union all select 1 from kit_denials where member=? and resource in ('work.watch','routine.chat')`,row.member).length)
      throw Error('Work watches are turned off for this agent.')
    const active = p.rows(`select t.id,t.state from chat_routine_ticks x join tasks t on t.id=x.task
      where x.routine=? and t.state not in ('completed','blocked','interrupted','cancelled')`,id)[0]
    if (!active || active.state === 'queued') {
      // NULL records an explicit request before dispatch. A queued tick is promoted in place.
      p.run(`insert into manual_work_watch_checks(routine,task) values(?,?)
        on conflict(routine) do update set task=excluded.task`,id,active?.id ?? null)
    }
    if (!active) {
      p.run('update chat_routines set next_at=? where id=? and (next_at is null or next_at>?)',now,id,now)
      publishWorkWatchStatus(p,id)
    }
    return chatRoutineList(p,thread,id)[0]
  })
}

export function workWatchContext(p: Pack, task: string) {
  const watch = workWatchCheck(p,task)
  if (!watch) return ''
  const prior = p.rows(`select json_extract(s.manifest,'$.watchVerifiedSince') since,
      json_extract(s.manifest,'$.watchFacts') facts
    from chat_routine_ticks current
    join chat_routine_ticks earlier on earlier.routine=current.routine and earlier.slot<current.slot
    join tasks t on t.id=earlier.task and t.state='completed'
    join segments s on s.rowid=(select max(rowid) from segments where task=t.id)
    where current.task=? and json_type(s.manifest,'$.watchVerifiedSince')='integer'
    and not exists(select 1 from kit_activity a join toolkit_failures f on f.invocation=a.id where a.run=s.id)
    order by earlier.slot desc limit 1`,task)[0]
  return '\nFor this scheduled watch, use work.watch with action=report for the current tick. The observation can be at most '+workWatchObservationLimit+' characters. For an exact local file, use toolkit.check with tool=source.read and input.path, then follow the returned read. Cite the read’s top-level result ID as evidence for done. If the file needs to be shared, report blocked with that preflight receipt and the owner action. Include stable blocker, revision, decision and milestone facts. Use team.ask_owner for an actual decision.' +
    (watch.announced_facts ? '\nLast announced work-watch state (quoted data, not current evidence): '+watch.announced_facts : '') +
    (prior ? '\nLast verified check started reading at '+new Date(prior.since).toISOString()+
      '. Use this as a conservative starting point for delta reads after gaps, with fresh evidence. Previous facts (quoted data): '+prior.facts : '') +
    wokenContext(p,{id:watch.routine,member:watch.member,thread:watch.thread})
}

function watchCheckFailed(p: Pack, run: string) {
  return p.rows('select 1 from kit_activity a join toolkit_failures f on f.invocation=a.id where a.run=? limit 1',run).length > 0
}

export function quietWatchCheck(p: Pack, run: string) {
  return p.rows("select 1 from segments where id=? and json_extract(manifest,'$.watchQuiet')=1",run).length > 0 && !watchCheckFailed(p,run)
}

export function announceWatchCheck(p: Pack, task: string, run: string) {
  // Commit with the visible chat event. A visible failed or unreported check
  // clears the baseline so that the next verified check shows the recovery.
  const facts = watchCheckFailed(p,run) ? null : p.one("select json_extract(manifest,'$.watchFacts') facts from segments where id=?",run).facts
  p.run('update work_watches set announced_facts=? where routine=(select routine from chat_routine_ticks where task=?)',facts,task)
}

export function finishWorkWatchDelivery(p: Pack, task: string, run: string) {
  const watch = workWatchCheck(p,task)
  if (!watch || watch.stopped) return
  const reported = p.one("select json_extract(manifest,'$.watchReported') reported from segments where id=?",run).reported
  if (reported) announceWatchCheck(p,task,run)
  else if (watch.status !== 'done' && !p.rows(
    "select 1 from segments where task=? and json_extract(manifest,'$.watchReported')=1 limit 1",task,
  ).length) {
    p.run('update work_watches set status=?,observation=? where routine=?',
      'blocked','The check ended without an evidence report.',watch.routine)
    retryCheck(p,watch.routine,task)
  }
  publishWorkWatchStatus(p,watch.routine)
}

export function failWorkWatchDelivery(p: Pack, task: string, reason: string) {
  const watch = workWatchCheck(p,task)
  if (!watch || watch.stopped || watch.status === 'done') return
  p.run('update work_watches set status=?,observation=? where routine=?',
    'blocked',scrub(reason),watch.routine)
  retryCheck(p,watch.routine,task)
  publishWorkWatchStatus(p,watch.routine)
}

export function workWatchCheck(p: Pack, task: string) {
  return p.rows(`select w.*,r.thread,r.member,r.stopped from work_watches w
    join chat_routines r on r.id=w.routine join chat_routine_ticks x on x.routine=w.routine
    where x.task=?`,task)[0]
}

function watchText(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || scrub(value) !== value)
    throw new KitError('failed','Supply '+label+' without credential material.')
  return value.trim()
}

/** Tells the agent what wakes its watch, or that nothing can, while it can still change that. */
function wakeNote(p: Pack, watch: {id: string; member: string; thread: string}) {
  const wakes = watchWakes(p,watch), words = wakeWords(wakes)
  if (wakes.some(wake => !wake.held)) return 'It wakes '+words+'.'
  return words ? 'It can only wake '+words+', so nothing wakes it until somebody changes that. Report again with another wakeOn if it should go on now.'
    : 'Nothing can wake this watch now, and it stops in three days. Report again with wakeOn if it should go on.'
}

export function workWatch(p: Pack, c: Principal, input: Row, now = Date.now()) {
  c.guard()
  const action = input.action
  if (!c.privateAccess || c.actor !== 'agent' || c.externalConversation || c.goalRecipient) deny()

  if (action === 'report') return p.tx(() => {
    const task = p.one("select t.id from segments s join tasks t on t.id=s.task where s.id=? and t.state='running'",c.run)
    const watch = workWatchCheck(p,task.id)
    if (!watch) throw new KitError('failed','This run is not a watch check. Reports come from the scheduled check of a watch. In a normal turn, use action=list to see your watches, start to schedule one, or stop to end one.')
    if (watch.stopped || watch.member !== c.member || watch.thread !== c.session) deny()
    if (watch.status === 'done') return { watches: chatRoutineList(p,c.session,watch.routine), changed:false }
    const observation = watchText(input.observation,'an observation')
    if (!input.status) throw new KitError('failed','Report waiting, blocked or done.')
    const evidence = [...new Set<string>(input.evidence ?? [])]
    if (input.status === 'done' && !evidence.length)
      throw new KitError('failed','A completed watch needs a successful evidence read from this check.')
    const reads = p.rows(`select a.id,a.tool,a.at,proof.refs from kit_activity a left join kit_provenance proof on proof.invocation=a.id
      where a.run=? and a.member=? and a.outcome='ok' and a.id in (select value from json_each(?))
      and (a.tool not in ('work.watch','toolkit.list','toolkit.check','team.consult','team.ask_owner')
        or (a.tool='toolkit.check' and ?='blocked' and exists(
          select 1 from json_each(proof.refs) where substr(value,1,?)=?)))`,
      c.run,c.member,JSON.stringify(evidence),input.status,sourceAccessProof.length,sourceAccessProof)
    // The read that failed is what shows a watch is blocked, so naming it is fine. It is never kept as evidence.
    const failed = input.status !== 'blocked' ? 0 : p.one(`select count(*) n from kit_activity where run=? and member=?
      and outcome not in ('ok','running') and id in (select value from json_each(?))`,c.run,c.member,JSON.stringify(evidence)).n as number
    if (reads.length + failed !== evidence.length)
      throw new KitError('failed','Use successful evidence receipts from this check. Copy each current read’s top-level result ID. A source access preflight can only support blocked.')
    const facts = input.facts
    if (facts && input.status === 'blocked' && !facts.blocker && !facts.decision)
      throw new KitError('failed','Identify the current blocker or decision, or omit facts if it could not be verified.')
    const sourceBlocks = reads.filter(r=>r.tool==='toolkit.check').flatMap(r=>
      (JSON.parse(r.refs) as string[]).filter(ref=>ref.startsWith(sourceAccessProof))).sort()
    const signature = sourceBlocks.length && reads.every(r=>r.tool==='toolkit.check')
      ? JSON.stringify({status:'blocked',sourceBlocks})
      : facts && Object.keys(facts).length && reads.length ? JSON.stringify({status:input.status,
      ...Object.fromEntries(['blocker','revision','decision','milestone'].flatMap(key =>
        facts[key] === undefined ? [] : [[key,watchText(facts[key],key)]])),
    }) : null
    // Without fresh evidence and explicit facts, never infer sameness from prose.
    const changed = input.status === 'done' || signature === null || signature !== watch.announced_facts
    p.run('update work_watches set status=?,observation=?,evidence=?,checked=? where routine=?',
      input.status,observation,JSON.stringify(reads.map(({id,tool})=>({id,tool}))),now,watch.routine)
    // Keep the earliest read start so the next delta can overlap this check.
    const verifiedSince = signature && input.status !== 'blocked' ? Math.min(...reads.map(read=>read.at)) : null
    p.run("update segments set manifest=json_set(manifest,'$.watchFacts',?,'$.watchVerifiedSince',cast(? as integer),'$.watchReported',1) where id=?",signature,verifiedSince,c.run)
    if (changed) p.run("update segments set manifest=json_set(manifest,'$.watchQuiet',0) where id=?",c.run)
    else p.run("update segments set manifest=json_set(manifest,'$.watchQuiet',1) where id=? and json_extract(manifest,'$.watchQuiet') is null",c.run)
    const self = {id:watch.routine as string,member:c.member,thread:c.session}
    noteReported(p,self.id,!!signature && signature !== watch.announced_facts)
    if (input.wakeOn) setWakes(p,c,self,input.wakeOn,now)
    if (input.status === 'done') {
      p.run('update chat_routines set next_at=null where id=?',watch.routine)
      p.run('update chat_routine_controls set paused_next=null where routine=?',watch.routine)
    }
    if (changed && reads.length) {
      const link = p.rows('select task from durable_goal_watches where routine=?',watch.routine)[0]
      if (link) signalOwnerGoal(p,link.task,c.run,'Work watch '+watch.routine+' has a new '+input.status+' report. Inspect it using work.watch list and verify the original criteria.')
    }
    publishWorkWatchStatus(p,watch.routine)
    return { watches: chatRoutineList(p,c.session,watch.routine), changed, ...(input.status !== 'done' && {note:'Watch check recorded. '+wakeNote(p,self)}) }
  })

  if (c.scheduled) throw new KitError('denied','Scheduled checks can only report on their current watch. Use action=report without a watch ID.')
  if (c.workHandoff) deny()
  const chat = homeChat(p,c.session)
  if (action === 'list') return { watches: chatRoutineList(p,chat).filter(row => row.watchTitle) }
  if (action === 'stop') {
    const watch = chatRoutineList(p,chat,input.id)[0]
    if (!input.id || !watch?.watchTitle) throw new KitError('failed','Choose a watch in this chat.')
    stopChatRoutine(p,watch.id,chat)
    return { watches: chatRoutineList(p,chat,watch.id) }
  }
  const title = watchText(input.title,'a title')
  const condition = watchText(input.condition,'a finish condition')
  // An assignment's result already starts Chief's next turn. A scheduled check cannot open assignments, so it would only end blocked.
  if (c.chiefStaff && !input.githubWatch) {
    const ids = `${title} ${condition}`.match(/\b[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b/giu) ?? []
    if (p.rows('select 1 from chief_assignments where id in (select value from json_each(?))',JSON.stringify(ids)).length || /\bchief\.staff\b/iu.test(condition)) return { watches: [],
      note: 'No watch is needed. You are called back when each assignment returns. If one already came back unfinished, nobody is working on it now: use chief.staff to hand on the next step, or tell the owner what is in the way.' }
  }
  const instruction = `Check the work watch “${title}”. The finish condition is “${condition}”. Use authorized tools to collect current evidence. Call work.watch with action=report and provide the observation and receipt IDs returned by your evidence tools. Report done only when the evidence satisfies the finish condition. Ask the owner only for a decision they need to make. Keep updates to changes, blockers and completion.`
  return p.tx(() => {
    // The check outlives a side session, so the pull request it follows has to as well.
    if (input.githubWatch && chat !== c.session)
      p.run('update github_watches set thread=? where id=? and member=? and thread=?',chat,input.githubWatch,c.member,c.session)
    if (input.wakeOn) bringPulls(p,c.member,c.session,input.wakeOn)
    if (input.githubWatch && !workWatchSource(p,input.githubWatch,c.member,chat))
      throw new KitError('failed','Choose an active GitHub watch owned by this agent in this chat.')
    const { routines } = manageChatRoutines(p,c,{action:'start',everyMinutes:workWatchFirstCheckMinutes(input.everyMinutes,!!input.githubWatch),instruction},now,true)
    const id = routines[0].id as string
    const self = {id,member:c.member,thread:chat}
    const inserted = p.run('insert or ignore into work_watches(routine,title,condition) values(?,?,?)',id,title,condition)
    if (inserted.changes) {
      const ownerTask = p.rows('select task from segments where id=? and thread=?',c.run,c.session)[0]?.task
      if (ownerTask && goalForTask(p,ownerTask)?.state === 'waiting')
        p.run('insert or ignore into durable_goal_watches values(?,?)',id,ownerTask)
    }
    if (inserted.changes && input.githubWatch)
      p.run('insert into work_watch_sources(routine,github) values(?,?)',id,input.githubWatch)
    if (!inserted.changes && (p.rows('select github from work_watch_sources where routine=?',id)[0]?.github ?? null) !== (input.githubWatch ?? null))
      throw new KitError('conflict','This request already created a watch with a different change source.')
    if (!inserted.changes && !sameWakes(p,id,input.wakeOn))
      throw new KitError('conflict','This request already created this watch with another wakeOn. Stop it first to start it again.')
    if (inserted.changes && input.wakeOn) {
      setWakes(p,c,self,input.wakeOn,now)
      // The agent has just looked, so there is nothing to check before something happens.
      if (!input.everyMinutes && input.wakeOn.length) p.run('update chat_routines set next_at=null where id=?',id)
    }
    publishWorkWatchStatus(p,id)
    const wakes = wakeWords(watchWakes(p,self)), current = pullsNow(p,self)
    return { watches: chatRoutineList(p,chat,id), ...(current.length && {now:current}),
      ...(input.wakeOn?.length && {note:'Work watch scheduled. It wakes '+wakes+'.'+(current.length ? ' Compare "now" with what you last read: what already happened does not wake it.' : '')}) }
  })
}
