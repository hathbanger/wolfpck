export type Limiter = ReturnType<typeof limiter>

export function limiter(o: { capacity?: number; perSecond?: number; now?: () => number } = {}) {
  const capacity = o.capacity ?? 240
  const perSecond = o.perSecond ?? 40
  const now = o.now ?? Date.now
  const buckets = new Map<string, { tokens: number; at: number }>()
  return {
    take(key: string, cost = 1): { ok: true } | { ok: false; retryAfter: number } {
      const t = now()
      const b = buckets.get(key) ?? { tokens: capacity, at: t }
      b.tokens = Math.min(capacity, b.tokens + ((t - b.at) / 1000) * perSecond)
      b.at = t
      buckets.set(key, b)
      if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.tokens >= capacity) buckets.delete(k)
      if (b.tokens < cost) return { ok: false, retryAfter: Math.max(1, Math.ceil((cost - b.tokens) / perSecond)) }
      b.tokens -= cost
      return { ok: true }
    },
  }
}
