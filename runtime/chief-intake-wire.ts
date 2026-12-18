import { z } from 'zod'
import { validateChatFiles } from './chat-file-format.ts'
import { scrub } from './credential-redaction.ts'

export const chiefIntakeSourceRef = z.strictObject({
  pack: z.uuid(),
  linkedMessage: z.strictObject({ thread: z.uuid(), event: z.uuid() }).optional(),
  storedAttachment: z.strictObject({ thread: z.uuid(), event: z.uuid() }).optional(),
})
export const chiefIntakeRequest = chiefIntakeSourceRef.extend({
  key: z.uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  text: z.string().trim().max(16000).optional(),
  files: z.unknown().optional(),
})

export function validateChiefIntakeDraft(raw: unknown) {
  const input = chiefIntakeRequest.parse(raw)
  if (input.text && scrub(input.text) !== input.text) throw Error('Remove credentials from the instruction before sending.')
  if (input.files !== undefined) validateChatFiles(input.files)
  return input
}
