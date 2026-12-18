import { randomUUID } from 'node:crypto'
import { isPersonalAgentChat } from './conversation-profile.ts'
import { JobBudgetError, limits, type Pack } from './store.ts'
import { KitError, toolId, type Row } from './toolkit/contracts.ts'
import { access, ownerPrincipal } from './toolkit/host.ts'
import { githubRepositoryApi, repository } from './toolkit/github-repository.ts'
import { releaseTarget } from './extensions/registry.ts'
import type { ReleaseTarget } from './extensions/api.ts'

const interval = 60_000, wakeDelay = 1_000, checkAllowance = 120, sha = /^[a-f0-9]{40}$/
const exhausted = ' Release goal budget exhausted. Resume to add another budget window.'
export const isReleaseGoalCommand = (text: string) => /^\/goal\s+release:(?:\s|$)/i.test(text.trim())
const github = (t: ReleaseTarget) => 'https://github.com/' + t.repository
const syntax = (t?: ReleaseTarget) => t
  ? `/goal release: <${t.label} PR URL> <workflow ID> <Actions run URL> <full commit SHA> ${t.health} ${t.smoke}`
  : '/goal release: needs a release target. Enable an extension that provides one for this Pack.'
export function requireReleaseTarget(p: Pack) {
  const t = releaseTarget(p)
  if (!t) throw Error('No release target is configured for this Pack. Enable an extension that provides one.')
  return t
}

export const releaseGoalMigration = `
create table if not exists release_goals (
  root text primary key references roots(id), thread text not null references threads(id),
  member text not null references agents(id), pr text not null, workflow text not null,
  run text not null, revision text not null,
  state text not null check(state in ('watching','paused','blocked','cancelled','done')),
  generation integer not null default 0, next_at integer not null, observation text not null
);
create unique index if not exists release_goal_open on release_goals(thread) where state in ('watching','paused','blocked');
create table if not exists release_goal_checks (
  task text primary key references tasks(id), goal text not null references release_goals(root),
  generation integer not null, checked integer, receipt text
);
create index if not exists release_goal_checks_goal on release_goal_checks(goal);
pragma user_version=87;`

export const releaseGoalWakeMigration = `
create table if not exists release_goal_wakes (
  goal text not null references release_goals(root), source text not null,
  key text not null, received integer not null, check_task text references release_goal_checks(task),
  primary key(goal,source,key)
);
create index if not exists release_goal_pending_wakes on release_goal_wakes(goal) where check_task is null;
update roots set request_limit=${checkAllowance}, requests=requests+coalesce((
  select sum(t.epoch) from release_goal_checks x join tasks t on t.id=x.task where x.goal=roots.id
),0) where (request_limit=24 or request_limit is null) and id in (select root from release_goals);
pragma user_version=88;`

export const chiefReleaseGoalMigration = `
create table if not exists chief_release_goal_links (
  root text primary key references release_goals(root), chief_thread text not null
);
create table if not exists chief_release_goal_commands (
  chief_thread text not null, key text not null, text text not null, reply text not null,
  primary key(chief_thread,key)
);
create table if not exists release_goal_updates (
  event text primary key references events(id), root text not null references release_goals(root)
);
pragma user_version=90;`

export const releaseControls = ['status','pause','resume','cancel']
export const releaseHelp = (t?: ReleaseTarget) => `${syntax(t)}\nControls: /goal release: status | pause | resume | cancel`
export const releaseArguments = (text: string) => text.trim().split(/\s+/).slice(2).join(' ')

export function parseReleaseTarget(target: ReleaseTarget, text: string) {
  const [, , pr, workflow, run, revision, h, s, ...extra] = text.trim().split(/\s+/)
  const id = /^[1-9]\d{0,14}$/
  const repo = github(target)
  if (!pr?.startsWith(repo+'/pull/') || !id.test(pr.slice((repo+'/pull/').length)) ||
      !run?.startsWith(repo+'/actions/runs/') || !id.test(run.slice((repo+'/actions/runs/').length)) ||
      !id.test(workflow) || !sha.test(revision) || h !== target.health || s !== target.smoke || extra.length)
    throw Error('Use '+syntax(target)+'. Only these exact endpoints are supported.')
  return {pr:pr.split('/').at(-1)!, workflow, run:run.split('/').at(-1)!, revision}
}

