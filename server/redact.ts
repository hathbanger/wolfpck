// Keep secrets out of logs: credential values the server opened, token-shaped strings, URL credentials and query strings.
export function redactor(limit = 256) {
  const known = new Set<string>()
  return {
    remember(value: unknown) {
      if (typeof value !== 'string' || value.length < 4) return
      if (known.size >= limit) known.delete(known.values().next().value!)
      known.add(value)
    },
    text(input: string) {
      let out = input
      for (const v of known) out = out.split(v).join('[redacted]')
      return out
        .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
        .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1?[redacted]')
        .replace(/\b(bearer|token|key|secret|password|authorization)(\s*[:=]\s*|\s+)("?)[^\s",;]+/gi, '$1$2$3[redacted]')
        .replace(/[A-Za-z0-9_+/=.-]{24,}/g, (m) =>
          /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(m) || !/[0-9]/.test(m) || !/[A-Za-z]/.test(m) ? m : '[redacted]',)
    },
  }
}

export type Redactor = ReturnType<typeof redactor>

export function failureFields(op: string, e: unknown, r: Redactor) {
  const err = e instanceof Error ? e : undefined
  const code = (err as { code?: unknown } | undefined)?.code
  return {
    op,
    ...(err?.name && err.name !== 'Error' ? { name: err.name } : {}),
    ...(typeof code === 'string' ? { code } : {}),
    message: r.text(err ? err.message : String(e)).slice(0, 300),
  }
}
