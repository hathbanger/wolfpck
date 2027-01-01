import { z } from 'zod'
import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'
import { openSession, saveCase } from '../agent-therapy.ts'
import { expectationSchema } from '../therapy-schema.ts'
import { previewReview, submitReview } from './reviews.ts'
import { checkedAt, scoredJourneys } from '../verification-origin.ts'
import { verificationReads } from './evidence-points.ts'
import { ownerEvidence } from './memory-reviews.ts'
import type { CaseKind } from './sage-routing.ts'
import { workshopPack } from './workspace.ts'

export const followupDelay = 7 * 86_400_000
const actions = z.enum([
  'reproduced',
  'fixed',
  'passed',
  'rechecked',
  'failed',
  'confirmed',
  'dismissed',
  'skill',
  'evaluation',
])
type Action = z.infer<typeof actions>
type Step = { action: Action; evidence: string; at: number; target: string | null; proof: string | null }
const reference = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .refine((s) => scrub(s) === s && !/[\r\n·]|\[redacted\]/i.test(s), 'Use a short, public identifier.')
const text = z
  .string()
  .trim()
  .min(12)
  .max(400)
  .refine((s) => scrub(s) === s && !/\[redacted\]/i.test(s), 'Remove private credentials.')
const input = z
  .object({
    version: z.uuid(),
    revision: z.number().int().nonnegative(),
    action: actions,
    evidence: text.optional(),
    build: reference.optional(),
    destination: reference.optional(),
    manual: z.boolean().optional(),
    proof: z.uuid().optional(),
    prompt: text.optional(),
    expect: expectationSchema.optional(),
  })
  .strict()

// Only the owner can record observations. A model's report, a PR merge and
// elapsed time alone are not a successful retest.
function status(kind: CaseKind, steps: Step[], now: number) {
  const last = steps.filter((s) => s.action !== 'skill' && s.action !== 'evaluation').at(-1)
  const due = last?.action === 'passed' ? last.at + followupDelay : null
  const next: Action | null =
    last?.action === 'rechecked' || last?.action === 'confirmed' || last?.action === 'dismissed'
      ? null
      : last?.action === 'passed'
        ? 'rechecked'
        : last?.action === 'fixed'
          ? last.target
            ? 'passed'
            : 'confirmed'
          : last?.action === 'reproduced' || last?.action === 'failed'
            ? 'fixed'
            : kind === 'outcome'
              ? 'confirmed'
              : 'reproduced'
  return {
    state: last?.action ?? ('reported' as const),
    next,
    due,
    ready: due === null || now >= due,
    points: last?.action === 'rechecked' ? 1 : 0,
  }
}

// work.proof validates the receiving-side read when the Verification card is
// published. Recheck its visibility, actual tool time and exact target at use.
function observations(p: Pack, member: string, thread: string, fix: Step, now: number) {
  return p
    .rows(
      `select m.id,k.tool,k.at,k.finished,(select refs from kit_provenance where invocation=k.id) refs
    ${verificationReads}
    and m.thread=? and m.author=? and m.body->>'status'='succeeded' and m.body->>'title'=?
    and k.at>=? and m.updated<=? and not expired_task(s.task)
    order by k.at desc`,
      thread,
      member,
      fix.target,
      fix.at,
      now,
    )
    .flatMap((r) => {
      const at = checkedAt(r.tool, JSON.parse(r.refs ?? '[]'), fix.target!, r.at, r.finished)
      return at && at >= fix.at ? [{ id: String(r.id), tool: String(r.tool), at, finished: Number(r.finished) }] : []
    })
}

function checks(p: Pack, member: string, thread: string, history: Step[], now: number) {
  let fix: Step | undefined
  let pass: Step | undefined
  let receipts: ReturnType<typeof observations> = []
  const steps: Step[] = []
  for (const s of history) {
    if (s.action === 'fixed') {
      fix = s
      pass = undefined
      receipts = observations(p, member, thread, fix, now)
    }
    if (s.action === 'passed' || s.action === 'rechecked') {
      const after = s.action === 'passed' ? fix?.at : pass && pass.at + followupDelay
      if (
        after === undefined ||
        s.target !== fix?.target ||
        !receipts.some((r) => r.id === s.proof && r.at >= after && r.finished <= s.at)
      )
        continue
      if (s.action === 'passed') pass = s
    }
    steps.push(s)
  }
  return { steps, receipts, target: fix?.target }
}

