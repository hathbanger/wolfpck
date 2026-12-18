import { createHash } from 'node:crypto'
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { KitError } from './contracts.ts'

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
const inspect = (path: string) => {
  try { return lstatSync(path, { bigint: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
const identity = (path: string) => {
  const stat = inspect(path)
  if (stat?.isDirectory() && realpathSync(path) === path) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}
function privateDirectory(path: string) {
  try { mkdirSync(path, { mode: 0o700 }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  const stat = inspect(path)
  if (!stat?.isDirectory() || realpathSync(path) !== path || (stat.mode & 0o077n) !== 0n)
    throw new KitError('conflict', 'The PR jobs directory is no longer private. Check the Pack storage; no checkout was removed.')
}

// The Pack owns this namespace, not the chosen homebase. SQLite drops its
// writer lease when the daemon exits. Recovery recreates the checkout from the
// pinned revision and existing durable exact-edit draft, not the old index.
export function openPrJobWorkspace(packDir: string, binding: PrJobBinding) {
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
  try { gate.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE') }
  catch (error) {
    gate.close()
    if ((error as { errcode?: number }).errcode !== 5) throw error
    throw new KitError('limited', 'Another operation holds this PR job lease. Inspect the branch after it finishes.')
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
        rmSync(stale, { recursive: true })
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
    let closed = false
    return {
      temp, work,
      assertOwned() {
        if (closed || identity(temp) !== owner || identity(work) !== checkout)
          throw new KitError('stale', 'The isolated PR checkout is missing or was replaced. Recheck the exact revision and recover any staged draft before publishing.')
      },
      close() {
        if (closed) return
        closed = true
        try {
          if (identity(temp) === owner && (!inspect(work) || identity(work) === checkout)) {
            rmSync(temp, { recursive: true })
            rmSync(receipt)
          }
        } finally { gate.close() }
      },
    }
  } catch (error) {
    gate.close()
    throw error
  }
}
