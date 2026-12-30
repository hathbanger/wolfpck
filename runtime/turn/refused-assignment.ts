import { forgetRefusals } from '../refused-assignment.ts'
import { sideOfJob } from '../side-origin.ts'
import type { Pack } from '../store.ts'
import { toolSpec, type Row, type ToolId } from '../toolkit/contracts.ts'

// A lead whose assignment was refused must not report the work as handed out. The mark stays until the job settles, so a
// lead that waited for another teammate in between still has it.

/** These find, ask or plan. None of them does the work that was refused. */
const talk = new Set(['index', 'ask', 'suggest', 'check permissions', 'list channels'])
const didWork = (tool: string) => {
  if (tool.startsWith('team.') || tool.startsWith('toolkit.') || tool === 'work.side') return false
  try {
    return !talk.has(toolSpec(tool as ToolId).permission)
  } catch {
    return true
  }
}

/** The step already decided how the session goes on. */
function sideDecided(p: Pack, t: Row) {
  const side = sideOfJob(p, t)
  return (
    !!side &&
    p.rows(
      `select 1 from side_waits where side=?1 and task=?2 and epoch=?3 and ended is null
        union all select 1 from side_returns where side=?1 and kind='return'`,
      side.id,
      t.id,
      t.epoch,
    ).length > 0
  )
}

/** Why an assignment was refused, when nothing was done about it since. */
export function openRefusal(p: Pack, t: Row): string | undefined {
  const last = p.rows(
    `select s.id,json_extract(s.manifest,'$.refusedAssignment') reason from segments s
      where s.task=? and json_extract(s.manifest,'$.refusedAssignment') is not null order by s.rowid desc limit 1`,
    t.id,
  )[0]
  if (!last) return
  const refused = p.one(
    "select coalesce(max(rowid),0) position,coalesce(max(at),0) at from kit_activity where run=? and tool='team.consult' and outcome='denied'",
    last.id,
  )
  const since = p.rows(
    "select k.tool from kit_activity k join segments s on s.id=k.run where s.task=? and k.outcome='ok' and k.rowid>?",
    t.id,
    refused.position,
  )
  const handedOn = p.rows(
    `select 1 from segments where task=?1 and json_extract(manifest,'$.assigned') is not null
      union all select 1 from side_sessions where origin=?1 and created>=?2 and stage!='stopped'`,
    t.id,
    refused.at,
  ).length
  if (handedOn || sideDecided(p, t) || since.some(({ tool }) => didWork(tool))) {
    forgetRefusals(p, t.id)
    return
  }
  return String(last.reason)
}
