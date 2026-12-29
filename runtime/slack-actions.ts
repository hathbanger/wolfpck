import { uploadLimits } from './upload-types.ts'
import { z } from 'zod'

// The same closed set of operations is validated at both the agent and
// connector boundaries. A model cannot choose Slack API methods or URLs.
const target = z
  .string()
  .max(512)
  .regex(/^https:\/\/(?:app|[a-z0-9-]+)\.slack\.com\/archives\/[CGD][A-Z0-9]+\/p\d{7,26}(?:\?[^#\s]*)?$/)
  .describe('Exact Slack message permalink, including /archives/<channel>/p<timestamp>.')
const text = z.string().trim().min(1).max(3000)
export const slackFields = {
  status: {},
  channels: { cursor: z.string().max(256).optional() },
  read: { permalink: target, thread: z.boolean().optional() },
  edit: { permalink: target, text },
  delete: { permalink: target },
  reply: { permalink: target, text },
  react: { permalink: target, emoji: z.string().regex(/^[a-z0-9_+-]{1,80}$/), remove: z.boolean().optional() },
  upload: {
    channel: z
      .string()
      .regex(/^[CG][A-Z0-9]+$/)
      .describe('Exact channel ID from a link, receipt or slack.channels.'),
    filename: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[^/\\\x00-\x1f]+$/),
    content: z
      .string()
      .min(1)
      .max(32000)
      .optional()
      .describe('Text for a new file. Omit to use an owner attachment of this exact name from the current request.'),
    comment: z.string().trim().min(1).max(1000).optional(),
  },
}
export const slackOperation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status'), ...slackFields.status }),
  z.strictObject({ action: z.literal('channels'), ...slackFields.channels }),
  z.strictObject({ action: z.literal('read'), ...slackFields.read }),
  z.strictObject({ action: z.literal('edit'), ...slackFields.edit }),
  z.strictObject({ action: z.literal('delete'), ...slackFields.delete }),
  z.strictObject({ action: z.literal('reply'), ...slackFields.reply }),
  z.strictObject({ action: z.literal('react'), ...slackFields.react }),
  z.strictObject({
    action: z.literal('upload'),
    ...slackFields.upload,
    bytes: z
      .base64()
      .max(Math.ceil(uploadLimits.each / 3) * 4)
      .optional(),
  }),
])
export const slackActionOutput = z.object({
  summary: z.string(),
  permalink: z.string().optional(),
  channel: z.string().optional(),
  ts: z.string().optional(),
  duplicate: z.boolean().optional(),
  file: z.string().optional(),
  verified: z.boolean().optional(),
  scopes: z.array(z.string()).optional(),
  channels: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  cursor: z.string().optional(),
  messages: z.array(z.object({ ts: z.string(), text: z.string(), author: z.string() })).optional(),
})
export type SlackActionOutput = z.infer<typeof slackActionOutput>
