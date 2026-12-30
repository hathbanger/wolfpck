import { randomUUID } from 'node:crypto'
import { manageWatches } from '../github-watches.ts'
import { landAuthority } from '../authority/merge.ts'
import { sideHolding } from '../side-holds.ts'
import type { Pack } from '../store.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import { githubRepositoryApi } from '../toolkit/github-repository.ts'
import { access, ownerPrincipal } from '../toolkit/host.ts'
import { projectLookup } from '../toolkit/project.ts'
import { finishPolicy, finishTarget } from './pr-finish.ts'
import { enableWatchMerge } from './watch-merge.ts'

const idleMs = 4 * 3600000
export const finishSweepMs = 10 * 60000
const perSweep = 5
const agentBranch = /^wolfpack\/[0-9a-f]{20}$/

// Backlog runs already watch, review and merge the pull requests of their own workers.
function backlogOwns(p: Pack, task: string) {
  return (
    p.rows(
      `select 1 from issue_batch_items i join issue_batches b on b.task=i.batch join tasks lead on lead.id=b.task
        where i.worker=? and b.finish='closed' and lead.state='waiting_for_teammate'`,
      task,
    ).length > 0
  )
}

const lands = async (p: Pack, watch: Row, task: Row, signal: AbortSignal, unattended = false) => {
  const state = JSON.parse(watch.snapshot)
  return (
    !!state.baseBranch &&
    !!state.head &&
    (await landAuthority(p, task, finishTarget(watch, state), signal, unattended)).lands
  )
}

// The sweep comes back every ten minutes, so it leaves the owner's words unread while something else is in the way.
// Checks are not looked at here, because one that isn't required may never pass.
const inTheWay = (watch: Row) => {
  const state = JSON.parse(watch.snapshot)
  return (
    state.state !== 'OPEN' ||
    state.draft !== false ||
    state.threads > 0 ||
    state.mergeable === 'CONFLICTING' ||
    state.review === 'CHANGES_REQUESTED'
  )
}

// Callers read the owner's request first. It is read again right before GitHub is changed.
function startMerge(p: Pack, watch: Row, finished = false) {
  const state = JSON.parse(watch.snapshot)
  if ((state.draft !== false && !finished) || state.state !== 'OPEN' || !state.baseBranch) return false
  // Turning merge off on one pull request is the owner's decision. Nothing here turns it back on.
  if (
    p.rows(
      'select 1 from watch_merge where watch=? union select 1 from pr_finish_watches where watch=? and held=1',
      watch.id,
      watch.id,
    ).length
  )
    return false
  // So is stopping its watch, which an agent may have started again since.
  if (p.rows("select 1 from watch_stops where watch=? and by in ('owner','unknown')", watch.id).length) return false
  enableWatchMerge(p, watch.id, state.baseBranch, state.draft === true)
  const { consent } = p.one('select consent from watch_merge where watch=?', watch.id)
  p.run('update pr_finish_watches set consent=? where watch=?', consent, watch.id)
  return true
}

// Puts a babysitter on a pull request an agent opened, so it is fixed, merged or closed instead of left behind.
export async function finishPublished(
  p: Pack,
  member: string,
  task: Row,
  url: string,
  signal: AbortSignal,
  sources: Iterable<string> = [],
  lookup = projectLookup,
  now = Date.now(),
  care = true,
) {
  const link = githubItemLink(url)
  if (link?.kind !== 'PR' || !finishPolicy(p, link.repo) || backlogOwns(p, task.id)) return
  const c = ownerPrincipal(p, member)
  const guard = () => {
    signal.throwIfAborted()
    c.guard()
    for (const tool of ['github.watch', 'github.issues', 'github.pull_request'] as const) access(p, c, tool)
  }
  guard()
  const resources = new Set<string>(sources)
  await manageWatches(
    p,
    c,
    { action: 'start', target: link.url, care },
    async (number) => {
      const found = await lookup(
        p,
        c,
        'github.issues',
        { number, expectedRepository: link.repo },
        signal,
        undefined,
        resources,
      )
      if (!('issues' in found) || !found.configuredRepository) throw Error('GitHub did not return the pull request.')
      return found
    },
    guard,
    now,
    resources,
  )
  const followed = p.tx(() => {
    guard()
    const watch = p.rows(
      "select * from github_watches where url=? collate nocase and status='watching' order by (member=?) desc limit 1",
      link.url,
      member,
    )[0]
    if (!watch || !finishPolicy(p, link.repo)) return
    p.run(
      `insert into pr_finish_watches(watch,task) values(?,?)
        on conflict(watch) do update set task=coalesce(task,excluded.task)`,
      watch.id,
      task.id,
    )
    return watch
  })
  if (!followed) return
  const wanted = await lands(p, followed, task, signal)
  return p.tx(() => {
    guard()
    const watch = p.one('select * from github_watches where id=?', followed.id)
    return { watch: watch.id as string, merging: wanted && startMerge(p, watch) }
  })
}

