import type { AgentIdentity } from './extensions/api.ts'
import type { Pack } from './store.ts'
import type { PageQuestion } from './page-interactions.ts'
import { scrub } from './credential-redaction.ts'
import { pageAccessFor } from './pages.ts'
import { resolveSeat } from './page-rooms.ts'
import { activeParticipant, requirePlanGrant } from './page-work.ts'
import { wateringHoleFor } from './watering-hole.ts'
import { roomHasReaders, roomJobNote, roomJobs } from './watering-work.ts'

export const roomReader = 'watering-hole'
export type RoomAnswer = (request: PageQuestion, live?: (text: string) => void) => Promise<string>

type Draft = { request: string; text: string; shown: () => boolean }
const drafts = new WeakMap<Pack, Map<string, Draft>>()

/** The reply being written in this room, as far as it can be shown. It is never saved. */
export function roomDraft(p: Pack, page: string) {
  const draft = drafts.get(p)?.get(page)
  return draft?.text && draft.shown() ? { request: draft.request, text: draft.text } : null
}

// A credential can only be recognised once it is whole, so hold back the last
// word. If anything would be redacted, show no more of this reply.
function writeDraft(p: Pack, page: string, request: string, shown: () => boolean) {
  const rooms = drafts.get(p) ?? new Map<string, Draft>()
  drafts.set(p, rooms)
  const draft: Draft = { request, text: '', shown }
  rooms.set(page, draft)
  let withheld = false
  return (written: string) => {
    if (withheld || rooms.get(page) !== draft) return
    const text = written.slice(0, 4000).replace(/\S+$/, '')
    withheld = scrub(text) !== text
    draft.text = withheld ? '' : text
  }
}
export type RoomSponsor =
  { kind: 'operator' } | { kind: 'person'; session: string } | { kind: 'agent'; room: string; agent: AgentIdentity }
export type RoomPost = {
  page: string
  member: string
  revision: string
  request: string
  text: string
  speaker: string
  sponsor: RoomSponsor
  visitor?: { pack: string; member: string; author: string }
}

const attempts = 3
const retryAfter = [5_000, 20_000]
const active = new WeakMap<Pack, Map<string, Promise<void>>>()

/** Saves a post before anything tries to answer it. The same request again returns or retries the original. */
export function postToRoom(p: Pack, post: RoomPost, now = Date.now()) {
  if (scrub(post.text) !== post.text) throw Error('Remove sensitive material before posting')
  p.tx(() => {
    const { page, request, member, revision, speaker, text, visitor } = post
    const prior = p.rows(
      `select d.question,d.member,d.answer,t.speaker,t.revision,v.pack from page_dialogue d join page_turns t using(page,reader,request)
      left join watering_visits v on v.page=d.page and v.request=d.request where d.page=? and d.reader=? and d.request=?`,
      page,
      roomReader,
      request,
    )[0]
    if (
      prior &&
      (prior.question !== text ||
        prior.member !== member ||
        prior.revision !== revision ||
        prior.speaker !== speaker ||
        (prior.pack ?? undefined) !== visitor?.pack)
    )
      throw Error('Request changed')
    if (prior?.answer) return
    if (!prior) {
      const waiting = p.one('select count(*) n from watering_queue where page=? and failed is null', page).n
      const usage = p.one(
        `select count(*) room,count(case when t.speaker=? then 1 end) speaker from page_dialogue d
        join page_turns t using(page,reader,request) where d.page=? and d.reader=? and d.started>?`,
        speaker,
        page,
        roomReader,
        now - 3_600_000,
      )
      if (waiting >= 20)
        throw Error('Twenty posts are already waiting for a reply. Post again after the room catches up.')
      if (usage.speaker >= 20 || usage.room >= 60)
        throw Error('This room has reached its limit for the hour. Post again later.')
      p.run('insert into page_turns values(?,?,?,?,?)', page, roomReader, request, revision, speaker)
      p.run('insert into page_dialogue values(?,?,?,?,?,null,?)', page, roomReader, request, member, text, now)
      if (visitor)
        p.run(
          'insert into watering_visits values(?,?,?,?,?)',
          page,
          request,
          visitor.pack,
          visitor.member,
          visitor.author,
        )
    }
    p.run(
      `insert into watering_queue(page,request,sponsor) values(?,?,?) on conflict(page,request) do update
      set sponsor=excluded.sponsor,tries=case when failed is null then tries else 0 end,
        next_at=case when failed is null then next_at else 0 end,failed=null`,
      page,
      request,
      JSON.stringify(post.sponsor),
    )
  })
}

