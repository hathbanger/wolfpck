import type { StreamItem } from '../runtime/activity-stream'

const outcomeOf = (item: StreamItem) => (item.kind === 'tool' ? (item.outcome ?? '') : 'ok')
export const moving = (item: StreamItem) => /^(running|queued|waiting_for_authorization)$/.test(outcomeOf(item))
export const wentWrong = (item: StreamItem) => !moving(item) && outcomeOf(item) !== 'ok'

export type StreamRow = {
  key: string
  item: StreamItem
  /** How many calls this row stands for, and the ones still going. */
  ids: string[]
  going: string[]
  wrong: number
  /** Goes up with each change, so the row can flash. */
  beat: number
}

export const rowLimit = 160
const near = 5
const together = 45_000

const family = (item: StreamItem) =>
  item.kind === 'tool'
    ? ['tool', item.pack, item.who, item.tool].join('|')
    : item.brand === 'watch'
      ? ['watch', item.pack].join('|')
      : ''

/**
 * Puts one item on top of the stream. A call that finished settles in its own row. The same wolf using the same tool
 * again counts up the row it already has near the top, so a burst reads as one wolf at work.
 */
export function land(rows: StreamRow[], item: StreamItem): StreamRow[] {
  const active = moving(item)
  const known = rows.findIndex((row) => row.ids.includes(item.id))
  const same = family(item)
  const at =
    known >= 0
      ? known
      : same
        ? rows.slice(0, near).findIndex((row) => family(row.item) === same && item.at - row.item.at < together)
        : -1
  if (at < 0)
    return [
      { key: item.id, item, ids: [item.id], going: active ? [item.id] : [], wrong: wentWrong(item) ? 1 : 0, beat: 0 },
      ...rows,
    ].slice(0, rowLimit)
  const row = rows[at]
  const going = row.going.filter((id) => id !== item.id)
  if (active) going.push(item.id)
  const next: StreamRow = {
    ...row,
    // A late answer to an older call must not replace the newest one.
    item: known < 0 || row.ids.at(-1) === item.id ? item : row.item,
    ids: known < 0 ? [...row.ids, item.id] : row.ids,
    going,
    wrong: row.wrong + (wentWrong(item) ? 1 : 0),
    beat: row.beat + 1,
  }
  return rows.with(at, next)
}

export const isMoment = ({ item, wrong }: StreamRow) =>
  ['you', 'asks', 'done', 'trouble'].includes(item.kind) ||
  ['repair', 'quest', 'merged', 'resumed'].includes(item.brand) ||
  wrong > 0
