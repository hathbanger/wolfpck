// Text rules for @agent tags, shared by the host and the desktop composer.
// A tag is a reference bound to a member ID. It never addresses or assigns work.
export type AgentMention = { member: string; name: string; start: number }

const word = /[\p{L}\p{N}_]/u
export const mentionLimit = 20
export const mentionEnd = (mention: AgentMention) => mention.start + mention.name.length + 1

const startsTag = (text: string, at: number) => at === 0 || /[\s([{"'“‘]/u.test(text[at - 1])
const wordAt = (text: string, at: number) => at < text.length && word.test(String.fromCodePoint(text.codePointAt(at)!))

// Keep only tags whose exact label is still in the text at the recorded place.
export function mentionsIn(text: string, mentions: readonly AgentMention[]) {
  let end = 0
  return [...mentions]
    .sort((a, b) => a.start - b.start)
    .filter((mention) => {
      if (
        mention.start < end ||
        !startsTag(text, mention.start) ||
        text.slice(mention.start, mentionEnd(mention)) !== '@' + mention.name ||
        wordAt(text, mentionEnd(mention))
      )
        return false
      end = mentionEnd(mention)
      return true
    })
}

// Carry tags across one edit. An edit that touches a tag turns it back into plain text.
export function moveMentions(before: string, after: string, mentions: readonly AgentMention[]) {
  if (before === after || !mentions.length) return mentionsIn(after, mentions)
  const shortest = Math.min(before.length, after.length)
  let head = 0
  while (head < shortest && before[head] === after[head]) head++
  let tail = 0
  while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  return mentionsIn(
    after,
    mentions.flatMap((mention) => {
      if (mentionEnd(mention) <= head) return [mention]
      if (mention.start >= before.length - tail)
        return [{ ...mention, start: mention.start + after.length - before.length }]
      return []
    }),
  )
}

export function trimMentions(text: string, mentions: readonly AgentMention[]) {
  const lead = text.length - text.trimStart().length
  return mentions.map((mention) => ({ ...mention, start: mention.start - lead }))
}

// The tag being typed at the caret. Email addresses and existing tags do not open one.
export function mentionQuery(text: string, caret: number, mentions: readonly AgentMention[]) {
  if (caret < 1) return
  const start = text.lastIndexOf('@', caret - 1)
  if (start < 0 || !startsTag(text, start)) return
  const query = text.slice(start + 1, caret)
  if (query.length > 60 || /[\n\r]/.test(query) || /^\s/.test(query)) return
  if (mentions.some((mention) => mention.start <= start && start < mentionEnd(mention))) return
  return { start, end: caret, query }
}

export function mentionMatches<T extends { name: string }>(agents: readonly T[], query: string) {
  const wanted = ' ' + query.toLowerCase()
  return agents.filter((agent) => (' ' + agent.name.toLowerCase()).includes(wanted))
}

export function insertMention(
  text: string,
  mentions: readonly AgentMention[],
  range: { start: number; end: number },
  agent: { id: string; name: string },
) {
  const rest = text.slice(range.end)
  const label = '@' + agent.name + (/^\s/.test(rest) ? '' : ' ')
  const next = text.slice(0, range.start) + label + rest
  return {
    text: next,
    mentions: mentionsIn(next, [
      ...mentions.flatMap((mention) =>
        mentionEnd(mention) <= range.start
          ? [mention]
          : mention.start >= range.end
            ? [{ ...mention, start: mention.start + next.length - text.length }]
            : [],
      ),
      { member: agent.id, name: agent.name, start: range.start },
    ]),
    caret: range.start + agent.name.length + 2,
  }
}

// Group routing reads a leading @Name as an address. A confirmed tag must not act as one.
export function withoutTagMarks(text: string, mentions: readonly AgentMention[] = []) {
  return [...mentions]
    .sort((a, b) => b.start - a.start)
    .reduce((value, mention) => value.slice(0, mention.start) + value.slice(mention.start + 1), text)
}
