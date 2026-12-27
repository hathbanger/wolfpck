import type { HabitResult, Station } from '../runtime/workshop/floor'

export type Tool =
  'loupe' | 'caliper' | 'brush' | 'pencil' | 'plumb' | 'torch' | 'trowel' | 'key' | 'dial' | 'oilcan' | 'driver'

export const toolPaths: Record<Tool, string> = {
  loupe:
    'M24 4a21 21 0 0 1 4 41.6V50h1a2 2 0 0 1 2 2v35a5 5 0 0 1-5 5h-4a5 5 0 0 1-5-5V52a2 2 0 0 1 2-2h1v-4.4A21 21 0 0 1 24 4Zm0 7a14 14 0 1 0 0 28 14 14 0 0 0 0-28Z',
  caliper: 'M8 4h12v6h22v6l-16 6h-6v20h22v6l-16 7h-2v9h-4v28H8V4Zm4 9v64h3V13h-3Z',
  brush:
    'M21 4h6a3 3 0 0 1 3 3v40h4a4 4 0 0 1 4 4v8H10v-8a4 4 0 0 1 4-4h4V7a3 3 0 0 1 3-3Zm1 6v6h4v-6h-4ZM10 62h28l3 30h-6l-2-14-1 14h-6l-2-14-2 14h-6l-1-14-2 14H7l3-30Z',
  pencil: 'M17 4h14v8H17V4Zm0 11h14v55l-7 22-7-22V15Zm5 4v48h4V19h-4Z',
  plumb: 'M22 2h4v22h5v8h5v14c0 16-6 32-12 46-6-14-12-30-12-46V32h5v-8h5V2Zm-6 36v4h16v-4H16Z',
  torch: 'M8 4h32v14l-7 12v56a6 6 0 0 1-6 6h-6a6 6 0 0 1-6-6V30L8 18V4Zm5 5v5h22V9H13Zm8 32v14h6V41h-6Z',
  trowel:
    'M20 4h8a3 3 0 0 1 3 3v24a3 3 0 0 1-3 3h-2v10h4l14 10-20 38L4 54l14-10h4V34h-2a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z',
  key: 'M24 4a18 18 0 0 1 5 35.3V68h10v7H29v5h13v7H29v5H19V39.3A18 18 0 0 1 24 4Zm0 9a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z',
  dial: 'M24 4a21 21 0 0 1 5 41.4V60h-2v24l-3 8-3-8V60h-2V45.4A21 21 0 0 1 24 4Zm0 6a15 15 0 1 0 0 30 15 15 0 0 0 0-30Zm-2 16.5L31 14l3 2-7.5 13z',
  oilcan:
    'M23 4h3l3 44h5v8l8 30a5 5 0 0 1-5 6H11a5 5 0 0 1-5-6l8-30v-8h5L23 4Zm1 60c-5 7-7 10-7 13a7 7 0 0 0 14 0c0-3-2-6-7-13Z',
  driver: 'M19 4h10l3 6v30l-4 5h-1v37l2 10H19l2-10V45h-1l-4-5V10l3-6Z',
}

const stationTools: Record<Station, Tool> = {
  reviews: 'loupe',
  engineering: 'caliper',
  cleanup: 'brush',
  memory: 'pencil',
  dependencies: 'plumb',
  plugins: 'torch',
  setup: 'trowel',
  permissions: 'key',
  models: 'dial',
  health: 'oilcan',
}
export const toolFor = (station: Station | null): Tool => (station ? stationTools[station] : 'driver')

export const stationDuty: Record<Station, string> = {
  reviews: 'Turns finished work into habits',
  engineering: 'Repairs Wolfpack itself',
  cleanup: 'Clears out old files',
  memory: 'Remembers how you like things',
  dependencies: 'Watches what you rely on',
  plugins: 'Finds new plugins',
  setup: 'Sets up your Packs',
  permissions: 'Unblocks stuck agents',
  models: 'Picks the right model',
  health: 'Keeps agents in good shape',
}

type Crew = { name: string; working: boolean }[]
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`

export function floorHeadline(crew: Crew, paused: boolean) {
  const out = crew.filter((member) => member.working).length
  if (paused) return 'Shop closed'
  if (!out) return 'All tools on the wall'
  return out === 1 ? '1 tool out' : `${out} tools out`
}

export function floorSummary(
  crew: Crew,
  counts: { working: number; waiting: number; needsYou: number; notPickedUp: number },
  paused: boolean,
) {
  const names = crew.filter((member) => member.working).map((member) => member.name)
  const who =
    names.length > 3
      ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
        : names[0]
  return [
    paused
      ? 'The Workshop is paused.'
      : who
        ? `${who} ${names.length === 1 ? 'is' : 'are'} working now.`
        : 'Nobody is working right now.',
    counts.needsYou && `${plural(counts.needsYou, 'job needs', 'jobs need')} you.`,
    counts.notPickedUp && `${plural(counts.notPickedUp, 'answer hasn’t', 'answers haven’t')} been picked up.`,
    counts.waiting && `${plural(counts.waiting, 'job is', 'jobs are')} waiting.`,
  ]
    .filter(Boolean)
    .join(' ')
}

export function sinceLabel(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} hr`
  return plural(Math.floor(minutes / 1440), 'day')
}

export function habitLabel(result: HabitResult) {
  const { state, used, worked, failed, rewritten } = result
  const judged = worked + failed
  const record = judged
    ? `worked ${worked} of ${judged} times`
    : used
      ? `used ${plural(used, 'time')}, no result yet`
      : ''
  const text =
    state === 'removed'
      ? 'No longer used'
      : state === 'unused'
        ? 'Never used'
        : state === 'struggling'
          ? `Not helping: ${record}`
          : state === 'working'
            ? `Working: ${record}`
            : record
              ? `Too early to tell: ${record}`
              : 'Too early to tell'
  return rewritten && state !== 'removed'
    ? `${text}, rewritten ${rewritten === 1 ? 'once' : `${rewritten} times`}`
    : text
}

export function habitSummary(habits: {
  active: number
  working: number
  struggling: number
  unused: number
  early: number
}) {
  if (!habits.active) return ''
  return [
    `${plural(habits.active, 'habit')} switched on across your Packs:`,
    [
      `${habits.working.toLocaleString()} working`,
      habits.struggling && `${habits.struggling.toLocaleString()} not helping`,
      `${habits.unused.toLocaleString()} never used`,
      `${habits.early.toLocaleString()} too early to tell`,
    ]
      .filter(Boolean)
      .join(', ') + '.',
  ].join(' ')
}
