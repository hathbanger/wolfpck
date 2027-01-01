import { z } from 'zod'
import { tunedFields } from '../../profile-tuning-schema.ts'
import { defineTool, object, tool } from './fields.ts'

export const profileTools = {
  'profile.edit': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'suggest',
      'Change your own lasting tone, habits or role live with the owner. Chat promises do not last. show first; write sets a field, or only find; ready offers it.',
      {
        action: z.enum(['show', 'write', 'ready', 'close']),
        field: z.enum(tunedFields).optional(),
        text: z.string().max(4000).optional(),
        find: z.string().min(1).optional(),
        why: z.string().trim().min(1).max(200).optional(),
      },
    ),
    object,
  ),
}
