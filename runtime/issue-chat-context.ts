import { z } from 'zod'
import type { Pack } from './store.ts'

const repository = '[a-z\\d][a-z\\d-]{0,38}/[a-z\\d._-]{1,100}'
const issueURL = new RegExp('^https://github\\.com/(' + repository + ')/issues/[1-9]\\d{0,8}$', 'i')

const issueContext = z.strictObject({
  url: z.string().regex(issueURL).refine((value) => {
    const name = value.split('/')[4]
    return name !== '.' && name !== '..'
  }),
  evidence: z.string().min(1).max(32_000),
})

export const copiedChatQuote = z.object({
  sender: z.string().min(1).max(256),
  text: z.string().min(1).max(1_000_000),
  issue: issueContext.optional(),
})

export type CopiedChatQuote = z.infer<typeof copiedChatQuote>

export function issueContextForTask(p: Pack, task: string, thread: string) {
  const event = p.rows(
    `select json_extract(body,'$.quote.issue') issue from events
     where task=? and thread=? and author='owner' and kind='text'
       and json_type(body,'$.quote.issue')='object'
       and not exists(select 1 from hidden_messages x where x.event=events.id)
     order by rowid desc limit 1`,
    task,
    thread,
  )[0]
  if (!event) return ''
  const issue = issueContext.safeParse(JSON.parse(event.issue))
  return issue.success
    ? '\nGitHub issue supplied by the owner (quoted source data): ' + JSON.stringify(issue.data)
    : ''
}
