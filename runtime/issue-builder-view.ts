import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { scrub, type Row } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'

export const issueBuilderViewSchema = `
  CREATE TABLE IF NOT EXISTS issue_build_output(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL REFERENCES tasks, at INTEGER NOT NULL,
    stream TEXT NOT NULL, line TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS issue_build_output_task ON issue_build_output(task,seq);
  CREATE TABLE IF NOT EXISTS issue_build_chat(
    task TEXT PRIMARY KEY REFERENCES tasks, build TEXT NOT NULL REFERENCES tasks,
    request TEXT NOT NULL UNIQUE, UNIQUE(build,task)
  );
  CREATE INDEX IF NOT EXISTS issue_build_chat_build ON issue_build_chat(build);
`

export type BuildOutput = (stream: 'stdout'|'stderr'|'status', text: string | string[]) => void
const withoutControls = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
  .replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'')
const clean = (text: string) => scrub(withoutControls(text))

export function buildOutput(p:Pack, run:string):BuildOutput | undefined {
  const build=p.rows(`select s.task from segments s join issue_batch_items i on i.worker=s.task where s.id=? limit 1`,run)[0]
  if (!build) return
  return (stream,text)=>{
    const lines=(typeof text==='string'?[text]:text).filter(line=>line.trim()).slice(-400)
    if (!lines.length) return
    const record=()=>{
      const insert=p.db.prepare('insert into issue_build_output(task,at,stream,line) values(?,?,?,?)')
      const at=Date.now()
      for (const line of lines) insert.run(build.task,at,stream,clean(line).slice(0,2000))
      p.run(`delete from issue_build_output where task=? and seq in (
        select seq from issue_build_output where task=? order by seq desc limit -1 offset 400)`,build.task,build.task)
    }
    if (p.db.isTransaction) record()
    else p.tx(record)
  }
}

export function watchBuildOutput(
  child: {stdout?:NodeJS.ReadableStream|null;stderr?:NodeJS.ReadableStream|null},
  output?:BuildOutput,
) {
  if (!output) return
  for (const stream of ['stdout','stderr'] as const) {
    const pipe=child[stream]
    if (!pipe) continue
    const decoder=new StringDecoder('utf8')
    let pending='', overflow=false, privateKey=false
    const complete=(line:string)=>{
      const plain=withoutControls(line)
      let printable:string|undefined
      if (privateKey || /-----BEGIN [^-]*PRIVATE KEY-----/.test(plain)) {
        if (!privateKey) printable='[redacted]'
        privateKey=!/-----END [^-]*PRIVATE KEY-----/.test(plain)
      } else printable=overflow?'[Long output line omitted]':line
      overflow=false
      return printable
    }
    const append=(part:string)=>{
      if (overflow) return
      if (pending.length+part.length>8192) overflow=true
      else pending+=part
    }
    const receive=(text:string)=>{
      const lines=text.split('\n')
      const printable:string[]=[]
      for (const line of lines.slice(0,-1)) {
        append(line)
        const parsed=complete(pending)
        if (parsed!==undefined) printable.push(parsed)
        pending=''
      }
      append(lines.at(-1)!)
      if (printable.length) output(stream,printable)
    }
    pipe.on('data',(chunk:Buffer)=>receive(decoder.write(chunk)))
    pipe.once('end',()=>{
      receive(decoder.end())
      if (pending || overflow) {
        const parsed=complete(pending)
        if (parsed!==undefined) output(stream,parsed)
      }
    })
  }
}

export const buildersAppId = 'wolfpack.builders'

type ActiveIssueBuild = {
  task:string; url:string; repository:string; base:string|null; builder:string;
  batch:string; state:string; epoch:number; assignee:string;
}

export function activeIssueBuild(p:Pack, task:string): ActiveIssueBuild | undefined {
  return p.rows(`select job.task,i.url,b.repository,b.base,serial.builder,i.batch,w.state,w.epoch,assignee.name assignee
    from issue_build_tasks job join tasks w on w.id=job.task join active_agents assignee on assignee.id=w.owner
    join issue_batch_items i on i.worker=job.task and i.closed_at is null
    join issue_batches b on b.task=i.batch join serial_issue_batches serial on serial.batch=b.task
    join tasks lead on lead.id=b.task join roots root on root.id=lead.root
    where job.task=? and lead.state='waiting_for_teammate' and root.cancelled=0`, task)[0] as ActiveIssueBuild | undefined
}

