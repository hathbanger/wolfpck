import { KitError } from './contracts.ts'

export const ciQueueLimitVariable = 'WOLFPACK_CI_QUEUE_LIMIT'

type Api = (endpoint: string) => Promise<unknown>

export async function ciBacklog(api: Api) {
  const variable = await api('actions/variables/' + ciQueueLimitVariable).catch(() => undefined) as { value?: unknown } | undefined
  const limit = Number(String(variable?.value ?? '').trim())
  if (!Number.isInteger(limit) || limit < 1) return
  const runs = await api('actions/runs?status=queued&per_page=1').catch(() => undefined) as { total_count?: unknown } | undefined
  const queued = runs?.total_count
  if (typeof queued !== 'number' || !Number.isInteger(queued) || queued < 0) return
  return { queued, limit }
}

export async function assertCiCapacity(api: Api, repo: string, action: string) {
  const backlog = await ciBacklog(api)
  if (!backlog || backlog.queued < backlog.limit) return backlog
  throw new KitError('limited',
    `CI for ${repo} has ${backlog.queued} queued runs, at or over this repository's limit of ${backlog.limit} (${ciQueueLimitVariable}). ` +
    `Nothing was ${action === 'rerun' ? 'restarted' : 'pushed'}. Tell the requester the pull request is waiting for CI capacity, and run action=${action} again once fewer runs are queued.`)
}
