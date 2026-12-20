/** Vercel Token Pass models listed by the provider, including fixed DeepSeek snapshots. */
export const tokenPassModels = [
  'zai/glm-5.3', 'zai/glm-5.3-flash', 'moonshotai/kimi-k3', 'moonshotai/kimi-k3.1-pro',
  'deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash-1017',
  'deepseek/deepseek-v4.1-flash-1214', 'amazon/ergo-1.0',
] as const

export const isTokenPassModel = (model: string) => (tokenPassModels as readonly string[]).includes(model)
export const catalogProvider = (provider: string) => provider === 'vercel-token-pass' ? 'vercel-ai-gateway' : provider
// The current DeepSeek alias points to the 1214 snapshot, which predates its entry in our pinned Pi catalog.
export const catalogModel = (provider: string, model: string) =>
  provider === 'vercel-token-pass' && model === 'deepseek/deepseek-v4.1-flash-1214' ? 'deepseek/deepseek-v4.1-flash' : model
