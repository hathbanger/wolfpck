import { createHash } from 'node:crypto'
import {
  closeSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { KitError } from './contracts.ts'
import { identity, inspect, isPrivateDirectory, removePrJobAttempt, type RemovePrJobAttempt } from './pr-job-cleanup.ts'

export { removePrJobAttempt }

export type PrJobBinding = {
  pack: string
  repository: string
  task: string
  branch: string
  revision: string
  baseRevision?: string
  publication: boolean
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function privateDirectory(path: string) {
  try { mkdirSync(path, { mode: 0o700 }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  if (!isPrivateDirectory(path))
    throw new KitError('conflict', 'The PR jobs directory is no longer private. Check the Pack storage; no checkout was removed.')
}

// The Pack owns this namespace, not the chosen homebase. SQLite drops its
// writer lease when the daemon exits. Recovery recreates the checkout from the
// pinned revision and existing durable exact-edit draft, not the old index.
export async function openPrJobWorkspace(
  packDir: string, binding: PrJobBinding, removeAttempt: RemovePrJobAttempt = removePrJobAttempt,
  wait: { signal?: AbortSignal; limit: number } = { limit: 0 },
) {
  const root = join(realpathSync(packDir), 'pr-jobs')
  privateDirectory(root)
  const repo = binding.repository.toLowerCase()
  const scope = [binding.pack, repo, binding.task, binding.branch, binding.revision, binding.baseRevision ?? '']
  const leaseKey = digest(binding.publication ? ['publish', repo, binding.branch] : ['check', scope])
  const gatePath = join(root, leaseKey + '.sqlite')
  try { closeSync(openSync(gatePath, 'wx', 0o600)) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  const gateFile = inspect(gatePath)
  if (!gateFile?.isFile() || gateFile.nlink !== 1n)
    throw new KitError('conflict', 'The PR job lease file is not a regular Pack-owned file.')
  const gate = new DatabaseSync(gatePath)
  const deadline = Date.now() + wait.limit
  for (;;) {
    try {
      gate.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
      break
    } catch (error) {
      const held = (error as { errcode?: number }).errcode === 5
      if (held && Date.now() < deadline && !wait.signal?.aborted) {
        await pause(500, undefined, { signal: wait.signal }).catch(() => {})
        continue
      }
      gate.close()
      wait.signal?.throwIfAborted()
      if (!held) throw error
      throw new KitError('limited', 'Another operation holds this PR job lease. Inspect the branch after it finishes.')
    }
  }
  try {
    const receipt = join(root, digest([leaseKey, scope]) + '.json')
    const previous = inspect(receipt)
    if (previous) {
      if (!previous.isFile() || previous.nlink !== 1n)
        throw new KitError('conflict', 'The PR checkout receipt is not a regular Pack-owned file. No checkout was removed.')
      const { name, owner, checkout } = JSON.parse(readFileSync(receipt, 'utf8'))
      if (typeof name !== 'string' || !/^attempt-[a-zA-Z0-9]{6}$/.test(name) ||
          typeof owner !== 'string' || typeof checkout !== 'string')
        throw new KitError('conflict', 'The PR checkout receipt is invalid. No checkout was removed.')
      const stale = join(root, name)
      const staleWork = join(stale, 'repo')
      if (identity(stale) === owner && (!inspect(staleWork) || identity(staleWork) === checkout))
        await removeAttempt(stale, owner, checkout)
      else if (inspect(stale))
        throw new KitError('conflict', 'The interrupted PR checkout was replaced. Preserve it and check the Pack storage before retrying.')
      rmSync(receipt)
    }
    const temp = mkdtempSync(join(root, 'attempt-'))
    const work = join(temp, 'repo')
    mkdirSync(work, { mode: 0o700 })
    const owner = identity(temp), checkout = identity(work)
    if (!owner || !checkout) throw new KitError('stale', 'Could not establish ownership of the isolated PR checkout.')
    writeFileSync(receipt, JSON.stringify({ name: temp.slice(root.length + 1), owner, checkout }), { flag: 'wx', mode: 0o600 })
    let closing: Promise<void> | undefined
    return {
      temp, work,
      assertOwned() {
        if (closing || identity(temp) !== owner || identity(work) !== checkout)
          throw new KitError('stale', 'The isolated PR checkout is missing or was replaced. Recheck the exact revision and recover any staged draft before publishing.')
      },
      close() {
        return closing ??= (async () => {
          try {
            if (identity(temp) === owner && (!inspect(work) || identity(work) === checkout)) {
              await removeAttempt(temp, owner, checkout)
              rmSync(receipt)
            }
          } finally { gate.close() }
        })()
      },
    }
  } catch (error) {
    gate.close()
    throw error
  }
}