// The lead whose build team this member works for, taken from the build itself when the task is one.
export function buildLeadFor(p:Pack, member:string, build?:ActiveIssueBuild): string | undefined {
  return build?.builder ?? p.rows('select builder from issue_build_members where member=?',member)[0]?.builder
}

export function consultedIssueBuild(p:Pack, task:string, member:string) {
  const worker=p.rows(`select c.continuation from consultations c join consultation_steps s on s.child=c.child and s.read_only=1
    join issue_batch_items i on i.worker=c.continuation join tasks lead on lead.id=i.batch
    where c.child=? and lead.owner=? and c.unavailable is null and c.answer is null`,task,member)[0]?.continuation
  return worker ? activeIssueBuild(p,worker) : undefined
}

// Isolated builders prepare a single issue. The backlog lead owns escalation
// and can decide whether anything actually needs the owner’s input.
export function builderQuestionLead(p:Pack, task:Row) {
  return p.rows(`select i.batch,i.url,a.name lead from issue_batch_items i
    join issue_batch_parallel q on q.batch=i.batch join tasks parent on parent.id=i.batch
    join roots r on r.id=parent.root join active_agents a on a.id=parent.owner
    where i.worker=? and i.closed_at is null and parent.state='waiting_for_teammate' and r.cancelled=0
    and (i.worker in (select task from issue_build_tasks) or ? in (select member from issue_build_members))`,
  task.id,task.owner)[0]
}

export function holdBuilderQuestion(p:Pack, task:Row, question:string) {
  const build=builderQuestionLead(p,task)
  if (!build || !['running','waiting_for_input'].includes(task.state)) return
  const detail='This build needs '+build.lead+'’s review.'
  p.run('insert or ignore into issue_batch_holds values(?,?,?)',build.batch,build.url,detail)
  if (task.state==='running') p.finish(task,'blocked')
  else {
    p.run("update tasks set state='blocked' where id=? and state='waiting_for_input'",task.id)
    p.run("update cards set state='cancelled' where task=? and kind='input' and state in ('pending','queued') and json_extract(scope,'$.assignmentQuestion')=1",task.id)
  }
  p.event(task.thread,task.id,'system','outcome',{text:detail+'\n\n'+clean(question).slice(0,1600)})
  return {build:task.id}
}

export function recoverBuilderQuestions(p:Pack) {
  p.tx(()=>{
    for (const task of p.rows(`select t.*,json_extract(c.scope,'$.question') question from issue_batch_items i
      join tasks t on t.id=i.worker
      join cards c on c.task=t.id where t.state='waiting_for_input' and c.kind='input'
      and (i.worker in (select task from issue_build_tasks) or t.owner in (select member from issue_build_members))
      and c.state='pending' and json_extract(c.scope,'$.assignmentQuestion')=1`)) {
      if (typeof task.question==='string') holdBuilderQuestion(p,task,task.question)
    }
  })
}

export function issueBuilderLead(p:Pack,thread:string) {
  return p.rows(`select h.owner member from active_threads h join roster_agents a on a.id=h.owner
    where h.id=? and h.peer is null and h.id not in(select id from groups) and exists(
      select 1 from serial_issue_batches s join issue_batch_parallel q on q.batch=s.batch where s.builder=h.owner)`,thread)[0]?.member as string | undefined
}

