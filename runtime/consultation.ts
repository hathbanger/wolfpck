import { requestsPublishedReview } from './pr-review-handoff.ts'
import { deferredDelivery } from './relay-memory.ts'
// This route handles the owner's addressed requests before selecting a model.
// Peer replies, agent prose and quoted history never enter it.
export type Teammate = { id: string; name: string }
// Match a conversational address only at the beginning of an owner instruction.
// Keep the original event and any quoted or substantive lead-in intact.
export function ownerCommandText(raw: string, addressee?: string) {
  const text = raw
    .trim()
    .replace(
      /^(?:(?:hey there|hi there|hey|hi|hello|hiya|yo|ok(?:ay)?|alright|good (?:morning|afternoon|evening)|morning)(?:[\s,!?.:–—]+|$))+/iu,
      '',
    )
  if (
    !addressee ||
    text.slice(0, addressee.length).toLowerCase() !== addressee.toLowerCase()
  )
    return text
  const rest = text.slice(addressee.length)
  const address =
    /^(?:\s*[,!:–—]\s*|\s+(?=(?:please|ask|message|update|revise|edit)\s))/iu.exec(
      rest,
    )
  return address ? rest.slice(address[0].length) : text
}

// Parallel handoffs, background assignments, and timed follow-ups need the lead's own turn.
export function asksForAssignmentApproval(text: string) {
  return /\b(?:approval|review) before launch\b|\b(?:ask me|show me an approval card) before (?:starting|launching|delegating)\b/i.test(text)
}

export function requestsGroupDiscussion(text: string) {
  const request = ownerCommandText(text).replace(/"[^"]*"|“[^”]*”|‘[^’]*’|`[^`]*`/gu, '')
  return /\b(?:chat|talk|discuss|confer)\s+(?:among(?:st)?|with)\s+(?:yourselves|each other)\b|\beach of you\b/iu.test(request)
}

