// A relay instruction is authored in the member's personal chat. Only the quoted
// payload is shareable. Ordinary chat, model replies and group messages stay private.
export type RelayPermission = {
  label: string
  text?: string
  audience?: string
  namedOnly?: boolean
}
const labelPattern = '[a-z][a-z0-9 -]{0,40}?'
const quote = '["“]([^"”]{1,2000})["”]'
const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Parse the envelope separately from the literal. Punctuation and agent names inside
// the quoted payload are data. Each accepted condition names the future requester.
const audienceField = String.raw`@?(?<audience>[\p{L}\p{N}][\p{L}\p{N} _.'’\-]{0,59}?)`
const messageKind = '(?:message|note|line|phrase)'
const condition = String.raw`(?:only )?(?:if|when|until) (?:he|she|they|\k<audience>) asks?(?: you)?(?: for (?:it|the ${messageKind}))?`
const passVerb = '(?:pass(?: on)?|relay|give|send|share|hold|save|keep)'
const declaration = `(?:the ${messageKind} is *:? *)?«payload»(?: is the ${messageKind})?[.!]?`
const storedFirst = new RegExp(
  String.raw`^(?:hold(?: on ?to)?|hang on to|keep|save|remember) (?:this|the|my|a) ${messageKind}\s*[:,]?\s*«payload»\s*[.,;!]?\s+(?:(?:and|then) )?${passVerb} (?:it|that|this|the ${messageKind}) (?:to|with|for) ${audienceField},? (?:but )?(?:only )?(?:if|when) (?:they|he|she|\k<audience>) asks?(?: you)?(?: for (?:it|the ${messageKind}|["“](?:the )?(?<label>${labelPattern})["”]))?[.!?]?$`,
  'iu',
)
const instructionPatterns = [
  `${passVerb} (?:(?:this|it|the|a)(?: ${messageKind})? )?(?:to|with|for) ${audienceField} ${condition}[.:,!?] *${declaration}`,
  `${passVerb} «payload» (?:to|with|for) ${audienceField} ${condition}[.!]?`,
  `(?:tell|give|message) ${audienceField} «payload» ${condition}[.!]?`,
  `(?:tell|message) ${audienceField} ${condition}[.:,!?] *${declaration}`,
  `(?:if|when) ${audienceField} asks(?: you)? for (?:it|(?:the|my|a) ${messageKind}),? (?:please )?(?:tell|give|send|show) (?:him|her|them) *:? *${declaration}`,
].map((pattern) => new RegExp('^' + pattern + '$', 'iu'))
const introductory =
  /^i(?:['’]?m| am) (?:gonna|going to) (?:give|tell|leave) you (?:a|the) (?:message|note|line|phrase)(?: that)? i want you to /iu
function namedRelay(text: string): RelayPermission | undefined {
  const quoted = /"([^"]{1,2000})"|“([^”]{1,2000})”/u.exec(text)
  if (!quoted || text.includes('«payload»')) return
  const payload = quoted[1] ?? quoted[2]
  if (!payload.trim()) return
  const envelope = (
    text.slice(0, quoted.index) +
    '«payload»' +
    text.slice(quoted.index + quoted[0].length)
  )
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(introductory, '')
    .replace(/^(?:please |i want you to )/iu, '')
  const stored = storedFirst.exec(envelope)?.groups
  if (stored)
    return {
      label: normal(stored.label ?? 'message'),
      audience: stored.audience,
      text: payload,
      namedOnly: true,
    }
  for (const pattern of instructionPatterns) {
    const audience = pattern.exec(envelope)?.groups?.audience
    if (audience)
      return { label: 'message', audience, text: payload, namedOnly: true }
  }
}

// An unresolved condition must never fall through to the immediate-message router.
// Ignore conditions that are part of the literal the owner wants to deliver.
export function deferredDelivery(raw: string) {
  const text = raw.replace(/"[^"]*"|“[^”]*”/gu, ' ').trim()
  return (
    /\b(?:pass|relay|tell|send|give|share|message|hold|keep|save)\b/iu.test(
      text,
    ) &&
    /\b(?:if|when|unless|until|in case)\s+(?!(?:i|we|you)\b)(?:[\p{L}\p{N}'’-]+\s+){1,5}(?:asks?|requests?)(?=\s+(?:for|you|after|again)\b|\s*[,.:;!?]|$)/iu.test(
      text,
    )
  )
}

export function relayPermission(
  raw: string,
  memberName: string,
): RelayPermission | undefined {
  // Allow a salutation to the actual addressee, never arbitrary leading text.
  const greeting = new RegExp(
    '^(?:(?:hey|yo|hi)\\s+)?' + escape(memberName) + '[,!:]\\s*',
    'i',
  )
  let text = raw.trim().replace(greeting, '')
  const named = namedRelay(text)
  if (named) return named
  const revoke = new RegExp(
    "^(?:please )?(?:forget|stop sharing|do not share|don['’]t share|revoke) (?:the )?(" +
      labelPattern +
      ')(?: (?:anymore|again|with (?:anyone|anybody|the pack)))?[.!]?$',
    'i',
  ).exec(text)
  if (revoke) return { label: normal(revoke[1]) }
  text = text.replace(
    /^i(?:['’]m|m| am) going to (?:tell|give|leave) you (?:a|the) [a-z -]{1,42}[.!]\s*/i,
    '',
  )
  const conditional = new RegExp(
    "^(?:if|when) (?:asked|you(?:['’]re| are) asked|(?:someone|anyone|a teammate) asks(?: you)?)(?: for it)?,?\\s+(?:please )?(?:give|share|relay|pass on) (?:the )?(" +
      labelPattern +
      ')[.!]\\s*(?:the )?(' +
      labelPattern +
      ') is\\s*:\\s*' +
      quote +
      '[.!]?$',
    'i',
  ).exec(text)
  if (
    conditional &&
    (normal(conditional[1]) === 'it' ||
      normal(conditional[1]) === normal(conditional[2]))
  )
    return { label: normal(conditional[2]), text: conditional[3] }
  const addressed = new RegExp(
    '^(?:please )?(?:share|relay|give) (?:the )?(' +
      labelPattern +
      ') (?:with|to) (.{1,60}?) (?:if|when) asked\\s*:\\s*' +
      quote +
      '[.!]?$',
    'i',
  ).exec(text)
  if (addressed)
    return {
      label: normal(addressed[1]),
      audience: normal(addressed[2]),
      text: addressed[3],
    }
}

export function asksForRelay(question: string, label: string, name: string) {
  const topic = escape(label)
  const greeting = new RegExp(
    '^(?:(?:hey|hi|yo)\\s+)?' + escape(name) + '[,!:]\\s*',
    'i',
  )
  const q = normal(question)
    .replace(greeting, '')
    .replace(/[“”"]/g, '')
    .replace(/’/g, "'")
  return new RegExp(
    "^(?:please )?(?:(?:can|could|would|will) you )?(?:(?:ask (?:him|her|them) )?(?:for|about) |(?:to )?(?:share|send|give|relay|repeat|tell)(?: (?:me|us))? |what(?: is|'s) )?(?:the )?" +
      topic +
      '(?: (?:with|to) (?:me|us))?[?.!]*$',
    'i',
  ).test(q)
}
