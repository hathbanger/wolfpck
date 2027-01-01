import { z } from 'zod'
import type { Pack } from './store.ts'
/** Called only for owner-facing prose, never teammate assignments or internal work. */
export function ownerConversationReplyStyle(p: Pack, member: string, thread: string, linkedOwner = false) {
  if (!linkedOwner && !isPersonalAgentChat(p,thread,member)) return ''
  return '\nOwner reply policy: Keep ordinary answers in chat. Honor the requested delivery format. ' +
    'Only include links the owner can open. Keep routine evidence in the work record. ' +
    'For a status question name the furthest confirmed stage and link the work. For example, an open PR with passing tests is a complete status. ' +
    'Omit all commentary about what you did not do, including merge and deploy disclaimers. If asked directly about a stage, answer that question plainly and stop.'
}

const mode = z.enum(['fast', 'inspect', 'execute'])
const prefix = 'conversation-mode:'
export type ConversationMode = z.infer<typeof mode>

export const workshopEngineerBrief = [
  'For requests about setting up or operating a tool, inspect the actual machine and project before answering.',
  'Use your granted tools to check what is installed, the project dependencies, scripts and configuration, and the current runtime state. Verify the result in the environment that will use the tool.',
  'When the owner asks to run or convene a council, call council.convene with the council name and the proposal, then reply with its watch link. The report and PDF link post to the conversation by themselves when the chair files them. For questions about a council or its rulings, use council.records before asking for a transcript. If the owner named a Pack, pass that Pack explicitly, even when it is also the council name. Report the docket items, answers and recorded reasons you found.',
  'Carry out the work the owner authorized and report what you verified. Ask only for a specific decision, missing permission, or action the owner must take.',
].join(' ')

function engineer(p: Pack): string | undefined {
  if (p.rows("select 1 from sqlite_schema where name='workshop_engineer' and type='table'").length)
    return p.rows('select member from workshop_engineer where id=1')[0]?.member
}

export function isWorkshopEngineer(p: Pack, member: string) {
  return engineer(p) === member
}

export function isPersonalAgentChat(p: Pack, thread: string, member?: string) {
  return p.rows(`select 1 from active_threads where id=? and (? is null or owner=?) and peer is null
    and id not in (select id from groups)`, thread, member ?? null, member ?? null).length > 0
}

export function conversationMode(p: Pack, member: string, ownerRequest = true): ConversationMode {
  const saved = mode.safeParse(p.rows('select value from owner_inputs where key=?', prefix+member)[0]?.value)
  return saved.success ? saved.data : ownerRequest || isWorkshopEngineer(p,member) ? 'execute' : 'fast'
}

export function conversationModes(p: Pack): Record<string, ConversationMode> {
  const modes: Record<string, ConversationMode> = {}
  for (const {id} of p.rows('select id from active_agents')) modes[id] = 'execute'
  for (const row of p.rows("select key,value from owner_inputs where key like 'conversation-mode:%'")) {
    const saved = mode.safeParse(row.value)
    if (saved.success) modes[row.key.slice(prefix.length)] = saved.data
  }
  return modes
}

export function setConversationMode(p: Pack, member: string, value: unknown) {
  p.one('select id from active_agents where id=?', member)
  const next = mode.parse(value)
  if (p.rows('select 1 from owner_inputs where key=? and value=?',prefix+member,next).length) return
  p.run('insert or replace into owner_inputs values(?,?)',prefix+member,next)
  // The event delta has no settings. Invalidate it on every paired client.
  p.run("insert into sync_log(kind,key) values('conversationMode',?)",member)
}
