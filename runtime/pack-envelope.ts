import { z } from 'zod'

export const envelopeTextLimit = 8000
export const packEnvelope = z
  .object({
    v: z.literal(1),
    id: z.uuid(),
    pack: z.uuid(),
    from: z.uuid(),
    to: z.uuid(),
    root: z.uuid(),
    thread: z.uuid(),
    task: z.uuid(),
    kind: z.enum(['question', 'answer', 'receipt', 'info', 'note']),
    parent: z.uuid(),
    expires: z.number().int(),
    text: z.string().max(envelopeTextLimit),
    hold: z
      .object({
        label: z.string().min(1).max(60),
        payload: z.string().min(1).max(2000),
      })
      .strict()
      .optional(),
    verbatim: z.literal(true).optional(),
    artifact: z
      .object({ id: z.uuid(), version: z.string().regex(/^[a-f0-9]{64}$/) })
      .optional(),
  })
  .strict()
export type PackEnvelope = z.infer<typeof packEnvelope>
