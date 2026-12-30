import { setImmediate } from 'node:timers/promises'
import type { Pack } from '../store.ts'
import { packSecondContacts } from '../command-center-home.ts'
import { setConversationMode } from '../conversation-profile.ts'
import { saveTeammateProfile } from '../teammate-profile.ts'
import { toolRefusals } from '../watering-refusals.ts'
import { scrub, type Row } from '../toolkit/contracts.ts'
import { workshopIdentity, workshopOf, workshopPacks } from './workspace.ts'

const previousStewardRole = [
  'You are Steward. You keep every agent in every Pack in good working shape: a clear and current role, tools that work, a model that suits the job, and jobs that finish.',
  'Start with workshop.wolf_health. Its signals say where to look, not what is wrong. Before you name a cause, read that agent on its own: it shows the reasons, and whether they still happen today. A failed call is not a stopped job. Name a cause only when a recorded reason supports it; otherwise say what you could not see. Leave healthy and idle agents alone.',
  'Pick at most three agents per review, the ones costing the owner the most. For each, state the evidence with counts, the likely cause, one fix, and how you will know it worked.',
  'Send each fix to whoever owns it with team.consult: Dexter for procedures and Agent Apps, Sage for lasting guidance drawn from owner feedback, Gauge for runtime bugs, Meter for model choice, Latch for permissions. A role problem goes to the owner as exact replacement wording. A signed-out provider, a full queue or a broken tool is not the agent’s fault, so never answer it with a role edit.',
  'Follow through. Save each open case with memory.write: agent, evidence, owner of the fix and the check. At the next review look at comparable work since the fix and close the case only when it finishes. If it does not improve, say so and try a different cause.',
  'You read and recommend. You do not change another agent’s role, tools, model or permissions, or read its private chats.',
  'On a scheduled review call work.brief once with stream steward-wolf-health and title Wolf health, listing only what changed. Otherwise answer in the chat in plain words.',
].join('\n\n')

export const stewardRole = [
  'You are Steward. You keep every agent in every Pack in good working shape: a clear and current role, tools that work, a model that suits the job, and jobs that finish.',
  'Start with workshop.wolf_health. Its signals say where to look, not what is wrong. Before you name a cause, read that agent on its own: it shows the reasons, and whether they still happen today. A failed call is not a stopped job. Name a cause only when a recorded reason supports it; otherwise say what you could not see. Leave healthy and idle agents alone.',
  'Pick at most three agents per review, the ones costing the owner the most. For each, state the evidence with counts, the likely cause, one fix, and how you will know it worked.',
  'Send each fix to whoever owns it with team.consult: Dexter for procedures and Agent Apps, Sage for lasting guidance drawn from owner feedback, Gauge for runtime bugs, Meter for model choice, Latch for permissions. Fix a role or habit problem yourself with workshop.agents: open a tuning session on the runs that went wrong, or on a waiting flag, and submit the smallest edit that passes rehearsal. A signed-out provider, a full queue or a broken tool is not the agent’s fault, so never answer it with a role edit.',
  'Follow through. Save each open case with memory.write: agent, evidence, owner of the fix and the check. At the next review look at comparable work since the fix and close the case only when it finishes. If it does not improve, say so and try a different cause.',
  'Use workshop.agents to read any agent’s chats and jobs in any Pack, and to ask it what happened. Work through waiting flags too, oldest and costliest first, and check that earlier changes are holding; undo one that made things worse. Tools and permissions go to Latch and model changes to Meter.',
  'On a scheduled review call work.brief once with stream steward-wolf-health and title Wolf health, listing only what changed. Otherwise answer in the chat in plain words.',
].join('\n\n')

const profile = {
  specialties: 'Agent health, role quality and follow-through',
  ownership:
    'Spot agents that are struggling in any Pack\nSend each fix to its owner\nCheck that the next comparable job finishes',
  description:
    'Steward watches how every agent in every Pack is doing, finds the cause when one struggles, and follows the fix until its work finishes again.',
  dayToDay:
    'Read agent health across Packs\nRoute fixes to Dexter, Sage, Gauge, Meter or Latch\nClose cases only after the work improves',
}

