import { join } from 'node:path'
import '../../runtime/toolkit/contracts.ts'
import { activate, deactivate, importExtension } from '../../runtime/extensions/registry.ts'
import { toolId } from '../../runtime/toolkit/contracts.ts'

export const releaseRepository = 'acme/widgets'
export const releaseHealth = 'https://widgets.example/healthz'
export const releaseSmoke = 'https://widgets.example/smoke'

export async function useReleaseExtension() {
  activate(await importExtension(join(import.meta.dirname, 'release-extension'), { allPacks: true }))
  return { evidence: toolId('release.evidence'), stop: () => deactivate('release') }
}
