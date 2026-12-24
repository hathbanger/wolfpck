import { z } from 'zod'
import { packAlphaContacts } from './command-center-home.ts'
import { scrub } from './credential-redaction.ts'
import { audienceRule } from './page-access.ts'
import { pageRevision, profiles } from './page-identity.ts'
import { roomTopic, type PageBody } from './page-schema.ts'
import { grantPageAccess, pageAccessFor, pageLinks, setPageAccess } from './pages.ts'
import { guestReadiness, welcomeGuest } from './people.ts'
import type { Pack } from './store.ts'
import { wateringHoleFor } from './watering-hole.ts'
import { roomDraft, roomMessages, roomReader } from './watering-queue.ts'
import { roomHasReaders, roomOwnerUpdates, shareRoomResult } from './watering-work.ts'

const post = z.string().regex(/^[0-9a-f]{64}$/)

export const manageOperation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('edit'), topic: roomTopic }),
  z.strictObject({ action: z.literal('invite'), rule: audienceRule }),
  z.strictObject({ action: z.literal('welcome'), rule: audienceRule }),
  z.strictObject({ action: z.literal('uninvite'), rule: audienceRule }),
  z.strictObject({ action: z.literal('dismissAgent'), agent: z.string().regex(/^[0-9a-f]{48}$/) }),
  z.strictObject({ action: z.literal('remove'), post }),
  z.strictObject({ action: z.literal('retry'), post }),
  z.strictObject({ action: z.literal('shareResult'), task: z.uuid(), version: post.nullable() }),
])
type ManageOperation = z.infer<typeof manageOperation>
export const managesRoom = (action: unknown) =>
  manageOperation.options.some((option) => option.shape.action.value === action)

const openRoom = (p: Pack) =>
  p.rows(`select h.*,g.body,g.published from watering_holes h join pages g on g.token=h.page
    where g.revoked is null order by h.opened desc limit 1`)[0]

const decisionChat = (p: Pack, id: string) =>
  p.rows(
    'select thread from tasks where id in (select task from cards where id=? union select task from operations where id=?)',
    id,
    id,
  )[0]?.thread as string | undefined

/** Everything the owner's room screen shows, in one read. Nothing here is posted or passed to a guest. */
export function wateringHoleView(p: Pack, base?: string) {
  const { alpha, contacts } = packAlphaContacts(p)
  const host = alpha?.name ?? null
  const agents = contacts.map(({ member, name }) => ({ member, name }))
  const room = openRoom(p)
  if (!room) return { open: false as const, host, agents }
  const body: PageBody = JSON.parse(room.body)
  const current = alpha?.member === room.member && alpha?.thread === room.thread
  const access = pageAccessFor(p, room.page)
  const updates = roomOwnerUpdates(p, room.page)
  return {
    open: true as const,
    host: current ? host : (p.rows('select name from agents where id=?', room.member)[0]?.name ?? null),
    current,
    agents,
    page: room.page as string,
    url: pageLinks(room.page, base).url,
    opened: room.opened as number,
    topic: body.topic ?? {},
    guests: guestReadiness(
      profiles(p),
      p.id,
      access.mode === 'signed-in' ? access.allow.filter((rule) => rule !== 'owner') : [],
    ),
    visitors: p
      .rows(
        'select id,identity,approved,expires from page_rooms where page=? and ended is null and expires>? and identity is not null order by rowid',
        room.page,
        Date.now(),
      )
      .map(({ id, identity, approved, expires }) => ({
        id: id as string,
        name: String(JSON.parse(identity).name ?? 'Visiting agent'),
        admitted: approved !== null,
        expires: expires as number,
      })),
    hasReaders: roomHasReaders(p, room.page),
    messages: roomMessages(p, room.page, room.member, pageRevision(body, room.member), true),
    draft: roomDraft(p, room.page),
    updates: {
      ...updates,
      decisions: updates.decisions.map((item) => ({ ...item, thread: decisionChat(p, item.id) })),
    },
  }
}

/** Owner changes to the open room. The caller must already have authenticated an admin device. */
export function manageWateringHole(p: Pack, page: string, input: unknown) {
  const op: ManageOperation = manageOperation.parse(input)
  const invited = p.tx(() => {
    const room = openRoom(p)
    if (room?.page !== page) throw Error('This Watering Hole changed or closed. Refresh and try again.')
    if (op.action === 'welcome') {
      const access = pageAccessFor(p, page)
      if (access.mode !== 'signed-in' || !access.allow.includes(op.rule)) throw Error('Invite this person first')
      return op.rule
    }
    if (op.action === 'edit') {
      if (scrub(JSON.stringify(op.topic)) !== JSON.stringify(op.topic))
        throw Error('Remove sensitive material from the name or purpose')
      const body: PageBody = { ...JSON.parse(room.body), topic: op.topic }
      p.run('update pages set body=? where token=?', JSON.stringify(body), page)
    } else if (op.action === 'invite') {
      wateringHoleFor(p, page, room.member)
      grantPageAccess(p, page, op.rule)
    } else if (op.action === 'uninvite') {
      const access = pageAccessFor(p, page)
      if (access.mode === 'signed-in')
        setPageAccess(p, page, { ...access, allow: access.allow.filter((rule) => rule !== op.rule) })
    } else if (op.action === 'dismissAgent') {
      p.run('update page_rooms set ended=? where id=? and page=? and ended is null', Date.now(), op.agent, page)
    } else if (op.action === 'remove') {
      // Work already started from the post keeps running in its agent's own chat.
      for (const table of ['watering_queue', 'watering_visits'])
        p.run(`delete from ${table} where page=? and request=?`, page, op.post)
      for (const table of ['page_dialogue', 'page_turns'])
        p.run(`delete from ${table} where page=? and reader=? and request=?`, page, roomReader, op.post)
    } else if (op.action === 'retry') {
      wateringHoleFor(p, page, room.member)
      p.run(
        'update watering_queue set tries=0,next_at=0,failed=null,error=null where page=? and request=? and failed is not null',
        page,
        op.post,
      )
    } else shareRoomResult(p, page, op.task, op.version)
  })
  // People live outside the Pack's database, so this runs once the room check has passed.
  const invite = invited && welcomeGuest(profiles(p), p.id, invited)
  return invite ? { token: invite.token, expires: invite.expires } : undefined
}