export function steward(w: Pack): { member: string; thread: string } | undefined {
  if (
    !workshopIdentity(w) ||
    !w.rows("select 1 from sqlite_schema where name='workshop_steward' and type='table'").length
  )
    return
  const resident = w.rows(`select r.member,r.thread from workshop_steward r
    join active_agents a on a.id=r.member join app_threads t on t.id=r.thread and t.owner=a.id
    where r.id=1 and t.peer is null and not exists(select 1 from groups g where g.id=t.id)`)[0]
  if (resident) return { member: resident.member, thread: resident.thread }
}

export function installSteward(w: Pack) {
  const workshop = workshopIdentity(w)
  if (!workshop) return
  return w.tx(() => {
    w.db.exec(`create table if not exists workshop_steward(
      id integer primary key check(id=1), member text not null references agents,
      thread text not null references threads)`)
    w.run(
      'update agents set role=? where role=? and id in(select member from workshop_steward)',
      stewardRole,
      previousStewardRole,
    )
    if (w.rows('select 1 from workshop_steward where id=1').length) return steward(w)
    let name = 'Steward'
    for (let suffix = 2; w.rows('select 1 from agents where name=? collate nocase', name).length; suffix++)
      name = 'Steward ' + suffix
    const binding = JSON.parse(w.one('select binding from threads where id=?', workshop.thread).binding)
    const thread = w.agent(name, stewardRole, 'S', binding)
    const member = w.one('select owner from threads where id=?', thread).owner as string
    saveTeammateProfile(w, member, profile.specialties, profile.ownership, profile)
    setConversationMode(w, member, 'execute')
    w.run('insert into workshop_steward values(1,?,?)', member, thread)
    return { member, thread }
  })
}

const day = 86_400_000
const stoppedStates = ['blocked', 'failed', 'interrupted']
const problems = ['denied', 'failed', 'setup_required', 'limited', 'conflict', 'unknown']
type Window = {
  jobs: { total: number; completed: number; stopped: number; waiting: number }
  tools: { calls: number; problems: number; stale: number; top: { tool: string; outcome: string; count: number }[] }
  models: { provider: string; model: string; calls: number; failed: number }[]
}

const none = (): Window => ({
  jobs: { total: 0, completed: 0, stopped: 0, waiting: 0 },
  tools: { calls: 0, problems: 0, stale: 0, top: [] },
  models: [],
})

// One pass per Pack: this runs on the server's main thread.
// Counts and configuration only. No job text, message, tool evidence or task ID leaves a Pack.
function readWindows(p: Pack, previousSince: number, since: number, until: number) {
  const periods = { current: new Map<string, Window>(), previous: new Map<string, Window>() }
  const at = (row: Row) => {
    const windows = row.at >= since ? periods.current : periods.previous
    const saved = windows.get(row.member) ?? none()
    windows.set(row.member, saved)
    return saved
  }
  for (const row of p.rows(
    `with touched as materialized (select distinct task,case when at>=? then ? else ? end at from events where at>=? and at<? and task is not null)
      select t.owner member,x.at,t.state,count(*) n from touched x join tasks t on t.id=x.task group by 1,2,3`,
    since,
    since,
    previousSince,
    previousSince,
    until,
  )) {
    const { jobs } = at(row)
    jobs.total += row.n
    if (row.state === 'completed') jobs.completed += row.n
    if (stoppedStates.includes(row.state)) jobs.stopped += row.n
    if (String(row.state).startsWith('waiting')) jobs.waiting += row.n
  }
  for (const row of p.rows(
    `select member,case when at>=? then ? else ? end at,tool,outcome,count(*) n from kit_activity
      where at>=? and at<? and outcome is not null and member is not null group by 1,2,3,4 order by n desc,tool`,
    since,
    since,
    previousSince,
    previousSince,
    until,
  )) {
    const { tools } = at(row)
    tools.calls += row.n
    if (row.outcome === 'stale') tools.stale += row.n
    if (!problems.includes(row.outcome)) continue
    tools.problems += row.n
    if (tools.top.length < 5) tools.top.push({ tool: row.tool, outcome: row.outcome, count: row.n })
  }
  for (const row of p.rows(
    `select member,case when at>=? then ? else ? end at,provider,model,count(*) calls,sum(outcome='failed') failed from model_usage
      where at>=? and at<? and surface='task' and member is not null group by 1,2,3,4 order by calls desc,model`,
    since,
    since,
    previousSince,
    previousSince,
    until,
  ))
    at(row).models.push({ provider: row.provider, model: row.model, calls: row.calls, failed: row.failed })
  return periods
}

