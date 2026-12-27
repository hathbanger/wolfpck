import type { CrewItem, CrewKind } from '../../runtime/workshop/crew-feed'

export const crewKindLabels: Record<CrewKind, { label: string; plural: string }> = {
  lesson: { label: 'New habit', plural: 'New habits' },
  fix: { label: 'Fix requested', plural: 'Fixes requested' },
  watch: { label: 'PR seen through', plural: 'PRs seen through' },
  app: { label: 'App update', plural: 'App updates' },
  auto: { label: 'Autopilot on', plural: 'Autopilot turned on' },
  skill: { label: 'Skill drafted', plural: 'Skills drafted' },
  garden: { label: 'Habit tidied', plural: 'Habits tidied' },
  therapy: { label: 'Therapy', plural: 'Therapy changes' },
}
export const crewKindOrder = Object.keys(crewKindLabels) as CrewKind[]

export const localDay = (at: number) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const dayStart = (key: string) => {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}
export function dayHeading(key: string, now = Date.now()) {
  const date = dayStart(key)
  const base = [
    date.toLocaleDateString(undefined, { weekday: 'long' }),
    date.toLocaleDateString(undefined, { month: 'long' }),
    date.getDate(),
  ].join(' ')
  const today = new Date(now)
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  return key === localDay(now) ? 'Today, ' + base : key === localDay(yesterday.getTime()) ? 'Yesterday, ' + base : base
}
export function forLine(item: CrewItem) {
  if (item.agent) return `For ${item.agent} in ${item.pack}`
  if (item.kind === 'lesson') return item.pack === 'Every Pack' ? 'For every Pack' : `For everyone in ${item.pack}`
  return item.pack
}
export function groupByDay<Item extends CrewItem>(items: Item[]) {
  const groups: { day: string; items: Item[] }[] = []
  for (const item of items) {
    const day = localDay(item.at)
    if (groups.at(-1)?.day !== day) groups.push({ day, items: [] })
    groups.at(-1)!.items.push(item)
  }
  return groups
}
