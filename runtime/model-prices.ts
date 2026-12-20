import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { billingSchema, modelId, priceSchema, providerId, type Billing, type Price, type Pricing } from './model-usage.ts'

export const pricesFileSchema = z.strictObject({
  prices: z.record(providerId, z.record(modelId, priceSchema)).default({}),
  billing: z.record(providerId, billingSchema).default({}),
  monthlyBudgetUsd: z.number().finite().positive().max(10_000_000).nullable().optional(),
})
export type PricesFile = z.infer<typeof pricesFileSchema>

const free: Price = { input: 0, cached: 0, output: 0 }

export const defaultPrices: Record<string, Record<string, Price>> = {
  anthropic: {
    'claude-opus-5-5': { input: 4, cached: 0.2, output: 20 },
    'claude-sonnet-5-5': { input: 2, cached: 0.1, output: 10 },
    'claude-haiku-5-5': { input: 0.1, cached: 0.01, output: 0.5 },
    'claude-fable-5-2': { input: 8, cached: 0.2, output: 40 },
  },
  // Vercel AI Gateway list prices (2026-12-20). Subscription reference only.
  'vercel-token-pass': {
    'zai/glm-5.3': { input: 1.4, cached: 0.26, output: 4.4 },
    'zai/glm-5.3-flash': { input: 0.15, cached: 0.03, output: 0.5 },
    'moonshotai/kimi-k3': { input: 3, cached: 0.3, output: 15 },
    'moonshotai/kimi-k3.1-pro': { input: 2, cached: 0.2, output: 10 },
    'deepseek/deepseek-v4.1-flash': { input: 0.15, cached: 0.003, output: 0.6 },
    'deepseek/deepseek-v4.1-flash-1017': { input: 0.15, cached: 0.003, output: 0.6 },
    'deepseek/deepseek-v4.1-flash-1214': { input: 0.15, cached: 0.003, output: 0.6 },
    'amazon/ergo-1.0': { input: 1, cached: 0.03, output: 3 },
  },
  ollama: { '*': free },
  'codex-local': { '*': free },
}

export const defaultBilling: Record<string, Billing> = {
  anthropic: 'token',
  openai: 'token',
  openrouter: 'token',
  'vercel-token-pass': 'subscription',
  ollama: 'token',
  'codex-local': 'token',
  'codex-account': 'subscription',
  'claude-code': 'subscription',
  antigravity: 'subscription',
}

export const pricesPath = (root: string) => join(root, 'server', 'prices.json')

export function readPrices(root: string): { file: PricesFile; error?: string } {
  const path = pricesPath(root)
  if (!existsSync(path)) return { file: pricesFileSchema.parse({}) }
  try {
    return { file: pricesFileSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) }
  } catch (e) {
    return { file: pricesFileSchema.parse({}), error: `${path} is invalid and is being ignored: ${e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message}` }
  }
}

export function writePrices(root: string, raw: unknown): PricesFile {
  const file = pricesFileSchema.parse(raw)
  const path = pricesPath(root)
  mkdirSync(join(root, 'server'), { recursive: true, mode: 0o700 })
  const temp = path + '.' + process.pid + '.tmp'
  writeFileSync(temp, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 })
  renameSync(temp, path)
  return file
}

export function effectivePrices(file: PricesFile) {
  const rows: ({ provider: string; model: string; source: 'default' | 'override' } & Price)[] = []
  for (const provider of new Set([...Object.keys(defaultPrices), ...Object.keys(file.prices)])) {
    const overrides = file.prices[provider] ?? {}
    for (const [model, price] of Object.entries({ ...defaultPrices[provider], ...overrides }))
      rows.push({ provider, model, ...price, source: Object.hasOwn(overrides, model) ? 'override' : 'default' })
  }
  return rows.sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
}

export function pricing(file: PricesFile): Pricing {
  return {
    prices: effectivePrices(file).map(({ source: _, ...p }) => p),
    billing: { ...defaultBilling, ...file.billing },
  }
}

export function pricesView(root: string) {
  const { file, error } = readPrices(root)
  return {
    path: pricesPath(root),
    file,
    prices: effectivePrices(file),
    billing: { ...defaultBilling, ...file.billing },
    monthlyBudgetUsd: file.monthlyBudgetUsd ?? null,
    ...(error ? { error } : {}),
  }
}