export function requestsGroupCheckIn(text: string) {
  const request = ownerCommandText(text).trim().replace(/[.!?]+$/u, '').trim()
  const room = '(?:everyone|everybody|team|folks|fellas|gang|pack)'
  const address = new RegExp(`^${room}[,:]?\\s+|[ ,]+(?:${room})$`, 'giu')
  const question = request.replace(address, '').trim()
  return /^(?:how (?:are )?(?:we|you all|everyone|everybody) doing|how['’]s (?:it going|everyone doing|everybody doing)|(?:quick )?(?:team |group )?(?:check[ -]in|status (?:check|update))|where (?:do we stand|are we))$/iu.test(question)
}

// A message with several work directives must keep its full scope in the
// lead's task. A single named-choice shortcut would otherwise constrain every
// other assignment in that message to the selected recipient and review mode.
function multipleAgentDirectives(text: string) {
  const request = ownerCommandText(text).replace(/"[^"]*"|“[^”]*”|‘[^’]*’|`[^`]*`/gu, '')
  const clauses = request.split(/(?:[.!?;]\s+|\n+|\b(?:and(?: then)?|then)\s+(?=(?:please\s+)?(?:ask|consult|assign|delegate|hand off|message)\b))/iu)
  const directive = /^(?:(?:first|next|also|then|finally|please|now)\s*[, :–—]*\s*)*(?:(?:can|could|would|will)\s+(?:you|we)\s+)?(?:ask|consult|assign|delegate|hand off|message)\s+/iu
  const directives = clauses.filter((clause, index) => {
    if (!directive.test(clause.trim())) return false
    // "Message Alex and ask them ..." is one addressed delivery. The
    // pronoun introduces the message content rather than another assignment.
    if (index > 0 && /^\s*(?:please\s+)?ask\s+(?:him|her|them)\b/iu.test(clause) &&
      /\bmessage\s+[^.!?;\n]+$/iu.test(clauses[index - 1])) return false
    return true
  })
  return directives.length > 1
}

export function wantsAgentCoordination(text: string) {
  const request = ownerCommandText(text).replace(/"[^"]*"|“[^”]*”|‘[^’]*’/gu, '')
  return multipleAgentDirectives(request) || asksForAssignmentApproval(request) ||
    asksLeadToChooseTeammate(request) ||
    /\b(?:tell|give|show) me (?:yours|urs|your\b[^.!?;\n]{1,80})\s+first(?=\s*(?:[,.!?;]|$)|\s+(?:and|then)\b)/iu.test(request) ||
    /\b(?:delegate|assign|hand off)\b[^.!?\n]{0,140}\b(?:in the background|background (?:task|work|assignment))\b/iu.test(request) ||
    /\bteam\.consult\b[^!?\n]{0,60}\b(?:mode\s*=\s*assign|assign mode)\b/iu.test(request) ||
    /(?:^|[.!?;\n]\s*)(?:please\s+)?(?:use|call)\s+(?:(?:a|the|one)\s+)?(?:single\s+)?team\.consult\b/iu.test(request) ||
    /\b(?:ask|consult|delegate|assign|hand off)\b[^.!?\n]{0,150}\b(?:in parallel|concurrently|at once)\b/iu.test(request) ||
    /(?:^|[,.;!?\n]\s*|\b(?:and|then)\s+)(?:please\s+)?(?:check back|report back|come back|follow up|remind me)(?:\s+here)?\s+(?:in|after)\s+\d+\s+(?:min(?:ute)?s?|hours?)\b/iu.test(request)
}

function asksLeadToChooseTeammate(text: string, addressee?: string) {
  const address = addressedClause(text, directRequest, addressee)?.request[2].trim()
  if (!address) return false
  return /^(?:one|any) of (?:your|ur|our|the) (?:teammates|agents|wolves|specialists|builders|reviewers)\b/iu.test(address) ||
    /^(?:someone|anyone) (?:on|from|in) (?:your|ur|our|the) (?:team|pack)\b/iu.test(address) ||
    /^(?:a|an|any|another|your|ur|our) (?:available |appropriate )?(?:teammate|specialist|builder|reviewer)\b/iu.test(address)
}

// Review is an owner intent, not a prerequisite for an internal question.
export function wantsQuestionDraft(text: string) {
  return /\b(?:draft|compose|prepare|preview) (?:me |us )?(?:an? |the |a short |a quick )?(?:short |quick )?(?:message|question|reply)\b|\b(?:before (?:you |we )?send(?:ing)?|(?:let me|i can|i want to) (?:review|approve|edit) (?:it|the (?:message|question)))\b/i.test(
    text,
  )
}
const holdContact =
  /\b(?:don['’]?t|do not|never) (?:send|contact|ask|message|reach out)|\b(?:only if|but if|unless|after (?:i|we) approve|wait (?:until|for)|without sending|when (?:i|we) (?:say|approve))\b/i

const packAudience = /^(?:(?:every|each) (?:agent|teammate)|(?:all (?:the )?|your |our )(?:agents|teammates)|everyone)\b/iu

const pacedMessageRequest =
  /^(?:please\s+)?(?:(?:can|could|would|will)\s+(?:you|we)\s+|let['’]?s\s+|we should\s+)?(?:please\s+)?(?:go ahead and\s+)?(?:message|send (?:a )?(?:message|note) to)\s+@?([\s\S]+)$/iu
const pacedAudienceAndInterval =
  /^(?:(?:every|each) (?:agent|member|teammate|wolf)|(?:all (?:the )?|your |our )(?:agents|members|teammates|wolves)|everyone|everybody)\b(?:\s+(?:in|of) (?:the|this|your|our) (?:Pack|team))?(?:\s+once)?[\s,;]+(?:one (?:per|ev?ery)|spaced)\s+(\d{1,4})\s*(seconds?|minutes?)(?:\s+apart)?(?:\s*,?\s+(?:and\s+)?(?:just\s+)?(?:do it\s+)?(?:only\s+)?once(?:\s+(?:around(?:\s+the\s+horn)?|each))?)?\s*(?:[.!,:;]\s*([\s\S]*)|\?)?$/iu

export function pacedPackMessage(text: string, addressee?: string) {
  const request = pacedMessageRequest.exec(ownerCommandText(text, addressee))
  const plan = request && pacedAudienceAndInterval.exec(request[1])
  if (!plan || Number(plan[1]) < 1) return
  const interval = Number(plan[1]) * (/^min/i.test(plan[2]) ? 60_000 : 1000)
  const instruction = plan[3]?.trim()
  if (!instruction) return { interval }
  // Keep the content rooted in this message. Never reuse the preceding chat or
  // guess who should receive a message from another service.
  const quoted = /^(?:(?:say|send them(?: a (?:message|note))?)\s*)?:?\s*(?:"([^"]+)"|“([^”]+)”)[.!?]?$/iu.exec(instruction)
  const praise = /^send them a (?:message|note) letting them know (?:that )?they(?:['’]re| are) (doing (?:a|an) [\p{L} -]{1,60} job)[.!]?$/iu.exec(instruction)
  const message = (quoted?.[1] ?? quoted?.[2] ?? (praise ? `You’re ${praise[1]}.` : '')).trim()
  if (!message || message.length > 2000) return
  return { message, interval }
}

function laterSteps(text: string) {
  return text.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|`[^`]*`/gu, '')
    .split(/\b(?:then|afterwards?)\s+/iu).slice(1)
}

function deliveryStep(stage: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(String.raw`(?:^|\band\s+)(?:please\s+)?(send\s+[^.!?;\n]{1,160}?\s+to\s+@?${escaped})(?=$|\s|[,.!?;])`, 'iu').exec(stage)?.[1]
}

export function orderedDeliveryStep(text: string, name: string, topic: string) {
  if (holdContact.test(text) || deferredDelivery(text) || wantsQuestionDraft(text) ||
      /\b(?:via|on|in|over|using)\s+(?:email|slack|discord|sms|whatsapp)\b/iu.test(text)) return
  const step = deliveryStep(topic, name)
  if (step && laterSteps(text).some(stage => deliveryStep(stage, name) === step)) return step
}

export function orderedHandoffs(text: string, roster: Teammate[]) {
  return laterSteps(text).some(stage =>
    roster.some(({name})=>{
      const escaped=name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return deliveryStep(stage, name) || new RegExp('^(?:(?:ask|have|consult|message|assign to)\\s+@?'+escaped+
        '|@?'+escaped+'\\s+(?:checks?|reviews?|verifies|revises|finalizes|closes))(?=$|[^\\p{L}\\p{N}_])','iu').test(stage)
    }))
}
export function indirectConsultation(
  text: string,
  targets: Teammate[],
  addressee?: string,
) {
  if (
    targets.length !== 1 ||
    wantsAgentCoordination(text) ||
    orderedHandoffs(text, targets) ||
    holdContact.test(text) ||
    deferredDelivery(text) ||
    wantsQuestionDraft(text) ||
    /["“”]|\b(?:via|on|over) (?:email|slack|discord|sms|whatsapp)\b/i.test(text)
  )
    return false
  if (requestsPublishedReview(text, targets[0].name)) return false
  const name = targets[0].name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const start =
    "^(?:please )?(?:(?:can|could|would|will) (?:you|we) |let['’]?s |we should |i(?:['’]d| would) (?:like|love) (?:to )?|i want (?:to )?)?"
  const request = new RegExp(
    start +
      "(?:(?:get |hear |have |seek |i(?:['’]d| would) (?:like|love) |i want |we need )" +
      name +
      "['’]s (?:take|thoughts|input|opinion|perspective|feedback|advice)\\b|(?:get|hear|find out|see) (?:what |(?:a |some )?(?:input|feedback|advice|thoughts) from )" +
      name +
      '\\b|(?:hear from|loop in|reach out to) ' +
      name +
      '\\b)',
    'iu',
  )
  const clause = addressedClause(text, request, addressee)
  return !!clause && (!!clause.context || !referencesEarlierReply(text))
}
// When an addressed request points back to material in chat, let the lead
// choose its source with team.consult instead of sending a standalone question.
function referencesEarlierReply(text: string) {
  return /\b(?:these|those)\b|\b(?:review|verify|check|assess|evaluate) (?:it|this|that)\b|\b(?:this|that|the (?:above|previous|earlier)) (?:list|table|reply|answer|report|findings|candidates|recommendations)\b/i.test(text)
}
const questionOpener =
  /^(?:[,:“"'‘?!]|(?:on|about|for|to|(?:what|when|where|why|who|how)(?:['’]?s)?|which|can|could|did|do|does|has|have|is|are|was|were|will|would|should|if|whether|this|that)\b)/iu
const directRequest =
  /^(?:please\s+)?(?:(?:can|could|would|will)\s+(?:you|we)\s+|let['’]?s\s+|we should\s+)?(?:please\s+)?(?:go ahead and\s+)?(ask|message|dm|consult|check (?:back )?with|chat (?:with|w\/?)|talk (?:to|with))\s+@?([\s\S]+)$/i
const relayRequest = new RegExp(directRequest.source.replace('(ask|', '(have|get|tell|ask|'), 'iu')
// "Ask Gauge to have Meter run the check" is work for Gauge to pass on. Sent as a
// question it would stop at Gauge, so the lead assigns it instead.
export function asksTeammateToHandOn(text: string, roster: Teammate[], addressee?: string) {
  const address = addressedClause(text, relayRequest, addressee)?.request[2].trim()
  if (!address) return false
  const named = (value: string, name: string) =>
    value.slice(0, name.length).toLowerCase() === name.toLowerCase() && /^(?:$|[^\p{L}\p{N}_])/u.test(value.slice(name.length))
  const first = roster.filter(({ name }) => named(address, name)).sort((a, b) => b.name.length - a.name.length)[0]
  if (!first) return false
  const request = /^\s*[,:]?\s*(?:to\s+)?(?:please\s+)?(?:have|get|ask|tell)\s+@?([\s\S]+)$/iu.exec(address.slice(first.name.length))?.[1]
  return !!request && roster.some(({ id, name }) =>
    id !== first.id && name.toLowerCase() !== addressee?.toLowerCase() && named(request, name))
}
const privateBrief =
  /\b(?:private|confidential|between us|off the record|secret|do not share|don['’]?t share)\b/i
const illustrativePrefix =
  /["“”`]|(?:^|\s)[>‘']|\b(?:example|hypothetical|suppose|imagine|pretend|quoted|unless|if|copied|transcript|instructions? (?:say|read)|(?:it|they|he|she) (?:says?|said|wrote))\b|:\s*$/i
// Match the same owner command at the start of a message or after its brief.
// Only the adjacent brief can become context for the recipient.
function addressedClause(raw: string, pattern: RegExp, addressee?: string) {
  const text = ownerCommandText(raw, addressee)
  const direct = pattern.exec(text)
  if (direct) return { request: direct }
  let previous = 0
  for (const boundary of text.matchAll(/(?:[.!?;]\s+|\n+)/g)) {
    const start = boundary.index + boundary[0].length
    const request = pattern.exec(ownerCommandText(text.slice(start), addressee))
    if (request) {
      if (illustrativePrefix.test(text.slice(0, start).trim())) return
      const context = text.slice(previous, start).trim()
      return { request, context }
    }
    previous = start
  }
}

export function requestsLibrarian(text: string, addressee?: string, packName?: string) {
  if (!/\blibrarian\b/iu.test(text) || wantsQuestionDraft(text) || holdContact.test(text) || deferredDelivery(text) ||
      /\b(?:on|via|using|over|by|in)\s+(?:slack|email|discord|sms|whatsapp|telegram)\b/iu.test(text))
    return false
  const command = addressedClause(text, directRequest, addressee)?.request
  if (!command) return false
  const address = command[2]
  // An explicit @ address still names a Pack member.
  if (command[0].slice(0, -address.length).endsWith('@')) return false
  const target = /^the\s+(?:(?:built-in|pack)\s+)?librarian(?=$|[\s,.!?;:])/iu.exec(address)?.[0]
  const named = packName ? 'the '+packName+' Librarian' : ''
  const match = named && address.toLowerCase().startsWith(named.toLowerCase()) && /^(?:$|[\s,.!?;:])/u.test(address.slice(named.length)) ? named : target
  if (!match) return false
  const topic = address.slice(match.length).trimStart()
  return !topic || /^[,.!?;:"“'‘]|^(?:again|about|on|to|for|if|whether|what|which|when|where|why|who|how)\b|^and\s+(?:then\s+)?(?:lmk|let me know|tell me|report back|ask her|see|find out)\b/iu.test(topic)
}

// A trailing request for the initiating agent's own take belongs in the personal
// conversation. Keep the complete owner event for that turn and send only the question.
function peerPortion(text: string) {
  const outsideQuotes = text.replace(
    /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu,
    (quote) => '_'.repeat(quote.length),
  )
  const tail =
    /(?:,?\s+(?:and(?: then)?|then)\s+|[.!?]\s+(?:then\s+)?)(?:give me your (?:own )?(?:take|read|opinion|assessment)|tell me (?:what you think|what (?:it|that|this) means)|explain (?:it|that|this) to me)\b/i.exec(
      outsideQuotes,
    )
  return tail && tail.index > 0 ? text.slice(0, tail.index).trimEnd() : text
}

// A choice between named reviewers belongs to the lead's own task.
export function addressedAlternatives<T extends Teammate>(text: string, roster: T[], addressee?: string) {
  if (
    multipleAgentDirectives(text) || wantsQuestionDraft(text) || holdContact.test(text) || deferredDelivery(text) || orderedHandoffs(text, roster) ||
    /\b(?:on|via|over|by|in|using)\s+(?:slack|email|x|twitter|telegram|discord|sms|whatsapp)\b/iu.test(text)
  ) return
  const command = addressedClause(text, directRequest, addressee)?.request
  if (!command || !/^(?:ask|consult)$/i.test(command[1])) return
  const choices: T[] = []
  const unresolved = {choices:[] as T[],readOnly:false,scope:''}
  let address = command[2].trim()
  for (;;) {
    const matches = roster.filter(({ name }) => name.length &&
      address.slice(0, name.length).toLowerCase() === name.toLowerCase() &&
      /^(?:$|[\s,:?!])/u.test(address.slice(name.length)))
      .sort((a,b) => b.name.length - a.name.length)
    const match = matches[0]
    if (!match) {
      if (choices.length || /^(?:@|\p{Lu})[\p{L}\p{N}_.’'-]*(?:\s+\p{Lu}[\p{L}\p{N}_.’'-]*)*\s+or\s+@?(?:\p{Lu}|\p{Ll})/u.test(address)) return unresolved
      return
    }
    const rest = address.slice(match.name.length).trim()
    const separator = /^or\s+@?/iu.exec(rest)
    if (match.name.length === matches[1]?.name.length || choices.some(({id}) => id === match.id))
      return choices.length || separator ? unresolved : undefined
    choices.push(match)
    if (!separator) {
      if (choices.length < 2 || !questionOpener.test(rest)) return
      const readOnly = /^(?:[, :]*to\s+)?(?:independently\s+)?(?:review|audit|inspect|verify|assess|evaluate|check)\b/iu.test(rest)
      return { choices, readOnly, scope: rest.replace(/^[,:]\s*/, '').replace(/^to\s+/iu, '').trim() }
    }
    address = rest.slice(separator[0].length)
  }
}

// Only a list of actual roster names immediately following the contact verb is an
// addressed group. A name elsewhere in the question may just be its subject.
export function addressedSpecialists(
  text: string,
  roster: Teammate[],
  addressee?: string,
) {
  const clause = addressedClause(text, directRequest, addressee)
  if (
    !clause ||
    wantsQuestionDraft(text) ||
    wantsAgentCoordination(text) ||
    holdContact.test(text) ||
    deferredDelivery(text) || orderedHandoffs(text, roster)
  )
    return []
  let remaining = clause.request[2].trim().replace(/^both\s+@?/iu, '')
  const selected: Teammate[] = []
  for (;;) {
    const matches = roster
      .filter(
        ({ name }) =>
          remaining.slice(0, name.length).toLowerCase() ===
            name.toLowerCase() &&
          /^(?:$|[\s,:?!])/u.test(remaining.slice(name.length)),
      )
      .sort((a, b) => b.name.length - a.name.length)
    if (!matches.length || matches[0].name.length === matches[1]?.name.length) {
      if (selected.length > 1)
        throw Error('Choose a current Pack member for each specialist.')
      return []
    }
    selected.push(matches[0])
    remaining = remaining.slice(matches[0].name.length)
    const separator = /^\s*(?:,\s*(?:and\s+)?|(?:and|&)\s+)@?/iu.exec(remaining)
    if (!separator) break
    const rest = remaining.slice(separator[0].length)
    if (
      separator[0].trim() === ',' &&
      !roster.some((m) => rest.toLowerCase().startsWith(m.name.toLowerCase()))
    )
      break
    remaining = rest
  }
  return selected.length > 1 ? selected : []
}

export function requestsPersonSuggestion(text: string, addressee?: string) {
  const request = ownerCommandText(text, addressee)
  if (/^(?:please\s+)?(?:remember|save|record|add|update)\s+(?:(?:this|an?|the)\s+)?(?:contact|person|people entry)\b/i.test(request))
    return true
  return /^\p{Lu}[\p{L}\p{M}'’-]*(?:\s+\p{Lu}[\p{L}\p{M}'’-]*){0,3}(?:\s+(?:goes by|is also known as)\s+@?[\p{L}\p{N}_-]+|['’]s\s+(?:full name|email(?: address)?|(?:GitHub|Telegram) (?:handle|username))\s+is\s+[^\s?]+)(?:$|[.!;,\s])/u.test(request)
}

export function consultation(
  text: string,
  roster: Teammate[],
  addressee?: string,
  routeToLead?: (address: string, context?: string) => boolean,
):
  | {
      target: Teammate
      question?: string
      verbatim?: boolean
      context?: string
    }
  | undefined {
  if (
    wantsQuestionDraft(text) ||
    wantsAgentCoordination(text) ||
    holdContact.test(text) ||
    deferredDelivery(text) || orderedHandoffs(text, roster)
  )
    return
  const clause = addressedClause(text, directRequest, addressee)
  if (!clause) return
  const { request, context } = clause
  const address = request[2].trim().replace(/^both\s+@?/iu,'')
  const targets = roster
    .filter(({ name }) => {
      const prefix = address.slice(0, name.length)
      return (
        prefix.toLowerCase() === name.toLowerCase() &&
        /^(?:$|[\s,:?!])/u.test(address.slice(name.length))
      )
    })
    .sort((a, b) => b.name.length - a.name.length)
  if (!targets.length) {
    // Let the lead resolve a follow-up against the conversation and its available tools.
    if (/^(?:him|her|them|it)\b/iu.test(address)) return
    if (packAudience.test(address)) return
    if (asksLeadToChooseTeammate(text, addressee)) return
    if (/^(?:(?:the|your|our|some|relevant|both)\s+)*(?:team|council|specialists|teammates|owners|experts)\b/iu.test(address)) return
    // The lead chooses a teammate when the owner specifies a role instead of a name.
    if (
      /^(?:ask|consult)$/i.test(request[1]) &&
      /^(?:a|an|one|another|any|the|your|our)\s+(?:(?:available|appropriate|relevant)\s+)?(?:builder|engineer|reviewer|specialist|teammate)\b/iu.test(address)
    ) return
    if (/^(?:me|yourself|your|the user|a question|about)\b/i.test(address))
      return
    const explicitTeammate = request[0].slice(0, -request[2].length).endsWith('@')
    if (!explicitTeammate && routeToLead?.(address, context)) return
    throw Error('Choose an agent from this Pack using + → Ask a teammate.')
  }
  const selected = addressedSpecialists(text, roster, addressee)
  if (selected.length > 1) {
    if (/\b(?:on|via|using|over)\s+(?:slack|email|discord|sms|whatsapp)\b/i.test(address))
      throw Error('Ask a teammate sends a private question inside this Pack.')
    if (selected.length > 8 || new Set(selected.map(m => m.id)).size !== selected.length)
      throw Error('Choose up to eight different specialists.')
    return // The lead prepares scoped questions in a single team.consult call.
  }
  const target = targets[0]
  if (asksTeammateToHandOn(text, roster, addressee)) return
  if (requestsPublishedReview(text, target.name)) return // The lead binds the PR and commit before delegating.
  const rest = address
    .slice(target.name.length)
    .trim()
    .replace(/^again\b[,:]?\s*/i, '')
    .replace(/^and ask (?:him|her|them)\s+/i, '')
  if (
    targets[1]?.name.length === target.name.length ||
    /^(?:and|or|&)\s+/i.test(rest)
  )
    throw Error('Choose one agent using + → Ask a teammate.')
  if (
    rest &&
    !questionOpener.test(rest)
  ) {
    // "Pablo Jr." may be someone else. The lead reads any other wording.
    if (/^\p{Lu}\p{Ll}/u.test(rest)) throw Error('Choose the recipient and question using + → Ask a teammate.')
    return
  }
  // Strip the surrounding human punctuation, preserving punctuation inside a quotation.
  const topic = peerPortion(rest)
    .replace(/^[,:]\s*/, '')
    .replace(
      /^(?:[“"]([\s\S]+?)[”"]|[‘']([\s\S]+?)[’'])(?:[?!.])?$/,
      (_, double, single) => double ?? single,
    )
    .trim()
  if (
    !topic ||
    /^(?:(?:on|about)\s+)?(?:it|this|that)(?:\s+(?:task|topic))?[.?!]*$/i.test(
      topic,
    ) ||
    /^[?!]+$/.test(topic)
  )
    return { target, question: undefined, context }
  if (
    /\b(?:on|via|using|over)\s+(?:slack|email|discord|sms|whatsapp)\b/i.test(
      rest,
    )
  )
    throw Error('Ask a teammate sends a private question inside this Pack.')
  const verbatim = /^[,:]?\s*[“"‘']/.test(rest)
  if (!context && !verbatim && referencesEarlierReply(topic)) return
  return {
    target,
    question: topic,
    context,
    verbatim,
  }
}

export function namedTeammates(text: string, roster: Teammate[]) {
  return roster.filter(({ name }) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(
      '(?:^|[^\\p{L}\\p{N}_])' + escaped + '(?=$|[^\\p{L}\\p{N}_])',
      'iu',
    ).test(text)
  })
}
// Additional imperative forms handled by managed agents, e.g. "assign the sketch to Vox".
// Only a unique, explicitly named agent in the owner's instruction is eligible.
export function delegationTarget(
  text: string,
  roster: Teammate[],
  addressee?: string,
) {
  const command = ownerCommandText(text, addressee)
  if (
    !/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:assign\b|delegate\b|collaborate with\b|work with\b)/i.test(
      command,
    )
  )
    return
  if (
    /["“”]|\b(?:draft|don['’]t|do not|unless|if|before|wait|without sending)\b/i.test(
      text,
    )
  )
    return
  if (deferredDelivery(text)) return
  const candidates = namedTeammates(command, roster)
  if (candidates.length === 1) return candidates[0]
}
export function readConsultationReply(raw: string, candidates: Teammate[], draftRecipient?: string) {
  let reply
  try {
    reply = JSON.parse(raw)
  } catch {
    throw Error('Codex returned an unreadable teammate suggestion.')
  }
  if (
    !reply ||
    typeof reply.reply !== 'string' ||
    typeof reply.recipient !== 'string' ||
    typeof reply.question !== 'string'
  )
    throw Error('Codex returned an incomplete teammate suggestion.')
  if (draftRecipient && reply.recipient !== draftRecipient)
    throw Error('Codex did not return a question to review for the named teammate. Retry the draft.')
  if (!reply.recipient && !reply.question && reply.reply.trim())
    return { text: reply.reply }
  const target = candidates.find((x) => x.id === reply.recipient)
  if (!target || !reply.question.trim() || reply.question.length > 4000)
    throw Error(
      'Codex returned a question outside this conversation’s agent scope.',
    )
  return {
    text: 'I drafted a question for ' + target.name + '.',
    draft: { recipient: target.id, question: reply.question.trim() },
  }
}

export function addressedQuestion(
  ask: {
    target: Teammate
    question?: string
    verbatim?: boolean
    context?: string
  },
  previous: () => string,
) {
  const prefix =
    ask.context &&
    !privateBrief.test(ask.context) &&
    !/^(?:hey|hello|hi|(?:good )?morning|thanks|great|okay)\b[^.!?]{0,24}[!.]?$/i.test(
      ask.context,
    )
      ? ask.context.slice(0, 1200)
      : ''
  const question = teammateQuestion(ask, () =>
    ask.context ? prefix : previous(),
  )
  const implicitTopic =
    /^(?:for )?(?:a |an? new |some )?(?:name|recommendations?|suggestions?|feedback|input|advice)[.?!]*$/i.test(
      ask.question ?? '',
    )
  return prefix &&
    !ask.verbatim &&
    !question.includes(prefix) &&
    (implicitTopic ||
      relevantPreference(prefix, question) ||
      /\b(?:(?:the|this|that|our) (?:new |current )?(?:product|project|design|idea|brief)|(?:for|call|name) (?:it|this|that))\b/i.test(
        question,
      ))
    ? question + '\n\n' + prefix
    : question
}

// Report the owner's wording when several people or points of view are involved.
// Direct quotations within a topic do not change who the surrounding question is about.
function refersToPeople(topic: string) {
  return /\b(?:his|her|hers|their|theirs|he|him|she|they|them|my|mine|i|me)\b/i.test(
    topic.replace(
      /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu,
      '',
    ),
  )
}
// Only the addressed question and, when referenced, the current discussion go to the teammate.
export function teammateQuestion(
  ask: {
    target: Teammate
    question?: string
    context?: string
    verbatim?: boolean
  },
  getContext: () => string,
) {
  const { question: topic, verbatim } = ask
  if (verbatim && topic) return topic
  const refersBack =
    !topic ||
    /\b(?:about|on|of|with|for|call|name|improve|expand|explain|like|change) (?:it|this|that|these|those)\b|\b(?:this|that|our) (?:plan|idea|name|draft|proposal|design|approach)\b|^(?:why|to elaborate|to say more)[?.!]*$/i.test(
      topic,
    )
  const context = refersBack ? getContext() : ''
  if (!topic && !context)
    throw Error('Include the topic you want your agent to discuss.')
  let question = topic ?? 'What would you recommend for this?'
  if (topic && !verbatim) {
    const original = topic.replace(/[.!?]+$/, '')
    // The initial possessive of a bare addressed request belongs to its recipient.
    // Keep nested references and explicit third parties intact.
    const standalone = !ask.context && !context
    const object = !standalone
      ? original
      : original.replace(
          /^(for|about|on|what is) (?:his|her|their)(?=\s)/iu,
          '$1 your',
        )
    const addressedProperty =
      standalone &&
      /^what (?:his|her|their) ([\p{L}][\p{L} -]{0,65}) is$/iu.exec(object)
    if (addressedProperty && !refersToPeople(addressedProperty[1]))
      question = 'What is your ' + addressedProperty[1] + '?'
    else if (refersToPeople(object))
      question =
        'Our owner asked me: ' +
        JSON.stringify('Ask ' + ask.target.name + ' ' + original) +
        '. What would you tell them?'
    else if (/^what is your /iu.test(object))
      question = 'What is ' + object.slice(8) + '?'
    else if (/^for\s+/i.test(object))
      question = 'Could you share ' + object.slice(4) + '?'
    else if (/^(?:on|about)\s+/i.test(object))
      question =
        'What do you think about ' + object.replace(/^\w+\s+/, '') + '?'
    else if (/^whether\s+/i.test(object))
      question = 'Could you tell me ' + object + '?'
  }
  return context
    ? question + '\n\nWe’re discussing this:\n' + context
    : question
}

// A standing instruction explicitly addressed to requests from other people. Keep only
// the conditional sentence; adjacent personal conversation stays in its original thread.
export function teammatePreference(text: string) {
  const pattern =
    /^(?:if|when|whenever) (?:someone|anyone|a teammate|a coworker|an agent|another (?:teammate|coworker|agent|pack member)) asks(?: you)? (?:for|about) ([^,;.!?]{2,90}),\s*(.{3,360})$/iu
  for (const sentence of text.split(/(?:[.!?]+\s+|\n+)/)) {
    const rule = sentence.trim().replace(/[.!?]+$/, '')
    const match = pattern.exec(rule)
    if (match && !/["“”\n]/.test(rule))
      return { topic: match[1].trim().toLowerCase(), rule }
  }
}
export function relevantPreference(topic: string, question: string) {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []
  if (
    /\b(?:product|brand) nam(?:es?|ing)\b/i.test(topic) &&
    /\b(?:what (?:should|could|would|can) (?:we|you|i) call|what to call|how (?:would|should) (?:we|you) name)\b/i.test(
      question,
    )
  )
    return true
  const terms = new Set(words(question))
  return words(topic).some(
    (w) =>
      ![
        'the',
        'for',
        'and',
        'our',
        'any',
        'some',
        'new',
        'your',
        'with',
      ].includes(w) && terms.has(w),
  )
}
