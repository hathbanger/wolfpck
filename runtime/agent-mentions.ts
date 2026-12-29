import { z } from 'zod'
import { isCouncil } from './council.ts'
import { mentionLimit, mentionsIn, trimMentions, type AgentMention } from './mention-text.ts'
import { uid, type Pack } from './store.ts'

const mentionInput = z
  .array(z.strictObject({ member: z.uuid(), name: z.string().min(1).max(200), start: z.number().int().nonnegative() }))
  .max(mentionLimit)

// Offsets arrive relative to the unsent text. Saved offsets match the trimmed message.
export function readMentions(text: unknown, input: unknown): AgentMention[] {
  const mentions = mentionInput.parse(input ?? [])
  if (!mentions.length) return []
  const raw = z.string().parse(text)
  const current = mentionsIn(raw, mentions)
  if (current.length !== mentions.length)
    throw Error('An agent tag no longer matches this message. Pick the agent again.')
  return trimMentions(raw, current).map(({ member, name, start }) => ({ member, name, start }))
}

export function checkMentions(p: Pack, thread: string, mentions: AgentMention[]) {
  if (!mentions.length) return
  if (isCouncil(p, thread)) throw Error('Agent tags aren’t available in a Council.')
  for (const mention of mentions) {
    const agent = p.rows('select name from roster_agents where id=?', mention.member)[0]
    if (!agent) throw Error(`${mention.name} is no longer an active agent in this Pack. Remove the tag and try again.`)
    if (agent.name !== mention.name) throw Error(`${mention.name} is now named ${agent.name}. Pick the agent again.`)
  }
}

export function assertSameMentions(saved: AgentMention[], mentions: AgentMention[]) {
  const identity = (list: AgentMention[]) =>
    JSON.stringify(list.map(({ member, name, start }) => [member, name, start]))
  if (identity(saved) !== identity(mentions)) throw Error('This message was already sent with different agent tags.')
}

// Display options belong to the owner's text event, never to the prompt or the URL.
export function saveMessageDisplay(p: Pack, id: string, mentions: AgentMention[], suppressLinkPreview: boolean) {
  if (!mentions.length && !suppressLinkPreview) return
  const fields = { ...(mentions.length && { mentions }), ...(suppressLinkPreview && { suppressLinkPreview }) }
  p.run('update events set body=json_patch(body,?) where id=?', JSON.stringify(fields), id)
}

// Save tags on the owner’s own message. Nothing is sent to the tagged agents.
export function sendWithMentions<T>(
  p: Pack,
  action: string,
  a: Record<string, any>,
  run: (mentions: AgentMention[]) => T,
): T | { composerSend: 'rejected-before-acceptance'; message: string } {
  if (action !== 'message' || a.thread === undefined || a.draft) {
    if (a.mentions?.length && ['message', 'slackDMMessage'].includes(action))
      throw Error('Agent tags aren’t available for this message.')
    return run([])
  }
  const thread = uid(a.thread)
  const key = uid(a.key)
  const mentions = readMentions(a.text, a.mentions)
  const find = () =>
    p.rows(
      `select id,json_extract(body,'$.mentions') mentions from events where thread=? and author='owner' and kind='text'
      and (id=? or json_extract(body,'$.requestKey')=?) order by rowid limit 1`,
      thread,
      key,
      key,
    )[0]
  const replay = p.rows('select 1 from commands where id=?', key).length > 0
  const prior = replay ? find() : undefined
  // A replay returns the first receipt, even if a tagged agent has since left or been renamed.
  if (prior) assertSameMentions(prior.mentions ? JSON.parse(prior.mentions) : [], mentions)
  if (!replay) {
    try {
      checkMentions(p, thread, mentions)
    } catch (error) {
      // Nothing was accepted, so the desktop can release its retry record for this text.
      if (a.composerSendReceipt !== true) throw error
      return { composerSend: 'rejected-before-acceptance', message: (error as Error).message }
    }
  }
  const result = run(mentions)
  if (!replay && (mentions.length || a.suppressLinkPreview === true)) {
    const sent = find()
    if (!sent && mentions.length)
      throw Error('Agent tags aren’t available for this command. Remove the tag and try again.')
    if (sent) saveMessageDisplay(p, sent.id, mentions, a.suppressLinkPreview === true)
  }
  return result
}
