import { ownerRequest, ownText } from './authority/owner-request.ts'
import type { Pack } from './store.ts'
import type { Word, Words } from './taught-judge.ts'
import { scrub, type Row } from './toolkit/contracts.ts'

// Finds what the owner wrote that may bear on a lesson. Code decides which messages count. What they mean is left to the
// reader.

const partLength = 8_000
const overlap = 400
/** The last of what they wrote is always shown with the card, whether or not it was read before. */
const recentRoom = 10_000
/** Words from before the lesson that share a word with the card, when there is no number to go by. */
const wordedRoom = 10_000

/** Their words in an event: a message or an answer, what they typed or picked on a choice card, a note on a contribution. */
const written = `coalesce(case e.kind when 'text' then iif(json_type(e.body,'$.text')='text',json_extract(e.body,'$.text'),null)
  when 'outcome' then json_extract(e.body,'$.feedback')
  when 'decision' then iif(json_extract(e.body,'$.custom'),json_extract(e.body,'$.answer'),
    (select json_extract(value,'$.label') from json_each(e.body,'$.options') where json_extract(value,'$.id')=json_extract(e.body,'$.answer'))) end,'')`

type Text = { event: string; position: number; text: string; where: Word['where']; answering?: string; picked?: string }

/**
 * Everything the owner typed or picked that this wolf's lessons have to respect, in any chat and on any card. Hidden
 * messages can still hold. These words only ever limit a lesson, so a message too many costs the owner a question.
 */
function ownerTexts(p: Pack, member: string, card: Row): Text[] {
  return p
    .rows(
      `select e.rowid position,e.id,${written} text,(h.owner=?1 or h.peer=?1 or h.id in (?2,?3)) own,
        json_extract(c.scope,'$.question') answering,json_extract(c.scope,'$.taught.lesson') proposed,json_extract(c.scope,'$.taught.answer') proposal
        from events e join threads h on h.id=e.thread left join cards c on c.id=json_extract(e.body,'$.request')
        where e.author='owner' and e.kind in ('text','decision','outcome') and ${written}!='' and json_extract(e.body,'$.lesson') is null
          and json_extract(e.body,'$.firstAssignment') is null and json_extract(e.body,'$.composed') is null and json_extract(e.body,'$.ownerHandoff') is null
        order by e.rowid`,
      member,
      card.thread,
      card.origin,
    )
    .map((row) => ({
      event: String(row.id),
      position: Number(row.position),
      text: scrub(ownText(String(row.text))),
      where: row.own ? ('this chat' as const) : ('another chat' as const),
      ...(row.answering && { answering: scrub(String(row.answering)) }),
      ...(row.proposed && row.proposal === row.text && { picked: String(row.proposed) }),
    }))
    .filter(({ text }) => text)
}

/** Long messages are read in overlapping parts. Every part is kept, so the end of a long paste counts like its start. */
function parts(one: Text, lesson: Row, before: boolean): Word[] {
  const { text, picked, ...rest } = one
  const starts = [0]
  while (starts.at(-1)! + partLength < text.length) starts.push(starts.at(-1)! + partLength - overlap)
  return starts.map((at, part) => ({
    ...rest,
    part,
    last: part === starts.length - 1,
    text: text.slice(at, at + partLength),
    ...(picked === lesson.id && { picked: true }),
    ...(before && { before }),
  }))
}

/** Every word. One that joins letters to a number, such as PR7, also counts as its parts. */
const split = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((word) => [
      word,
      ...(/^(\p{L}+\p{N}+|\p{N}+\p{L}+)$/u.test(word) ? word.match(/\p{L}+|\p{N}+/gu)! : []),
    ]),
  )

/**
 * What they wrote before the lesson about the very item on this card. The item is what this card names and the question the
 * lesson came from did not. The question's numbers always count. Other words, and everything in the context, such as a
 * title, count from the rarest up while there is room.
 */
