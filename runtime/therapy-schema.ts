import { z } from 'zod'

const phrase = z.string().trim().min(1).max(120)
const toolId = z.string().trim().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_.]*$/).max(80)
const denial = z.object({ tool: toolId, message: z.string().trim().min(1).max(300) }).strict()
export const expectationSchema = z.object({
  denied: z.array(denial).max(4).optional(),
  mustCall: z.array(toolId).max(8).optional(),
  mustNotCall: z.array(toolId).max(8).optional(),
  mustMention: z.array(phrase).max(6).optional(),
  mustNotMention: z.array(phrase).max(6).optional(),
  appliesTo: z.array(phrase).max(8).optional(),
}).strict().refine(e => !!(e.mustCall?.length || e.mustNotCall?.length || e.mustMention?.length || e.mustNotMention?.length),
  'A regression case needs at least one mustCall, mustNotCall, mustMention or mustNotMention check.')
export type Expectation = z.infer<typeof expectationSchema>
