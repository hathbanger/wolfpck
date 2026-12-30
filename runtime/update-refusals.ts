import { recordedRefusals, type RefusalCode } from './authority/refusals.ts'
import type { Pack } from './store.ts'
import { toolSpec, type Row, type ToolId } from './toolkit/contracts.ts'
import { buildInfo } from './version.ts'

// A resumed job still has its old refusals in its conversation, and nothing there says that Wolfpack changed since.

/** Set by a person, a sign-in or another service, so an update leaves them as they are. An unconfirmed write is never
 * suggested again, because it may have worked. */
const unchangedByUpdate = new Set<RefusalCode>([
  'member_off',
  'pack_off',
  'teammate_off',
  'plugin_off',
  'owner_route',
  'not_connected',
  'owner_hold',
  'lead_limit',
  'service',
  'unconfirmed',
])

const currentSpec = (tool: string) => {
  try {
    return toolSpec(tool as ToolId)
  } catch {
    return undefined
  }
}

/** A failed command is recorded alike whether Wolfpack's sandbox stopped it or it exited with an error of its own. A call
 * that was refused before the command started has another code. */
const commandTools = new Set(['computer.run', 'computer.terminal'])

/** `unclear` when the failure may have been the command's own, which an update does not change. */
export type OutdatedRefusal = { tool: string; action?: string; unclear?: true }

/** What this job was refused on an earlier version and has not tried again since. Runs from before versions were
 * recorded count as earlier. */
export function outdatedRefusals(
  p: Pack,
  job: { root: string; member: string },
  build: string | null,
  now = Date.now(),
): OutdatedRefusal[] {
  if (!build) return []
  const scoped = p.rows("select 1 from sqlite_schema where name='dexter_scopes'").length > 0
  // The same call got through, or was made again on this version, or this version refused the tool too. Only the recorded
  // target tells a call from another use of its tool, such as a read.
  const triedSince = `select 1 from kit_activity k join segments s on s.id=k.run where k.root=a.root and k.member=a.member
    and k.tool=a.tool and k.rowid>a.rowid and (
      (json_extract(s.manifest,'$.build')=?1 and exists(select 1 from toolkit_failures where invocation=k.id))
      ${
        scoped
          ? `or ((k.outcome='ok' or json_extract(s.manifest,'$.build')=?1) and exists(select 1 from dexter_scopes x
              join dexter_scopes y on y.scope=x.scope where x.invocation=k.id and y.invocation=a.id))`
          : ''
      })`
  const found = new Map<string, OutdatedRefusal>()
  for (const one of recordedRefusals(p, job, now)) {
    if (one.tool === 'team.ask_owner' || unchangedByUpdate.has(one.code)) continue
    const row = p.rows(
      `select case when json_valid(i.input) then i.input end input from kit_activity a
        join segments r on r.id=a.run left join toolkit_failure_inputs i on i.invocation=a.id
        where a.id=?2 and json_extract(r.manifest,'$.build') is not ?1 and not exists(${triedSince})`,
      build,
      one.invocation,
    )[0]
    if (!row) continue
    const input = row.input ? JSON.parse(row.input) : undefined
    const spec = currentSpec(one.tool)
    // A malformed call, or a tool this version no longer has, is not worth trying again.
    if (!spec || (input && !spec.input.safeParse(input).success)) continue
    const action = /^[a-z_]{1,40}$/i.test(input?.action ?? '') ? String(input.action) : undefined
    const unclear = commandTools.has(one.tool) && one.code === 'call'
    const key = one.tool + '/' + (action ?? '')
    if (unclear && found.has(key)) continue
    found.set(key, { tool: one.tool, ...(action && { action }), ...(unclear && { unclear }) })
  }
  return [...found.values()].slice(0, 6)
}

const listed = (refusals: OutdatedRefusal[]) =>
  refusals.map(({ tool, action }) => tool + (action ? ` (${action})` : '')).join(', ')

/** Tells a continued job what may work now. It adds no permission: every call still passes its own check. */
export function updateContext(p: Pack, task: Row, build = buildInfo().commit) {
  const refusals = outdatedRefusals(p, { root: task.root, member: task.owner }, build)
  return refusals.length
    ? `\nWolfpack was updated since this job was refused or failed at: ${listed(refusals)}. Those results are out of date. If the work still needs one of them, check the current state and try it again before you report it as blocked or ask the owner.`
    : ''
}

/** Holds a question back once per job and version while an outdated refusal has not been tried again. A failed command
 * is no reason to hold one. */
export function holdOutdatedQuestion(p: Pack, run: string, call: string, job: { root: string; member: string }) {
  const current = p.rows("select json_extract(manifest,'$.build') build from segments where id=?", run)[0]?.build
  if (
    !current ||
    p.rows(
      `select 1 from segments s join tasks t on t.id=s.task where t.root=? and t.owner=?
        and json_extract(s.manifest,'$.questionHeldOn')=?`,
      job.root,
      job.member,
      current,
    ).length ||
    // The one question that may pass a spent allowance: no other tool could run any more.
    p.rows("select 1 from segments where id=? and json_extract(manifest,'$.jobToolkitAsk')=?", run, call).length
  )
    return
  const refusals = outdatedRefusals(p, job, current).filter((one) => !one.unclear)
  if (!refusals.length) return
  p.run("update segments set manifest=json_set(manifest,'$.questionHeldOn',?) where id=?", current, run)
  return listed(refusals)
}
