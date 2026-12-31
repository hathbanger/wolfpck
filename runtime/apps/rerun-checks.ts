import type { Pack } from '../store.ts'
import { access } from '../toolkit/host.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import { GithubWriteRejected, repository, type githubRepositoryApi } from '../toolkit/github-repository.ts'
import { assertCiCapacity } from '../toolkit/ci-backlog.ts'
import { checkPullRequestScope } from '../toolkit/pull-request.ts'

export const alreadyRestarted =
  'These checks were already restarted once on this commit and failed again. Read the log: another restart is unlikely to help.'
const failed = ['failure', 'timed_out', 'cancelled', 'startup_failure']

/**
 * Whoever may push to a pull request may restart its failed checks: a push starts them all over, a restart only repeats
 * the ones that failed. GitHub counts the attempts, so each run is restarted once, whoever did it and after any crash.
 */
export async function rerunAsPusher(
  p: Pack,
  c: Principal,
  input: { target: string; revision: string; runId: number; attempt: number },
  signal: AbortSignal,
  guard: () => void,
  openApi: typeof githubRepositoryApi,
  resources: Set<string>,
  repositoryOf: typeof repository = repository,
) {
  const push = { action: 'update', target: input.target, revision: input.revision }
  const allowed = () => {
    guard()
    access(p, c, 'github.pull_request', { ...push })
    checkPullRequestScope(p, c, push)
    signal.throwIfAborted()
  }
  allowed()
  const { repo, number } = githubItemLink(input.target)!
  const own = await repositoryOf(p, c, push, signal, resources)
  if (own.toLowerCase() !== repo)
    throw new KitError('denied', 'Only checks in this Pack’s own repository can be restarted.', 'context')
  const api = await openApi(own, signal)
  const endpoint = 'actions/runs/' + input.runId
  const [run, pr]: Row[] = [await api(endpoint), await api('pulls/' + number)]
  if (
    pr?.state !== 'open' ||
    pr.head?.sha !== input.revision ||
    pr.head.repo?.full_name?.toLowerCase() !== repo ||
    run?.id !== input.runId ||
    run.head_sha !== input.revision ||
    run.head_branch !== pr.head.ref ||
    run.event !== 'pull_request' ||
    run.run_attempt !== input.attempt ||
    run.status !== 'completed' ||
    !failed.includes(run.conclusion)
  )
    throw new KitError(
      'stale',
      'GitHub did not confirm that this run failed on the pull request’s current commit. Use status to see where it stands.',
    )
  if (run.run_attempt > 1) throw new KitError('stale', alreadyRestarted)
  if (c.actor === 'agent') await assertCiCapacity(api, own, 'rerun')
  allowed()
  try {
    await api(endpoint + '/rerun-failed-jobs', 'POST')
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof GithubWriteRejected) throw error
    throw new KitError('unknown', 'GitHub did not confirm the restart. Use status before trying again.')
  }
  p.run(
    "update github_watches set next_at=min(next_at,?) where lower(url)=? and status='watching'",
    Date.now(),
    input.target,
  )
  const url = `https://github.com/${own}/actions/runs/${input.runId}`
  return {
    watches: [],
    truncated: false,
    confirmation: scrub(`GitHub restarted the failed checks on ${input.revision.slice(0, 12)}.`),
    retry: {
      runId: input.runId,
      head: input.revision,
      previousAttempt: input.attempt,
      status: 'submitted' as const,
      url,
    },
  }
}
