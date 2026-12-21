import type { Pack } from './store.ts'
import { packAlphaContacts } from './command-center-home.ts'
import { pageAccessFor } from './pages.ts'
import { pageRevision } from './page-work.ts'
import { scrub } from './credential-redaction.ts'

const normalize = (text: string) => text.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()

// Only recall questions qualify. Never append a standing transcript to the
// agent prompt, or send a room message to an instruction or work parser.
function recallTopic(input: string) {
  if (input.length > 200 || /[\r\n]/.test(input)) return
  const question = normalize(input).replace(/[?.!]+$/, '').trim()
  const room = /\s+(?:in|on|at|from|to) (?:our |my |the |this )?watering[ -]?hole(?: chat)?$/
  const named = room.test(question)
  const ask = question.replace(room, '')
  if (named && /^(?:what did i (?:just |last )?(?:say|write|send|post|share|tell you)|(?:show|remind) me (?:of )?(?:my |the )?(?:last|latest) (?:post|message))$/.test(ask))
    return { topic: '' }
  const match = /^(?:what(?:'s| is| was)|do you remember|remind me of|repeat|show me) (?:the |my |our |that )?([\p{L}\d -]{1,60})$/u.exec(ask)
  if (!match) return
  const topic = match[1].trim()
  if (!/[\p{L}\d]/u.test(topic)) return
  if (named && /^(?:(?:last|latest) )?(?:post|message)$/.test(topic)) return { topic: '' }
  if (!named && !/^[\p{L}\d-]+(?: [\p{L}\d-]+){0,4} (?:message|word|phrase|note|code|signal|name|motto|number|color|answer)$/u.test(topic)) return
  return { topic }
}

// Called inside the authenticated direct-owner message transaction. Reading
// does not open a room, start a model turn, or post anything back to the Page.
export function wateringRecall(p: Pack, thread: string, text: string, now = Date.now()) {
  const request = recallTopic(text)
  if (!request) return
  const room = p.rows(`select h.page,h.member,g.body from watering_holes h
    join pages g on g.token=h.page and g.member=h.member
    where h.thread=? and g.revoked is null order by h.opened desc limit 1`, thread)[0]
  if (!room) return
  const alpha = packAlphaContacts(p).alpha
  if (alpha?.thread !== thread || alpha.member !== room.member) return
  const access = pageAccessFor(p, room.page)
  if (access.mode !== 'signed-in') return
  const revision = pageRevision(JSON.parse(room.body), alpha.member)
  const recent = p.rows(`select d.question,t.speaker from page_dialogue d join page_turns t using(page,reader,request)
    where d.page=? and d.member=? and d.reader='watering-hole' and t.revision=?
      and d.answer is not null and d.started between ? and ?
    order by d.rowid desc limit 50`, room.page, alpha.member, revision, now - 86_400_000, now)
  const words = (value: string) => ' ' + normalize(value).replace(/[^\p{L}\d]+/gu, ' ').trim() + ' '
  const wanted = words(request.topic)
  const post = recent.find(row => {
    // Older, owner-only rooms used the human display label. Never use a
    // participant display name to select posts in a room with invited readers.
    if (row.speaker !== 'Pack owner' && !(row.speaker === 'Person · Pack owner' && !access.allow.length && !access.packReaders)) return false
    return !request.topic || words(row.question).includes(wanted)
  })
  if (!post || scrub(post.question) !== post.question) return
  const quote = String(post.question).replace(/[\\`*_[\]<>|~]/g, '\\$&').replace(/\r\n?|\n/g, '\n> ')
  return { member: alpha.member, text: `From the shared Watering Hole\n\n> ${quote}` }
}
