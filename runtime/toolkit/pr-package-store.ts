// Fills a Wolfpack-owned pnpm store with the packages a trusted lockfile names, when the
// Mac's own store lacks them. Only the lockfile decides what is downloaded.
import { KitError } from './contracts.ts'

export class MissingLockedPackage extends KitError {
  constructor(code: string) {
    super('setup_required', 'Frozen offline pnpm install failed (' + code + ').')
  }
}

const publicRegistry = 'https://registry.npmjs.org'

export const missingPackageCode = /^ERR_PNPM_NO_OFFLINE_(?:TARBALL|META)$/

// A plain registry entry names no host, repository or command. Anything else stays offline.
export function hostFetchBlocker(lock: { packages?: Record<string, any> }, npmrc: string) {
  const registries = [...npmrc.matchAll(/^[ \t]*(?![#;])[^=\n]*registry[ \t]*=[ \t]*(.*)$/gim)].map((match) =>
    match[1]
      .trim()
      .replace(/^(["'])(.*)\1$/, '$2')
      .replace(/\/$/, ''),
  )
  if (registries.some((url) => url !== publicRegistry))
    return 'the repository configures its own package registry, and the host does not use registry credentials.'
  const plain = Object.values(lock.packages ?? {}).every((entry) => {
    const resolution = entry?.resolution ?? {}
    if (resolution.type === 'directory') return true
    if (typeof resolution.integrity !== 'string') return false
    return Object.entries(resolution).every(
      ([key, value]) => key === 'integrity' || (key === 'tarball' && String(value).startsWith('file:')),
    )
  })
  return plain ? undefined : 'the lockfile has git, URL or other non-registry packages.'
}

export async function installLockedPackages(steps: {
  ownerStore: string | null
  fetchedStore: string
  blocker: string | undefined
  install: (store: string) => Promise<void>
  fetch: () => Promise<void>
  reset: () => Promise<void>
}) {
  let missing = new MissingLockedPackage('ERR_PNPM_NO_OFFLINE_TARBALL')
  for (const store of [steps.ownerStore, steps.fetchedStore]) {
    if (!store) continue
    await steps.reset()
    try {
      return await steps.install(store)
    } catch (error) {
      if (!(error instanceof MissingLockedPackage)) throw error
      missing = error
    }
  }
  if (steps.blocker)
    throw new KitError('setup_required', missing.message + ' The host will not download it: ' + steps.blocker)
  await steps.reset()
  await steps.fetch()
  await steps.reset()
  await steps.install(steps.fetchedStore)
}