export function describeReleaseGoal(p: Pack, g: Row) {
  const t = releaseTarget(p)
  if (!t) return `Release goal · ${g.state}\nPR #${g.pr} · workflow ${g.workflow} · run ${g.run}\nExpected commit: ${g.revision}\n${g.observation}\nThe release target for this Pack is no longer enabled.`
  return `Release goal · ${g.state}\nPR: ${github(t)}/pull/${g.pr}\nWorkflow ${g.workflow}: ${github(t)}/actions/runs/${g.run}\nExpected commit: ${g.revision}\n${g.observation}\nCompletes only when the exact workflow succeeds and a fresh ${t.health} reports this healthy commit and ${t.smoke} passes in the same check.`
}

export function releasePermissions(p: Pack, member: string) {
  const target = requireReleaseTarget(p)
  const principal = ownerPrincipal(p, member)
  access(p,principal,'github.repository')
  if (target.evidenceTool) access(p,{...principal,ownerReleaseEvidence:true},toolId(target.evidenceTool))
  return principal
}

function budgetSpent(p: Pack, root: string) {
  const b = p.one('select request_limit,requests,budget_windows,ms from roots where id=?',root)
  return b.requests >= b.request_limit * b.budget_windows || b.ms >= limits.computeMs * b.budget_windows
}

function recordWake(p: Pack, root: string, source: 'github' | 'teammate', key: string, now: number) {
  return p.run('insert or ignore into release_goal_wakes(goal,source,key,received) values(?,?,?,?)',root,source,key,now).changes
    ? 'wake' : 'duplicate'
}

export function wakeReleaseGoalFromGitHub(p: Pack, s: {repository:string; number:number; head:string; subject:string}, key: string, now: number) {
  if (s.repository.toLowerCase() !== releaseTarget(p)?.repository) return []
  return p.rows(`select g.root from release_goals g join roots r on r.id=g.root and r.cancelled=0
    where g.pr=? and g.revision=? and 'actions/runs/'||g.run=? and g.state='watching'`,String(s.number),s.head,s.subject)
    .map(g => ({goal:g.root as string,outcome:recordWake(p,g.root,'github',key,now)}))
}

export function wakeReleaseGoalFromTeammate(p: Pack, root: string, member: string, message: string, now: number) {
  if (p.rows("select 1 from release_goals where root=? and member=? and state='watching'",root,member).length)
    recordWake(p,root,'teammate',message,now)
}

export function releaseGoalCommand(p: Pack, thread: string, key: string, text: string) {
  const prior = p.rows('select result from commands where id=?', key)[0]
  if (prior) return prior.result
  if (!isPersonalAgentChat(p,thread)) throw Error('Open a personal agent chat to manage a release goal.')
  const {owner} = p.one('select owner from app_threads where id=?',thread)
  const command = releaseArguments(text).toLowerCase()
  let reply: string
  if (command === 'help' || !command) reply = releaseHelp(releaseTarget(p))
  else if (releaseControls.includes(command)) {
    const g = p.rows('select * from release_goals where thread=? order by rowid desc limit 1',thread)[0]
    reply = g ? controlReleaseGoal(p,g,command) : 'No release goal in this chat. Enter /goal release: help to start one.'
  } else reply = describeReleaseGoal(p,startReleaseGoal(p,thread,owner,text,parseReleaseTarget(requireReleaseTarget(p),text)))
  const event = p.event(thread,null,'owner','text',{text,requestKey:key},key)
  p.event(thread,null,owner,'text',{text:reply})
  p.run('insert into commands values(?,?)',key,event)
  return event
}

export function startReleaseGoal(p: Pack, thread: string, owner: string, text: string, target: ReturnType<typeof parseReleaseTarget>) {
  releasePermissions(p,owner)
  if (p.rows("select 1 from release_goals where thread=? and state in ('watching','paused','blocked')",thread).length)
    throw Error('This chat already has an open release goal. Use its status or cancel command.')
  const root = randomUUID(), observation = 'Waiting for the first check.'
  p.run('insert into roots(id,objective,request_limit) values(?,?,?)',root,text,checkAllowance)
  p.run(`insert into release_goals(root,thread,member,pr,workflow,run,revision,state,next_at,observation)
    values(?,?,?,?,?,?,?,'watching',?,?)`,root,thread,owner,target.pr,target.workflow,target.run,target.revision,Date.now(),observation)
  return {...target,root,state:'watching',observation}
}

