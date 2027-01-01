import type { Pack } from '../store.ts'
import type { Principal, Row } from './contracts.ts'
import { githubItemLink } from './evidence-url.ts'
import { movedSince, pinnedRevision, pinRevision } from './read-pins.ts'

const oid = /^[0-9a-f]{40}$/
/** Heads are in the order this job saw them, so an earlier one is known to be old. */
type Seen = { number: number; heads: string[]; open: boolean; fork: boolean }

const subject = (repo: string) => 'pull-heads/' + repo.toLowerCase()
const seenPulls = (p: Pack, c: Principal, repo: string): Seen[] =>
  JSON.parse(pinnedRevision(p, c, subject(repo)) ?? '[]')

/** Notes the head of a pull request that this job just read. */
export function notePullHead(p: Pack, c: Principal, repo: string, now: Omit<Seen, 'heads'> & { head: unknown }) {
  const { head, ...rest } = now
  if (typeof head !== 'string' || !oid.test(head)) return
  const all = seenPulls(p, c, repo)
  const before = all.find(({ number }) => number === now.number)?.heads ?? []
  // A branch put back on an earlier commit has that commit as its newest head again.
  const heads = [...before.filter((one) => one !== head), head].slice(-20)
  const others = all.filter(({ number }) => number !== now.number).slice(-19)
  pinRevision(p, c, subject(repo), JSON.stringify([...others, { ...rest, heads }]))
}

/** The same for what GitHub's REST API returns for a pull request. */
export function noteRestPull(p: Pack, c: Principal, repo: string, pr: Row | undefined) {
  if (!pr || !Number.isSafeInteger(pr.number)) return
  notePullHead(p, c, repo, {
    number: pr.number,
    head: pr.head?.sha,
    open: pr.state === 'open',
    fork: pr.head?.repo?.full_name?.toLowerCase() !== pr.base?.repo?.full_name?.toLowerCase(),
  })
}

/**
 * Open pull requests GitHub lists on a run or a check, each with its head now. GitHub lists none for a fork. A fork's own
 * runs can list pull requests of the original repository, and those stay out.
 */
function listedPulls(owner: Row | undefined): { number: number; head: string }[] {
  if (typeof owner?.url !== 'string' || !Array.isArray(owner.pull_requests)) return []
  const home = owner.url.split('/').slice(0, 6).join('/').toLowerCase()
  return owner.pull_requests.flatMap((pr: Row) =>
    Number.isSafeInteger(pr?.number) &&
    oid.test(pr.head?.sha ?? '') &&
    String(pr.url).toLowerCase() === `${home}/pulls/${pr.number}`
      ? [{ number: pr.number, head: pr.head.sha }]
      : [],
  )
}

/**
 * Says which pull requests have a newer head than the commit a job, check or log ran on. Silent when that is not known.
 * It asks GitHub at most once, and not at all when this job has already seen the newer head.
 */
export async function movedPulls(
  p: Pack,
  c: Principal,
  api: (endpoint: string) => Promise<any>,
  repo: string,
  /** `check` is a check report GitHub already returned. Otherwise `run` is the run to look up. */
  read: { revision: string; run?: number; check?: Row },
  signal: AbortSignal,
) {
  const { revision } = read
  const ask = async (endpoint: string): Promise<Row | undefined> => {
    try {
      return await api(endpoint)
    } catch {
      signal.throwIfAborted()
    }
  }
  const assigned = githubItemLink(c.care?.url)
  if (assigned?.repo === repo.toLowerCase()) {
    const now = (await ask('pulls/' + assigned.number))?.head?.sha
    return oid.test(now ?? '') && now !== revision ? movedSince('The assigned pull request', revision, now) : undefined
  }
  const say = (pulls: { number: number; head: string }[]) =>
    pulls.map(({ number, head }) => movedSince('Pull request #' + number, revision, head)).join(' ') || undefined

  const seen = seenPulls(p, c, repo)
  const mine = seen.filter(({ heads, open }) => open && heads.includes(revision))
  const known = mine.filter(({ heads }) => heads.at(-1) !== revision)
  if (known.length) return say(known.map(({ number, heads }) => ({ number, head: heads.at(-1)! })))

  const fork = read.check ? undefined : mine.findLast((one) => one.fork)
  if (fork) {
    const pr = await ask('pulls/' + fork.number)
    noteRestPull(p, c, repo, pr)
    const head = pr?.head?.sha
    return pr?.state === 'open' && oid.test(head ?? '') && head !== revision
      ? say([{ number: fork.number, head }])
      : undefined
  }
  const listed = listedPulls(read.check ?? (read.run ? await ask('actions/runs/' + read.run) : undefined))
  const moved = listed.filter(({ number, head }) => {
    if (head === revision) return false
    // GitHub's list can lag behind a push. A head this job saw before this commit is not a newer one.
    const heads = mine.find((one) => one.number === number)?.heads
    return !heads?.includes(head)
  })
  for (const { number, head } of moved) {
    notePullHead(p, c, repo, { number, head: revision, open: true, fork: false })
    notePullHead(p, c, repo, { number, head, open: true, fork: false })
  }
  return say(moved)
}