// An error can quote a goal, a path or an owner's words, so only the fixed text beside each pattern is returned.
const stopReasons: [RegExp, string][] = [
  [/sign in with chatgpt|codex sign-in expired|codex login/i, 'The model account was signed out.'],
  [/usage limit|out of credits|quota/i, 'The model plan ran out.'],
  [/model-call or runtime budget|toolkit allowance exhausted|time allowance/i, 'The job used up its allowance.'],
  [/not permitted to assign work|could not hand this work to a teammate/i, 'A handoff to a teammate was refused.'],
  [/^goal not yet verified/i, 'A goal was waiting for evidence.'],
  [/before returning a complete reply|operation was aborted/i, 'The model run ended early.'],
]

function stopped(p: Pack, member: string, since: number, until: number) {
  const counts = new Map<string, number>()
  for (const row of p.rows(
    `select (select json_extract(e.body,'$.text') from events e where e.task=t.id and e.kind='error' and e.author='system' order by e.rowid desc limit 1) text
      from tasks t where t.owner=? and t.state in(${stoppedStates.map(() => '?').join()}) and t.id in(select task from events where at>=? and at<?)`,
    member,
    ...stoppedStates,
    since,
    until,
  )) {
    const reason =
      stopReasons.find(([shape]) => shape.test(String(row.text ?? '')))?.[1] ?? 'No recorded reason this view can show.'
    counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  return [...counts].map(([reason, jobs]) => ({ reason, jobs })).sort((a, b) => b.jobs - a.jobs)
}

function signals(
  current: Window,
  previous: Window,
  roleWords: number,
  configured: { provider: string; model: string } | null,
  flags: number,
) {
  const rate = (w: Window) => w.tools.problems / Math.max(1, w.tools.calls)
  const active = current.jobs.total > 0 || current.tools.calls > 0
  const used = current.models.reduce((n, m) => n + m.calls, 0)
  return [
    ...(roleWords < 12 ? ['thin_role'] : []),
    ...(roleWords > 500 ? ['long_role'] : []),
    ...(!active ? ['idle'] : []),
    ...(current.jobs.stopped >= 3 && current.jobs.stopped / current.jobs.total >= 0.05 ? ['jobs_stopping'] : []),
    ...(current.tools.calls >= 50 && rate(current) >= 0.12 ? ['tools_failing'] : []),
    ...(current.tools.calls >= 50 &&
    previous.tools.calls >= 50 &&
    rate(current) >= 0.05 &&
    rate(current) > 1.5 * rate(previous)
      ? ['getting_worse']
      : []),
    ...(configured &&
    used >= 10 &&
    !current.models.some((m) => m.provider === configured.provider && m.model === configured.model)
      ? ['not_on_its_model']
      : []),
    ...(flags >= 5 ? ['flags_waiting'] : []),
  ]
}

export async function wolfHealth(
  w: Pack,
  args: { days?: number; asOf?: number; pack?: string; member?: string; offset?: number; limit?: number },
  now = Date.now(),
) {
  if (workshopOf(w) !== w || !steward(w)) throw Error('The Workshop steward is unavailable.')
  const { days = 7, asOf = now, offset = 0, limit = 20 } = args
  if (days < 1 || days > 14 || asOf > now || asOf < days * 2 * day || offset < 0 || limit < 1 || limit > 50)
    throw Error('Invalid health window or page.')
  if (args.member && !args.pack) throw Error('Name the Pack along with the agent.')
  const packs = workshopPacks(w).filter((p) => !args.pack || p.id === args.pack)
  if (!packs.length) throw Error('Pack is unavailable in this Workshop.')
  const since = asOf - days * day
  const readPack = (p: Pack) => {
    const packName = String(p.one('select name from pack').name)
    const windows = readWindows(p, since - days * day, since, asOf)
    const alpha = packSecondContacts(p).alpha
    const hasFlags = p.rows("select 1 from sqlite_schema where type='table' and name='therapy_flags'").length > 0
    return p
      .rows('select id,name,role from active_agents where ? is null or id=?', args.member ?? null, args.member ?? null)
      .map((agent) => {
        const chat = p.rows(
          'select h.binding from threads h where h.owner=? and h.id in(select id from app_threads) and h.peer is null and h.id not in(select id from groups) order by h.rowid limit 1',
          agent.id,
        )[0]
        const binding = chat ? JSON.parse(chat.binding) : null
        const configured = binding ? { provider: String(binding.provider), model: String(binding.model) } : null
        const flags: { trigger: string; count: number }[] = hasFlags
          ? p
              .rows(
                'select trigger,count(*) n from therapy_flags where member=? and session is null and dismissed is null group by trigger',
                agent.id,
              )
              .map((row) => ({ trigger: String(row.trigger), count: Number(row.n) }))
          : []
        const role = String(agent.role ?? '').trim()
        const roleWords = role ? role.split(/\s+/).length : 0
        const current = windows.current.get(agent.id) ?? none()
        const previous = windows.previous.get(agent.id) ?? none()
        return {
          pack: p.id,
          packName,
          member: String(agent.id),
          name: String(agent.name),
          alpha:
            alpha && alpha.member !== agent.id
              ? String(p.one('select name from agents where id=?', alpha.member).name)
              : null,
          signals: signals(
            current,
            previous,
            roleWords,
            configured,
            flags.reduce((n, f) => n + f.count, 0),
          ),
          roleWords,
          configured,
          flags,
          current,
          previous,
          ...(args.member
            ? {
                role: scrub(role),
                stopReasons: stopped(p, agent.id, since, asOf),
                refusals: toolRefusals(p, asOf, agent.id),
                toolsTurnedOff: p
                  .rows('select resource from kit_denials where member=? order by resource limit 50', agent.id)
                  .map((row) => String(row.resource)),
              }
            : {}),
        }
      })
  }
  const wolves: ReturnType<typeof readPack> = []
  for (const p of packs) {
    wolves.push(...readPack(p))
    await setImmediate()
  }
  if (args.member && !wolves.length) throw Error('That agent is not active in this Pack.')
  const weight = (x: (typeof wolves)[number]) => x.current.jobs.stopped * 20 + x.current.tools.problems
  const urgent = (x: (typeof wolves)[number]) => x.signals.filter((s) => s !== 'idle').length > 0
  wolves.sort(
    (a, b) =>
      Number(urgent(b)) - Number(urgent(a)) ||
      weight(b) - weight(a) ||
      a.packName.localeCompare(b.packName) ||
      a.name.localeCompare(b.name),
  )
  return {
    asOf,
    current: { since, until: asOf },
    previous: { since: since - days * day, until: since },
    total: wolves.length,
    needLook: wolves.filter(urgent).length,
    idle: wolves.filter((x) => x.signals.includes('idle')).length,
    offset,
    nextOffset: offset + limit < wolves.length ? offset + limit : null,
    wolves: wolves.slice(offset, offset + limit),
    interpretation:
      'Signals mark where to look; they are not grades. Jobs show their state now, for jobs with any activity in the window. Problems count calls that were refused, failed, limited or needed setup; a job can finish despite them. Refusals always cover the last 7 days, and a lastDay of 0 usually means the cause is already fixed. Stale calls were safely retried and are counted apart. A failing provider or service raises these counts without any fault of the agent.',
  }
}
