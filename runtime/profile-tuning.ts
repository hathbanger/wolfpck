import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ensureTherapy, profileFields as versionFields } from './agent-therapy.ts'
import { interviewState } from './agent-interview.ts'
import { scrub } from './credential-redaction.ts'
import { patchAgentProfile, readAgentProfile } from './teammate-profile.ts'
import { noteInstructed } from './taught-stops.ts'
import { fieldLimit, tunedFields, type Tuned, type TunedField } from './profile-tuning-schema.ts'
import type { Pack } from './store.ts'

/** Something the wolf or the owner can act on, in words meant for them. */
export class TuningRefused extends Error {}
const refuse = (message: string): never => {
  throw new TuningRefused(message)
}

const pick = (profile: Tuned): Tuned => Object.fromEntries(tunedFields.map((field) => [field, profile[field]])) as Tuned
const current = (p: Pack, member: string) => pick(readAgentProfile(p, member).profile)
// The notebook is part of how a wolf behaves, so a draft agreed on top of an older one is out of date too.
const notebook = (p: Pack, member: string) =>
  createHash('sha256').update(interviewState(p, member).draft.memory).digest('hex')
/** Somebody else saved this wolf since the draft was started: in the profile panel, in Therapy or on another device. */
const drifted = (p: Pack, row: Tuning) =>
  changed(row.base, current(p, row.member)).length > 0 || row.notebook !== notebook(p, row.member)
/** A change waiting in Therapy was rehearsed on the profile as it is now, so this one makes it out of date. */
const therapyWaiting = (p: Pack, member: string) => {
  ensureTherapy(p)
  return (
    p.rows("select 1 from therapy_sessions where member=? and state in ('proposed','awaiting_owner') limit 1", member)
      .length > 0
  )
}
const changed = (from: Tuned, to: Tuned) => tunedFields.filter((field) => from[field] !== to[field])

/** The passages that look like a credential. */
function flagged(text: string) {
  const kept = scrub(text).split('[redacted]')
  const passages: string[] = []
  let at = kept[0].length
  kept.slice(1).forEach((part, i) => {
    const last = i === kept.length - 2
    const end = last ? text.length - part.length : part ? text.indexOf(part, at) : at
    passages.push(text.slice(at, end))
    at = end + part.length
  })
  return passages
}

type Tuning = {
  id: string
  member: string
  thread: string
  task: string
  state: 'open' | 'ready' | 'used' | 'undone' | 'dropped'
  version: number
  base: Tuned
  draft: Tuned
  notebook: string
  field: TunedField | null
  why: string
  created: number
  updated: number
}
const parsed = (row: Record<string, any> | undefined) =>
  row && ({ ...row, base: JSON.parse(row.base), draft: JSON.parse(row.draft) } as Tuning)
const byId = (p: Pack, id: string) =>
  parsed(p.rows('select * from profile_tunings where id=?', id)[0]) ?? refuse('This change is no longer available.')
const live = (p: Pack, member: string) =>
  parsed(p.rows("select * from profile_tunings where member=? and state in ('open','ready')", member)[0])

function save(p: Pack, row: Tuning, change: Partial<Pick<Tuning, 'state' | 'draft' | 'field' | 'why'>>, now: number) {
  const next = { ...row, ...change }
  p.run(
    'update profile_tunings set state=?,draft=?,field=?,why=?,version=version+1,updated=? where id=?',
    next.state,
    JSON.stringify(next.draft),
    next.field,
    next.why,
    now,
    row.id,
  )
  return byId(p, row.id)
}

export type TuningActor = { member: string; thread: string; task: string }

const announce = (p: Pack, who: TuningActor, tuning: string) =>
  p.event(who.thread, who.task, who.member, 'profile_tuning', { tuning, text: 'Opened my profile to change it.' })

