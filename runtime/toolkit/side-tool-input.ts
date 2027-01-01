import { sharedThings } from '../side-turns.ts'
import { z } from 'zod'

export const pullChanges = ['checks', 'review', 'comment', 'head', 'target', 'merged', 'closed'] as const
export type PullChange = (typeof pullChanges)[number]

const pullCondition = z.strictObject({
  on: z.literal('pull_request'),
  watch: z.uuid().describe('github.watch ID'),
  changes: z.array(z.enum(pullChanges)).min(1),
})

/** What wakes a work.watch: the conditions of a side session that also make sense without one. */
export const wakeOnInput = z
  .array(
    z.discriminatedUnion('on', [
      pullCondition,
      z.strictObject({ on: z.literal('job'), task: z.uuid().describe('Yours or one you assigned') }),
      z.strictObject({ on: z.literal('time'), minutes: z.number().int().min(5).max(43_200) }),
    ]),
  )
  .max(8)
export type WakeOn = z.infer<typeof wakeOnInput>

const line = z.string().trim().min(1).max(1000)

// The host supplies the executable and flags. No shell, environment, globs or working directory from the model.
export const sideCheck = z.union([
  z.literal('typecheck'),
  z.strictObject({
    tests: z
      .array(
        z
          .string()
          .max(220)
          .regex(/^tests\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.test\.ts$/),
      )
      .min(1)
      .max(8),
  }),
])

export const sideInput = {
  action: z.enum(['start', 'list', 'read', 'message', 'wait', 'check', 'return']),
  check: sideCheck
    .optional()
    .describe(
      'Only in an enabled work quest. Use action check for the host TypeScript compiler or named Node tests. End this step and inspect the receipt on wake.',
    ),
  id: z.uuid().optional().describe('The side session'),
  goal: line
    .optional()
    .describe('The whole outcome the owner asked for, to its last step, with their limits. Its result can be checked'),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(350)
    .optional()
    .describe('What it alone may work on, such as a pull request URL'),
  brief: z.string().trim().min(1).max(4000).optional().describe('What it should know beyond this chat'),
  text: z.string().trim().min(1).max(4000).optional(),
  state: z.enum(['wake', 'bring_back', 'stop']).optional(),
  offset: z.number().int().min(0).optional(),
  conditions: z
    .array(
      z.discriminatedUnion('on', [
        pullCondition,
        z.strictObject({ on: z.literal('turn'), what: z.enum(sharedThings) }),
        z.strictObject({ on: z.literal('time'), minutes: z.number().int().min(1).max(43_200) }),
      ]),
    )
    .max(7)
    .optional()
    .describe('Any one wakes it. A message always does. Empty asks your main session'),
  missing: line.optional().describe('What is still needed before the goal is met'),
  report: z
    .strictObject({
      outcome: z.string().trim().min(1).max(4000),
      evidence: z.array(z.string().max(80)).max(20).optional().describe('ids of your own results that prove it'),
      learned: z.array(line).max(20).optional(),
      failed: z.array(line).max(20).optional(),
      open: z
        .array(z.strictObject({ what: line, next: z.enum(['main', 'owner', 'someone else']) }))
        .max(20)
        .optional(),
    })
    .optional(),
}
