import { z } from 'zod'

export const swarmPostInput = {
  key: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,59}$/)
    .describe('1-60 lowercase letters, digits or hyphens, starting with a letter or digit, such as q9-latency.'),
  body: z.string().trim().min(1).max(700).describe('At most 700 characters and 1000 bytes.'),
  mentions: z.array(z.uuid()).max(4).optional(),
}
export const swarmReadInput = { after: z.number().int().min(0).max(32).optional() }