export async function finishOpened(
  p: Pack,
  c: Principal,
  url: string,
  signal: AbortSignal,
  resources: Set<string>,
  lookup = projectLookup,
) {
  if (c.actor !== 'agent' || c.connectorPublisher || c.connectorOperator || c.telegramGuestLevel) return
  const task = p.rows(
    'select t.* from segments s join tasks t on t.id=s.task where s.id=? and t.owner=?',
    c.run,
    c.member,
  )[0]
  if (!task) return
  // A side session looks after its own pull request.
  return finishPublished(p, c.member, task, url, signal, resources, lookup, Date.now(), c.side !== 'side')
}

// An agent says its pull request is done. Whether it may land still comes from the owner's request, not from the agent.
export async function finishRequested(p: Pack, c: Principal, target: string, signal: AbortSignal) {
  if (c.actor !== 'agent' || !c.privateAccess || c.care || c.readOnlyTask) return
  const link = githubItemLink(target)
  if (link?.kind !== 'PR' || !finishPolicy(p, link.repo)) return
  const find = () =>
    p.rows(
      `select w.*,f.task requested,f.consent from github_watches w join pr_finish_watches f on f.watch=w.id
        where w.url=? collate nocase and w.status='watching' and (w.member=? or f.finisher=(select task from segments where id=?))`,
      link.url,
      c.member,
      c.run,
    )[0]
  const found = find()
  const task = found?.requested && p.rows('select * from tasks where id=?', found.requested)[0]
  const wanted = !!task && (await lands(p, found, task, signal))
  return p.tx(() => {
    c.guard()
    const watch = find()
    if (!watch) return
    const armed = p.rows('select 1 from watch_merge where watch=? and consent=?', watch.id, watch.consent).length > 0
    if (!armed && !(wanted && startMerge(p, watch, true))) return
    return {
      ids: [watch.id as string],
      text: 'It merges by itself once its checks and any teammate review pass: ' + watch.url,
    }
  })
}

function steward(p: Pack, member: string) {
  return p.rows(
    `select a.id from roster_agents a join app_threads h on h.owner=a.id and h.peer is null
      where h.id not in (select id from groups) and (a.id=? or exists(select 1 from pack_alpha where member=a.id))
      and not exists(select 1 from kit_denials where member=a.id and resource in ('github.watch','github.issues','github.pull_request'))
      order by (a.id=?) desc limit 1`,
    member,
    member,
  )[0]?.id as string | undefined
}

function wake(p: Pack, member: string, pr: Row, lands: boolean, now: number) {
  const thread = p.one(
    'select id from app_threads where owner=? and peer is null and id not in (select id from groups) limit 1',
    member,
  ).id
  const input =
    'Finish ' +
    pr.html_url +
    ' “' +
    String(pr.title).slice(0, 160) +
    '”. It has had no activity for ' +
    Math.round((now - Date.parse(pr.updated_at)) / 3600000) +
    ' hours. Read it and any newer work on the same problem. ' +
    (!lands
      ? 'The owner decides whether this one lands. Fix what blocks it with github.pull_request action=update so it is ready for them. Leave it open. If a merged pull request replaced it, name that one.'
      : pr.draft
        ? 'If the work is complete, call github.watch with action=merge_when_ready and this URL. If something is missing, finish it with github.pull_request action=update. If another pull request replaced it, close it with github.issue_update action=retire_draft.'
        : 'Fix what blocks it with github.pull_request action=update. If a merged pull request replaced it, close it with github.issue_update action=retire_draft.') +
    ' Do not ask the owner a question. End with one sentence on its state.'
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, input)
  return p.task(root, member, thread, input)
}