/** The draft this chat is working on. A new one starts from the profile as it is now and opens the panel. */
function working(p: Pack, who: TuningActor, now: number) {
  const open = live(p, who.member)
  if (open && open.thread === who.thread) {
    if (!drifted(p, open)) {
      if (open.task === who.task) return open
      // A later message picks the same draft up again: the owner sees who is at it, and the panel comes back.
      p.run('update profile_tunings set task=? where id=?', who.task, open.id)
      announce(p, who, open.id)
      return byId(p, open.id)
    }
    // The draft no longer starts from the truth.
    save(p, open, { state: 'dropped' }, now)
  } else if (open) save(p, open, { state: 'dropped' }, now)
  const id = randomUUID()
  const base = JSON.stringify(current(p, who.member))
  p.run(
    "insert into profile_tunings(id,member,thread,task,state,base,draft,notebook,created,updated) values(?,?,?,?,'open',?,?,?,?,?)",
    id,
    who.member,
    who.thread,
    who.task,
    base,
    base,
    notebook(p, who.member),
    now,
    now,
  )
  announce(p, who, id)
  return byId(p, id)
}

const forWolf = (row: Tuning) => ({
  state: row.state,
  changed: changed(row.base, row.draft),
  fields: Object.fromEntries(tunedFields.map((field) => [field, { text: row.draft[field], limit: fieldLimit(field) }])),
})

/** How the owner answered the last change, so the wolf never has to guess. */
const lastAnswer = (p: Pack, member: string) =>
  p.rows(
    "select state,why from profile_tunings where member=? and state in ('used','undone','dropped') order by updated desc,rowid desc limit 1",
    member,
  )[0]

export function showProfile(p: Pack, who: TuningActor, field?: TunedField, now = Date.now()) {
  return p.tx(() => {
    const last = lastAnswer(p, who.member)
    const row = working(p, who, now)
    return { ...forWolf(field && field !== row.field ? save(p, row, { field }, now) : row), ...(last && { last }) }
  })
}

export function writeProfile(
  p: Pack,
  who: TuningActor,
  input: { field: TunedField; text: string; find?: string },
  now = Date.now(),
) {
  return p.tx(() => {
    const row = working(p, who, now)
    const before = row.draft[input.field]
    let text = input.text
    if (input.find !== undefined) {
      const parts = before.split(input.find)
      if (!input.find || parts.length !== 2)
        refuse(
          `The words to replace appear ${parts.length - 1} times in ${input.field}. Quote a part that appears once.`,
        )
      text = parts.join(input.text)
    }
    text = text.trim()
    const limit = fieldLimit(input.field)
    if (text.length > limit) refuse(`${input.field} holds ${limit} characters and this is ${text.length}.`)
    if (input.field === 'role' && !text) refuse('The role can’t be empty.')
    // Words that were there before and only look like a credential must not block every other edit.
    if (flagged(text).some((passage) => !before.includes(passage))) refuse('Keep credentials in the Secure Vault.')
    return forWolf(
      save(p, row, { field: input.field, draft: { ...row.draft, [input.field]: text }, state: 'open', why: '' }, now),
    )
  })
}

export function readyProfile(p: Pack, who: TuningActor, why: string, now = Date.now()) {
  return p.tx(() => {
    const row = live(p, who.member)
    if (!row || row.thread !== who.thread) throw new TuningRefused('Nothing is open. Show your profile first.')
    if (!changed(row.base, row.draft).length) refuse('Nothing is different yet. Write the change first.')
    if (drifted(p, row))
      refuse('Your profile or notebook was changed somewhere else. Show it again and write the change on top.')
    return forWolf(save(p, row, { state: 'ready', why: scrub(why) }, now))
  })
}

export function dropProfile(p: Pack, member: string, now = Date.now()) {
  return p.tx(() => {
    const row = live(p, member)
    if (row) save(p, row, { state: 'dropped' }, now)
    return { state: 'dropped' as const }
  })
}

