import { z } from 'zod'

export const slackChannelId = z.string().regex(/^[CG][A-Z0-9]+$/)
export const slackTimestamp = z.string().regex(/^\d{1,20}\.\d{1,10}$/)
export const slackUser = z.string().regex(/^[UW][A-Z0-9]+$/)