function naming(earlier: readonly Text[], lesson: Row, scope: Row): Text[] {
  const known = split(String(lesson.question))
  const numbers = [...split(`${scope.question} ${scope.merge?.number ?? ''}`)].filter(
    (word) => /\d/.test(word) && !known.has(word),
  )
  const words = [...split(`${scope.question}\n${scope.context ?? ''}`)].filter(
    (word) => !known.has(word) && !numbers.includes(word),
  )
  const written = earlier.map((one) => ({ one, words: split(one.text) }))
  const found = new Set<Text>()
  for (const word of numbers) for (const { one, words } of written) if (words.has(word)) found.add(one)
  let room = wordedRoom
  const named = words
    .map((word) => written.filter(({ words }) => words.has(word)).map(({ one }) => one))
    .filter((hits) => hits.length)
    .sort((a, b) => a.length - b.length)
  for (const hits of named) {
    const more = hits.filter((one) => !found.has(one))
    room -= more.reduce((sum, { text }) => sum + text.length, 0)
    if (room < 0) break
    for (const one of more) found.add(one)
  }
  return [...found]
}

/** Changes whenever the owner writes anything that could count. */
export function wordsDigest(p: Pack, member: string, card: Row) {
  const texts = ownerTexts(p, member, card)
  return `${texts.length}:${texts.at(-1)?.event ?? ''}`
}

/** What a routine was told to do. It is the owner's standing word on its own jobs, and no message holds it. */
function routineWords(p: Pack, root: string, position: number, lesson: Row): Word[] {
  return p
    .rows(
      `select r.id,r.instruction from chat_routines r where r.id in (
        select x.routine from chat_routine_ticks x join tasks t on t.id=x.task where t.root=?)`,
      root,
    )
    .flatMap(({ id, instruction }) =>
      parts({ event: 'routine:' + id, position, text: scrub(String(instruction)), where: 'this chat' }, lesson, false),
    )
}

/** The owner's words for one lesson and one card, sorted by what still has to be read. Undefined means some are gone. */
export function wordsFor(p: Pack, member: string, card: Row, lesson: Row): Words | undefined {
  const scope = JSON.parse(card.scope)
  const texts = ownerTexts(p, member, card)
  const position = (event: string) => Number(p.rows('select rowid position from events where id=?', event)[0]?.position)
  const taught = position(lesson.taught)
  const readTo = position(lesson.read_to)
  const stored = new Set(
    p
      .rows('select event,part from taught_words where lesson=?', lesson.id)
      .map(({ event, part }) => `${event}:${part}`),
  )
  // Deleting a chat does not lift a hold that was in it.
  if (!taught || !readTo) return
  const after = texts.filter((one) => one.position > taught).flatMap((one) => parts(one, lesson, false))
  const kept = after.filter(({ event, part }) => stored.has(`${event}:${part}`))
  if (kept.length < stored.size) return
  const earlier = texts.filter((one) => one.position < taught)
  // What the action's own check would read for this job, as far as it is older than the lesson.
  const task = p.one('select * from tasks where id=?', card.task)
  const request = ownerRequest(p, task, { about: scope.merge?.number })
  const asked = new Set(request?.said.map(({ id }) => id))
  const before = [...new Set([...naming(earlier, lesson, scope), ...earlier.filter(({ event }) => asked.has(event))])]
  let room = recentRoom
  const recent = after.toReversed().filter(({ text }) => (room -= text.length) >= 0)
  return {
    before: before.flatMap((one) => parts(one, lesson, true)),
    kept: [...kept, ...routineWords(p, card.root, Number(texts.at(-1)?.position ?? taught) + 1, lesson)],
    recent,
    unread: after.filter((one) => one.position > readTo),
  }
}

/** Records how far this lesson has read, with what it found. Nothing moves when the lesson changed or was read meanwhile. */
export function keepProgress(p: Pack, lesson: Row, from: string, read: readonly Word[], found: readonly Word[]) {
  // A message counts as read once its last part was.
  const to = read.findLast(({ last }) => last)?.event
  return p.tx(() => {
    const moved = p.run(
      'update taught_lessons set read_to=? where id=? and version=? and read_to=?',
      to ?? from,
      lesson.id,
      lesson.version,
      from,
    ).changes
    if (!moved) return from
    for (const { event, part } of found)
      p.run('insert or ignore into taught_words values(?,?,?)', lesson.id, event, part)
    return to ?? from
  })
}
