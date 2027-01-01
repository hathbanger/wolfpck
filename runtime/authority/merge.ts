import type { Pack } from '../store.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { mergeIsOwners, mergesStoppedSince } from '../taught-stops.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import { decide, recordDecision, recordEvidence, saidDigest, storedDecision, type Decision } from './decide.ts'
import { leadOf, ownerRequest } from './owner-request.ts'
import { decisionLifetime, type OwnerSaid, type ProposedAction, type WaitsFor } from './reader.ts'

export type MergeApprovalGate = 'required-checks-and-reviews' | 'checks-pass' | 'reviewed' | 'checks-pass-and-reviewed'
export type PullTarget = { repo: string; number: number; base: string; head: string; title: string }
export type Request = NonNullable<ReturnType<typeof ownerRequest>>

export const mergeAnswer = 'Merge'
export const notNowAnswer = 'Not now'

export function mergeGate(waits: readonly WaitsFor[]): MergeApprovalGate {
  const checks = waits.includes('checks')
  const review = waits.includes('review')
  if (checks && review) return 'checks-pass-and-reviewed'
  return checks ? 'checks-pass' : review ? 'reviewed' : 'required-checks-and-reviews'
}

export const stricterGate = (a: MergeApprovalGate, b: MergeApprovalGate) => {
  const has = (word: 'checks' | 'reviewed') => [a, b].some((gate) => gate.startsWith(word) || gate.endsWith(word))
  const checks = [a, b].some((gate) => gate.startsWith('checks-pass'))
  return mergeGate([...(checks ? (['checks'] as const) : []), ...(has('reviewed') ? (['review'] as const) : [])])
}

function pullFacts(p: Pack, root: string, target: PullTarget) {
  const url = `https://github.com/${target.repo}/pull/${target.number}`
  return {
    repository: target.repo,
    pull_request: target.number,
    target_branch: target.base,
    head_commit: target.head,
    title: scrub(target.title).slice(0, 160),
    opened_for_this_request:
      p.rows(
        `select 1 from consultation_pr_targets x join tasks t on t.id=x.task
          where t.root=? and x.opened=1 and x.url=? collate nocase`,
        root,
        url,
      ).length > 0,
  }
}

type Named = Pick<PullTarget, 'repo' | 'number' | 'base'>
export const summaries = {
  merge: ({ repo, number, base }: Named) =>
    `Merge pull request #${number} in ${repo} into ${base}. ` +
    'If their words may only be asking whether it can or should be merged, the decision is unclear',
  land: ({ repo, number, base }: Named) =>
    `Let pull request #${number} in ${repo} merge into ${base} once it is finished. This person chose to have finished pull requests land by themselves, ` +
    'so asking for the change it makes counts as approval, and so does reporting the problem it fixes. ' +
    'A change worded as a polite question, a wish or a need is still a request for it. ' +
    'A question that wants an answer, a thought or a request to only look into something is not. Asking to see it first, to leave it open or as a draft, or to wait for anything holds it. ' +
    'They may also keep the decision to land for themselves. If any remark could mean that, even one that could be read another way, the decision is unclear, because landing it cannot be taken back while waiting can. ' +
    'Asking for a pull request to be opened only says how to deliver the work, so it is not such a remark. Neither is asking how it is going, thanking the agent or saying yes',
}

export const mergeAction = (p: Pack, root: string, target: PullTarget): ProposedAction => ({
  kind: 'merge',
  summary: summaries.merge(target),
  facts: pullFacts(p, root, target),
})

/** The owner turned on automatic landing for this repository, so their request for the change is what counts. */
export const landAction = (p: Pack, root: string, target: PullTarget): ProposedAction => ({
  kind: 'land',
  summary: summaries.land(target),
  facts: pullFacts(p, root, target),
})

export type MergeAuthority =
  | { state: 'approved'; event: string; expires: number; gate: MergeApprovalGate; head?: string }
  | { state: 'held'; quote?: string; lead?: string }
  | { state: 'elsewhere' }
  | { state: 'finish_first'; condition: string; decision: Decision }
  | { state: 'ask'; why: string; condition?: string }
  | { state: 'changed' }

