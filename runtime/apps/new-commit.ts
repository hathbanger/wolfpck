import { randomUUID } from 'node:crypto'
import { mergeCard, refuseSecondCard } from '../authority/ask.ts'
import { cardCommits, carryApproval, mergeCards, namedCommit, type PullTarget } from '../authority/merge.ts'
import { ownerRequest } from '../authority/owner-request.ts'
import type { Pack } from '../store.ts'
import { scrub, type Row } from '../toolkit/contracts.ts'
import { carriesOver } from './carried-commit.ts'
import { declinedOnCard } from './named-condition.ts'
import { finishTarget } from './pr-finish.ts'
import { requiredEntries, requirementMet, type RequiredChecks } from './required-checks.ts'
import { savedMergeApproval, savedMergeApprovalHold } from './saved-merge-approval.ts'

type Api = (path: string) => Promise<any>
type Evidence = { pr: Row; requiredChecks?: RequiredChecks }
type Moved = { card: Row; task: Row; target: PullTarget; consent: string }

const stampOf = (consent: string, head: string) => `new-commit:${consent}:${head}`
const unprovenStamp = (consent: string, head: string) => `new-commit-unproven:${consent}:${head}`
const patience = 60 * 60_000

/** An approval still in force that the owner gave on a card for an earlier commit of this pull request. */
export function movedPastCard(p: Pack, w: Row, state: Row): Moved | undefined {
  const policy = p.rows('select * from watch_merge where watch=?', w.id)[0]
  const approval = policy && savedMergeApproval(p, w.id, policy.consent)
  if (!approval || policy.base !== state.baseBranch || savedMergeApprovalHold(p, w, policy.base, approval)) return
  if (declinedOnCard(p, w, policy.consent)) return
  const task = p.rows('select * from tasks where id=?', approval.task)[0]
  const target = finishTarget(w, state)
  const card = task && mergeCards(p, task.root, target).find((one) => one.event === approval.owner_event)
  if (!card || card.state !== 'submitted' || card.base !== target.base || cardCommits(card).includes(target.head))
    return
  return { card, task, target, consent: policy.consent }
}

const asked = (p: Pack, w: Row, { consent, target, task }: Moved) =>
  p.rows('select task from watch_events where watch=? and stamp=?', w.id, stampOf(consent, target.head))[0]?.task ||
  mergeCards(p, task.root, target).some(
    (one) => one.head === target.head && one.base === target.base && one.state !== 'cancelled',
  )

/** While this is true the merge check deals with the new commit, so an agent has nothing to ask the owner. */
export const newCommitPending = (p: Pack, w: Row, state: Row) => {
  const moved = movedPastCard(p, w, state)
  return !!moved && !asked(p, w, moved)
}

/** Undefined while GitHub cannot say. After an hour of that the owner is asked, as for any other commit. */
async function onlyTheBase(p: Pack, w: Row, moved: Moved, api: Api, signal: AbortSignal, carries: typeof carriesOver) {
  const { card, task, target, consent } = moved
  const request = ownerRequest(p, task, { about: target.number })
  // The owner wrote out which commit they mean, so no other one is covered.
  if (!request || namedCommit(request.said, target.head) === 'another') return false
  const known = p.rows('select 1 from watch_events where watch=? and stamp=?', w.id, stampOf(consent, target.head))
  if (known.length) return false
  try {
    return await carries(target.repo, target.base, cardCommits(card), target.head, api, signal)
  } catch (error) {
    signal.throwIfAborted()
    console.error(`New commit on ${w.url}:`, error instanceof Error ? error.message : error)
    const stamp = unprovenStamp(consent, target.head)
    const detail = 'Wolfpack could not compare the new commit with the approved one'
    p.run('insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)', w.id, stamp, detail, Date.now())
    const { at } = p.one('select at from watch_events where watch=? and stamp=?', w.id, stamp)
    return Date.now() - at < patience ? undefined : false
  }
}

/**
 * Deals with a commit the owner's card did not name. When it only brings in the base branch the approval covers it.
 * Any other one is the owner's to decide, on one card, once its required checks are green. Returns why the merge waits.
 */
export async function newCommitHold(
  p: Pack,
  w: Row,
  state: Row,
  tools: {
    api: () => Promise<Api>
    evidence: () => Promise<Evidence>
    guard: () => void
    carries?: typeof carriesOver
  },
  signal: AbortSignal,
) {
  const moved = movedPastCard(p, w, state)
  if (!moved) return
  const { target, card } = moved
  const at = target.head.slice(0, 12)
  const waits = `You approved ${String(card.head).slice(0, 12)} · the pull request is now at ${at}`
  if (asked(p, w, moved)) return `${waits} · Wolfpack asked you about it`
  const api = await tools.api()
  const only = await onlyTheBase(p, w, moved, api, signal, tools.carries ?? carriesOver)
  tools.guard()
  if (only === undefined) return `${waits} · checking what changed`
  if (only)
    return p.tx(() => {
      // Nothing may have changed while the commits were compared.
      const now = movedPastCard(p, w, state)
      if (now?.card.id !== card.id || now?.consent !== moved.consent) return 'Merge approval changed · checking again'
      const covered = JSON.stringify(cardCommits(now.card))
      carryApproval(p, now.task, now.card, target)
      p.run(
        `update watch_merge_requests set head=? where watch=? and consent=? and head in (select value from json_each(?))`,
        target.head,
        w.id,
        moved.consent,
        covered,
      )
    })
  const detail = 'The new commit holds more than the base branch'
  p.run(
    'insert or ignore into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
    w.id,
    stampOf(moved.consent, target.head),
    detail,
    Date.now(),
  )
  const { pr, requiredChecks: required } = await tools.evidence()
  const current = pr.id === state.providerId && pr.headRefOid === state.head && pr.baseRefName === target.base
  const green =
    required?.complete &&
    required.head === state.head &&
    required.base === target.base &&
    requiredEntries(required).every(requirementMet)
  if (!current || !green) return `${waits} · Wolfpack asks you once its required checks pass`
  const changed = await whatChanged(api, target, String(card.head)).catch(() => {
    signal.throwIfAborted()
    return `Wolfpack could not list what changed. [Compare them on GitHub](https://github.com/${target.repo}/compare/${card.head}...${target.head}).`
  })
  tools.guard()
  askAgain(p, w, moved, `You approved ${String(card.head).slice(0, 12)}. New commits came in since then.\n\n${changed}`)
  return `${waits} · Wolfpack asked you about it`
}