/** What the panel and the chat card show. */
export function tuningView(p: Pack, id: string) {
  const row = parsed(p.rows('select * from profile_tunings where id=?', id)[0])
  if (!row) return null
  const working =
    row.state === 'open' &&
    p.rows("select 1 from tasks where id=? and state in ('queued','running')", row.task).length > 0
  const { member, state, version, base, draft, field, why, updated } = row
  return {
    id,
    member,
    state,
    version,
    base,
    draft,
    field,
    why,
    updated,
    working,
    changed: changed(base, draft),
    therapyWaiting: (row.state === 'open' || row.state === 'ready') && therapyWaiting(p, member),
  }
}
export type TuningView = NonNullable<ReturnType<typeof tuningView>>

function put(p: Pack, member: string, from: Tuned, to: Tuned) {
  const fields = changed(from, to)
  const { conflicts } = patchAgentProfile(
    p,
    member,
    Object.fromEntries(fields.map((field) => [field, { base: from[field], value: to[field] }])),
  )
  if (conflicts.length) refuse('The profile was changed somewhere else in the meantime. Ask for the change again.')
  noteInstructed(p, member)
}

// Agent details → Library keeps every version of a wolf, whoever changed it, so each one can be restored there.
function remember(p: Pack, member: string, by: string, reason: string, now: number) {
  ensureTherapy(p)
  const { draft } = interviewState(p, member)
  p.run(
    'insert into agent_role_versions(member,role,memory,profile,session,approved_by,reason,at) values(?,?,?,?,NULL,?,?,?)',
    member,
    draft.role,
    draft.memory,
    JSON.stringify(versionFields(p, member)),
    by,
    reason,
    now,
  )
}

/** Whether the newest version is the wolf as it is now. An edit by hand leaves none, and replacing it must not lose it. */
function remembered(p: Pack, member: string) {
  ensureTherapy(p)
  const newest = p.rows(
    'select role,memory,profile from agent_role_versions where member=? order by id desc limit 1',
    member,
  )[0]
  const { draft } = interviewState(p, member)
  return (
    newest?.role === draft.role &&
    newest.memory === draft.memory &&
    newest.profile === JSON.stringify(versionFields(p, member))
  )
}

/** The owner takes the exact text on their screen. The wolf's next message already follows it. */
export function useTuning(p: Pack, id: string, version: number, now = Date.now()) {
  return p.tx(() => {
    const row = byId(p, id)
    if (row.state === 'used') return tuningView(p, id)
    if (row.state !== 'open' && row.state !== 'ready') refuse('This change was already put away. Ask for it again.')
    if (row.version !== version) refuse('The text changed while you were reading. Look at it once more.')
    if (!changed(row.base, row.draft).length) refuse('Nothing is different yet.')
    if (drifted(p, row))
      refuse('The profile or notebook was changed somewhere else in the meantime. Ask for the change again.')
    if (!remembered(p, row.member)) remember(p, row.member, 'existing', 'before this change', now - 1)
    put(p, row.member, row.base, row.draft)
    remember(p, row.member, 'owner', row.why || 'changed together in chat', now)
    save(p, row, { state: 'used', field: null }, now)
    return tuningView(p, id)
  })
}

export function undoTuning(p: Pack, id: string, now = Date.now()) {
  return p.tx(() => {
    const row = byId(p, id)
    if (row.state === 'undone') return tuningView(p, id)
    if (row.state !== 'used') refuse('This change isn’t in use.')
    put(p, row.member, row.draft, row.base)
    remember(p, row.member, 'owner', 'undid the last change', now)
    save(p, row, { state: 'undone' }, now)
    return tuningView(p, id)
  })
}

export const tuningChange = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('use'), id: z.uuid(), version: z.number().int() }),
  z.strictObject({ do: z.literal('drop'), id: z.uuid() }),
  z.strictObject({ do: z.literal('undo'), id: z.uuid() }),
])
export function changeTuning(p: Pack, input: z.infer<typeof tuningChange>) {
  if (input.do === 'use') return useTuning(p, input.id, input.version)
  if (input.do === 'undo') return undoTuning(p, input.id)
  const row = byId(p, input.id)
  if (row.state === 'open' || row.state === 'ready') dropProfile(p, row.member)
  return tuningView(p, input.id)
}
