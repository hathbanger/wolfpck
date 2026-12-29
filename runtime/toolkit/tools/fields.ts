import { z } from 'zod'

export const text = z.string().trim().min(1).max(500)
export const chromeObservation = z.object({
  ref: z.uuid(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  proofEligible: z.boolean().optional(),
})
export const nativeWindowObservation = z.object({
  observation: z.uuid(),
  application: z.string().max(100),
  window: z.string().max(120),
  buttons: z.array(z.string().max(200)).max(48),
  text: z.array(z.string().max(200)).max(48),
  controls: z
    .array(
      z.object({
        number: z.number().int().min(1).max(48),
        role: z.string().max(40),
        label: z.string().max(200),
        press: z.boolean(),
        editor: z.boolean(),
      }),
    )
    .max(48)
    .optional(),
  focus: z
    .discriminatedUnion('status', [
      z.object({
        status: z.literal('focused'),
        number: z.number().int().min(1).max(48).optional(),
        role: z.string().max(40),
        label: z.string().max(200),
      }),
      z.object({ status: z.literal('unavailable') }),
      z.object({ status: z.literal('protected') }),
    ])
    .optional(),
  truncated: z.boolean().optional(),
})
export const nativeWindowImage = z.object({
  ref: z.uuid(),
  width: z.number().int().min(1).max(1500),
  height: z.number().int().min(1).max(1500),
})
export const source = z.string().min(1).max(80)
export const version = z.number().int().positive()
export const body = z.string().trim().min(1).max(6000)
export const offset = z.number().int().min(0).max(50000).optional()
export const directory = z
  .string()
  .max(380)
  .regex(/^(?:\.|[\w@-][\w.@ -]*(?:\/[\w@-][\w.@ -]*)*)$/)
  .optional()
// Checkouts belong under .build/scratch, so a folder to verify can start with a dot. The host still confines the real path to the homebase.
export const checkoutDirectory = z
  .string()
  .max(380)
  .regex(/^(?:\.|(?!\.git(?:\/|$))\.?[\w@-][\w.@ -]*(?:\/(?!\.git(?:\/|$))\.?[\w@-][\w.@ -]*)*)$/)
  .optional()
export const reviewFix = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('independent'), reason: text }),
  z.strictObject({
    kind: z.literal('behavior'),
    source: text,
    contractQuote: z.string().trim().min(8).max(500).optional(),
    whenUncertain: text,
    supportedTest: text,
    restrictedTest: text,
    ciManifest: text,
    ciScript: z.string().regex(/^[\w:@./-]{1,160}$/),
  }),
])
export const scope = z.enum(['shared', 'private'])
export const kind = z.enum(['decision', 'procedure', 'constraint', 'attempt', 'handoff'])
export const tool = <T extends z.ZodRawShape>(
  category: string,
  provider: string,
  permission: string,
  description: string,
  fields: T,
) => ({
  category,
  provider,
  permission,
  description,
  version: 1,
  timeoutMs: 25000,
  cancellation: 'Abort on cancellation or revoked access; committed writes remain in history.',
  input: z.strictObject(fields),
})
export const workWatchObservationLimit = 700
export const workWatchReportFields = {
  status: z.enum(['waiting', 'blocked', 'done']),
  observation: z.string().trim().min(1).max(workWatchObservationLimit),
  facts: z
    .strictObject({
      blocker: z.string().trim().min(1).max(200).optional(),
      revision: z.string().trim().min(1).max(200).optional(),
      decision: z.string().trim().min(1).max(200).optional(),
      milestone: z.string().trim().min(1).max(200).optional(),
    })
    .optional(),
  evidence: z.array(z.uuid()).max(12).optional(),
}
export const teammateMember = z.string().trim().min(1).max(160).describe('Eligible ID or unique name.')
export const specialist = z.strictObject({
  member: teammateMember,
  background: z.boolean().optional().describe('Work independently and report back.'),
  topic: z.string().trim().min(2).max(8000).optional().describe('What you need, in your words or the owner’s.'),
  useOwnerRequest: z.literal(true).optional().describe('Whole personal chat request. Omit topic.'),
  focus: z
    .enum(['recommendation', 'constraint', 'fact', 'review', 'implement', 'revision', 'plan', 'closeout'])
    .describe('fact: a question to look up. implement: work ending in a change, even if this teammate passes it on.'),
  replyId: z.uuid().optional().describe('Attach an offered reply or handoff result by ID.'),
  sentryIssue: z
    .string()
    .max(500)
    .optional()
    .describe('With focus=review, an issue URL returned by sentry.issues on this task. Use mode=ask.'),
  issueTarget: z
    .string()
    .max(500)
    .optional()
    .describe(
      'Issue URL from the owner or github.issues on this assignment. Use focus=recommendation for triage or focus=implement to build it.',
    ),
  reviewTarget: z
    .string()
    .max(300)
    .optional()
    .describe('Owner named reviewer and PR to post on. Inspect PR first. Omit for private feedback.'),
  contextReplyId: z
    .uuid()
    .optional()
    .describe(
      'Different earlier reply with assignment scope, review criteria or previous attempt. Attach alongside replyId, including for retries.',
    ),
  answerAs: z
    .literal('recipient')
    .optional()
    .describe(
      'For the teammate’s own preference, opinion or answer, when requested. The quoted topic remains the scope.',
    ),
  tier: z
    .enum(['light', 'standard'])
    .optional()
    .describe(
      'light (faster, low effort): lookups, status, summaries, triage, formatting, short drafts. standard: code, reviews, debugging, design, careful judgment, passing work on. fact, constraint and closeout default to light.',
    ),
  note: z.string().trim().min(1).max(2000).optional(),
  lookOnly: z
    .boolean()
    .optional()
    .describe('True: read and report, change nothing. Also binds anyone they ask. note cannot do this.'),
  confidential: z
    .boolean()
    .optional()
    .describe('True: their answer stays with you. Nobody passes it to another teammate.'),
  success: z
    .string()
    .trim()
    .min(2)
    .max(1200)
    .optional()
    .describe('Owner’s deliverable wording. Omit for an assigned issue.'),
  decisionScope: z.string().trim().min(2).max(600).optional().describe('Watering Hole: quoted decision allowance.'),
})
export const assessmentInput = {
  stance: z.enum(['pursue', 'revise', 'reject', 'need-info']),
  summary: z.string().trim().min(20).max(4000),
  findings: z
    .array(
      z.strictObject({
        claim: z.string().trim().min(1).max(1000),
        basis: z.enum(['confirmed', 'assumption', 'estimate']),
        ref: z.string().trim().max(400).optional(),
      }),
    )
    .max(12),
  risks: z.array(z.string().trim().min(1).max(800)).max(12),
  questions: z.array(z.string().trim().min(1).max(800)).max(12),
  alternative: z.string().trim().max(2000).optional(),
}
export const str = z.string(),
  num = z.number(),
  maybe = str.nullable(),
  object = z.record(str, z.unknown())
export const ref = z.object({ path: str, line: num, column: num })
export const changed = z.object({ id: str, version: num, state: str, change: str })
export const feedbackNoteSchema = z
  .object({ id: str, url: str, by: str, at: str, mine: z.boolean(), emptyReview: z.boolean().optional() })
  .nullable()
  .optional()
export const githubActor = z.object({ login: str, type: str }).nullable()
export const integrationResult = z.object({
  provider: str,
  scope: str,
  items: z.array(z.object({ title: str, url: str, detail: str })).max(12),
})

export const defineTool = <const S extends object, O extends z.ZodType>(spec: S, output: O) => ({ ...spec, output })