export const mergeCards = (p: Pack, root: string, target: PullTarget) =>
  p.rows(
    `select c.*,json_extract(c.scope,'$.merge.head') head,json_extract(c.scope,'$.merge.base') base,
      e.id event,e.at answered,json_extract(c.answer,'$.lesson') lesson from cards c join tasks t on t.id=c.task
      left join events e on e.task=c.task and e.author='owner' and json_extract(e.body,'$.request')=c.id
        and not exists(select 1 from hidden_messages where event=e.id) where (t.root=?1 or t.root in
          (select s.root from side_sessions s join tasks o on o.id=s.origin where o.root=?1)) and c.kind='input'
      and json_extract(c.scope,'$.merge.repo')=?2 and json_extract(c.scope,'$.merge.number')=?3 order by c.rowid desc`,
    root,
    target.repo,
    target.number,
  )

// A button names the exact pull request, branch and commit, so pressing it needs no reading.
function pressed(p: Pack, request: Request, action: ProposedAction, target: PullTarget): Decision | undefined {
  const last = request.said.findLast(
    (one) => !['a teammate passing the work on', 'the job Wolfpack opened'].includes(one.limitsOnly ?? ''),
  )
  const card = last && !last.limitsOnly && mergeCards(p, request.lead.root, target).find((one) => one.event === last.id)
  if (!card || card.state !== 'submitted' || !cardCommits(card).includes(target.head) || card.base !== target.base)
    return
  const answer = JSON.parse(card.answer ?? '{}').answer
  if (answer !== last.text || ![mergeAnswer, notNowAnswer].includes(answer)) return
  if (answer === mergeAnswer && card.answered + decisionLifetime <= Date.now()) return
  const decision = answer === mergeAnswer ? 'approved' : 'held'
  return recordDecision(
    p,
    { root: request.lead.root, member: request.lead.owner, task: request.lead.id },
    request.said,
    action,
    { decision, quote: answer, waits_for: [], condition: '' },
    'button',
    last,
  )
}

/**
 * A lesson pressed Merge on the card for this exact commit. Unlike the owner's own press it says nothing about what they
 * wrote, so it only counts once those words have been read and hold nothing back. It is worked out on every use and never
 * saved, so taking back the lesson or its answer also ends this approval.
 */
function taughtPress(p: Pack, request: Request, target: PullTarget, read: Decision): Decision {
  const open = read.decision === 'not_asked' || (!!read.expired && !read.waits_for.length)
  if (!open || read.unread || !request.taught.length || mergeIsOwners(p, target.repo, target.number)) return read
  const one = request.taught.findLast(({ id, text, at = 0 }) =>
    mergeCards(p, request.lead.root, target).some(
      (card) =>
        card.event === id &&
        text === mergeAnswer &&
        card.state === 'submitted' &&
        card.base === target.base &&
        cardCommits(card).includes(target.head) &&
        at + decisionLifetime > Date.now() &&
        !mergesStoppedSince(p, at),
    ),
  )
  if (!one) return read
  return {
    decision: 'approved',
    quote: mergeAnswer,
    quoted: one.id,
    waits_for: [],
    condition: '',
    expires: one.at! + decisionLifetime,
    source: 'button',
  }
}