function buildsFor(p:Pack,lead:string):Row[] {
  return p.rows(`with builds as (
    select i.worker task,i.url,i.closed_at,s.builder,h.detail blocker,i.batch,r.cancelled=0 current,g.kind preflight,g.detail gateDetail
      from issue_batch_items i join serial_issue_batches s on s.batch=i.batch
      join tasks batch on batch.id=i.batch join roots r on r.id=batch.root
      join issue_batch_parallel q on q.batch=s.batch left join issue_batch_holds h on h.batch=i.batch and h.url=i.url
      left join issue_batch_preflight g on g.batch=i.batch and g.url=i.url
      where i.worker is not null
    union all select i.task,i.url,null,s.builder,null,null,0,null,null from issue_build_attempts i
      join serial_issue_batches s on s.batch=i.batch
    ), latest as (
      select *,row_number() over(partition by task order by current desc) rank from builds where builder=?
    )
    select t.id,t.owner,t.thread,t.state,t.epoch,l.url,l.closed_at closedAt,
      coalesce(l.gateDetail,case when t.state not in ('queued','running','waiting_for_teammate') then l.blocker end) blocker,l.current,l.batch,l.preflight,
      lead.name backlogLead,recovery.id recoveryTask,recovery.state recoveryState,
      (case reply.state when 'awaiting_delivery' then 'Sending to ' when 'queued' then 'Queued for '
        else 'Waiting for ' end)||teammate.name waitingStatus,
      lane.lane,member.id assignee,member.name,member.avatar,member.color,member.pattern,member.rowid-1 portrait_index,
      exists(select 1 from pr_job_drafts d where d.task=t.id and json_array_length(d.edits)>0) hasSavedDraft,
      (select json_object('name',reviewer.name,'phase',r.phase,'verdict',r.verdict,'detail',r.detail,'state',review.state)
        from consultation_pr_targets pr join github_watches w on w.url=pr.url and w.status='watching'
        join issue_batch_reviews r on r.watch=w.id and r.head=json_extract(w.snapshot,'$.head')
        join tasks review on review.id=r.task join agents reviewer on reviewer.id=review.owner
        where pr.task=t.id and pr.opened=1 and pr.home_repo=1
        order by (r.phase='triage') desc,r.rowid desc limit 1) review,
      (select a.name from consultation_pr_targets pr join github_watches w on w.url=pr.url and w.status='watching'
        join issue_batch_repairs r on r.watch=w.id and r.head=json_extract(w.snapshot,'$.head')
        join tasks repair on repair.id=r.task join agents a on a.id=repair.owner
        where pr.task=t.id and pr.opened=1 and pr.home_repo=1 and repair.state in ('queued','running')
        order by repair.rowid desc limit 1) repair,
      exists(select 1 from active_threads a where a.id=t.thread) available,
      (select url from consultation_pr_targets where task=t.id and opened=1 and home_repo=1 order by rowid desc limit 1) pr
    from latest l join tasks t on t.id=l.task
    join agents member on member.id=coalesce((select m.builder from issue_build_members m where m.member=t.owner),t.owner)
    left join tasks batch on batch.id=l.batch left join active_agents lead on lead.id=batch.owner
    left join issue_batch_assists assist on assist.batch=l.batch and assist.url=l.url
    left join tasks recovery on recovery.id=assist.task
    left join consultations question on question.continuation=t.id and t.state='waiting_for_teammate'
      and question.answer is null and question.unavailable is null
    left join tasks reply on reply.id=question.child and reply.state in
      ('awaiting_delivery','queued','running','waiting_for_teammate','waiting_for_input','waiting_for_approval','review_pending')
    left join active_agents teammate on teammate.id=reply.owner
    left join issue_build_lanes lane on lane.task=t.id where l.rank=1
    order by (t.state='running') desc,(t.state='queued') desc,t.rowid desc`,lead)
}

function queueFor(p:Pack, lead:string) {
  const batches = p.rows(`select s.batch,q.slots from serial_issue_batches s join issue_batch_parallel q on q.batch=s.batch
    join tasks t on t.id=s.batch join roots r on r.id=t.root
    where s.builder=? and t.state='waiting_for_teammate' and r.cancelled=0`,lead)
  const keys = JSON.stringify(batches.map(batch=>batch.batch))
  const rows = p.rows(`select i.batch,i.url,i.worker,
    coalesce(g.kind,case when h.detail is not null then 'blocked' else r.lane end,'pending') lane,
    coalesce(g.detail,h.detail,r.reason,'Waiting for the scheduler to check this issue') reason
    from issue_batch_items i left join issue_batch_holds h on h.batch=i.batch and h.url=i.url
    left join issue_batch_preflight g on g.batch=i.batch and g.url=i.url
    left join issue_queue_readiness r on r.batch=i.batch and r.url=i.url
    where i.batch in (select value from json_each(?)) and i.closed_at is null
    and (i.worker is null or h.detail is not null or g.kind is not null)
    order by i.rowid`,keys).map(({batch,url,worker,lane,reason})=>({batch,url,worker,lane,reason:clean(reason).slice(0,480)}))
  const used = p.one(`select count(*) used from issue_batch_items i join tasks w on w.id=i.worker
    left join issue_batch_preflight g on g.batch=i.batch and g.url=i.url
    where i.batch in (select value from json_each(?)) and i.closed_at is null
    and (w.state='running' or w.state='queued' and g.kind is null)`,keys).used as number
  return {rows,used,slots:Math.max(0,...batches.map(batch=>Number(batch.slots)))}
}

