import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { whileReading } from '../toolkit/slots.ts'
import {
  agreed,
  decisionLifetime,
  quotedFrom,
  unclear,
  type OwnerSaid,
  type ProposedAction,
  type Verdict,
  type WaitsFor,
} from './reader.ts'

// Never shortened to fit. Leaving words out could leave out the one that says to wait.
const longestRequest = 150_000

export const ownerDecisionSchema = `
create table owner_decisions(
  id text primary key, root text not null, task text, kind text not null, action_key text not null, action text not null,
  digest text not null, messages text not null, decision text not null
    check(decision in ('approved','held','not_asked','unclear')),
  quote text not null, quoted text, waits_for text not null, condition text not null,
  source text not null check(source in ('reader','button')), evidence text, at integer not null, expires integer not null,
  unique(root,action_key,digest));
create index owner_decisions_root on owner_decisions(root,kind,at);`

export type Read = (said: readonly OwnerSaid[], action: ProposedAction, signal: AbortSignal) => Promise<Verdict>
export type DecisionScope = { root: string; member: string; task?: string }
export type Decision = Verdict & {
  id?: string
  /** The message that holds the quote. Only an approval always has one. */
  quoted?: string
  expires: number
  source: 'reader' | 'button'
  evidence?: string
  /** It was approved, but too long ago to act on. */
  expired?: boolean
  /** Nothing was decided: no model answered, or the messages changed while it read. */
  unread?: 'unavailable' | 'changed'
}

const readers = new WeakMap<Pack, Read>()
/** Tests supply the reading, so no suite calls a live model. */
export const useReader = (p: Pack, read: Read) => {
  readers.set(p, read)
  outages.delete(p)
}

// Pollers ask again every few minutes. While no model answers, they wait longer each time. A person or an agent who
// is waiting for the answer is never made to wait.
const outages = new WeakMap<Pack, { failures: number; until: number }>()
const longestWait = 30 * 60_000
function noteOutage(p: Pack) {
  const failures = (outages.get(p)?.failures ?? 0) + 1
  outages.set(p, { failures, until: Date.now() + Math.min(longestWait, 2 ** failures * 60_000) })
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const saidDigest = (said: readonly OwnerSaid[]) => hash(said)
export const actionKey = ({ kind, summary, facts }: ProposedAction) =>
  hash([kind, summary, Object.entries(facts).sort(([a], [b]) => (a < b ? -1 : 1))])

export async function readTwice(
  read: Read,
  said: readonly OwnerSaid[],
  action: ProposedAction,
  signal: AbortSignal,
): Promise<Verdict> {
  const [a, b] = await Promise.all([read(said, action, signal), read(said, action, signal)])
  return agreed(a, b)
}

/** The recorded decision for this exact action and these exact messages. It never calls a model. */
export function storedDecision(
  p: Pack,
  root: string,
  said: readonly OwnerSaid[],
  action: ProposedAction,
  now = Date.now(),
): Decision | undefined {
  const row = p.rows(
    'select * from owner_decisions where root=? and action_key=? and digest=?',
    root,
    actionKey(action),
    saidDigest(said),
  )[0]
  if (!row) return
  return {
    id: row.id,
    // An approval that has run out is a question again, not a refusal.
    decision: row.decision === 'approved' && row.expires <= now ? 'unclear' : row.decision,
    quote: row.quote,
    quoted: row.quoted ?? undefined,
    waits_for: JSON.parse(row.waits_for) as WaitsFor[],
    condition: row.condition,
    source: row.source,
    evidence: row.evidence ?? undefined,
    expires: row.expires,
    ...(row.decision === 'approved' && row.expires <= now && { expired: true }),
  }
}

export function recordDecision(
  p: Pack,
  scope: DecisionScope,
  said: readonly OwnerSaid[],
  action: ProposedAction,
  verdict: Verdict,
  source: Decision['source'],
  quoted = quotedFrom(verdict.quote, said),
  now = Date.now(),
): Decision {
  const id = randomUUID()
  // The approval is as old as the words that gave it. Reading them again never renews it.
  const expires = (quoted?.at ?? now) + decisionLifetime
  p.run(
    'insert or replace into owner_decisions values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,null,?,?)',
    id,
    scope.root,
    scope.task ?? null,
    action.kind,
    actionKey(action),
    JSON.stringify(action),
    saidDigest(said),
    JSON.stringify(said.map((one) => one.id)),
    verdict.decision,
    verdict.quote,
    quoted?.id ?? null,
    JSON.stringify(verdict.waits_for),
    verdict.condition,
    source,
    now,
    expires,
  )
  return { ...verdict, id, quoted: quoted?.id, expires, source }
}

export const recordEvidence = (p: Pack, decision: Decision, evidence: string) =>
  void p.run('update owner_decisions set evidence=? where id=?', evidence, decision.id ?? null)

/**
 * Reads whether these messages authorize this exact action. The caller decides whose messages count and passes a
 * function, so words that arrive while the model reads are noticed. Anything short of two matching readings of
 * unchanged messages is “unclear”, never approval.
 */
export async function decide(
  p: Pack,
  input: {
    scope: DecisionScope
    said: () => readonly OwnerSaid[] | undefined
    action: ProposedAction
    /** A poller asks, so nobody is waiting and an outage can be left alone for a while. */
    unattended?: boolean
  },
  signal: AbortSignal,
): Promise<Decision> {
  const { scope, action } = input
  const said = input.said() ?? []
  const nothing = { ...unclear, expires: 0, source: 'reader' as const }
  // Nothing here is theirs. A hold from another chat is, so that is still read.
  const others = ['a teammate passing the work on', 'the job Wolfpack opened']
  if (!said.some((one) => one.text.trim() && !others.includes(one.limitsOnly ?? '')))
    return { ...nothing, decision: 'not_asked' }
  const stored = storedDecision(p, scope.root, said, action)
  if (stored) return stored
  if (JSON.stringify(said).length > longestRequest) return nothing
  if (input.unattended && (outages.get(p)?.until ?? 0) > Date.now()) return { ...nothing, unread: 'unavailable' }
  const digest = saidDigest(said)
  let verdict: Verdict
  try {
    // Loaded on first use. The provider code reaches back to the tools that ask for these decisions.
    const read = readers.get(p) ?? (await import('./providers.ts')).packReader(p, scope)
    verdict = await whileReading(() => readTwice(read, said, action, signal))
  } catch {
    signal.throwIfAborted()
    noteOutage(p)
    return { ...nothing, unread: 'unavailable' }
  }
  outages.delete(p)
  signal.throwIfAborted()
  if (saidDigest(input.said() ?? []) !== digest) return { ...nothing, unread: 'changed' }
  const decision = recordDecision(p, scope, said, action, verdict, 'reader')
  return decision.decision === 'approved' && decision.expires <= Date.now()
    ? { ...decision, decision: 'unclear', expired: true }
    : decision
}
