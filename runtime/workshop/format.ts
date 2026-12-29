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
