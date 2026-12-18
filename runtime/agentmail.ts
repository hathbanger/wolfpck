import { z } from 'zod'

export type AgentMailSettings = {
  connected: boolean
  inboxes: {address:string; name?:string}[]
  assignments: {member:string; inbox:string; canSend:boolean}[]
  nextPageToken?: string
}


export const mailAddress = z.email().max(254)
export const mailId = z.string().min(1).max(500).refine((id) => !/[\r\n\0]/.test(id) && id !== '.' && id !== '..')
export const readMailFields = {
  messageId: mailId.optional(),
  limit: z.number().int().min(1).max(25).optional(),
  pageToken: z.string().min(1).max(1024).optional(),
}
export const sendMailFields = {
  to: z.array(mailAddress).min(1).max(10).optional(),
  subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/).optional(),
  text: z.string().trim().min(1).max(12000),
  replyTo: mailId.optional(),
}
export const readMailInput = z.strictObject(readMailFields)
export const sendMailInput = z.strictObject(sendMailFields).refine(
  (value) => value.replyTo ? !value.to && !value.subject : !!value.to && !!value.subject,
  'Provide a reply message ID, or provide both recipients and a subject.',
)
const message = z.object({
  message_id: mailId,
  thread_id: mailId,
  from: z.string().max(500),
  to: z.array(z.string().max(500)).max(100),
  subject: z.string().max(1000).nullish(),
  timestamp: z.string().max(100),
  labels: z.array(z.string().max(120)).max(100).default([]),
  preview: z.string().nullish(),
  extracted_text: z.string().nullish(),
  text: z.string().nullish(),
})
const listing = z.object({
  messages: z.array(message).max(100),
  next_page_token: z.string().max(1024).nullish(),
})
export const sendMailResult = z.object({message_id:mailId,thread_id:mailId})
const inboxList = z.object({
  inboxes: z.array(z.object({ inbox_id: mailAddress, display_name: z.string().max(200).nullish() })).max(100),
  next_page_token: z.string().max(1024).nullish(),
})

export class AgentMailError extends Error {
  readonly status: number
  constructor(status: number) {
    super(status === 401 || status === 403 ? 'AgentMail rejected the connection or its permissions.'
      : status === 404 ? 'AgentMail could not find this inbox or message.'
      : status === 429 ? 'AgentMail is rate limited. Try again shortly.'
      : 'AgentMail could not complete the request.')
    this.status = status
  }
}

export function agentMailClient(token: string, request = fetch) {
  async function call<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, body?: unknown) {
    const response = await request('https://api.agentmail.to/v0' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    })
    if (!response.ok) throw new AgentMailError(response.status)
    return schema.parse(await response.json())
  }
  return {
    listInboxes(signal: AbortSignal, pageToken?: string) {
      const query = new URLSearchParams({limit:'100'})
      if (pageToken) query.set('page_token',pageToken)
      return call('/inboxes?' + query, inboxList, signal)
    },
    read(inbox: string, input: z.infer<typeof readMailInput>, signal: AbortSignal) {
      const path = '/inboxes/' + encodeURIComponent(inbox) + '/messages'
      if (input.messageId) return call(path + '/' + encodeURIComponent(input.messageId), message, signal)
      const query = new URLSearchParams({limit:String(input.limit ?? 15)})
      if (input.pageToken) query.set('page_token',input.pageToken)
      return call(path + '?' + query, listing, signal)
    },
    send(inbox: string, input: z.infer<typeof sendMailInput>, signal: AbortSignal) {
      const path = '/inboxes/' + encodeURIComponent(inbox) + '/messages'
      return input.replyTo
        ? call(path + '/' + encodeURIComponent(input.replyTo) + '/reply', sendMailResult, signal, {text:input.text})
        : call(path + '/send', sendMailResult, signal, {to:input.to,subject:input.subject,text:input.text})
    },
  }
}
