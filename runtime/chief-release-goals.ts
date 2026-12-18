import { chiefChat } from './command-center.ts'
import {
  controlReleaseGoal, describeReleaseGoal, parseReleaseTarget, releaseArguments,
  releaseControls, releaseHelp, releasePermissions, startReleaseGoal,
} from './release-goals.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { repository } from './toolkit/github-repository.ts'
import { releaseTarget } from './extensions/registry.ts'

const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const route = new RegExp(`^in (${uuid})/(${uuid}) (.+)$`, 'i')
const targetHelp = 'To select a destination, put `in <Pack ID>/<personal-chat ID>` after `/goal release:` and before the release details or control.'
type Destination = { pack: Pack; thread: string; member: string; name: string; label: string }
const personalThreads = `from app_threads h join active_agents a on h.owner=a.id
  where h.peer is null and h.id not in (select id from groups)`
const appPersonal = (p: Pack, thread: string, member: string) =>
  p.rows(`select 1 ${personalThreads} and h.id=? and a.id=?`,thread,member).length > 0
const goalIn = (d: Destination, chief: string) => d.pack.rows(`select g.* from chief_release_goal_links l
  join release_goals g on g.root=l.root where l.chief_thread=? and g.thread=? and g.member=?
  order by g.rowid desc limit 1`,chief,d.thread,d.member)[0]

function destinations(packs: readonly Pack[]) {
  return packs.flatMap(pack => {
    const {name:label} = pack.one('select name from pack')
    return pack.rows(`select h.id thread,a.id member,a.name ${personalThreads} order by a.name,h.id`)
      .map(h => ({pack,label,thread:h.thread,member:h.member,name:h.name}))
  })
}
function description(d: Destination) {
  return `${d.label} / ${d.name} (\`in ${d.pack.id}/${d.thread}\`)`
}
async function approved(d: Destination, checkRepository: typeof repository) {
  try {
    const revision = d.pack.one('select revision from kit_settings').revision
    const principal = releasePermissions(d.pack,d.member)
    const repo = await checkRepository(d.pack,principal,{},AbortSignal.timeout(3000),new Set())
    if (repo.toLowerCase() === releaseTarget(d.pack)?.repository && d.pack.one('select revision from kit_settings').revision === revision)
      return {d,revision}
  } catch { /* Missing, denied or unreadable homebases are not eligible. */ }
}

