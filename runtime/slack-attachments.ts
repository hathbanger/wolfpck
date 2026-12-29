import { z } from 'zod'
import { uploadLimits } from './upload-types.ts'
import type { Pack } from './store.ts'
import { slackTimestamp } from './slack-ids.ts'
import { slackImageInputs, turnAttachments } from './chat-uploads.ts'
import { maxSlackForwards, slackForwardsInput } from './slack-forwarding.ts'

export const slackAttachmentLimit = 5
export const slackAttachmentTextLimit = 16_000
const slackFilesInput = (limit:number) => z.array(z.object({
    name:z.string().min(1).max(200),
    source:z.string().url().max(512).optional(),
    status:z.string().max(200).optional(),
    text:z.string().max(slackAttachmentTextLimit).optional(),
    truncated:z.boolean().optional(),
    image:z.number().int().min(1).max(limit).optional(),
    forwardedFrom:z.array(z.number().int().min(1).max(maxSlackForwards)).max(maxSlackForwards).optional(),
  })).max(limit+1).optional()
export const slackDMFilesInput = slackFilesInput(uploadLimits.count)
export const slackChannelInput = z.object({
  files:slackFilesInput(slackAttachmentLimit),
  images:slackImageInputs,
  documents:z.array(z.strictObject({name:z.string().max(160),bytes:z.base64().max(Math.ceil(uploadLimits.each / 3) * 4)})).max(slackAttachmentLimit).optional(),
  forwards:slackForwardsInput,
  threadContext:z.array(z.object({
    from:z.string().regex(/^[UW][A-Z0-9]+$/),
    text:z.string().max(1200),
    ts:slackTimestamp.optional(),
  })).max(8).optional(),
})
export type SlackChannelInput = z.infer<typeof slackChannelInput>

// Load this exact request, or the earlier source selected by the same Slack thread.
export function slackChannelEvidence(p: Pack, thread:string, task:string) {
  const current = p.one(`select rowid,body from events where task=? and thread=? and author='system'
    and kind='text' and json_type(body,'$.slackRequester')='object' order by rowid limit 1`,task,thread)
  const stored = JSON.parse(current.body)
  const earlier = !stored.slackFiles?.length && !stored.slackForwards?.length && p.rows(`select task,body from events
    where thread=? and rowid<? and author='system' and kind='text' and
    json_type(body,'$.slackRequester')='object' and
    (json_type(body,'$.slackFiles')='array' or json_type(body,'$.slackForwards')='array')
    order by rowid desc limit 1`,thread,current.rowid)[0]
  const source = earlier ? JSON.parse(earlier.body) : stored
  const files = (source.slackFiles ?? []) as SlackChannelInput['files']
  return {
    files, forwards:source.slackForwards as SlackChannelInput['forwards'],
    threadContext:stored.slackThreadContext as SlackChannelInput['threadContext'],
    ...(earlier && {fromEarlierTaggedMessage:true}),
    images:files?.some(file=>file.image) ? turnAttachments(p,thread,earlier ? earlier.task : task).images : [],
  }
}
