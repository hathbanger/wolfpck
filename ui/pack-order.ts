type OrderStorage = Pick<Storage, 'getItem' | 'setItem'>
const orderKey = 'pack-rail-order'

export function readPackOrder(storage?: OrderStorage): string[] {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(orderKey) ?? '[]')
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function savePackOrder(order: string[], storage?: OrderStorage) {
  try {
    const target = storage ?? localStorage
    target.setItem(orderKey, JSON.stringify(order))
  } catch {
    // The order still applies to the current window if storage is blocked.
  }
}

export function orderPacks<T>(packs: T[], order: string[], idOf: (pack: T) => string): T[] {
  const rank = new Map(order.map((id, index) => [id, index]))
  const at = (pack: T) => rank.get(idOf(pack)) ?? order.length
  return packs.slice().sort((a, b) => at(a) - at(b))
}

export function movePack(ids: string[], id: string, target: string, after: boolean): string[] {
  if (id === target || !ids.includes(id)) return ids
  const order = ids.filter((other) => other !== id)
  const index = order.indexOf(target)
  if (index < 0) return ids
  order.splice(index + Number(after), 0, id)
  return order
}
