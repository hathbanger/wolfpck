import type { Pack } from './store.ts'

/** What a lead sent with a handoff, in its own words. It is stored apart from the child's input and never adds permission. */
export type LeadBrief = {
  note?: string
  /** The lead asked for reading only. */
  lookOnly: boolean
  /** The lead wrote something this teammate may not receive, so a limit in it may be unknown to them. */
  missing: boolean
}

/** Every brief from this task up to the one the owner's request started, nearest first. Losing a grant does not lift a limit. */
export function chainBriefs(p: Pack, task: string): LeadBrief[] {
  return p
    .rows(
      `with recursive up(id,hop) as (select ?,0 union all select t.parent,up.hop+1 from up join tasks t on t.id=up.id
        where t.parent is not null and up.hop<64)
      select e.body from up join events e on e.task=up.id and e.kind='lead_note' and e.author='system' order by up.hop`,
      task,
    )
    .map(({ body }) => {
      const { note, lookOnly, missing } = JSON.parse(body)
      return { ...(note && { note: String(note) }), lookOnly: lookOnly === true, missing: missing === true }
    })
}

/** A handoff that may only read passes that on. Nothing further down can lift it. */
export const heldToReading = (briefs: LeadBrief[]) => briefs.some(({ lookOnly, missing }) => lookOnly || missing)

/** This task's own brief, for code that looks in the assignment for what it is about. */
export const leadWording = (p: Pack, task: string): string =>
  p.rows(
    "select json_extract(body,'$.note') note from events where task=? and kind='lead_note' and author='system'",
    task,
  )[0]?.note ?? ''

/** The owner's messages that travelled with this handoff. */
export function carriedOwnerWords(p: Pack, task: string): string[] {
  const owner = p.rows(
    "select json_extract(body,'$.owner') owner from events where task=? and kind='lead_note' and author='system'",
    task,
  )[0]?.owner
  return owner ? JSON.parse(owner).map((one: { text: string }) => one.text) : []
}
