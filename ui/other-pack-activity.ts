export function otherPackActivity(ids: string[], selected: string, counts: Record<string, number>) {
  return ids.reduce((total, id) => total + (id !== selected && counts[id] > 0 ? counts[id] : 0), 0)
}
