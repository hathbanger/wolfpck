import { councilTitle } from '../runtime/council-title.ts'

export type SidebarCouncilSitting = { id: string; series: string; number: number; name: string; subtitle?: string }

export function currentPackCouncilSittings(
  snapshotPackId: string | undefined,
  packId: string,
  sittings: readonly SidebarCouncilSitting[] = [],
) {
  return snapshotPackId === packId ? sittings : []
}

export function councilMonograms(entries: readonly { id: string; latest: { name: string } }[]) {
  const groups = new Map<string, string[]>()
  for (const { id, latest } of entries) {
    const words = councilTitle(latest.name).title.toUpperCase().match(/(?:\p{L}\p{M}*)+/gu) ?? []
    const first = words[0]?.match(/\p{L}\p{M}*/gu) ?? []
    const second = words[1]?.match(/\p{L}\p{M}*/u)?.[0]
    const mark = first.length ? first[0] + (second ?? first[1] ?? '') : '•'
    const ids = groups.get(mark) ?? []
    ids.push(id)
    groups.set(mark, ids)
  }
  const marks = new Map<string, string>()
  for (const [mark, ids] of groups) {
    // Break ties by series ID so changing which Council was used last doesn't swap badges.
    ids.sort().forEach((id, i) => marks.set(id, ids.length === 1 ? mark : mark + (i + 1)))
  }
  return marks
}

export function sidebarCouncils(sittings: readonly SidebarCouncilSitting[], thread?: string) {
  const series = new Map<string, { latest: SidebarCouncilSitting; count: number }>()
  for (const sitting of sittings) {
    const existing = series.get(sitting.series)
    series.set(sitting.series, {
      latest: existing && existing.latest.number > sitting.number ? existing.latest : sitting,
      count: (existing?.count ?? 0) + 1,
    })
  }
  const current = sittings.find((sitting) => sitting.id === thread)
  return Array.from(series, ([id, { latest, count }]) => {
    const activeSitting = current?.series === id ? current : undefined
    return { id, latest, count, selected: !!activeSitting, target: activeSitting?.id ?? latest.id }
  })
}
