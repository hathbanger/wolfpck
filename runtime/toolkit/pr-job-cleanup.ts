import { lstatSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isMainThread, Worker, workerData } from 'node:worker_threads'
import { KitError } from './contracts.ts'

export const inspect = (path: string) => {
  try {
    return lstatSync(path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export const identity = (path: string) => {
  const stat = inspect(path)
  if (stat?.isDirectory() && realpathSync(path) === path)
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

export const isPrivateDirectory = (path: string) => {
  const stat = inspect(path)
  return (
    !!stat?.isDirectory() &&
    realpathSync(path) === path &&
    (stat.mode & 0o077n) === 0n
  )
}

export type RemovePrJobAttempt = (
  attempt: string,
  owner: string,
  checkout: string,
) => Promise<void>

export const removePrJobAttempt: RemovePrJobAttempt = (
  attempt,
  owner,
  checkout,
) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pr-job-cleanup.ts', import.meta.url), {
      workerData: { kind: 'pr-job-cleanup', attempt, owner, checkout },
    })
    let failure: { error: unknown } | undefined
    worker.once('error', (error) => {
      failure = { error }
    })
    worker.once('exit', (code) => {
      // Do not let the caller release the SQLite lease while the worker is alive.
      if (failure) reject(failure.error)
      else if (code !== 0)
        reject(
          new Error(`PR checkout cleanup worker exited with code ${code}.`),
        )
      else resolve()
    })
  })

if (!isMainThread && workerData?.kind === 'pr-job-cleanup') {
  const { attempt, owner, checkout } = workerData as {
    attempt: string
    owner: string
    checkout: string
  }
  const work = join(attempt, 'repo')
  // Recheck because worker startup adds a delay after the daemon's validation.
  if (
    !isPrivateDirectory(dirname(attempt)) ||
    identity(attempt) !== owner ||
    (inspect(work) && identity(work) !== checkout)
  )
    throw new KitError(
      'conflict',
      'The PR checkout changed before cleanup. No checkout was removed.',
    )
  rmSync(attempt, { recursive: true })
}