/** Work the owner wanted first may have been checked on an earlier commit than the one that merges. Say so. */
export function checkedEarlier(p: Pack, w: Row, state: Row) {
  const policy = p.rows('select consent from watch_merge where watch=?', w.id)[0]
  const approval = policy && savedMergeApproval(p, w.id, policy.consent)
  const task = approval && p.rows('select * from tasks where id=?', approval.task)[0]
  const target = finishTarget(w, state)
  const card = task && mergeCards(p, task.root, target).find((one) => one.event === approval.owner_event)
  if (!card || card.head === target.head || !cardCommits(card).includes(target.head)) return
  const noted = p.rows(
    `select json_extract(action,'$.facts.head_commit') head from owner_decisions where kind='merge' and decision='approved'
      and quoted=? and evidence is not null and json_extract(action,'$.facts.pull_request')=? order by at,rowid`,
    approval.owner_event,
    target.number,
  )[0]
  if (!noted || noted.head === target.head) return
  return `What you wanted done first was checked at ${String(noted.head).slice(0, 12)}; only ${target.base} came in since`
}

const plain = (text: unknown, limit: number) =>
  scrub(String(text))
    .replace(/[\s`[\]<>]+/g, ' ')
    .trim()
    .slice(0, limit)
const some = (names: string[], more: boolean) =>
  names
    .slice(0, 10)
    .map((name) => '- ' + name)
    .join('\n') +
  (names.length > 10
    ? `\n- and ${names.length - 10}${more ? ' or more' : ''} others`
    : more
      ? '\n- and maybe others'
      : '')

/** The pull request's own new commits, and the files whose change in it is not the one the owner approved. */
export async function whatChanged(api: Api, target: PullTarget, approved: string) {
  const base = encodeURIComponent(target.base)
  const [before, after, since] = await Promise.all([
    api(`compare/${base}...${approved}?per_page=100`),
    api(`compare/${base}...${target.head}?per_page=100`),
    api(`compare/${approved}...${target.head}?per_page=100`),
  ])
  const added = new Set(since.commits.map((one: Row) => one.sha))
  const commits = after.commits.filter((one: Row) => added.has(one.sha))
  // Line numbers move when the base branch does.
  const change = (file: Row) => [file.status, file.patch?.replace(/^@@[^@]*@@.*$/gm, '@@') ?? file.sha].join('\n')
  const read = (side: Row) =>
    new Map<string, string>(side.files.map((file: Row) => [String(file.filename), change(file)]))
  const [old, now] = [read(before), read(after)]
  const files = [...new Set([...now.keys(), ...old.keys()])].filter((name) => old.get(name) !== now.get(name))
  const cut = [after, since].some((side) => side.total_commits > side.commits.length)
  const long = [before, after].some((side) => side.files.length >= 300)
  return [
    commits.length
      ? 'Commits:\n' +
        some(
          commits.map((one: Row) => plain(String(one.commit?.message).split('\n')[0], 100)),
          cut,
        )
      : 'No commit was added that GitHub can list.',
    files.length
      ? 'Files:\n' +
        some(
          files.map((name) => plain(name, 160)),
          long,
        )
      : 'GitHub shows the same changes to files.',
  ].join('\n\n')
}

function askAgain(p: Pack, w: Row, moved: Moved, why: string) {
  const { target, consent } = moved
  p.tx(() => {
    if (asked(p, w, moved)) return
    try {
      refuseSecondCard(p, target)
    } catch {
      return
    }
    const root = randomUUID()
    const text =
      `PR #${w.number} (${w.url}) got new commits after the owner approved it, so they have a card asking whether to merge it now. ` +
      'If they choose Merge, call github.watch with action=merge_when_ready and this URL. If not, leave it open.'
    p.run(
      'insert into roots(id,objective,context_root) values(?,?,(select root from threads where id=?))',
      root,
      text,
      w.thread,
    )
    const id = p.task(root, w.member, w.thread, text)
    p.run("update tasks set state='running' where id=?", id)
    const task = p.one('select * from tasks where id=?', id)
    mergeCard(p, task, target, why)
    p.finish(task, 'waiting_for_input')
    p.run('update watch_events set task=? where watch=? and stamp=?', id, w.id, stampOf(consent, target.head))
  })
}
