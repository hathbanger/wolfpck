import { GithubWriteRejected, githubRepositoryApi, repository } from './toolkit/github-repository.ts'
import { access, ownerPrincipal } from './toolkit/host.ts'
import { allowedSources } from './toolkit/sources.ts'
import { KitError, type Principal, type Row } from './toolkit/contracts.ts'
import { explainRefusal, type PressRefusal } from './pr-refusals.ts'
import type { Pack } from './store.ts'
import { endStop, noteStop, repairOf } from './taught-stops.ts'
import { careRecord, observeCare, setCare } from './apps/watch-care.ts'
import { heldRepairNeed, noteAsked } from './apps/repair-restarts.ts'
import { ownerSetsMerge } from './apps/pr-finish.ts'
import { recordMergeDecision } from './apps/saved-merge-approval.ts'
import { approvalStamp, approveSentinelRun, approvingRuns } from './apps/workflow-approval.ts'
import {
  pullRequestMergeRevision,
  sentinelApproval,
  setPullRequestWatchPaused,
  watchControlRevision,
  watchObservation,
} from './github-watches.ts'

function selectedWatch(p: Pack, id: string): Row | undefined {
  return p.rows(
    `select w.*,a.name,m.consent from github_watches w join active_agents a on a.id=w.member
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
    endStop(p, repairOf(id))
    noteAsked(p, watch.url)
    return true
  })
}

/** Ends the repair under way and any merge the owner had turned on, and reports both. */
export function stopPullRequestCare(p: Pack, id: string, revision: string) {
  return p.tx(() => {
    const watch = selectedWatch(p, id)
    const care = careRecord(p, id)
    if (!watch || watch.status !== 'watching' || !care || watchControlRevision(watch) !== revision) return false
    setCare(p, watch, watchObservation(p, watch).snapshot, false)
    noteStop(p, repairOf(id))
    if (watch.consent) {
      ownerSetsMerge(p, id, false)
      recordMergeDecision(p, id)
    }
    return {
      stopped: ['queued', 'running', 'waiting_for_input'].includes(care.state) ? (care.state as string) : null,
      merging: !!watch.consent,
    }
  })
}

/** The owner asks for another repair now instead of waiting out the backoff. */
export function retryPullRequestCare(p: Pack, id: string, revision: string, override = false) {
  return p.tx(() => {
    const watch = selectedWatch(p, id)
    const care = careRecord(p, id)
    if (!watch || watch.status !== 'watching' || !care || watchControlRevision(watch) !== revision) return false
    if (p.one('select paused from pack').paused) throw Error('This Pack is paused. Resume it, then try again.')
    if (care.state === 'queued') {
      watchOwner(p, watch)
      if (noteAsked(p, watch.url)) return true
    }
    if (['queued', 'running'].includes(care.state))
      throw Error(watch.name + ' is already working on this pull request.')
    if (care.disposition === 'needs_decision') return false
    const { snapshot } = watchObservation(p, watch)
    if (snapshot.kind !== 'pull_request' || snapshot.state !== 'OPEN') return false
    const need = heldRepairNeed(care, snapshot)
    if (need?.held && !override) throw Error(need.text + '. Use Fix anyway on this pull request to go past the hold.')
    watchOwner(p, watch)
    p.run("update watch_care set signature='',attempts=0,next_work=0,disposition=null where watch=?", id)
    const task = observeCare(p, watch, snapshot)
    // Roll back the reset when the only work was a conflict that GitHub is still checking.
    if (!task && snapshot.mergeable === 'UNKNOWN' && snapshot.conflicted)
      throw Error('GitHub is recalculating this pull request. Try again when the conflict check finishes.')
    if (task) noteAsked(p, watch.url)
    if (task && need?.held) {
      const note = '\nSomeone in the Pack saw that hold and chose to continue with this repair now.'
      p.run('update tasks set input=input||? where id=?', note, task)
      p.run('update roots set objective=objective||? where id=(select root from tasks where id=?)', note, task)
    }
    p.run('update github_watches set next_at=min(next_at,?) where id=?', Date.now(), id)
    return true
  })
}

const together = {
  fix: startPullRequestCare,
  retry: (p: Pack, id: string, revision: string) => retryPullRequestCare(p, id, revision),
  override: (p: Pack, id: string, revision: string) => retryPullRequestCare(p, id, revision, true),
  resume: (p: Pack, id: string, revision: string) => setPullRequestWatchPaused(p, id, revision, false),
}

/** One press for many pull requests. Each start is its own, and each agent still works through its queue one at a time. */
export function advancePullRequests(p: Pack, action: keyof typeof together, items: { id: string; revision: string }[]) {
  if (p.one('select paused from pack').paused) throw Error('This Pack is paused. Resume it, then try again.')
  if (action === 'override' && items.length > 1) throw Error('Go past a hold on one pull request at a time.')
  const failed: ({ id: string } & PressRefusal)[] = []
  for (const { id, revision } of items)
    try {
      if (!together[action](p, id, revision))
        failed.push({
          id,
          reason: 'This pull request changed a moment ago. Look at where it stands now, then press again',
        })
    } catch (error) {
      failed.push({ id, ...explainRefusal(p, id, action, error) })
    }
  return { started: items.length - failed.length, failed }
}

/** Stops one chat from following a pull request another agent watches. The watch itself carries on. */
export function unfollowPullRequest(p: Pack, id: string, thread: string) {
  return p.run('delete from watch_subscribers where watch=? and thread=?', id, thread).changes > 0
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