// Picks up pull requests that were opened before the setting was on, lost their watcher, or went quiet.
export async function sweepOpenPulls(
  p: Pack,
  signal: AbortSignal,
  createApi: (repo: string, signal: AbortSignal) => Promise<(path: string) => Promise<any>> = githubRepositoryApi,
  lookup = projectLookup,
  now = Date.now(),
) {
  const policy = finishPolicy(p)
  if (!policy || p.one('select paused from pack').paused) return
  const api = await createApi(policy.repository, signal)
  const open = await api('pulls?state=open&sort=created&direction=asc&per_page=100')
  if (!Array.isArray(open)) return
  let started = 0
  for (const pr of open) {
    if (started >= perSweep) return
    if (
      !agentBranch.test(pr.head?.ref ?? '') ||
      pr.head.repo?.full_name?.toLowerCase() !== policy.repository.toLowerCase()
    )
      continue
    if (sideHolding(p, String(pr.html_url))) continue
    const task = p.rows(
      `select t.* from consultation_pr_targets x join tasks t on t.id=x.task where x.url=? and x.opened=1 order by x.rowid limit 1`,
      String(pr.html_url).toLowerCase(),
    )[0]
    if (!task || backlogOwns(p, task.id)) continue
    const member = steward(p, task.owner)
    if (!member) continue
    const watch = p.rows(
      `select w.*,f.watch followed,f.consent,f.nudged,f.held,exists(select 1 from active_agents where id=w.member) present from github_watches w
        left join pr_finish_watches f on f.watch=w.id where w.url=? collate nocase and w.status!='consolidated'
        order by (w.status='watching') desc,w.checked desc limit 1`,
      pr.html_url,
    )[0]
    // A watch someone paused or stopped stays that way. One whose watcher left moves to the lead.
    if (watch && watch.status !== 'watching' && watch.present) continue
    if (!watch || !watch.followed || watch.status !== 'watching') {
      try {
        await finishPublished(p, member, task, pr.html_url, signal, [], lookup, now)
        started++
      } catch (error) {
        signal.throwIfAborted()
        console.error('Could not follow ' + pr.html_url + ':', error instanceof Error ? error.message : error)
      }
      continue
    }
    if (!watch.consent && !watch.held && !inTheWay(watch) && (await lands(p, watch, task, signal, true)))
      p.tx(() => startMerge(p, watch))
    const busy = p.rows(
      `select 1 from tasks t where t.state in ('queued','running','waiting_for_teammate') and (t.id=? or t.id=(select task from watch_care where watch=?)
        or t.id in (select task from issue_batch_reviews where watch=?))`,
      task.id,
      watch.id,
      watch.id,
    ).length
    if (now - Date.parse(pr.updated_at) >= idleMs && watch.nudged !== pr.head.sha && !busy) {
      const wanted = !watch.held && (await lands(p, watch, task, signal, true))
      p.tx(() => {
        p.run(
          'update pr_finish_watches set nudged=?,finisher=? where watch=?',
          pr.head.sha,
          wake(p, member, pr, wanted, now),
          watch.id,
        )
      })
      started++
    }
  }
}

const sweeping = new WeakSet<Pack>()
const swept = new WeakMap<Pack, number>()
export function dispatchFinishSweep(p: Pack, now = Date.now()) {
  if (sweeping.has(p) || now - (swept.get(p) ?? 0) < finishSweepMs || !finishPolicy(p)) return
  sweeping.add(p)
  swept.set(p, now)
  void sweepOpenPulls(p, AbortSignal.timeout(60000))
    .catch((error) => console.error('Open pull request sweep:', error instanceof Error ? error.message : error))
    .finally(() => sweeping.delete(p))
}