// A bare number belongs to the repository the Pack worked in when the owner wrote it. A link names its own.
function otherRepository(p: Pack, request: Request, event: string, repo: string) {
  const origin = p.rows('select repository from merge_owner_repositories where event=?', event)[0]?.repository
  if (!origin || origin === repo) return false
  return !request.said.some(
    (one) =>
      !one.limitsOnly &&
      [one.selected ?? '', ...one.text.split(/[\s<>()"'`]+/)].some(
        (word) => githubItemLink(word.replace(/[.,!?;:]+$/, ''))?.repo === repo,
      ),
  )
}

const commit = /\b[a-f0-9]{7,40}\b/gi

/** Whether the owner wrote a full commit id, and whether it is this one. */
export function namedCommit(said: readonly OwnerSaid[], head: string) {
  const named = said.flatMap((one) =>
    one.limitsOnly ? [] : [...one.text.matchAll(/\b[a-f0-9]{40}\b/gi)].map(([word]) => word.toLowerCase()),
  )
  return named.length ? (named.includes(head) ? 'this' : 'another') : undefined
}

// A commit named on the card they answered. Links and ids are not commits.
const shownCommits = /(?<![\w/.-])(?=[a-f]*\d)(?=\d*[a-f])[a-f\d]{7,40}(?![\w/-])/gi
function cardCommit(request: Request, event: string | undefined, head: string) {
  const asked = request.said.find((one) => one.id === event)?.asked
  if (!asked) return
  const text = [asked.question, asked.context, asked.nextStep, ...(asked.options ?? [])].join('\n')
  const named = [...text.matchAll(shownCommits)].map(([word]) => word.toLowerCase())
  return named.length ? (named.some((word) => head.startsWith(word)) ? 'this' : 'another') : undefined
}

/** The commits an answered card covers: its own, and later ones proven to add nothing but the base branch. */
export const cardCommits = (card: Row): string[] => [
  String(card.head),
  ...(JSON.parse(card.scope).merge?.carried ?? []).map(String),
]

/**
 * Lets an approval given on a merge card cover a later commit. Only call it with proof that the commit adds nothing but
 * the base branch. What was read or pressed stays as it was, its age included, so no model is asked.
 */
export function carryApproval(p: Pack, task: Row, card: Row, target: PullTarget) {
  p.run(
    "update cards set scope=json_set(scope,'$.merge.carried',json(?)) where id=?",
    JSON.stringify([...cardCommits(card).slice(1), target.head]),
    card.id,
  )
  const request = ownerRequest(p, task, about(target))
  if (!request) return
  const { root, owner } = request.lead
  const before = p.rows(
    `select * from owner_decisions where root=? and kind='merge' and decision='approved' and quoted=? and digest=?
      and json_extract(action,'$.facts.repository')=? and json_extract(action,'$.facts.pull_request')=?
      and json_extract(action,'$.facts.target_branch')=? and json_extract(action,'$.facts.head_commit') in (select value from json_each(?))
      order by at desc,rowid desc limit 1`,
    ...[root, card.event, saidDigest(request.said), target.repo, target.number, target.base],
    JSON.stringify(cardCommits(card)),
  )[0]
  const quoted = request.said.find((one) => one.id === card.event)
  // New words from the owner get a reading of their own.
  if (!before || !quoted) return
  const { decision, quote, condition, source, evidence } = before
  const verdict = { decision, quote, condition, waits_for: JSON.parse(before.waits_for) }
  const scope = { root, member: owner, task: task.id }
  const carried = recordDecision(p, scope, request.said, mergeAction(p, root, target), verdict, source, quoted)
  if (evidence) recordEvidence(p, carried, evidence)
}

/** A commit the owner approved by name or on a card. Any other approval follows the pull request to new commits. */
function pinnedHead(p: Pack, request: Request, decision: Decision, target: PullTarget) {
  const card = mergeCards(p, request.lead.root, target).find((one) => one.event === decision.quoted)
  if (card) return cardCommits(card).find((one) => one === target.head) ?? String(card.head)
  if (cardCommit(request, decision.quoted, target.head) === 'this') return target.head
  const named = request.said.some(
    (one) =>
      !one.limitsOnly && [...one.text.matchAll(commit)].some(([word]) => target.head.startsWith(word.toLowerCase())),
  )
  return named ? target.head : undefined
}

function outcome(p: Pack, task: Row, request: Request, decision: Decision, target: PullTarget): MergeAuthority {
  if (decision.unread === 'changed') return { state: 'changed' }
  if (decision.decision === 'held') {
    // Only the agent the owner wrote to sees their words, and never words from another chat.
    const from = request.said.findLast(
      (one) => one.limitsOnly !== 'in another chat' && decision.quote && one.text.includes(decision.quote),
    )
    // The words of a teammate who passed the work on are that teammate's, not the owner's.
    const theirs = request.said.some(
      (one) => one.limitsOnly !== from?.limitsOnly && decision.quote && one.text.includes(decision.quote),
    )
    if (from?.limitsOnly === 'a teammate passing the work on' && !theirs)
      return { state: 'held', lead: leadOf(p, from.id) }
    return { state: 'held', quote: from && request.lead.id === task.id ? decision.quote : undefined }
  }
  if (decision.decision !== 'approved' || !decision.quoted)
    return {
      state: 'ask',
      why:
        decision.unread === 'unavailable'
          ? 'Wolfpack could not check your messages for an approval just now.'
          : decision.expired
            ? 'You approved this merge more than a day ago, so it needs a fresh yes.'
            : decision.decision === 'not_asked'
              ? 'You have not asked for this merge in this request.'
              : 'Wolfpack could not tell from your messages whether you want this merged now.',
    }
  if (otherRepository(p, request, decision.quoted, target.repo)) return { state: 'elsewhere' }
  if (decision.waits_for.includes('something_else'))
    return {
      state: 'ask',
      why: 'You asked for this merge, with a condition Wolfpack cannot check.',
      condition: decision.condition,
    }
  const head = pinnedHead(p, request, decision, target)
  const onCard = mergeCards(p, request.lead.root, target).some(
    (one) => one.event === decision.quoted && cardCommits(one).includes(target.head),
  )
  if (
    (head && head !== target.head) ||
    namedCommit(request.said, target.head) === 'another' ||
    (cardCommit(request, decision.quoted, target.head) === 'another' && !onCard)
  )
    return { state: 'ask', why: 'This pull request is not at the commit you approved.' }
  if (decision.waits_for.includes('their_other_requests') && !decision.evidence)
    return { state: 'finish_first', condition: decision.condition, decision }
  return {
    state: 'approved',
    event: decision.quoted,
    expires: decision.expires,
    gate: mergeGate(decision.waits_for),
    head,
  }
}

const about = (target: PullTarget) => ({ about: target.number })

/** Reads the owner's current words for this exact pull request. Undefined means no owner request leads to this job. */
export async function mergeAuthority(p: Pack, task: Row, target: PullTarget, signal: AbortSignal, unattended = false) {
  const request = ownerRequest(p, task, about(target))
  if (!request || request.readOnly) return
  const { root, owner } = request.lead
  const action = mergeAction(p, root, target)
  const scope = { root, member: owner, task: task.id }
  const read =
    pressed(p, request, action, target) ??
    (await decide(
      p,
      {
        scope,
        action,
        unattended,
        said: () => {
          const now = ownerRequest(p, task, about(target))
          return now?.readOnly ? undefined : now?.said
        },
      },
      signal,
    ))
  const decision = taughtPress(p, request, target, read)
  carryEvidence(p, request, action, decision)
  return { request, authority: outcome(p, task, request, decision, target) }
}

/** The same answer from the record alone. Undefined when these words have not been read yet. */
export function recordedMergeAuthority(p: Pack, task: Row, target: PullTarget) {
  const request = ownerRequest(p, task, about(target))
  if (!request || request.readOnly) return
  const read = storedDecision(p, request.lead.root, request.said, mergeAction(p, request.lead.root, target))
  return read && outcome(p, task, request, taughtPress(p, request, target, read), target)
}

/**
 * The owner's words behind a merge, when they may put a condition on it. `request` is missing when those words cannot be
 * found or still have to be read, so the merge has to wait. Undefined means they were read and hold no condition.
 */
export function conditionalMerge(
  p: Pack,
  task: Row,
  target: PullTarget,
  from: 'approval' | 'landing' | 'batch',
): { request?: undefined } | { request: Request; action: ProposedAction } | undefined {
  const request = ownerRequest(p, task, from === 'approval' ? about(target) : landing(target))
  if (!request) return {}
  const { root } = request.lead
  const action = from === 'approval' ? mergeAction(p, root, target) : landAction(p, root, target)
  // Starting a batch approves its merges, so nothing has read what the owner made them wait for.
  if (from === 'batch') return { request, action }
  const decision = storedDecision(p, root, request.said, action)
  if (!decision) return {}
  return decision.decision === 'approved' && decision.waits_for.length ? { request, action } : undefined
}

/** Whether the newest reading for this pull request approved it only on a condition. It never calls a model. */
export function approvedOnCondition(p: Pack, repo: string, number: number) {
  const row = p.rows(
    `select decision,waits_for,condition from owner_decisions where kind in ('merge','land')
      and json_extract(action,'$.facts.repository')=? and json_extract(action,'$.facts.pull_request')=?
      order by at desc,rowid desc limit 1`,
    repo.toLowerCase(),
    number,
  )[0]
  return row?.decision === 'approved' && row.waits_for !== '[]' ? String(row.condition || 'a condition') : undefined
}

// Work the owner wanted first stays done when they later write about something else in another chat, or the pull
// request gets a new commit. New words in this request need a new look.
function carryEvidence(p: Pack, request: Request, action: ProposedAction, decision: Decision) {
  if (decision.evidence || !decision.quoted || !decision.waits_for.includes('their_other_requests')) return
  const own = (said: readonly OwnerSaid[]) => said.filter((one) => !one.limitsOnly).map((one) => one.id)
  const earlier = p.rows(
    `select evidence,messages from owner_decisions where root=? and kind=? and decision='approved' and evidence is not null
      and quoted=? and cast(json_extract(action,'$.facts.pull_request') as text)=? and json_extract(action,'$.facts.repository')=?
      order by at desc limit 1`,
    request.lead.root,
    action.kind,
    decision.quoted,
    String(action.facts.pull_request),
    String(action.facts.repository),
  )[0]
  if (!earlier || own(request.said).some((id) => !JSON.parse(earlier.messages).includes(id))) return
  recordEvidence(p, decision, earlier.evidence)
  decision.evidence = earlier.evidence
}

export function stateFinished(p: Pack, decision: Decision, note: string) {
  recordEvidence(p, decision, scrub(note).slice(0, 1000))
}

// Handing over a stuck assignment is the owner's own act, even though the brief quotes agents.
const landing = (target: { number: number }) => ({ about: target.number, handedOver: true })

export type Landing = { lands: true; gate: MergeApprovalGate } | { lands: false; why: string }
const theirs = 'Merging this is your decision.'

function landed(decision: Decision | undefined): Landing {
  if (decision?.unread === 'unavailable')
    return { lands: false, why: 'Wolfpack can’t check what you asked for right now. It will try again by itself' }
  if (!decision || decision.unread) return { lands: false, why: 'Reading what you asked for before this merges' }
  if (decision.decision === 'held') return { lands: false, why: theirs + ' You asked to hold it or see it first' }
  if (decision.decision !== 'approved')
    return { lands: false, why: theirs + ' Your request doesn’t clearly ask for it to land' }
  const other = decision.waits_for.some((wait) => wait === 'something_else' || wait === 'their_other_requests')
  if (other) return { lands: false, why: theirs + ' You asked for something else to happen first' }
  return { lands: true, gate: mergeGate(decision.waits_for) }
}

/** Whether a finished pull request may merge by itself, from the request that asked for the change. */
export async function landAuthority(
  p: Pack,
  task: Row,
  target: PullTarget,
  signal: AbortSignal,
  unattended = false,
): Promise<Landing> {
  const request = ownerRequest(p, task, landing(target))
  if (!request || request.readOnly || !request.opened)
    return { lands: false, why: theirs + ' You did not ask for this change' }
  const { root, owner } = request.lead
  return landed(
    await decide(
      p,
      {
        scope: { root, member: owner, task: task.id },
        action: landAction(p, root, target),
        unattended,
        said: () => {
          const now = ownerRequest(p, task, landing(target))
          return now?.readOnly ? undefined : now?.said
        },
      },
      signal,
    ),
  )
}

/** The same answer from the record alone. Without a commit, any commit of this pull request that was read counts. */
export function recordedLanding(p: Pack, task: Row, target: PullTarget | { repo: string; number: number }) {
  const request = ownerRequest(p, task, landing(target))
  if (!request || request.readOnly || !request.opened) return false
  const { root } = request.lead
  if ('head' in target) return landed(storedDecision(p, root, request.said, landAction(p, root, target))).lands
  return p
    .rows(
      "select action from owner_decisions where root=? and kind='land' and digest=?",
      root,
      saidDigest(request.said),
    )
    .map(({ action }) => JSON.parse(action) as ProposedAction)
    .some(
      (action) =>
        action.facts.repository === target.repo &&
        action.facts.pull_request === target.number &&
        landed(storedDecision(p, root, request.said, action)).lands,
    )
}

/** Why a finished pull request was left for the owner, from the newest reading of it. It never calls a model. */
export function landingLeftOpen(p: Pack, repo: string, number: number) {
  const row = p.rows(
    `select decision,waits_for from owner_decisions where kind='land' and json_extract(action,'$.facts.repository')=?
      and json_extract(action,'$.facts.pull_request')=? order by at desc,rowid desc limit 1`,
    repo.toLowerCase(),
    number,
  )[0]
  if (!row) return 'Wolfpack will check whether you asked for this once it is ready'
  const landing = landed({ ...row, waits_for: JSON.parse(row.waits_for) } as Decision)
  return landing.lands ? undefined : landing.why
}

/** Tells an agent which merges the owner has already approved. It says nothing unless a reading is on record. */
export function approvedMergeGuidance(p: Pack, task: Row) {
  const names = p
    .rows(
      `select distinct action from owner_decisions where root=? and kind='merge' and decision='approved' and expires>?`,
      task.root,
      Date.now(),
    )
    .flatMap(({ action }) => {
      const { facts } = JSON.parse(action) as ProposedAction
      const target: PullTarget = {
        repo: String(facts.repository),
        number: Number(facts.pull_request),
        base: String(facts.target_branch),
        head: String(facts.head_commit),
        title: String(facts.title),
      }
      return recordedMergeAuthority(p, task, target)?.state === 'approved'
        ? [`https://github.com/${target.repo}/pull/${target.number} into ${target.base}`]
        : []
    })
  return names.length
    ? '\nThe owner has already approved merging ' +
        [...new Set(names)].join(', ') +
        '. Wolfpack read this in their messages. Do not ask them again. Call github.watch with action=merge_when_ready and the exact PR as target. It still waits for required checks and reviews. This does not cover a deploy, a release or a different pull request.'
    : ''
}