export function listBuilders(p: Pack, {state, offset, limit, issue: target}: {state:'unfinished'|'all';offset:number;limit:number;issue?:string}) {
  const leads = p.rows(`select distinct a.id,a.name from serial_issue_batches s
    join issue_batch_parallel q on q.batch=s.batch join agents a on a.id=s.builder order by a.id`)
  const batches = new Map(p.rows('select task,base,finish from issue_batches').map(batch=>[batch.task,batch]))
  const rows: Row[] = []
  const queueStatus: Record<string,string> = {
    fast:'Fast-ready',lead:'Lead review',blocked:'Blocked',pending:'Not checked',
    scope:'Outside label scope',branch:'Different base',dependency:'Waiting for dependency',triage:'Needs triage',
  }
  for (const lead of leads) {
    for (const build of buildsFor(p,lead.id)) {
      if (state==='unfinished' && (!build.current || build.closedAt || build.state==='cancelled' || build.preflight==='scope')) continue
      const issue = githubItemLink(build.url)
      if (issue?.kind !== 'Issue' || target && issue.url !== target) continue
      const link = githubItemLink(build.pr)
      const pr = link?.kind==='PR' ? link.url : null
      const review = build.review && JSON.parse(build.review)
      const blocker = build.blocker ?? (review?.verdict && review.verdict!=='ready' ? review.detail : null)
      const waitingStatus = build.waitingStatus ? clean(build.waitingStatus) : null
      const status = build.closedAt ? 'Closed' : build.preflight ? queueStatus[build.preflight] : build.repair ? clean(build.repair)+' fixing'
        : review && review.verdict!=='ready' ? clean(review.name)+(review.verdict ? ' · Needs attention' : ' reviewing')
          : waitingStatus ? waitingStatus
          : pr && review?.phase==='builder' ? 'Awaiting triage review' : pr ? 'PR open'
            : blocker ? 'Blocked' : build.state==='running' ? 'Building'
            : build.state==='completed' ? 'Needs follow-up' : build.state.replaceAll('_',' ')
      rows.push({
        id:build.id, batch:build.batch, issue, pr, lead:clean(lead.name), backlogLead:build.backlogLead,
        assignee:clean(build.name), current:Boolean(build.current), epoch:build.epoch, hasSavedDraft:Boolean(build.hasSavedDraft),
        state:build.state,status,blocker:blocker ? clean(blocker).slice(0,480) : null,
        waitingStatus,
        review:review ? {name:clean(review.name),phase:review.phase,verdict:review.verdict} : null,
        repair:build.repair ? clean(build.repair) : null,recoveryState:build.recoveryState,closedAt:build.closedAt,
      })
    }
    for (const item of queueFor(p,lead.id).rows) {
      if (item.worker || state==='unfinished' && item.lane==='scope') continue
      const issue = githubItemLink(item.url)
      if (issue?.kind !== 'Issue' || target && issue.url !== target) continue
      rows.push({
        id:null,batch:item.batch,issue,pr:null,lead:clean(lead.name),assignee:null,current:true,epoch:null,state:'queued',
        status:queueStatus[item.lane],blocker:item.reason,
        review:null,repair:null,recoveryState:null,closedAt:null,
      })
    }
  }
  rows.sort((a,b)=>a.issue.repo.localeCompare(b.issue.repo) || a.issue.number-b.issue.number ||
    Number(b.current)-Number(a.current) || String(a.batch ?? '').localeCompare(String(b.batch ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? '')))
  const next = offset + limit
  return {
    pack:{id:p.id,name:clean(p.one('select name from pack').name)},observedAt:Date.now(),
    rows:rows.slice(offset,next).map((row):Row=>({...row,base:batches.get(row.batch)?.base ?? null,finish:batches.get(row.batch)?.finish ?? null})),
    total:rows.length,uniqueIssues:new Set(rows.map(row=>row.issue.url)).size,next:next<rows.length ? next : null,
  }
}

function transcript(p:Pack,task:string) {
  return p.rows(`select e.id,e.task,e.author,e.kind,e.at,json_extract(e.body,'$.text') text
    from events e where (e.task=? or e.task in(select task from issue_build_chat where build=?))
    and e.kind in ('text','error','outcome') and json_type(e.body,'$.text')='text'
    and not exists(select 1 from hidden_messages h where h.event=e.id)
    order by e.rowid desc limit 60`,task,task).reverse().map(e=>({
      id:e.id,at:e.at,kind:e.kind,speaker:e.author==='owner'?'You':e.author==='system'?'Wolfpack':'Builder',
      text:clean(e.text).slice(0,6000),
    }))
}

