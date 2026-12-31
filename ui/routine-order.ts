type Item = {
  id: string
  kind: string
  title: string
  past?: boolean
  next?: number | null
  record: { status?: string; nextAt?: number | null }
}

/** Its time has come, but the agent is busy in that chat. The server tries again every moment. */
export const held = (r: Item['record'], now = Date.now()) =>
  r.status === 'scheduled' && r.nextAt != null && r.nextAt <= now + 2_000

/** What runs next comes first. The time of a held or polled item moves every few seconds, so those go by title instead. Past items keep the server's order. */
export function steadyOrder<T extends Item>(items: T[], now = Date.now()): T[] {
  const at = (item: T) =>
    item.past
      ? Infinity
      : item.kind === 'watch' || (item.kind === 'chat' && held(item.record, now))
        ? 0
        : (item.next ?? Infinity)
  return items.sort((a, b) => {
    const [left, right] = [at(a), at(b)]
    if (left !== right) return left - right
    return left ? 0 : a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id)
  })
}
