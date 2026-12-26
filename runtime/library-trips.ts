import { packAlphaContacts } from './command-center-home.ts'
import { scrub } from './credential-redaction.ts'
import { lastUpdated } from './doc-freshness.ts'
import { excerpts, matches } from './library-text.ts'
import { storedWorkspace } from './pack-config.ts'
import { pageRevision } from './page-identity.ts'
import { projectLibrary } from './project-library.ts'
import type { Pack } from './store.ts'
import { indexedPathAllowed, sharedDeniedSourcePaths } from './toolkit/sources.ts'
import { wateringFacts } from './watering-facts.ts'
import { roomMessages } from './watering-queue.ts'

export type TripSource = { key: string; title: string; detail: string; updated?: string }
export type Trip = {
  pack: string
  room: 'read' | 'empty' | 'closed'
  library: 'read' | 'unavailable'
  sources: TripSource[]
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const travel =
  /\b(?:packs?|watering holes?|library|libraries|librarian|room|go to|visit|trip|ask|learn|borrow|steal|bring|compare)\b/
const everyone = /\b(?:other|another|every|each|all(?: (?:of )?(?:the|my|our))?) (?:other )?packs?\b/
const back = /\b(?:they|them|their|theirs|there)\b/
const mostPacks = 5
export const packName = (p: Pack) => String(p.one('select name from pack').name)

/** The other Packs a question sends the Librarian to: named in it, reopened by a follow-up, or still being discussed. */
export function destinations(question: string, others: readonly Pack[], keys: string[], previousKeys: string[]) {
  const asked = ' ' + plain(question) + ' '
  const visited = (list: string[]) => others.filter((p) => list.some((key) => key.startsWith(`pack/${p.id}/`)))
  const named = others.filter((p) => {
    const name = plain(packName(p))
    // A one-word name can also be an ordinary word, so it needs a hint that a Pack is meant.
    return name && asked.includes(` ${name} `) && (name.includes(' ') || travel.test(asked.replace(` ${name} `, ' ')))
  })
  const chosen = named.length ? named : everyone.test(asked) ? others : visited(keys)
  return (chosen.length ? chosen : back.test(asked) ? visited(previousKeys) : []).slice(0, mostPacks)
}

function openRoom(p: Pack) {
  const row = p.rows(`select h.page,h.member,g.body from watering_holes h join pages g on g.token=h.page
    where g.revoked is null order by h.opened desc limit 1`)[0]
  if (!row || packAlphaContacts(p).alpha?.member !== row.member) return
  return roomMessages(p, row.page, row.member, pageRevision(JSON.parse(row.body), row.member))
}

/** Read what a Pack shares with its own team and its room. Agents' private notes, personal chats and restricted folders stay home. */
export async function visitPack(p: Pack, words: string[], question: string, share: number): Promise<Trip> {
  const pack = packName(p)
  const key = (rest: string) => `pack/${p.id}/${rest}`
  const sources: TripSource[] = []
  const posts = openRoom(p)
  if (posts?.length)
    sources.push({
      key: key('room'),
      title: `${pack}: Watering Hole`,
      detail: scrub(
        posts
          .slice(-16)
          .map(
            (post) =>
              `${post.speaker}, ${new Date(post.started).toISOString().slice(0, 10)}: ${post.question.slice(0, 1200)}` +
              (post.answer ? `\n${post.author}: ${post.answer.slice(0, 1800)}` : ''),
          )
          .join('\n\n'),
      ).slice(-Math.floor(24_000 / share)),
    })

  const memories = p
    .rows(
      `select m.id,v.title,v.body,v.kind,v.at from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head
      where m.visibility='shared' and v.state='active' order by v.at desc limit 200`,
    )
    .map((row) => ({ row, score: matches(row.title, words) * 3 + matches(row.body, words) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.ceil(8 / share))
  for (const { row } of memories)
    sources.push({
      key: key('memory/' + row.id),
      title: `${pack}: ${scrub(row.title)}`,
      detail: scrub(row.body).slice(0, 1500),
      updated: new Date(row.at).toISOString().slice(0, 10),
    })

  let library: Trip['library'] = 'unavailable'
  try {
    const home = storedWorkspace(p).homebase
    const source =
      home &&
      p.rows("select id,kind,location from kit_sources where kind='disk' and owner is null and location=?", home)[0]
    if (source) {
      const denied = sharedDeniedSourcePaths(p, source)
      const passages = new Map<string, string>()
      const { cards } = await projectLibrary(
        p,
        (path, raw) => {
          passages.set(path, excerpts(raw, words))
        },
        '',
        AbortSignal.timeout(20_000),
        (path) => indexedPathAllowed(path, denied),
      )
      const readable = cards.filter((card) => card.state !== 'unavailable')
      const best = readable
        .map((card) => ({
          card,
          score:
            matches(card.title + ' ' + card.path, words) * 3 +
            matches(passages.get(card.path) ?? '', words) +
            (/^readme\.md$/i.test(card.path) ? 0.5 : 0),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.ceil(5 / share))
      const dates = await lastUpdated(
        home,
        best.map(({ card }) => card.path),
      )
      for (const { card } of best)
        sources.push({
          key: key('doc/' + card.path),
          title: `${pack}: ${card.title}`,
          detail: passages.get(card.path) || card.bullets.join('\n'),
          ...(dates.has(card.path) && { updated: dates.get(card.path) }),
        })
      if (readable.length)
        sources.push({
          key: key('shelves'),
          title: `${pack}: library shelves`,
          detail: readable
            .slice(0, 60)
            .map((card) => `${card.title} (${card.path})`)
            .join('\n'),
        })
      library = 'read'
    }
  } catch {
    // The rest of the visit is still worth having.
  }
  sources.push({
    key: key('work'),
    title: `${pack}: current work`,
    detail: (await wateringFacts(p, question)).slice(0, 9000),
  })
  return { pack, room: posts ? (posts.length ? 'read' : 'empty') : 'closed', library, sources }
}
