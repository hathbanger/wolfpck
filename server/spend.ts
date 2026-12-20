import type { Pricing } from '../runtime/model-usage.ts'
import { log } from './http.ts'
import { pricing, readPrices } from './prices.ts'
import type { Telemetry } from './telemetry.ts'

export type Money = { billed: number; equivalent: number; unpriced: number; reportedUsd: number; reportedCostCalls: number; estimatedMeteredUsd: number }
export type Spend = { today: Money; week: Money; month: Money; calendarMonth: Money }
type Command = (action: string, args: Record<string, unknown>) => Promise<any>

export function spendWindows(now = new Date()) {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const t = now.getTime()
  return { today: day.getTime(), week: t - 7 * 86_400_000, month: t - 30 * 86_400_000, calendarMonth: new Date(now.getFullYear(), now.getMonth(), 1).getTime() }
}

export async function totalSpend(command: Command, packs: { id: string }[], prices: Pricing, now = new Date()): Promise<Spend> {
  const windows = spendWindows(now)
  const zero = (): Money => ({ billed: 0, equivalent: 0, unpriced: 0, reportedUsd: 0, reportedCostCalls: 0, estimatedMeteredUsd: 0 })
  const out = Object.fromEntries(Object.keys(windows).map((k) => [k, zero()])) as Spend
  const reports = await Promise.all(packs.map((p) => command('modelSpend', { pack: p.id, windows, until: now.getTime(), pricing: prices }) as Promise<Record<keyof Spend, Money>>))
  for (const r of reports)
    for (const k of Object.keys(out) as (keyof Spend)[])
      for (const f of ['billed', 'equivalent', 'unpriced', 'reportedUsd', 'reportedCostCalls', 'estimatedMeteredUsd'] as const) out[k][f] += r[k]?.[f] ?? 0
  return out
}

export function budgetState(budget: number | null | undefined, spend: Spend | undefined) {
  if (!budget || !spend) return null
  const billed = spend.calendarMonth.billed
  return { monthlyUsd: budget, billedMonth: billed, used: billed / budget, exceeded: billed > budget }
}

export function spendWatch(o: { root: string; command: Command; packList: () => Promise<{ id: string }[]>; telemetry: Telemetry; every?: number }) {
  let latest: Spend | undefined
  let warned = ''
  const observe = (spend: Spend, budget: number | null | undefined, now = new Date()) => {
    latest = spend
    const state = budgetState(budget, spend)
    const month = `${now.getFullYear()}-${now.getMonth()}`
    if (state?.exceeded && warned !== month) {
      warned = month
      log('spend.budget_exceeded', { budgetUsd: state.monthlyUsd, billedUsd: Math.round(state.billedMonth * 100) / 100 })
    }
    return state
  }
  const refresh = async () => {
    try {
      const { file } = readPrices(o.root)
      observe(await totalSpend(o.command, await o.packList(), pricing(file)), file.monthlyBudgetUsd)
    } catch {}
  }
  o.telemetry.gauge('wolfpack.spend.billed_month_usd', () => latest?.calendarMonth.billed, { unit: 'USD', help: 'Metered model cost, reported or estimated, this calendar month' })
  o.telemetry.gauge('wolfpack.spend.equivalent_month_usd', () => latest?.calendarMonth.equivalent, { unit: 'USD', help: 'API-equivalent value of subscription traffic this calendar month' })
  const timer = setInterval(refresh, o.every ?? 60_000)
  timer.unref()
  void refresh()
  return { observe, refresh, latest: () => latest, stop: () => clearInterval(timer) }
}