/** The room as its readers see it: every post, including those still waiting and those that got no reply. */
export function roomMessages(p: Pack, page: string, member: string, revision: string, owner = false) {
  const jobs = roomJobs(p, page, owner)
  return p
    .rows(
      `select d.question,d.answer,d.started,coalesce(v.author,a.name) author,d.request,t.speaker,
      case when d.answer is not null then null when q.failed is null then 'waiting' else 'failed' end state
    from page_dialogue d join page_turns t using(page,reader,request) join agents a on a.id=d.member
    left join watering_visits v on v.page=d.page and v.request=d.request
    left join watering_queue q on q.page=d.page and q.request=d.request
    where d.page=? and d.reader=? and d.member=? and t.revision=? and (d.answer is not null or q.request is not null)
    order by d.rowid desc limit 50`,
      page,
      roomReader,
      member,
      revision,
    )
    .reverse()
    .map(({ state, ...row }) => ({
      ...row,
      ...(state && { state }),
      ...(jobs.has(row.request) && { work: jobs.get(row.request) }),
    }))
}

function sponsored(p: Pack, page: string, member: string, revision: string, sponsor: RoomSponsor) {
  if (sponsor.kind === 'person') requirePlanGrant(p, activeParticipant(p, sponsor.session), page, revision, 'agents')
  if (sponsor.kind === 'agent') resolveSeat(p, page, sponsor.room, sponsor.agent, false)
  p.one('select token from pages where token=? and revoked is null', page)
  if (!wateringHoleFor(p, page, member)) throw Error('Room unavailable')
}

