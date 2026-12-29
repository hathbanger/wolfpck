import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai'
import { conversationAccountModels } from './codex-account.ts'
import { localModelCapabilities } from './providers.ts'
import { catalogModel, catalogProvider } from './token-pass.ts'

let catalog: ReturnType<typeof ModelRuntime.create> | undefined

/** Whether a teammate's model can be given the owner's pictures. If that can't be told, the picture is only named, so the work still runs. */
export async function readsImages({ provider, model }: { provider: string; model: string }): Promise<boolean> {
  if (provider === 'claude-code' || provider === 'antigravity') return true
  try {
    if (provider === 'codex-account')
      return !!(await conversationAccountModels()).find((entry) => entry.id === model)?.images
    if (provider === 'ollama' || provider === 'codex-local') return (await localModelCapabilities(model)).vision
    catalog ??= ModelRuntime.create({
      modelsPath: null,
      credentials: new InMemoryCredentialStore(),
      modelsStore: new InMemoryModelsStore(),
      allowModelNetwork: false,
    })
    return !!(await catalog).getModel(catalogProvider(provider), catalogModel(provider, model))?.input.includes('image')
  } catch {
    return false
  }
}
