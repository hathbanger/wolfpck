import { watchLine } from '../runtime/watch-words.ts'

type Item = {
  id: string
  kind: string
  title: string
  past?: boolean
  next?: number | null
  record: { status?: string; nextAt?: number | null; watchTitle?: string | null }
}

/** Its time has come, but the agent is busy in that chat. The server tries again every moment. */
export const held = (r: Item['record'], now = Date.now()) =>
  r.status === 'scheduled' && r.nextAt != null && r.nextAt <= now + 2_000

type Routine = Parameters<typeof watchLine>[0] & { status: string; name?: string }

/** What a watch waits for, unless its check is due and only its agent is busy. */
export const watchCadence = (r: Parameters<typeof watchLine>[0], now = Date.now()) =>
  held(r, now) ? 'Check due' : watchLine(r)

export function chatStatus(r: Routine, now = Date.now()) {
  if (r.status === 'stopped') return 'Stopped'
  if (r.watchStatus === 'done') return 'Verified'
  if (held(r, now)) return `Waiting for ${r.name} to be free`
  if (r.watchStatus === 'blocked') return 'Blocked'
  if (r.status === 'watching') return 'Waiting'
  if (r.status === 'scheduled') return
  return r.status === 'ended' ? 'Finished' : r.status[0].toUpperCase() + r.status.slice(1)
}

/** What runs next comes first. The time of a watch or a held item moves by itself, so those go by title instead. Past items keep the server's order. */
export function steadyOrder<T extends Item>(items: T[], now = Date.now()): T[] {
  const at = (item: T) =>
    item.past
      ? Infinity
      : item.kind === 'watch' || item.record.watchTitle || (item.kind === 'chat' && held(item.record, now))
        ? 0
        : (item.next ?? Infinity)
  return items.sort((a, b) => {
    const [left, right] = [at(a), at(b)]
    if (left !== right) return left - right
    return left ? 0 : a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id)
  })
}
