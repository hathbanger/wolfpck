import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { plainGit } from './process-hygiene.ts'

export type BuildIdentity = { version: string; commit: string | null; dirty: boolean }
export type SourceIdentity = BuildIdentity & { sourceFingerprint: string }
export type BuildInfo = BuildIdentity & { sourceFingerprint?: string; started: number }

const root = join(import.meta.dirname, '..')
let cached: BuildInfo | undefined

function git(directory: string, ...args: string[]) {
  try {
    return execFileSync('git', [...plainGit, '-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim()
  } catch {
    return null
  }
}

export function checkoutBuild(directory: string): BuildIdentity {
  const version = (JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version as string) ?? '0.0.0'
  const override = process.env.WOLFPACK_COMMIT?.slice(0, 12)
  // An extracted source archive can sit inside a different checkout.
  const ownCheckout = !override && git(directory, 'rev-parse', '--show-prefix') === ''
  const commit = override || (ownCheckout ? git(directory, 'rev-parse', '--short=7', 'HEAD') : null)
  const dirty = ownCheckout && !!git(directory, 'status', '--porcelain', '--untracked-files=no')
  return { version, commit, dirty }
}

export function readBuildIdentity(file: string): SourceIdentity {
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (!data || typeof data.version !== 'string' || (typeof data.commit !== 'string' && data.commit !== null) ||
      typeof data.dirty !== 'boolean' || typeof data.sourceFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(data.sourceFingerprint)) {
    throw Error('Invalid Wolfpack build identity.')
  }
  const { version, commit, dirty, sourceFingerprint } = data
  return { version, commit, dirty, sourceFingerprint }
}

export function buildInfo(): BuildInfo {
  if (cached) return cached
  let identity: BuildIdentity | SourceIdentity
  try {
    identity = readBuildIdentity(join(root, 'build-info.json'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    identity = checkoutBuild(root)
  }
  return (cached = { ...identity, started: Date.now() })
}
