type Row = Record<string, any>
type Group = { key: string; label: string; calls: number; input: number; cached: number; output: number; reasoning: number; total: number; failed: number; billed: number; equivalent: number; unpriced: number; reportedUsd: number; reportedCostCalls: number; estimatedMeteredUsd: number; p50?: number | null; p90?: number | null; pack?: string }
const fields = ['calls', 'input', 'cached', 'output', 'reasoning', 'total', 'failed', 'billed', 'equivalent', 'unpriced', 'reportedUsd', 'reportedCostCalls', 'estimatedMeteredUsd'] as const
const money = ['billed', 'equivalent', 'unpriced', 'reportedUsd', 'reportedCostCalls', 'estimatedMeteredUsd'] as const
const bySpend = (a: Row, b: Row) => b.billed - a.billed || b.equivalent - a.equivalent || b.total - a.total

function merge(groups: Group[], keyOf: (g: Group) => string = (g) => g.key) {
  const out = new Map<string, Group>()
  for (const g of groups) {
    const k = keyOf(g)
    const prior = out.get(k)
    if (!prior) {
      out.set(k, { ...g, key: k })
      continue
    }
    for (const f of fields) prior[f] = (prior[f] ?? 0) + (g[f] ?? 0)
    if ((g.calls ?? 0) > (prior.calls ?? 0) - (g.calls ?? 0)) {
      prior.p50 = g.p50 ?? prior.p50
      prior.p90 = g.p90 ?? prior.p90
    }
  }
  return [...out.values()].sort((a, b) => b.total - a.total || b.calls - a.calls)
}

export function mergeUsage(reports: { pack: { id: string; name: string }; report: Row }[], since: number, until: number) {
  const totals = Object.fromEntries([...fields, 'unmeasured'].map((f) => [f, reports.reduce((s, r) => s + (r.report.totals?.[f] ?? 0), 0)]))
  const active = reports.filter((r) => r.report.totals?.calls)
  const tag = (pack: { name: string }, label: string) => (active.length > 1 ? `${label} · ${pack.name}` : label)
  const series = new Map<string, Row>()
  for (const { report } of reports)
    for (const s of report.series ?? []) {
      const k = s.t + '\u0000' + s.model
      const prior = series.get(k)
      if (prior) {
        for (const f of ['total', 'output', 'calls', ...money]) prior[f] = (prior[f] ?? 0) + (s[f] ?? 0)
      } else series.set(k, { ...s })
    }
  const rateLimits = new Map<string, Row>()
  for (const { report } of reports)
    for (const r of report.rateLimits ?? []) if (!rateLimits.has(r.provider) || rateLimits.get(r.provider)!.at < r.at) rateLimits.set(r.provider, r)
  return {
    since,
    until,
    bucket: reports[0]?.report.bucket ?? 300_000,
    totals,
    byModel: merge(reports.flatMap((r) => r.report.byModel ?? [])),
    byMember: merge(reports.flatMap(({ pack, report }) => (report.byMember ?? []).map((g: Group) => ({ ...g, key: pack.id + ':' + g.key, label: tag(pack, g.label) })))),
    bySurface: merge(reports.flatMap((r) => r.report.bySurface ?? [])),
    byTier: merge(reports.flatMap((r) => r.report.byTier ?? [])),
    byPack: reports.map(({ pack, report }) => ({ key: pack.id, label: pack.name, ...Object.fromEntries(fields.map((f) => [f, report.totals?.[f] ?? 0])) }) as Group),
    series: [...series.values()].sort((a, b) => a.t - b.t),
    topTasks: reports.flatMap(({ pack, report }) => (report.topTasks ?? []).map((t: Row) => ({ ...t, pack: pack.name }))).sort(bySpend).slice(0, 25),
    recent: reports.flatMap(({ pack, report }) => (report.recent ?? []).map((t: Row) => ({ ...t, pack: pack.name }))).sort((a, b) => b.at - a.at).slice(0, 60),
    rateLimits: [...rateLimits.values()],
    lightModels: reports.flatMap(({ pack, report }) => (report.lightModels ?? []).map((l: Row) => ({ ...l, pack: pack.id, packName: pack.name }))),
  }
}
