import { z } from 'zod'

export const coordinationPublishInput = {
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(6000),
}
export const coordinationReadInput = { id: z.uuid().optional() }
const note = z.object({ id: z.uuid(), key: z.string(), title: z.string(), task: z.string(), author: z.string(), created: z.number() })
export const coordinationPublishOutput = note.extend({ reused: z.boolean() })
export const coordinationReadOutput = z.union([note.extend({ body: z.string() }), z.object({ artifacts: z.array(note) })])
