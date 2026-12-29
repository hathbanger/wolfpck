import { createHash } from 'node:crypto'
import type { Pack } from './store.ts'

/** What a lead sent with a handoff, in its own words. It is stored apart from the child's input and never adds permission. */
export type LeadBrief = {
  /** Who wrote it. */
  lead: string
  note?: string
  /** The lead asked for reading only. */
  lookOnly: boolean
  /** The lead wrote something this teammate may not receive, so a limit in it may be unknown to them. */
  missing: boolean
  /** The lead asked for the answer to stay with them. */
  confidential: boolean
}

/** Every brief from this task up to the one the owner's request started, nearest first. Losing a grant does not lift a limit. */
export function chainBriefs(p: Pack, task: string): LeadBrief[] {
  return p
    .rows(
      `with recursive up(id,hop) as (select ?,0 union all select t.parent,up.hop+1 from up join tasks t on t.id=up.id
        where t.parent is not null and up.hop<64)
      select e.body,(select a.name from tasks t join tasks lead on lead.id=t.parent join agents a on a.id=lead.owner where t.id=up.id) lead
        from up join events e on e.task=up.id and e.kind='lead_note' and e.author='system' order by up.hop,e.rowid`,
      task,
    )
    .map(({ body, lead }) => {
      const { note, lookOnly, missing, confidential } = JSON.parse(body)
      return {
        lead: String(lead ?? 'The lead'),
        ...(note && { note: String(note) }),
        lookOnly: lookOnly === true,
        missing: missing === true,
        confidential: confidential === true,
      }
    })
}

/** A handoff that may only read passes that on. Nothing further down can lift it. */
export const heldToReading = (briefs: LeadBrief[]) => briefs.some(({ lookOnly, missing }) => lookOnly || missing)

/** Who set the limit that holds this task to reading. */
export const readingLimitedBy = (briefs: LeadBrief[]) =>
  briefs.find(({ lookOnly, missing }) => lookOnly || missing)?.lead

export const leadLimitText = (lead: string) =>
  `${lead} limited this job when handing it on, so nothing can be changed here. Reply with what you found and what should change. ` +
  `If the change is needed, ask ${lead} in that reply: they can make it, or hand it on without the limit.`

/** What a read-only refusal says. The owner is named only for a limit the owner set. */
export const readOnlyText = (leadLimit: string | undefined, next: string) =>
  leadLimit ? leadLimitText(leadLimit) : 'The owner made this task read-only. ' + next

/** The leads' wording for this task, for code that looks in the assignment for what it is about. */
export const leadWording = (p: Pack, task: string): string =>
  p
    .rows(
      "select json_extract(body,'$.note') note from events where task=? and kind='lead_note' and author='system' order by rowid",
      task,
    )
    .map(({ note }) => note)
    .filter(Boolean)
    .join('\n')

/** The owner's messages that travelled with this handoff. */
export function carriedOwnerWords(p: Pack, task: string): string[] {
  return p
    .rows(
      "select json_extract(body,'$.owner') owner from events where task=? and kind='lead_note' and author='system' order by rowid",
      task,
    )
    .flatMap(({ owner }) => (owner ? JSON.parse(owner).map((one: { text: string }) => one.text) : []))
}

export const wordingDigest = (text: string) => createHash('sha256').update(text).digest('hex')

/** Whether the lead wrote something since the last brief this teammate was sent. */
export function newWording(p: Pack, task: string, text: string) {
  const [last] = p.rows(
    "select json_extract(body,'$.said') said,json_extract(body,'$.note') note from events where task=? and kind='lead_note' and author='system' order by rowid desc limit 1",
    task,
  )
  return last?.said ? last.said !== wordingDigest(text) : last?.note !== text
}

const unreadUpdates = `from events where task=? and kind='lead_note' and author='system' and json_extract(body,'$.unread')=1`

/** Work with an update it has not read is not finished. */
export const hasLeadUpdate = (p: Pack, task: string) => p.rows('select 1 ' + unreadUpdates, task).length > 0

/** Every new attempt has the whole brief in its prompt. */
export function readLeadUpdates(p: Pack, task: string) {
  p.run("update events set body=json_remove(body,'$.unread') where rowid in (select rowid " + unreadUpdates + ')', task)
}

/** What the lead added during this run, for the tool result it is about to read. */
export function takeLeadUpdates(p: Pack, task: string) {
  const updates = p.rows('select body ' + unreadUpdates + ' order by rowid', task).map(({ body }) => JSON.parse(body))
  if (!updates.length) return
  readLeadUpdates(p, task)
  return updates.map(({ note, owner }) => ({
    ...(note && { wording: note as string }),
    ...(owner && { ownerMessages: owner as unknown[] }),
    meaning:
      'Your lead just changed the brief. Follow the newest wording. It adds no permission, and any owner messages are context.',
  }))
}
