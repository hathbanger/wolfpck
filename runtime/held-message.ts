import {
  namedTeammates,
  ownerCommandText,
  wantsQuestionDraft,
  type Teammate,
} from './consultation.ts'

export function chooseMessage(text: string) {
  if (
    /^(?:(?:the (?:message|note|secret|line|phrase)(?:['’]s)? (?:content|contents|wording)(?: is| are)?|(?:its|the) (?:contents?|wording)(?: is| are)?|it['’]s|that['’]s) )?up to you[.!?]*$/iu.test(
      text.trim(),
    )
  )
    return true
  return /^(?:please\s+)?(?:your (?:choice|call|pick)|you (?:choose|pick|decide)|(?:su(?:r)?prise|surprize) me|make (?:one|something) up|come up with (?:one|something))(?:[,!.\s]+(?:your (?:choice|call)|su(?:r)?prise me|please))?[.!?]*$/i.test(
    text.trim(),
  )
}

const repeatToOwner =
  /^(?:please )?(?:(?:can|could|will|would) you |let['’]?s )?(?:tell|give|send|leave) (?<recipient>[\p{L}\p{N}][\p{L}\p{N} .'’_-]{0,59}?) (?:a|an|the) (?<kind>message|note|phrase|line|secret) (?:that |which |so )?(?:they|he|she)(?:['’]ll| will| can| should) (?:tell|give|repeat|share|read|pass|send)(?: it)? (?:to |with )?me (?:only )?(?:when|if|once) i ask(?: (?:them|him|her))?(?: for it)?(?: in another chat)?[.!?]*(?:\s+(?<choice>.+))?$/iu

// A handoff can be expressed as separate instructions: compose for a named
// recipient, keep the contents out of this chat, and return them on request.
// Consume every clause before granting delivery to the resolved membership.
function ownerReturnPlan(text: string, roster: Teammate[]) {
  const clauses = text
    .trim()
    .replace(/[.!?;]+$/u, '')
    .split(
      /(?:[.!?;]+\s*|,\s*(?=(?:then|don['’]?t|do not|keep)\b)|\s+(?:and\s+)?then\s+)/iu,
    )
    .map((part) => part.trim().replace(/^(?:and\s+)?then\s+/iu, ''))
    .filter(Boolean)
  if (clauses.length < 2) return
  const first =
    /^(?:please\s+)?(?:(?:will|would|can|could) you\s+)?(?:tell|send|give|leave|write)\s+(.+?)\s+(?:a|an)\s+(secret|surprise|message|note|line|phrase)$/iu.exec(
      clauses[0],
    )
  if (!first) return
  const matches = roster.filter(
    (m) => m.name.toLowerCase() === first[1].toLowerCase(),
  )
  if (matches.length !== 1) return
  const target = matches[0]
  let release = false,
    compose = /^(secret|surprise)$/iu.test(first[2])
  for (const clause of clauses.slice(1)) {
    if (chooseMessage(clause)) {
      compose = true
      continue
    }
    if (
      /^(?:please )?(?:(?:don['’]?t|do not) (?:tell|show|give|reveal|send) (?:it to me|me(?: (?:it|now|(?:the|that) (?:secret|surprise|message|note|line|phrase)))?)|keep it (?:a surprise|secret|out of this chat))$/iu.test(
        clause,
      )
    )
      continue
    const handback =
      /^(?:(?:have|let|ask) (.+?) (?:to )?|(.+?) (?:can|should|will) )(?:tell|show|give|share|pass|repeat|reveal|read|send) (?:me(?: (?:it|(?:the|that) (?:secret|surprise|message|note|line|phrase)))?|it (?:to|with) me) (?:only )?(?:when|if|once) i ask(?: (?:him|her|them))?(?: for (?:it|the (?:secret|surprise|message|note|line|phrase)))?$/iu.exec(
        clause,
      )
    const recipient = (handback?.[1] ?? handback?.[2])?.toLowerCase()
    if (
      !recipient ||
      !(
        recipient === target.name.toLowerCase() ||
        /^(?:them|him|her|they|he|she)$/.test(recipient)
      )
    )
      return
    release = true
  }
  if (release)
    return {
      target,
      label: first[2].toLowerCase(),
      choose: compose,
      payload: undefined,
      ownerOnly: true,
    }
}

// A pronoun refers to an immediately preceding owner instruction in the same chat.
export function reminderRecipient(
  raw: string,
  roster: Teammate[],
  speaker: string,
) {
  const text = ownerCommandText(raw, speaker)
  const reminder =
    /^(?:(?:nah|no|actually|okay|ok)[, ]+)?(?:just |please )?(?:tell|ask|remind) @?(.+?) to (?:remember|save|keep|hold on ?to) (?:it|that|the (?:message|secret|note))(?: for me)?[.!?]*$/iu.exec(
      text,
    )
  if (!reminder) return
  const matches = roster.filter(
    (m) => m.name.toLowerCase() === reminder[1].toLowerCase(),
  )
  if (matches.length !== 1)
    throw Error('Name one agent in this Pack to hold the message.')
  return matches[0]
}

export function holdRequest(raw: string, roster: Teammate[]) {
  const text = raw
    .trim()
    .replace(
      /^(?:(?:amazing|great|awesome|cool|ok(?:ay)?|hey|thanks)[!.,\s]+)+/i,
      '',
    )
  const plan = ownerReturnPlan(text, roster)
  if (plan) return plan
  const directive = repeatToOwner.exec(text)?.groups
  if (directive) {
    const choose = directive.choice
      ? chooseMessage(directive.choice)
      : directive.kind.toLowerCase() === 'secret'
    if (directive.choice && !choose) return
    const matches = roster.filter(
      (m) => m.name.toLowerCase() === directive.recipient.toLowerCase(),
    )
    if (matches.length !== 1)
      throw Error('Name one agent in this Pack to hold the message.')
    return {
      target: matches[0],
      label: directive.kind.toLowerCase(),
      choose,
      payload: undefined,
      ownerOnly: true,
    }
  }
  const instruction = text
    .replace(/["“][^"”]*["”]/g, 'the quoted text')
    .split(/:\s*/u, 1)[0]
  if (
    !/^(?:please )?(?:(?:can|could|would|will) (?:you|we) |let['’]?s )?(?:tell|give|send|leave|ask|have|message)\b/i.test(
      instruction,
    ) ||
    !/\b(?:hold (?:on\s?to|onto|on to|this|it)|remember|save|keep|hang on to)\b/i.test(
      instruction,
    ) ||
    !/\b(?:message|line|phrase|note|words)\b/i.test(instruction) ||
    /\b(?:don['’]?t|do not|never|unless|before sending|after (?:i|we) approve|only if|wait to send|via (?:email|slack)|when (?:someone|anyone) asks)\b/i.test(
      instruction,
    ) ||
    wantsQuestionDraft(instruction)
  )
    return
  const matches = namedTeammates(instruction, roster)
  if (matches.length !== 1)
    throw Error('Name one agent in this Pack to hold the message.')
  const labelMatch =
    /(?:call(?:ed)? (?:it |the message )?|under (?:the name )?|ask(?:s)? for )["“‘'](?:the )?([\w -]{1,40})["”’']/i.exec(
      text,
    )
  const label = labelMatch?.[1].trim().toLowerCase() ?? 'message'
  const withoutLabel = labelMatch ? text.replace(labelMatch[0], '') : text
  const literal =
    /[“"]([^"”]+)[”"]/.exec(withoutLabel)?.[1] ??
    /:\s*([\s\S]+)$/.exec(withoutLabel)?.[1]
  const payload = literal && messageText(literal)
  return {
    target: matches[0],
    ownerOnly: false,
    label,
    payload,
    choose:
      !payload &&
      /\b(?:your choice|you (?:choose|pick)|su(?:r)?prise me|make one up)\b/i.test(
        text,
      ),
  }
}

export function messageText(text: string) {
  const value = text
    .trim()
    .replace(/^(?:"([\s\S]+)"|“([\s\S]+)”)[.!]?$/, (_, a, b) => a ?? b)
    .trim()
  if (!value || value.length > 2000)
    throw Error('Use a message between 1 and 2,000 characters.')
  return value
}

// Owner retrieval is a lookup in this recipient’s membership; never inject its
// inventory into an ordinary model turn or another agent's search results.
const leftForMe =
  /^(?:did|has) ([\p{L}][\p{L} .'-]{0,45}?) (?:leave|left|give|given|send|sent|pass|passed|tell|told)(?: (?:you|me|us))? (?:an? |the |any )?(?:messages?|notes?|lines?|secrets?|something|anything)(?: (?:with you|for me|to (?:hold|save|remember|pass on)))?$/iu
const cleanQuestion = (text: string) =>
  text
    .trim()
    .replace(/^(?:hey|hi) [\p{L}-]+[,!]\s*/iu, '')
    .replace(/[“”"]/g, '')
    .replace(/[?.!]+$/, '')
    .toLowerCase()
export function recallLabel(text: string) {
  const q = cleanQuestion(text)
  const requestedKind = /\bsecrets?\b/iu.test(q)
    ? 'secret'
    : /\bsurprises?\b/iu.test(q)
      ? 'surprise'
      : 'message'
  if (
    leftForMe.test(q) ||
    /^(?:any(?:thing| (?:messages?|notes?|word)))[?.!]*$/i.test(q)
  )
    return requestedKind
  if (
    /^(?:do you have|were you given|did you receive) (?:something|anything|a message|a secret) for me$/i.test(
      q,
    )
  )
    return requestedKind
  if (
    /^(?:what (?:message|note|phrase|secret) (?:did|has) [\p{L} -]{1,55} (?:left|leave|sent|send|given|give|told|tell)(?: (?:you|me|for me|with you))*|what did [\p{L} -]{1,40} (?:ask|tell) you to (?:save|remember|hold on to|hold onto|keep)(?: for me)?)$/iu.test(
      q,
    )
  )
    return requestedKind
  const match =
    /^(?:(?:hey|hi) [\p{L}-]+[,!]\s*)?(?:(?:what(?:['’]s| is| was)|(?:can|could|would) you (?:give|tell|show|read|repeat|share|send)(?: me)?|(?:give|tell|show|read|repeat|share|send)(?: me)?|do you (?:have|remember)) (?:the |my |a |that |any )?)([\w -]{0,48}?(?:message|note|phrase|line|secret|surprise)(?: \d+)?)(?: (?:for me|you(?: were asked to)? (?:saved?|kept|hold)|[\w -]{1,44} (?:left|gave|told|sent|asked you to (?:hold(?: onto)?|save|remember|keep)))(?: for me| with you)?)?$/iu.exec(
      q,
    )
  return match?.[1].trim()
}

export function messageSender(text: string) {
  const question = cleanQuestion(text)
  const left = leftForMe.exec(question)?.[1]
  if (left)
    return /^(?:someone|anyone|anybody|somebody)$/.test(left) ? undefined : left
  const sender =
    /\bfrom ([\p{L}][\p{L} .'-]{0,45}?)(?: for me)?$/iu.exec(question) ??
    /\b(?:message|note|phrase|line|secret) (?:that )?([\p{L}][\p{L} .'-]{0,38}?) (?:left|gave|told|sent|asked you to)\b/iu.exec(
      question,
    ) ??
    /^what (?:did|(?:message|secret|note|phrase) did) ([\p{L}][\p{L} .'-]{0,38}?) (?:ask|tell|leave|send)\b/iu.exec(
      question,
    )
  return sender?.[1].trim().toLowerCase()
}