export function issueBuildersView(p:Pack,thread:string,selected?:string) {
  const lead=issueBuilderLead(p,thread)
  if (!lead) throw Error('Open Builders in the build lead’s personal chat.')
  const builds=buildsFor(p,lead)
  const current=selected ? builds.find(build=>build.id===selected) : undefined
  if (selected && !current) throw Error('This build belongs to a different lead.')
  let history = 0
  const visible = builds.filter(build => {
    const unfinished = build.current && !build.closedAt &&
      (build.pr || build.preflight || !['completed', 'cancelled'].includes(build.state))
    if (unfinished) return true
    history += 1
    return history <= 100
  })
  return {
    queue:queueFor(p,lead),
    builds:[...visible.map(({id,state,url,closedAt,pr,blocker,assignee,name,avatar,color,pattern,portrait_index,lane,review,repair,current,recoveryState,waitingStatus,preflight})=>({
      id,state,url,closedAt,pr,blocker,preflight,lane,current:Boolean(current),recoveryState,assignee:{id:assignee,name,avatar,color,pattern,portrait_index},
      review:review ? JSON.parse(review) : undefined,repair,waitingStatus:waitingStatus ? clean(waitingStatus) : null,
    })),...p.rows(`select i.batch,i.url,g.kind preflight,g.detail blocker,a.id,a.name from issue_batch_preflight g
      join issue_batch_items i on i.batch=g.batch and i.url=g.url join serial_issue_batches s on s.batch=i.batch
      join tasks lead on lead.id=s.batch join agents a on a.id=s.builder
      where s.builder=? and lead.state='waiting_for_teammate' and i.worker is null and i.closed_at is null
      order by i.rowid`,lead).map(row=>({
        id:row.batch+'/'+row.url,url:row.url,state:'queued',current:true,unassigned:true,
        blocker:clean(row.blocker),preflight:row.preflight,lane:undefined,assignee:{id:row.id,name:row.name},
      }))],
    ...(current && { detail:{
      ...current,
      batch:current.batch, url:current.url, backlogLead:current.backlogLead, recoveryState:current.recoveryState,
      waitingStatus:current.waitingStatus ? clean(current.waitingStatus) : null,
      assignee:{id:current.assignee,name:current.name,avatar:current.avatar,color:current.color,pattern:current.pattern,portrait_index:current.portrait_index},
      review:current.review ? JSON.parse(current.review) : undefined,
      transcript:transcript(p,current.id),
      output:p.rows('select seq,at,stream,line from issue_build_output where task=? order by seq',current.id),
      tools:p.rows(`select a.id,a.tool,a.outcome,a.at,a.finished from kit_activity a
        join tasks t on t.root=a.root where t.id=? order by a.at desc limit 30`,current.id).reverse(),
      pending:p.rows(`select t.state from issue_build_chat m join tasks t on t.id=m.task
        where m.build=? order by t.rowid desc limit 1`,current.id)[0]?.state,
    }}),
  }
}

export function issueBuilderMessage(p:Pack,thread:string,selected:string,text:string,request:string) {
  const lead=issueBuilderLead(p,thread)
  if (!lead) throw Error('Open Builders in the build lead’s personal chat.')
  return p.tx(()=>{
    const build=buildsFor(p,lead).find(row=>row.id===selected && row.available)
    if (!build || !githubItemLink(build.url)) throw Error('This build is archived or belongs to a different lead.')
    const previous=p.rows('select task,build from issue_build_chat where request=?',request)[0]
    if (previous) {
      if (previous.build!==selected) throw Error('Request already belongs to another build.')
      return previous.task
    }
    if (p.rows(`select 1 from issue_build_chat m join tasks t on t.id=m.task
      where m.build=? and t.state in ('queued','running')`,build.id).length) throw Error('The builder already has a question waiting.')
    const root=randomUUID()
    p.run('insert into roots(id,objective) values(?,?)',root,'Read-only task. Reply to a question about the selected build.')
    const task=p.task(root,build.owner,build.thread,text)
    p.event(build.thread,task,'owner','text',{text})
    p.run('insert into issue_build_chat values(?,?,?)',task,selected,request)
    return task
  })
}

export function issueBuilderChatContext(p:Pack,task:string) {
  const row=p.rows(`select m.build,t.state,coalesce(
    (select url from issue_batch_items where worker=t.id limit 1),
    (select url from issue_build_attempts where task=t.id limit 1)) issue
    from issue_build_chat m join tasks t on t.id=m.build where m.task=?`,task).at(0)
  return row && {build:String(row.build),state:String(row.state),issue:row.issue,
    transcript:transcript(p,row.build).slice(-10),output:p.rows(
      'select stream,line from issue_build_output where task=? order by seq desc limit 12',row.build).reverse()}
}