export function controlReleaseGoal(p: Pack, g: Row, command: string) {
  const state = command === 'pause' && g.state === 'watching' ? 'paused'
    : command === 'resume' && ['paused','blocked'].includes(g.state) ? 'watching'
    : command === 'cancel' && ['watching','paused','blocked'].includes(g.state) ? 'cancelled' : g.state
  if (state !== g.state) {
    if (state === 'watching') {
      releasePermissions(p,g.member)
      if (budgetSpent(p,g.root)) p.run('update roots set ms=min(ms,?*budget_windows), budget_windows=budget_windows+1 where id=?',limits.computeMs,g.root)
    }
    p.run('update release_goals set state=?, generation=generation+1, next_at=? where root=?',state,Date.now(),g.root)
  }
  return describeReleaseGoal(p,{...g,state})
}

function releaseUpdate(p: Pack, g: Row, task: string | null, text: string) {
  const event = p.event(g.thread,task,g.member,'text',{text})
  p.run('insert into release_goal_updates values(?,?)',event,g.root)
}

export function dispatchReleaseGoal(p: Pack, now = Date.now()) {
  if (p.one('select paused from pack').paused) return
  return p.tx(() => {
    const g = p.rows(`with wakes as (select goal,min(received) received from release_goal_wakes where check_task is null group by goal)
      select g.* from release_goals g join app_threads h on h.id=g.thread and h.owner=g.member
      join active_agents a on a.id=g.member join roots r on r.id=g.root and r.cancelled=0
      left join wakes on wakes.goal=g.root
      where g.state='watching' and (g.next_at<=? or wakes.received<=?) and not exists (
        select 1 from release_goal_checks x join tasks t on t.id=x.task
        where x.goal=g.root and t.state in ('queued','running','cancelling'))
      order by min(g.next_at,coalesce(wakes.received+?,g.next_at)) limit 1`,now,now-wakeDelay,wakeDelay)[0]
    if (!g) return
    if (budgetSpent(p,g.root)) {
      const observation = exhausted.trim()
      p.run("update release_goals set state='blocked',observation=? where root=?",observation,g.root)
      releaseUpdate(p,g,null,describeReleaseGoal(p,{...g,state:'blocked',observation}))
      return
    }
    const task = p.task(g.root,g.member,g.thread,'Check release goal')
    p.run('insert into release_goal_checks(task,goal,generation) values(?,?,?)',task,g.root,g.generation)
    p.run('update release_goals set next_at=? where root=?',now+interval,g.root)
    return task
  })
}

async function healthBody(response: Response): Promise<Row> {
  const reader = response.body?.getReader()
  if (!reader) return {}
  const decoder = new TextDecoder()
  let text = '', size = 0
  try {
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 16384) return {}
      text += decoder.decode(value,{stream:true})
    }
    try { return JSON.parse(text+decoder.decode()) ?? {} } catch { return {} }
  } finally { await reader.cancel().catch(() => {}) }
}

