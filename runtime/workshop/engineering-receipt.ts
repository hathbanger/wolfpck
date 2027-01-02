import { z } from 'zod'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import type { AutoMergeCandidate, AutoMergeFile } from './auto-merge-policy.ts'

function pullRequestRef(url: string | undefined) {
  const item = githubItemLink(url)
  return item?.kind === 'PR' ? `${item.repo}#${item.number}` : undefined
}

export const engineeringReceiptSchema = z.object({
  kind: z.enum(['code_fix', 'expected_denial', 'poll_lag', 'no_change', 'blocked']),
  prUrl: z
    .string()
    .refine((url) => !!pullRequestRef(url))
    .optional(),
  reproPassed: z.boolean().optional(),
  summary: z.string().trim().min(1).max(1000),
})

export type EngineeringReceipt = z.infer<typeof engineeringReceiptSchema>

export type EngineeringOutcome = {
  state: 'verifying' | 'verified' | 'blocked' | 'policy_confirmed' | 'no_change' | 'poll_lag'
  waitingOn?: string[]
  reason?: string
}

const commentPattern = /<!--\s*engineering-receipt:\s*(\{[\s\S]*?\})\s*-->/iu
const fencePattern = /```engineering-receipt\s*\n([\s\S]*?)\n```/iu

/**
 * Extracts a structured engineering receipt from Gauge's final report.
 * Returns undefined when no valid receipt is present (fail-closed).
 */
export function parseEngineeringReceipt(text: string): EngineeringReceipt | undefined {
  // A report may give one verdict. Never silently pick one of two receipts.
  if (text.match(/```engineering-receipt\b|<!--\s*engineering-receipt:/giu)?.length !== 1) return undefined
  const match = text.match(fencePattern) ?? text.match(commentPattern)
  if (!match) return undefined
  try {
    const parsed = engineeringReceiptSchema.safeParse(JSON.parse(match[1]))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/**
 * Maps a structured engineering receipt and the set of merged PRs into the
 * honest next `dexter_engineering` state without falsely marking anything verified.
 */
export function resolveEngineeringOutcome(
  receipt: EngineeringReceipt,
  merged: ReadonlySet<string>,
): EngineeringOutcome {
  switch (receipt.kind) {
    case 'code_fix': {
      const ref = pullRequestRef(receipt.prUrl)
      if (!ref) {
        return { state: 'verifying', reason: 'No pull request URL recorded for code fix.' }
      }
      if (!merged.has(ref)) {
        return { state: 'verifying', waitingOn: [ref], reason: 'Waiting for linked pull request to merge.' }
      }
      if (receipt.reproPassed !== true) {
        return {
          state: 'verifying',
          reason: 'Pull request merged, but disposable-Pack reproduction was not recorded as passing.',
        }
      }
      return { state: 'verified' }
    }
    case 'expected_denial':
      return { state: 'policy_confirmed', reason: receipt.summary }
    case 'poll_lag':
      return { state: 'poll_lag', reason: receipt.summary }
    case 'no_change':
      return { state: 'no_change', reason: receipt.summary }
    case 'blocked':
      return { state: 'blocked', reason: receipt.summary }
  }
}

/** Check the receipt in the same report that the merge policy evaluates. */
export function toAutoMergeCandidate(
  report: string,
  meta: {
    prUrl: string
    slipId?: string
    draft: boolean
    ciPassed: boolean
    files: ReadonlyArray<AutoMergeFile>
  },
): AutoMergeCandidate {
  const receipt = parseEngineeringReceipt(report)
  const ref = pullRequestRef(meta.prUrl)
  return {
    slipId: meta.slipId,
    draft: meta.draft,
    ciPassed: meta.ciPassed,
    reproPassed:
      receipt?.kind === 'code_fix' && !!ref && ref === pullRequestRef(receipt.prUrl) && receipt.reproPassed === true,
    // The policy needs readable JSON text as well as any caveats outside the receipt.
    report: receipt ? report + '\n' + receipt.summary : report,
    files: meta.files,
  }
}
