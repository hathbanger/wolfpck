import { z } from 'zod'
export const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64)
export const scope = z.enum(['global', 'pack', 'agent'])
export const packageInput = z.strictObject({
  markdown: z.string().min(1).max(18000),
  files: z
    .array(
      z.strictObject({
        path: z
          .string()
          .max(160)
          .regex(
            /^(?:references|scripts|assets|examples)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+$/,
          ),
        content: z.string().max(16000),
      }),
    )
    .max(10)
    .optional(),
})
export const proposalFields = {
  review: z.uuid(),
  decision: z.enum(['propose', 'no-change', 'engineering']),
  problem: z.string().trim().min(1).max(1200),
  evidence: z.array(z.uuid()).min(1).max(12),
  scope: scope.optional(),
  package: packageInput.optional(),
  benefit: z.string().trim().min(1).max(1000).optional(),
  verification: z.string().trim().min(1).max(1000).optional(),
}

export const appImprovementFields = {
  review: z.uuid(),
  app: z.string().min(1).max(48),
  action: z.enum(['inspect', 'publish']),
  version: z.string().max(64).optional(),
  file: z.string().max(80).optional(),
  offset: z.number().int().min(0).optional(),
  evidence: z.array(z.uuid()).min(1).max(12).optional(),
  summary: z.string().trim().min(1).max(480).optional(),
  edits: z
    .array(
      z.strictObject({
        file: z.string().max(80),
        before: z.string().min(1).max(8000),
        after: z.string().max(10000),
      }),
    )
    .max(8)
    .optional(),
  newTool: z
    .strictObject({
      name: z.string().max(48),
      description: z.string().max(300),
      input: z.record(z.string(), z.unknown()),
      output: z.record(z.string(), z.unknown()),
      code: z.string().max(10000),
    })
    .optional(),
  test: z
    .strictObject({
      tool: z.string().max(48),
      input: z.record(z.string(), z.unknown()),
      expected: z.unknown(),
    })
    .optional(),
  expectedText: z.string().trim().min(1).max(300).optional(),
}
