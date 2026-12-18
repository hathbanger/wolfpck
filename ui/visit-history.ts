export function visitHistory<T>(same: (a: T, b: T) => boolean) {
  const entries: T[] = []
  let cursor = -1
  return {
    visit(next: T) {
      if (cursor >= 0 && same(entries[cursor], next)) entries[cursor] = next
      else entries.splice(++cursor, Infinity, next)
    },
    move(direction: -1 | 1, available: (entry: T) => boolean = () => true) {
      for (let next = cursor + direction; next >= 0 && next < entries.length; next += direction) {
        if (!available(entries[next])) continue
        cursor = next
        return entries[cursor]
      }
    },
  }
}

export function visitDirection(event: KeyboardEvent): -1 | 1 | undefined {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return
  if (event.key === '[') return -1
  if (event.key === ']') return 1
}