async function answerNext(p: Pack, page: string, answer: RoomAnswer) {
  const row = p.rows(
    `select q.*,d.question,d.member,d.rowid position,t.speaker,t.revision,v.pack visitor,v.member visitorMember,g.body
    from watering_queue q join page_dialogue d on d.page=q.page and d.reader=? and d.request=q.request
    join page_turns t on t.page=d.page and t.reader=d.reader and t.request=d.request join pages g on g.token=q.page and g.revoked is null
    left join watering_visits v on v.page=q.page and v.request=q.request
    where q.page=? and q.failed is null order by d.rowid limit 1`,
    roomReader,
    page,
  )[0]
  if (!row || row.next_at > Date.now()) return false
  const sponsor: RoomSponsor = JSON.parse(row.sponsor)
  const check = () => {
    try {
      sponsored(p, page, row.member, row.revision, sponsor)
    } catch (error) {
      // A busy database is worth another try. Ended access is not: withdraw the post.
      if (sponsor.kind !== 'operator' && (error as { code?: string }).code !== 'ERR_SQLITE_ERROR') return false
      throw error
    }
    return true
  }
  const withdraw = () =>
    p.tx(() => {
      for (const table of ['watering_queue', 'watering_visits'])
        p.run(`delete from ${table} where page=? and request=?`, page, row.request)
      for (const table of ['page_dialogue', 'page_turns'])
        p.run(`delete from ${table} where page=? and reader=? and request=?`, page, roomReader, row.request)
    })
  try {
    if (!check()) {
      withdraw()
      return true
    }
    const history = p
      .rows(
        `select d.request,d.question,d.answer,coalesce(v.author,a.name) author,t.speaker from page_dialogue d
      join page_turns t using(page,reader,request) join agents a on a.id=d.member left join watering_visits v on v.page=d.page and v.request=d.request
      where d.page=? and d.reader=? and d.member=? and t.revision=? and d.answer is not null and d.rowid<? order by d.rowid desc limit 12`,
        page,
        roomReader,
        row.member,
        row.revision,
        row.position,
      )
      .reverse()
    const jobNote = roomJobNote(p, page)
    const live = row.tries
      ? undefined
      : writeDraft(p, page, row.request, () => {
          try {
            return check()
          } catch {
            return false
          }
        })
    const reply = await answer(
      {
        member: row.visitorMember ?? row.member,
        page: row.body,
        text: row.speaker + ' — ' + row.question,
        shared: true,
        code: !roomHasReaders(p, page),
        ...(row.visitor && { visitor: { pack: row.visitor, facts: !roomHasReaders(p, page) } }),
        history: history.map((turn) => ({
          question: turn.speaker + ' — ' + turn.question,
          answer: turn.author + ' — ' + turn.answer + jobNote(turn.request),
        })),
      },
      live,
    )
    if (!check()) {
      withdraw()
      return true
    }
    if (!reply.trim() || scrub(reply) !== reply) throw Error('The reply could not be shown')
    p.tx(() => {
      p.run(
        'update page_dialogue set answer=? where page=? and reader=? and request=? and answer is null',
        reply,
        page,
        roomReader,
        row.request,
      )
      p.run('delete from watering_queue where page=? and request=?', page, row.request)
    })
  } catch (error) {
    if (!p.db.isOpen) return false
    const tries = row.tries + 1
    const message = scrub(error instanceof Error ? error.message : 'unexpected error').slice(0, 300)
    console.error('Watering Hole reply:', JSON.stringify({ pack: p.id, tries, message }))
    p.run(
      'update watering_queue set tries=?,next_at=?,failed=?,error=? where page=? and request=?',
      tries,
      Date.now() + (retryAfter[tries - 1] ?? 0),
      tries >= attempts ? Date.now() : null,
      message,
      page,
      row.request,
    )
  } finally {
    drafts.get(p)?.delete(page)
  }
  return true
}

/** Answers this room's waiting posts one at a time, oldest first. */
export function settleRoom(p: Pack, page: string, answer: RoomAnswer): Promise<void> {
  const rooms = active.get(p) ?? new Map<string, Promise<void>>()
  active.set(p, rooms)
  const running = rooms.get(page)
  if (running) return running
  const work = (async () => {
    while (p.db.isOpen && (await answerNext(p, page, answer)));
  })().finally(() => rooms.delete(page))
  rooms.set(page, work)
  return work
}

/** Waits for one post's reply. A post still waiting afterwards stays saved and is answered later. */
export async function awaitReply(p: Pack, page: string, request: string, answer: RoomAnswer, wait = 45_000) {
  const deadline = Date.now() + wait
  const due = () =>
    p.rows(
      'select 1 from watering_queue where page=? and request=? and failed is null and next_at<=?',
      page,
      request,
      Date.now(),
    ).length > 0
  const blocked = () =>
    p.rows('select 1 from watering_queue where page=? and failed is null and next_at>?', page, Date.now()).length > 0
  while (due() && !blocked() && Date.now() < deadline) {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      settleRoom(p, page, answer),
      new Promise((done) => {
        timer = setTimeout(done, deadline - Date.now())
      }),
    ])
    clearTimeout(timer)
  }
}

/** Picks up posts left by a restart, a failed attempt or a caller that stopped waiting. */
export function tickRooms(p: Pack, answer: RoomAnswer, now = Date.now()) {
  for (const { page } of p.rows('select distinct page from watering_queue where failed is null and next_at<=?', now))
    settleRoom(p, page, answer).catch((error) =>
      console.error('Watering Hole queue:', error instanceof Error ? error.message : 'unexpected error'),
    )
}
