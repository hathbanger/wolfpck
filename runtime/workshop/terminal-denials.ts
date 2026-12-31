import type { Pack } from '../store.ts'
import { workshopPack } from './workspace.ts'

// A case points into its target Pack, not necessarily the Workshop or the reporting Pack.
export function terminalDenials(
  w: Pick<Pack, 'rows'>,
  from: number,
  until: number,
  lookup: (pack: string) => Pick<Pack, 'rows'> | undefined,
) {
  const cases = w.rows(
    `select target_pack,target_invocation from workshop_permission_cases
    where mode='repair' and coalesce(target_resource,reported_resource)='computer.terminal'
      and created>=? and created<?`,
    from,
    until,
  )
  const matched = new Map<string, boolean>()
  let unconfirmed = 0
  let distinct = 0
  for (const { target_pack, target_invocation } of cases) {
    const key = JSON.stringify([target_pack, target_invocation])
    if (!matched.has(key)) {
      const denied = !!(
        target_pack &&
        target_invocation &&
        lookup(target_pack)?.rows(
          `select 1 from kit_activity where id=? and tool='computer.terminal' and outcome='denied' and at>=? and at<?`,
          target_invocation,
          from,
          until,
        ).length
      )
      matched.set(key, denied)
      if (denied) distinct++
    }
    if (!matched.get(key)) unconfirmed++
  }
  return { cases: cases.length, distinct, unconfirmed }
}

export const workshopTerminalDenials = (w: Pack, from: number, until: number) =>
  terminalDenials(w, from, until, (id) => (id === w.id ? w : workshopPack(w, id)))
