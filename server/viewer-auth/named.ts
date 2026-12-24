import { viewerEmails, type Viewer } from '../../runtime/page-access.ts'

const page = `(?:it|this|that|here|(?:the|this|that)\\s+(?:wolf)?page)`
const before = `(?:(?:please|pls|plz|ok|okay|yes|yep|yeah|yup|sure|hey|hi|thanks|cool|great|now|just|also|then|and|go ahead and|<@\\w+>)[\\s,:]+)*`
const after = `(?:[\\s,]+(?:please|pls|plz|now|too|thanks|thank you|ty|asap))*`
const polite = `(?:(?:can|could|will|would)\\s+(?:you|u|ya)\\s+)?`
const stuck = `(?:still\\s+)?(?:can'?t|cannot|can not|couldn'?t|could not|is unable to|isn'?t able to|is not able to)\\s+(?:even\\s+)?(?:open|see|view|access|load|read|get into|get in|get)`
const whole = (body: string) => new RegExp(`^${before}${polite}${before}${body}${after}$`, 'iu')

// Each pattern covers a whole sentence, and every sentence has to match one. Anything extra makes the message name nobody.
const requests = [
  whole(`(?:let|allow|admit)\\s+(.+?)\\s+(?:back\\s+)?(?:in|into\\s+${page}|in\\s+to\\s+${page})`),
  whole(`(?:approve|admit)\\s+(.+?)(?:\\s+(?:to|for|on)\\s+${page})?`),
  whole(`add\\s+(.+?)\\s+to\\s+${page}`),
  whole(`give\\s+(.+?)\\s+access(?:\\s+to\\s+${page})?`),
  whole(`share\\s+${page}\\s+with\\s+(.+?)`),
]
const repairs = whole(`(?:fix|sort|unblock)\\s+(?:it|this|that|these)(?:\\s+out)?`)
const complaints = [
  whole(`(.+?)\\s+${stuck}(?:\\s+(?:${page}|these|those|in))?(?:\\s+(?:yet|still|either))?`),
  whole(
    `(.+?)(?:\\s+is|'s)\\s+(?:already\\s+)?(?:on|in)\\s+(?:all\\s+(?:\\w+\\s+)?|the\\s+|our\\s+|my\\s+)?(?:wolfpack\\s+)?(?:packs?|team)`,
  ),
]
const filler = whole(
  `(?:frustrating|annoying|ugh+|argh+|hmm+|damn|dang|oops|sorry|hey|hi|hello|thanks|thank you|ty|please|pls|<@\\w+>|${page})?`,
)
const friendly =
  /(?:🙏|👍|✅|🙂|😊|😅|😂|🎉|😞|😢|🥲|❤)[\u{1F3FB}-\u{1F3FF}\ufe0f]*|:(?:pray|\+1|thumbsup|white_check_mark|slightly_smiling_face|smile|joy|tada|disappointed|cry|heart):/gu
const notNames = new Set(
  `another-link all any anybody anyone but each every everybody everyone except excluding he her him me minus neither no nobody none nor not only or other others
  save she someone than that them they this those us without you`.split(/\s+/),
)

export const firstName = (name: string) => name.split(/\s+/)[0]

/** The people the owner's own message plainly asks to let in: “let Sam in”, or “fix this, Sam can't open it”. A message that says anything else names nobody. */
export function letIn(message: string, token: string) {
  // Only a link to the Page being approved means “this page”. Any other link is about something else.
  const text = message
    .replace(/[’‘]/g, "'")
    .replace(/<mailto:([^|>\s]+)(?:\|[^>]*)?>/g, '$1')
    .replace(/<?https?:\/\/[^\s>]*[^\s>.,!?)]>?/g, (link) =>
      new RegExp(`/p/${token}(?![a-f0-9])`).test(link) ? ' this page ' : ' another-link ',
    )
    .replace(friendly, ' ')
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence))
  const names: string[] = []
  const claimed: string[] = []
  let repair = false
  const read = (sentence: string): boolean => {
    const bare = sentence.replace(/[\s.!?,:;)]+$/u, '')
    if (/\?\W*$/.test(sentence) && !/\b(?:can|could|will|would)\s+(?:you|u|ya)\b/i.test(bare)) return false
    if (filler.test(bare)) return true
    if (repairs.test(bare)) return (repair = true)
    const asked = requests.map((pattern) => pattern.exec(bare)?.[1]).find(Boolean)
    const people = plainNames(asked ?? complaints.map((pattern) => pattern.exec(bare)?.[1]).find(Boolean))
    if (!people) return false
    ;(asked ? names : claimed).push(...people)
    return true
  }
  const understood = sentences.every((sentence) => {
    if (read(sentence)) return true
    const clauses = sentence.split(/\s*[,;]\s*(?:and\s+|because\s+)?/)
    return clauses.length > 1 && clauses.every(read)
  })
  if (!understood || (claimed.length && !repair)) return []
  return [...names, ...claimed]
}

function plainNames(found?: string) {
  const names = found
    ?.split(/\s*(?:,|&|\band\b)\s*/i)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  const plain =
    names?.length &&
    names.every((name) => {
      const words = name.split(' ')
      return (
        words.length <= 3 &&
        words.every((word) => /^@?[\p{L}\p{N}][\p{L}\p{N}@.:_+'-]*$/u.test(word) && !notNames.has(word))
      )
    })
  return plain ? names : undefined
}

/** An account nobody saved needs its exact email or @login, since anyone can pick a familiar name. */
export function namedBy(
  message: string,
  token: string,
  names: string[],
  viewer: Viewer,
): 'in full' | 'by one name' | undefined {
  const asked = new Set(letIn(message, token))
  const has = (options: string[]) => options.some((option) => asked.has(option.toLowerCase()))
  const login = viewer.login
    ? ['@' + viewer.login, 'github:' + viewer.login, ...(names.length ? [viewer.login] : [])]
    : []
  if (has([...viewerEmails(viewer), ...login, ...names.filter((name) => /\s/.test(name))])) return 'in full'
  return has(names.map(firstName)) ? 'by one name' : undefined
}