function rows(w: Pack, now: number, version?: string) {
  const cases = []
  for (const row of w.rows(
    `select v.* from workshop_feedback_current v join dexter_sources d on d.pack=v.pack
    where v.kind is not null and (? is null or v.id=?) order by v.created desc,v.seq desc`,
    version ?? null,
    version ?? null,
  )) {
    const p = workshopPack(w, row.pack)
    if (!p || p.one('select paused from pack').paused) continue
    const agent = p.rows('select name from roster_agents where id=?', row.member)[0]
    const source = ownerEvidence(p, row.member, row.source)
    if (!agent || !source) continue
    const kind = row.kind as CaseKind
    const history = w.rows(
      'select action,evidence,at,target,proof from workshop_feedback_steps where version=? order by sequence',
      row.id,
    ) as Step[]
    const { steps, receipts, target } = checks(p, row.member, source.thread, history, now)
    const progress = status(kind, steps, now)
    if (progress.state === 'dismissed') continue
    const earlier = w.rows(
      `select m.source from workshop_feedback_history m
      where m.pack=? and m.member=? and m.track=? and m.id!=? and m.dismissed=0 and not exists(select 1 from workshop_feedback_steps s where s.version=m.id and s.action='dismissed')`,
      p.id,
      row.member,
      row.track,
      row.id,
    )
    const repeats = earlier.filter((r) => ownerEvidence(p, row.member, r.source)).length
    const canReview =
      kind === 'skill' &&
      !!source.task &&
      !!p.rows(
        "select 1 from tasks where id=? and owner=? and state='completed' and parent is null",
        source.task,
        row.member,
      ).length
    cases.push({
      version: String(row.id),
      revision: history.length,
      target,
      proofs: receipts.filter(
        (r, i) =>
          r.at >= (progress.due ?? 0) &&
          !history.some((s) => s.proof === r.id) &&
          receipts.findIndex((x) => x.id === r.id) === i,
      ),
      member: String(row.member),
      wolf: String(agent.name),
      pack: String(p.id),
      packName: String(p.one('select name from pack').name),
      kind,
      topic: String(row.topic),
      summary: String(row.guidance),
      test: String(row.test),
      at: Number(row.created),
      legacy: !!row.legacy,
      canReview,
      repeats,
      steps,
      ...progress,
    })
  }
  return cases
}

export function sageOutcomes(w: Pack, now = Date.now()) {
  const items = rows(w, now)
  const verified = items.filter((c) => c.points).length
  const due = items.filter((c) => c.next === 'rechecked' && c.ready).length
  const waiting = items.filter((c) => !c.ready).length
  const reopened = items.filter((c) => c.repeats > 0 || c.steps.some((s) => s.action === 'failed')).length
  const tested = items.filter((c) => c.steps.some((s) => s.action === 'passed' || s.action === 'failed')).length
  return { items, verified, due, waiting, reopened, tested }
}
export type SageOutcomes = ReturnType<typeof sageOutcomes>

const normalized = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

export function recordSageStep(w: Pack, raw: unknown, now = Date.now()) {
  const { version, revision, action, evidence, prompt, expect, proof, destination, build, manual } = input.parse(raw)
  const current = rows(w, now, version)[0]
  if (!current || current.revision !== revision) throw Error('This case changed. Refresh and check it again.')
  const p = workshopPack(w, current.pack)!
  let receipt = evidence
  let target: string | null = null
  if (action === 'evaluation') {
    if (current.kind !== 'evaluation' || !expect || !prompt || current.steps.some((s) => s.action === action))
      throw Error('Choose a new judgment case and a measurable expectation.')
    if (scrub(JSON.stringify(expect)) !== JSON.stringify(expect)) throw Error('Remove private credentials.')
    const who = { actor: 'owner' } as const
    const { session } = openSession(p, who, { member: current.member, note: current.summary }, now)
    receipt = saveCase(p, who, { session, prompt, expect }, now).case
  } else if (action === 'skill') {
    if (!current.canReview || current.steps.some((s) => s.action === action))
      throw Error('This procedure needs an available completed assignment.')
    const { source } = w.one('select source from workshop_memory_versions where id=?', version)
    const task = ownerEvidence(p, current.member, source)!.task
    const { snapshot } = previewReview(p, task)
    const nomination = { origin: 'owner-feedback', lesson: current.summary, verification: current.test }
    // Only the proposed procedure and check, never the chat or attachments.
    const prepared = {
      snapshot: { ...snapshot, messages: [], calls: [], apps: undefined, nomination },
      digest: 'sage/' + version,
    }
    receipt = submitReview(p, task, prepared.digest, prepared).id
  } else if (action === 'dismissed') {
    receipt = ''
  } else {
    if (action === 'failed') {
      if (!['fixed', 'passed', 'rechecked', 'confirmed'].includes(current.state))
        throw Error('Record a fix before testing for a regression.')
    } else if (action !== current.next || !current.ready) throw Error('This check is not due yet.')
    if (!receipt) throw Error('Record what you observed and where you checked it.')
    const observed = normalized(receipt)
    if (
      [current.summary, current.test].some((s) => normalized(s) === observed) ||
      w.rows('select 1 from workshop_feedback_steps where evidence_key=? limit 1', observed).length
    )
      throw Error('Use fresh evidence from this check.')
    if (action === 'fixed' && !manual) {
      if (!build || !destination) throw Error('Choose a verification method for this fix.')
      const github = /^[a-z0-9._-]+\/[a-z0-9._-]+#[1-9]\d*$/i.test(destination) && /^[a-f0-9]{40}$/i.test(build)
      const desktop =
        scoredJourneys.some((journey) => destination === 'desktop/' + journey) && /^[a-f0-9]{64}$/i.test(build)
      if (!github && !desktop)
        throw Error(
          'Enter the workflow and full commit SHA, the desktop journey and full build digest, or use a manual check.',
        )
      target = destination.toLowerCase() + ' · ' + build.toLowerCase() + ' · ' + version
    }
    if (action === 'passed' || action === 'rechecked') {
      if (!proof || !current.target || !current.proofs.some((r) => r.id === proof))
        throw Error('Choose a fresh receiving-side verification for this destination and revision.')
      target = current.target
    }
  }
  const key =
    evidence && action !== 'dismissed' && action !== 'skill' && action !== 'evaluation' ? normalized(evidence) : null
  w.run(
    'insert into workshop_feedback_steps(version,sequence,action,evidence,at,evidence_key,target,proof) values(?,?,?,?,?,?,?,?)',
    version,
    revision + 1,
    action,
    receipt,
    now,
    key,
    target,
    action === 'passed' || action === 'rechecked' ? proof! : null,
  )
  return true
}