export async function chiefReleaseGoalCommand(center: Pack, packs: () => Pack[], thread: string, key: string, text: string,
  checkRepository = repository) {
  const chief = chiefChat(center)
  if (!chief || chief.thread !== thread || !appPersonal(center,thread,chief.member))
    throw Error('Open Chief’s chat from Command Center.')
  const prior = () => center.rows('select result from commands where id=?',key)[0]?.result
  const answer = (reply: string, target?: Row) => center.tx(() => {
    if (prior()) return prior()
    const event = center.event(thread,null,'owner','text',{text,requestKey:key},key)
    center.event(thread,null,chief.member,'text',{text:reply,...(target && {chiefReleaseGoal:target})})
    center.run('insert into commands values(?,?)',key,event)
    return event
  })
  const replay = () => {
    for (const p of packs()) {
      const stored = p.rows('select text,reply from chief_release_goal_commands where chief_thread=? and key=?',thread,key)[0]
      if (!stored) continue
      if (text !== stored.text) throw Error('This request already belongs to a different release command.')
      const {reply,target} = JSON.parse(stored.reply)
      const destination = p.rows(`select g.thread,g.member from chief_release_goal_links l
        join release_goals g on g.root=l.root
        join events e on e.id=? and e.thread=g.thread and e.author=g.member
        where l.chief_thread=? and g.root=?`,target.event,thread,target.root)[0]
      if (target.pack !== p.id || !destination || destination.thread !== target.thread ||
        !appPersonal(p,destination.thread,destination.member))
        return answer('The original release destination is no longer an available release personal chat. Nothing changed.')
      return answer(reply,target)
    }
  }
  const saved = prior() ?? replay()
  if (saved) return saved
  const args = releaseArguments(text)
  const targets = [...new Map(packs().flatMap(p => { const t = releaseTarget(p); return t ? [[t.repository, t] as const] : [] })).values()]
  if (!args || args.toLowerCase() === 'help') return answer(`${targets.length ? targets.map(t => releaseHelp(t)).join('\n') : releaseHelp()}\n${targetHelp}\nChief starts a watcher only in an approved release personal chat.`)
  const explicit = route.exec(args)
  if (/^in\b/i.test(args) && !explicit) return answer(targetHelp)
  const action = explicit ? explicit[3] : args
  const control = action.toLowerCase()
  const operation = releaseControls.includes(control)
  const direct = '/goal release: ' + action
  const parsed = new Map<string, ReturnType<typeof parseReleaseTarget>>()
  if (!operation) {
    let failure: string | undefined
    for (const t of targets) {
      try { parsed.set(t.repository, parseReleaseTarget(t, direct)) }
      catch (error) { failure ??= (error as Error).message }
    }
    if (!parsed.size) return answer(`${failure ?? releaseHelp()}\n${targetHelp}`)
  }
  const desiredFor = (d: Destination) => parsed.get(releaseTarget(d.pack)?.repository ?? '')
  const eligible = destinations(packs()).filter(d => (!explicit ||
    d.pack.id === explicit[1].toLowerCase() && d.thread === explicit[2].toLowerCase()) && (operation || !!desiredFor(d)))
  const candidates = operation ? eligible.filter(d => goalIn(d,thread)) : eligible
  // Stop/status work even when a grant is withdrawn. Starting and resuming require real repository approval.
  const approvedRoutes = !operation || control === 'resume'
    ? (await Promise.all(candidates.map(d => approved(d,checkRepository)))).filter(r => r !== undefined)
    : candidates.map(d => ({d,revision:undefined}))
  const completed = prior() ?? replay()
  if (completed) return completed
  // Never choose between multiple bound goals, even when only one remains approved.
  const choices = operation ? candidates : approvedRoutes.map(r => r.d)
  if (choices.length !== 1) return answer(choices.length
    ? `More than one ${operation ? 'linked' : 'approved'} release destination matches. Nothing changed. ${targetHelp}\n${choices.map(d=>'- '+description(d)).join('\n')}`
    : `${operation ? 'No Chief-managed release goal matches that destination.' : 'No approved release personal chat matches. Check the owning Pack’s homebase and Toolkit grants.'} Nothing changed. ${targetHelp}`)
  const d = choices[0], approval = approvedRoutes.find(r=>r.d===d)
  if (!packs().includes(d.pack) || !appPersonal(d.pack,d.thread,d.member) || !approval ||
    approval.revision !== undefined && d.pack.one('select revision from kit_settings').revision !== approval.revision)
    return answer(`The destination is no longer available or approved: ${description(d)}. Nothing changed.`)
  const p = d.pack
  let applied: {reply: string; target: Row}
  try {
    applied = p.tx(() => {
      let reply: string, root: string
      if (operation) {
        const goal = goalIn(d,thread)
        if (!goal) throw Error('The linked goal is no longer available.')
        root = goal.root
        reply = controlReleaseGoal(p,goal,control)
      } else {
        const t = desiredFor(d)
        if (!t) throw Error('The release target changed.')
        const existing = p.rows(`select g.* from chief_release_goal_links l join release_goals g on g.root=l.root
          where l.chief_thread=? and g.thread=? and g.member=? and g.pr=? and g.workflow=? and g.run=? and g.revision=?`,
        thread,d.thread,d.member,t.pr,t.workflow,t.run,t.revision)[0]
        if (existing) { root = existing.root; reply = describeReleaseGoal(p,existing) }
        else {
          const goal = startReleaseGoal(p,d.thread,d.member,direct,t)
          root = goal.root
          p.run('insert into chief_release_goal_links values(?,?)',root,thread)
          reply = describeReleaseGoal(p,goal)
        }
      }
      const body = `${description(d)}\nRelease root: ${root}\n${reply}`
      const event = p.event(d.thread,null,d.member,'text',{text:`From Chief’s owner chat\n${body}`})
      const result = {reply:body,target:{pack:p.id,thread:d.thread,event,root}}
      // Destination commit first: replay reads the exact receipt here instead of reapplying the command.
      p.run('insert into chief_release_goal_commands values(?,?,?,?)',thread,key,text,JSON.stringify(result))
      return result
    })
  } catch (error) { return answer(`${description(d)}: ${(error as Error).message} Nothing changed.`) }
  return answer(applied.reply,applied.target)
}

export function syncChiefReleaseGoals(center: Pack, packs: Pack[]) {
  const chief = chiefChat(center)
  if (!chief || !appPersonal(center,chief.thread,chief.member)) return
  for (const p of packs) {
    const label = p.one('select name from pack').name
    for (const row of p.rows(`select e.id,e.thread,e.task,e.body,g.root,g.member,a.name,c.receipt from release_goal_updates u
      join chief_release_goal_links l on l.root=u.root join release_goals g on g.root=u.root
      join events e on e.id=u.event and e.thread=g.thread and e.author=g.member join active_agents a on a.id=g.member
      left join release_goal_checks c on c.task=e.task and c.goal=g.root where l.chief_thread=?
      order by e.rowid`,chief.thread)) {
      if (center.rows('select 1 from events where id=?',row.id).length || !appPersonal(p,row.thread,row.member)) continue
      const d = {pack:p,label,thread:row.thread,member:row.member,name:row.name}
      const receipt = row.receipt ? JSON.parse(row.receipt) : undefined
      const check = row.task ? `\nCheck: ${row.task}` : ''
      const evidence = receipt?.workflow
        ? `\nPR merge SHA: ${receipt.pr?.mergeCommit ?? 'not observed'} · workflow: ${receipt.workflow.passed ? 'passed' : 'not passed'} (${receipt.workflow.head ?? 'no SHA observed'}) · deployed SHA: ${receipt.health?.commit ?? 'not observed'} · smoke: ${receipt.smoke?.status ?? 'not run'}` : ''
      center.event(chief.thread,null,chief.member,'text',{
        text:`${description(d)}\nRelease root: ${row.root}${check}\n${JSON.parse(row.body).text}${evidence}`,
        chiefReleaseGoal:{pack:p.id,thread:row.thread,event:row.id,root:row.root},
      },row.id)
    }
  }
}
