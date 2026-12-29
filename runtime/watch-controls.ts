import { GithubWriteRejected, githubRepositoryApi, repository } from './toolkit/github-repository.ts'
import { access, ownerPrincipal } from './toolkit/host.ts'
import { allowedSources } from './toolkit/sources.ts'
import { KitError, type Principal, type Row } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'
import { careRecord, setCare } from './apps/watch-care.ts'
import { approvalStamp, approveSentinelRun, approvingRuns } from './apps/workflow-approval.ts'
import { pullRequestMergeRevision, sentinelApproval, watchControlRevision, watchObservation } from './github-watches.ts'

function selectedWatch(p: Pack, id: string): Row | undefined {
  return p.rows(
    `select w.*,m.consent from github_watches w join active_agents a on a.id=w.member
      left join watch_merge m on m.watch=w.id where w.id=?`,
    id,
  )[0]
}

function watchOwner(p: Pack, watch: Row): Principal {
  const c = ownerPrincipal(p, watch.member)
  access(p, c, 'github.watch')
  const sources = new Set(allowedSources(p, c).map((source) => source.id))
  if (JSON.parse(watch.resources).some((resource: string) => !sources.has(resource)))
    throw new KitError('denied', 'Access to this watch changed.')
  return c
}

export function startPullRequestCare(p: Pack, id: string, revision: string) {
  return p.tx(() => {
    const watch = selectedWatch(p, id)
    if (!watch || watch.status !== 'watching' || careRecord(p, id) || watchControlRevision(watch) !== revision)
      return false
    const { snapshot } = watchObservation(p, watch)
    if (snapshot.kind !== 'pull_request' || snapshot.state !== 'OPEN') return false
    watchOwner(p, watch)
    setCare(p, watch, snapshot, true)
    return true
  })
}

type RunApproval = { id: string; revision: string; url: string; attempt: number }
export async function approvePullRequestRun(p: Pack, a: RunApproval, api = githubRepositoryApi) {
  const signal = AbortSignal.timeout(60_000)
  const current = () => {
    signal.throwIfAborted()
    const watch = selectedWatch(p, a.id)
    if (!watch || !careRecord(p, a.id)) throw Error('This pull request is no longer looked after here.')
    const c = watchOwner(p, watch)
    access(p, c, 'github.issue_update')
    const { snapshot } = watchObservation(p, watch)
    const held = sentinelApproval(p, a.id, snapshot)
    if (pullRequestMergeRevision(watch, snapshot) !== a.revision || held?.url !== a.url || held.attempt !== a.attempt)
      throw Error('The approval changed. Review the current Sentinel run.')
    return { watch, c, snapshot }
  }
  const { watch, c, snapshot } = current()
  const stamp = approvalStamp(a.url, a.attempt)
  const prior = p.rows('select detail from watch_events where watch=? and stamp=?', a.id, stamp)[0]
  if (prior) return { detail: prior.detail as string }
  const key = watch.repository.toLowerCase() + '/' + stamp
  if (approvingRuns.has(key)) throw Error('Approval is already in progress for this Sentinel run.')
  approvingRuns.add(key)
  const record = (event: string, detail: string) =>
    p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)', a.id, event, detail, Date.now())
  try {
    const repo = await repository(p, c, {}, signal, new Set())
    if (repo.toLowerCase() !== watch.repository.toLowerCase())
      throw Error('The watched PR no longer matches this Pack’s repository.')
    const detail = await approveSentinelRun(
      {
        repository: watch.repository,
        number: watch.number,
        base: snapshot.baseBranch!,
        head: snapshot.head,
        url: a.url,
        attempt: a.attempt,
      },
      signal,
      () => void current(),
      api,
    )
    record(stamp, detail)
    return { detail }
  } catch (error) {
    if (error instanceof GithubWriteRejected && error.status === '403') {
      const detail =
        'Admin needed · GitHub denied workflow approval for the connected account. Grant Actions write access or approve this run on GitHub. Wolfpack will keep checking it.'
      record('declined:' + stamp, detail)
      throw Error(detail)
    }
    throw error
  } finally {
    approvingRuns.delete(key)
    p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'", Date.now(), a.id)
  }
}
