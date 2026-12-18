import { z } from 'zod'

export const swarmPostInput = {
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
  body: z.string().trim().min(1).max(700),
  mentions: z.array(z.uuid()).max(4).optional(),
}
export const swarmReadInput = { after: z.number().int().min(0).max(32).optional() }
