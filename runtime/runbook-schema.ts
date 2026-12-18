import { z } from 'zod'

export const inputTypes = ['text', 'number', 'boolean', 'choice', 'url', 'path', 'version'] as const
export const scalar = z.union([z.string().max(500), z.number(), z.boolean()])
export const runbookInput = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use a lowercase name with letters, digits and underscores.'),
  type: z.enum(inputTypes).default('text'),
  description: z.string().trim().max(300).default(''),
  required: z.boolean().default(true),
  default: scalar.optional(),
  options: z.array(z.string().max(100)).min(1).max(30).optional(),
  example: z.string().max(200).optional(),
})
export type RunbookInput = z.infer<typeof runbookInput>
export const runbookMeta = z.object({
  runbook: z.boolean().optional(),
  title: z.string().trim().max(110).optional(),
  summary: z.string().trim().max(300).optional(),
  status: z.enum(['active', 'retired']).default('active'),
  verified: z.union([z.string(), z.date()]).transform(String).optional(),
  owner: z.string().max(80).optional(),
  inputs: z.array(runbookInput).max(30).default([]),
})
export type RunbookMeta = z.infer<typeof runbookMeta>
