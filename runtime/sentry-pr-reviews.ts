import { z } from 'zod'
import type { Pack } from './store.ts'
import { scrub } from './credential-redaction.ts'
import { githubItemLink, sentryItemLink } from './toolkit/evidence-url.ts'

const head = z.string().regex(/^[a-f0-9]{40}$/)
const detail = z.string().trim().min(1).max(240).transform(scrub)
const review = z.object({
  issue: z.string().max(120).regex(/^[A-Z0-9][A-Z0-9_-]*-[A-Z0-9]+$/), issueUrl: z.string().max(500).optional(),
  prUrl: z.string().max(500), evidenceUrl: z.string().max(500),
  reviewedHead: head, observedHead: head,
  state: z.enum(['open', 'merged', 'closed']), base: z.string().regex(/^[\w./-]{1,80}$/),
  ci: z.enum(['passing', 'failing', 'pending', 'unknown']),
  kind: z.enum(['expected', 'diagnostic']), verdict: detail, next: detail,
})
const batch = z.object({
  pack: z.string().uuid(), repository: z.string().max(200).regex(/^[\w.-]+\/[\w.-]+$/).transform(value => value.toLowerCase()), org: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  receipt: z.string().uuid(), reviewedAt: z.number().int().positive(), checkedAt: z.number().int().positive(),
  provider: z.enum(['unavailable', 'unverified']), rows: z.array(review).min(1).max(30),
})

export const sentryPrReviewSchema = `CREATE TABLE IF NOT EXISTS sentry_pr_review_batch(
  id INTEGER PRIMARY KEY CHECK(id=1), checked_at INTEGER NOT NULL, evidence TEXT NOT NULL
)`

type Review = z.infer<typeof review>
function parse(p: Pick<Pack, 'id'>, raw: unknown) {
  const b = batch.parse(raw)
  if (b.pack !== p.id || b.reviewedAt > b.checkedAt || b.checkedAt > Date.now()) throw Error('Review scope or timestamp mismatch')
  const rows = new Map<string, Review & { number: number }>()
  for (const row of b.rows) {
    const pr = githubItemLink(row.prUrl)
    const source = githubItemLink(row.evidenceUrl)
    const issue = sentryItemLink(row.issueUrl)
    if (pr?.repo !== b.repository || pr.kind !== 'PR' || source?.url !== pr.url || !row.evidenceUrl.endsWith('/files') ||
      (row.issueUrl && (!issue || issue.host !== b.org + '.sentry.io' || issue.id !== row.issue))) throw Error('Review link scope mismatch')
    const key = row.issue + '/' + pr.number
    const normalized = { ...row, number: pr.number, prUrl: pr.url, issueUrl: issue?.url }
    const old = rows.get(key)
    if (old && JSON.stringify(old) !== JSON.stringify(normalized)) throw Error('Conflicting review rows')
    rows.set(key, normalized)
  }
  return { ...b, rows: [...rows.values()] }
}

// Only the local trusted import path accepts an owner-reviewed envelope. No chat, PR text,
// provider listing, or renderer path can grant association or produce a closure.
export function importSentryPrReviews(p: Pick<Pack, 'id' | 'run'>, raw: unknown) {
  const b = parse(p, raw)
  p.run(`insert into sentry_pr_review_batch values(1,?,?) on conflict(id) do update set
    checked_at=excluded.checked_at,evidence=excluded.evidence where excluded.checked_at>checked_at`, b.checkedAt, JSON.stringify(b))
}

function storedReceipt(p: Pick<Pack, 'rows'>) {
  return p.rows('select evidence from sentry_pr_review_batch where id=1')[0]?.evidence as string | undefined
}

// The caller authenticates the local operator and checks the configured Pack repository.
export function acceptSentryPrReviewReceipt(p: Pick<Pack, 'id' | 'run' | 'rows' | 'tx'>, raw: unknown, repository: string) {
  const b = parse(p, raw)
  if (b.repository !== repository.toLowerCase()) throw Error('Review repository does not match the Pack workspace.')
  return p.tx(() => {
    importSentryPrReviews(p, b)
    if (storedReceipt(p) !== JSON.stringify(b)) throw Error('A newer or conflicting review receipt is already stored.')
    return { pack: p.id, receipt: b.receipt, checkedAt: b.checkedAt, pairs: b.rows.length }
  })
}

export function dashboardSentryPrReviews(p: Pick<Pack, 'id' | 'rows'>, now = Date.now()) {
  const record = storedReceipt(p)
  if (!record) return null
  const b = parse(p, JSON.parse(record))
  const stale = now - b.checkedAt > 86400_000
  const expected = new Set(b.rows.filter(r => r.kind === 'expected' && r.reviewedHead === r.observedHead && r.state !== 'closed').map(r => r.issue))
  const diagnostics = new Set(b.rows.filter(r => r.kind === 'diagnostic').map(r => r.issue))
  const openPrs = new Set(b.rows.filter(r => r.state === 'open').map(r => r.number))
  return { ...b, stale, openPrs: openPrs.size, expected: expected.size, diagnostics: diagnostics.size }
}