export async function checkReleaseGoal(p: Pack, t: Row, signal: AbortSignal, deps = {
  repository, githubRepositoryApi, request:fetch,
}) {
  const current = () => p.rows(`select g.* from release_goal_checks x join release_goals g on g.root=x.goal
    join app_threads h on h.id=g.thread and h.owner=g.member join roots r on r.id=g.root and r.cancelled=0, pack
    where x.task=? and x.checked is null and x.generation=g.generation and g.state='watching' and pack.paused=0`,t.id)[0]
  const g = current()
  if (!g) { p.finish(t,'completed'); return }
  const settings = () => p.one('select revision from kit_settings').revision
  const revision = settings(), bounded = AbortSignal.any([signal,AbortSignal.timeout(20_000)])
  const guard = () => {
    bounded.throwIfAborted()
    p.guard(t)
    if (!current() || settings() !== revision) throw new KitError('denied','Release goal access changed.')
    return releasePermissions(p,g.member)
  }
  let receipt: Row = { startedAt:Date.now(), pr:null, workflow:null, health:null, smoke:null }
  let done = false, blocked = false, observation: string
  try {
    const principal = guard()
    const target = requireReleaseTarget(p), health = target.health, smoke = target.smoke, repoUrl = github(target)
    p.reserve(t)
    const repo = await deps.repository(p,principal,{},bounded,new Set())
    if (repo.toLowerCase() !== target.repository) throw new KitError('denied','Release repository is not the approved Pack homebase.')
    const api = await deps.githubRepositoryApi(target.repository,bounded)
    guard()
    const pull = await api('pulls/'+g.pr)
    guard()
    const prPassed = String(pull.number) === g.pr && pull.merged === true && pull.merge_commit_sha === g.revision
    receipt.pr = {url:repoUrl+'/pull/'+g.pr, matched:prPassed, mergeCommit:sha.test(pull.merge_commit_sha) ? pull.merge_commit_sha : null}
    const run = await api('actions/runs/'+g.run)
    guard()
    const matched = String(run.id) === g.run && String(run.workflow_id) === g.workflow && run.head_sha === g.revision && run.repository?.full_name?.toLowerCase() === repo.toLowerCase()
    const passed = matched && run.status === 'completed' && run.conclusion === 'success'
    receipt.workflow = {url:repoUrl+'/actions/runs/'+g.run, matched, passed, workflowId:Number.isSafeInteger(run.workflow_id) ? run.workflow_id : null, head:sha.test(run.head_sha) ? run.head_sha : null, attempt:Number.isSafeInteger(run.run_attempt) ? run.run_attempt : null}
    if (!prPassed) observation = 'Waiting for the named PR to merge at the intended commit.'
    else if (!matched) {
      blocked = true
      observation = 'Blocked: the Actions run does not match the repository, workflow and commit.'
    }
    else if (!passed) observation = 'Waiting: the matching workflow has not succeeded.'
    else {
      const options = {signal:bounded, redirect:'error', cache:'no-store', headers:{'cache-control':'no-cache'}} as const
      const status = await deps.request(health,options)
      const body = await healthBody(status)
      guard()
      const commit = typeof body.commit === 'string' && sha.test(body.commit) ? body.commit : null
      const healthy = status.ok && body.ok === true && commit === g.revision
      receipt.health = {url:health, checkedAt:Date.now(), status:status.status, commit, passed:healthy}
      if (!healthy) observation = 'Workflow passed. Waiting for fresh production health at the intended commit.'
      else {
        const result = await deps.request(smoke,options)
        await result.body?.cancel().catch(() => {})
        guard()
        receipt.smoke = {url:smoke,checkedAt:Date.now(),status:result.status,passed:result.ok}
        done = result.ok
        observation = done ? 'Verified: exact workflow, production commit and smoke passed.' : 'Workflow and production health passed. Waiting for smoke to pass.'
      }
    }
  } catch (error) {
    const budget = error instanceof JobBudgetError || signal.reason instanceof JobBudgetError
    if (!current() || signal.aborted && !budget) { p.finish(t,signal.aborted?'interrupted':'completed'); return }
    blocked = budget || error instanceof KitError && ['denied','setup_required'].includes(error.outcome)
    observation = budget ? exhausted.trim() : blocked
      ? 'Blocked: release evidence access is unavailable. Check Toolkit and the Pack homebase, then resume.'
      : 'Waiting: release evidence is temporarily unavailable.'
    receipt = { startedAt:receipt.startedAt, error:observation }
  }
  p.tx(() => {
    if (current()) {
      if (!done && !blocked && budgetSpent(p,g.root)) {
        blocked = true
        observation += exhausted
      }
      const now = Date.now(), state = done ? 'done' : blocked ? 'blocked' : 'watching'
      p.run('update release_goal_checks set checked=?, receipt=? where task=?',now,JSON.stringify(receipt),t.id)
      p.run('update release_goal_wakes set check_task=? where goal=? and check_task is null',t.id,g.root)
      p.run('update release_goals set state=?, observation=?, next_at=? where root=?',state,observation,now+interval,g.root)
      if (state !== g.state || observation !== g.observation) releaseUpdate(p,g,t.id,describeReleaseGoal(p,{...g,state,observation}))
    }
    p.finish(t,'completed')
  })
}
