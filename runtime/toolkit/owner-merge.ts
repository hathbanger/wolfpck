import { withoutHowlBackground } from '../howl-background.ts'
import { requestedReadOnlyScope } from '../read-only.ts'
import type { Pack } from '../store.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import type { Row } from './contracts.ts'
import { githubItemLink } from './evidence-url.ts'
import { approvalGate, mergeApprovalLifetime, type MergeApprovalGate } from './merge-approval-scope.ts'

// Read merge orders from the owner's own words and follow every handoff back to them.
type Ref = { repo?: string; number: number }
type Scope = {
  open: boolean
  refs: Ref[]
  held: Ref[]
  only?: true
  base?: string
  head?: string
  approved?: number
  savedGate?: MergeApprovalGate
  repository?: string
}
export type OwnerMerge = {
  event: string
  lead: Row
  scope: Scope
  saved?: { event: string; expires: number; gate: MergeApprovalGate }
}

const landing =
  /(?:^(?:(?:yo|hey|ok(?:ay)?|son|let['’]?s|les)[\s,]+)*|[,;:]\s*|\b(?:and|then|please|also|now|just|ahead and)\s+)(?:review and |go ahead and )?(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
const asked =
  /\b(?:ask|have|get|tell|want|need|like|authori[sz]e|let|(?:can|could|will|would) you)\b[^.!?\n]{0,60}?\b(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
const outcome =
  /\b(?:push (?:this|it|these|them|that|(?:pr )?#\d+(?:(?:,| and|, and) #\d+)*|the [\w -]{1,40}?) (?:along|through|forward|over the line)|get (?:this|it|these|them|that|(?:pr )?#\d+(?:(?:,| and|, and) #\d+)*|the [\w -]{1,40}?) (?:in|merged|landed|shipped|over the line)|take (?:this|it|these|them) home|bring (?:this|it|these|them|(?:pr )?#\d+) (?:in|home|over the line))(?=\s*(?:$|[.!?,:;]|(?:please|now|today|asap|for me|to main|and|once|when|after|if)\b))/i
const escorted =
  /\b(?:babysit|shepherd|bring|carry|drive)\b[^.!?\n]{0,60}?\bto (?:a |the )?(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
// “You can merge #42” and “I approve merging #42” give permission in so many words. Only the start of a sentence
// counts, so “I think you can merge it” stays a thought.
const yesFirst = String.raw`^(?:(?:yes|yep|yeah|yup|sure|ok(?:ay)?|please)[\s,]+)*`
const permitted = new RegExp(
  yesFirst +
    String.raw`(?:(?:i|we)(?:['’]ve| have)?\s+(?:(?:already|just|now)\s+)?approved?\s+(?:merging|landing|shipping|(?:you\s+)?to\s+(?:merge|land|ship))|(?:you(?:['’]re| are)\s+)?(?:approved|cleared)\s+to\s+(?:merge|land|ship)|you\s+(?:can|may)\s+(?:(?:now|go ahead and)\s+)?(?:merge|land|ship)|(?:go ahead with|finish)\s+(?:merging|landing|shipping)|(?:only\s+)?(?:merge|land|ship))\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)(?![^.!?\n]*\b(?:by|mistake|accident\w*|wrong\w*)\b)`,
  'i',
)
const undecided =
  /\b(?:safe|ready|whether|able|how|should (?:i|we|it|they)|if (?:i|we) (?:can|should))\b[^.!?\n]{0,30}\b(?:merge|land|ship)\b/i
const polite = /^(?:please |hey |ok(?:ay)? |\w+, )?(?:(?:can|could|will|would) you|(?:can|could) we please)\b/i
const refusal =
  /\b(?:do not|don['’]?t|never|not|hold(?: off)?|stop|no|without|cancel)\b[^.!?\n,;]{0,60}\b(?:merg\w*|land\w*|ship\w*)\b/i
// “Merge nothing” is an order to hold. “Merge nothing else” only limits the request beside it.
const mergeNothing = /\b(?:merge|land|ship) (?:nothing|none|neither)\b/i
// “The rule covers merge, land or ship” lists the words. It does not ask for anything.
const wordList =
  /\b(?:merge|land|ship)(?:\s*[,/]\s*(?:merge|land|ship))*\s*,?\s+or\s+(?:merge|land|ship)\b(?!\s+(?:#|it\b|them\b|this\b|these\b|the\b|prs?\b))/gi
const machineGate = /\b(?:until|unless|before)\b[^.!?\n]*\b(?:ci|checks?|tests?|reviews?|green|pass(?:es|ed)?)\b/i
const ownerGate =
  /\b(?:after|until|unless|once|when|if|before) (?:i|we)(?:['’]ve| have)? (?:approve|confirm|say|check|review|look|sign|ok)|\b(?:ask|tell|ping|message|show) (?:me|us)\b[^.!?\n]*\b(?:before|first)\b|\b(?:check|confirm|clear (?:it|this)) with (?:me|us)\b|\brun (?:it|this|them) (?:by|past) (?:me|us)\b|\bmy (?:ok(?:ay)?|approval|go[- ]?ahead|sign[- ]?off|say[- ]so|confirmation)\b|\blet me (?:merge|land|ship)\b|\bnot yet\b/i
const otherAction = /\b(?:deploy|releas|publish|delet|announc)\w*/i
const mergeVerb = /\b(?:merg|land|ship)\w*/i
// An approval that waits on a person or a date is not one Wolfpack can check, so the owner still decides.
const condition = /\b(?:after|once|when|until|unless|if|as soon as)\s+([^,;]*)/gi
const checkedSubject =
  /^(?:#\d|(?:ci|it|its|it['’]s|the|all|every\w*|checks?|tests?|you|your|you['’](?:re|ve)|they|they['’]re|these|those|both|each|required|reviews?|green|ready|needed|possible|necessary|that|this|there|appropriate|hosted|exact|github)\b)/i
const checkedOutcome =
  /^#\d|\b(?:ci|checks?|tests?|green|pass\w*|reviews?|reviewed|reviewing|ready|mergeable|clean|good|fine|safe|resolved|fixed|done|clear|needed|necessary|possible|appropriate)\b/i
const person = /\b(?:i|we|me|us|says?|signs?|signed|tells?|approv\w*|confirm\w*|back|team|someone|somebody)\b/i
const waits =
  /\b(?:wait(?:s|ing)? (?:for|on|until)\b(?![^.!?\n]*\b(?:ci|checks?|tests?|green|reviews?)\b)|myself\b|tomorrow\b|tonight\b|later\b|next week\b|(?:on|until|after) (?:mon|tues|wednes|thurs|fri|satur|sun)day\b)/i
const codeWork =
  /\b(?:prs?|pull requests?|branch(?:es)?|refactor\w*|fix(?:es)?|patch(?:es)?|stack|commits?|code|bugs?|issues?|ci|(?:in)?to (?:main|master|staging|dev)|merge (?:(?:it|them|these|those) all|everything))\b/i
const pasted =
  /\b(?:from|says?|said|wrote|writes|messages?|e-?mails?|comments?|issue|ticket|body|notes?|post|text|transcript|logs?|thread|reply|replies|description)\b[^.!?\n:]{0,60}:(?=\s)/i

// Wolfpack for Chrome adds the page the owner shared, title included, after this marker. It is always last,
// and a website's words can neither approve a merge nor hold one.
const sharedPage = /^(?:The text between these markers[^\n]*\n)?--- shared from Chrome [\w-]+ ---$/m
const withoutPage = (message: string) => message.split(sharedPage)[0]

const quoted = '\u0001'
const quotes = /```[\s\S]*?```|“[^”]*”|"(?:\\.|[^"\\])*"|^\s*>.*$/gm
function unquoted(text: string) {
  return text.replace(quotes, ' ')
}

// Whatever follows “this message from Sam:” is Sam's, so it can hold a merge but never ask for one.
// Quotation marks show where Sam's words end, so the writer's own words after them still count.
function ownWords(text: string) {
  const words = text.replaceAll(quoted, ' ').replace(quotes, quoted)
  for (const at of words.matchAll(new RegExp(pasted, 'gi'))) {
    const end = at.index + at[0].length
    if (!words.slice(end).trimStart().startsWith(quoted)) return words.slice(0, end).replaceAll(quoted, ' ')
  }
  return words.replaceAll(quoted, ' ')
}

function clauses(text: string) {
  return unquoted(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((clause) => clause.replace(/^[\s*#\-\d.)]*(?=[A-Za-z])/, '').trim())
    .filter(Boolean)
}

function refsIn(text: string): Ref[] {
  const links = [...text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/gi)].flatMap(([url]) => {
    const link = githubItemLink(url)
    return link?.kind === 'PR' ? [{ repo: link.repo, number: link.number }] : []
  })
  const numbers = [...text.matchAll(/(?<![\w/])#([1-9]\d{0,8})\b/g)].map(([, number]) => ({ number: Number(number) }))
  return [...links, ...numbers]
}

const same = (a: Ref, b: Ref) => a.number === b.number && (!a.repo || !b.repo || a.repo === b.repo)

// “No merge it now” answers “no” and then orders the merge. Without an object and a word like
// “now”, as in “no merge yet” or “no merge this week”, it stays a hold.
const unpunctuatedNo =
  /^(\s*(?:no|nope|nah))\s+(?=(?:merge|land|ship) (?:it|them|this|that|(?:pr )?#\d+)(?: (?:right now|now|already|asap|please))+\s*[.!]*\s*$)/i
export const commaAfterNo = (clause: string) => clause.replace(unpunctuatedNo, '$1, ')

// The dots in a link would otherwise read as the end of the sentence.
function shortLinks(clause: string) {
  const short = clause.replace(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)[^\s,;)\]]*/gi, '#$1')
  return commaAfterNo(short)
}

// Only the pull requests named as what to merge are held alone. “Do not merge until #7 is fixed” holds everything.
const everything = /\b(?:anything|every\w*|nothing|any|all|none|others?|rest|whole|lot)\b/i
const refList = String.raw`#\d+(?:(?:\s+(?:in)?to\s+[\w/-]+)?(?:\s*(?:[,&+–-]|→|->)\s*|\s+)\(?(?:(?:and|or|nor|also|then|plus|as well as|the|prs?|pull requests?)\s+)*#\d+\)?)*`
const mergeObjects = new RegExp(
  String.raw`\b(?:merg|land|ship)\w*\s+(?:when ready\s+)?(?:(?:the|release|prs?|pull requests?|either|both|only|just)\s+)*(${refList})`,
  'gi',
)
function refsMatching(text: string, pattern: RegExp) {
  const named = [...shortLinks(text).matchAll(pattern)].flatMap(([, refs]) => refsIn(refs))
  return refsIn(text).filter((ref) => named.some((match) => match.number === ref.number))
}
function heldBy(text: string) {
  return everything.test(shortLinks(text).replace(/\bat all\b/gi, '')) ? [] : refsMatching(text, mergeObjects)
}
// “Merge #7 now that #42 is in” asks for #7 only. “Fix #42 and merge it, and merge #7” asks for both.
const mergeNamedEarlier = /\b(?:merge|land|ship)\s+(?:it|them|this|that|these|those|both|all)\b(?!\s+(?:prs?\s+)?#)/i
function askedFor(text: string) {
  const objects = refsMatching(text, mergeObjects)
  return objects.length && !mergeNamedEarlier.test(shortLinks(text)) ? objects : refsIn(text)
}

// “Merge #7, not #42” names #42 only to leave it out.
const leftOut = new RegExp(
  String.raw`\b(?:not|never|no|instead of|rather than|except(?: for)?|excluding|but|besides|without|skip(?:ping)?|leav(?:e|ing)(?: out)?|over|hold(?: off(?: on)?)?|ignor(?:e|ing)|pause|park|drop)\s+(?:(?:not|for|the|prs?|pull requests?|either|both)\s+)*(${refList})`,
  'gi',
)
const setAside = new RegExp(
  String.raw`^(?:(?:please|pls|no|ok(?:ay)?|actually|and|but)[\s,]+)*(?:hold(?: off(?: on)?)?|pause|skip|park|drop|leave(?: out)?)\s+(?:(?:the|prs?|pull requests?|both)\s+)*(${refList})`,
  'gi',
)
const putOff =
  /(#\d+)\s+(?:(?:can|should|must|will|has to|needs to)\s+(?:not|wait|hold|stay|sit|be held)\b|waits\b|(?:is\s+|stays\s+)?on hold\b|stays open\b|(?:is not|isn['’]?t|not)\s+(?:yet|ready|done|finished|approved|good|safe|now|for now)\b)/gi
// “Hold #42” or “#42 can wait” holds that pull request even in a message that asks for nothing else.
function postponed(text: string) {
  return [...clauses(text).flatMap((clause) => refsMatching(clause, setAside)), ...refsMatching(unquoted(text), putOff)]
}

const putsOff = (clause: string) => refsMatching(unquoted(clause), putOff).length > 0

// A message that is only “Stop.” or “Abort” holds whatever was approved before it.
const stopWord = String.raw`(?:stop|abort|cancel|halt|pause|hold(?: on| off| up| it)?|wait(?: up)?|never ?mind|nvm|(?:hold off|back off) on (?:it|that|this)|scratch (?:that|it)|forget (?:it|that)|(?:actually|on second thoughts?|wait)[\s,]+(?:no|nope|nah|don['’]?t(?!\s+(?:stop|abort|cancel|halt|pause|hold|wait)))|(?:i )?(?:take (?:it|that) back|changed my mind))`
const bareStop = new RegExp(
  String.raw`^(?:(?:please|pls|plz|no|nah|ok(?:ay)?|actually|hey|yo|oh|sorry)[\s,]+)*${stopWord}(?:[\s,]+(?:${stopWord}|it|this|that|now|please|pls|everything|all of it|the merge|merging|(?:for )?a (?:sec|second|bit|minute|min|moment)|for now|right there|there))*$`,
  'i',
)
const withdrawal = new RegExp(
  String.raw`^(?:(?:please|actually)[, ]+)*(?:i(?:['’]m| am)? (?:hereby )?)?(?:(?:withdraw|revok|rescind|cancel)(?:e|ing)?|(?:take|taking) back) (?:my |the )?` +
    String.raw`(?:merge (?:approval|permission)(?: (?:for|on|of) (.+?))?|(?:approval|permission) to merge(?: (.+?))?` +
    String.raw`|(?:approval|permission)(?: (?:for|on|of) ((?:(?:the )?(?:prs?|pull requests?) )?#?\d.*?|https://github\.com/.+?))?)[.!]*$`,
  'i',
)
const bareNo = /^\s*(?:(?:no|nope|nah|do not|don['’]?t|let['’]?s not)\b[\s,.!]*)+$/i
const decoration = /[^\p{L}\p{N}\s,'’]+/gu

function forbids(text: string) {
  const clause = shortLinks(text)
  if (bareStop.test(clause.replace(decoration, ' ').trim())) return true
  if (mergeNothing.test(clause) && !/\b(?:nothing|none) else\b/i.test(clause)) return true
  return refusal.test(clause) && !machineGate.test(clause)
}

function refuses(text: string) {
  const clause = shortLinks(text)
  if (otherAction.test(clause) && !mergeVerb.test(clause)) return false
  return (
    ownerGate.test(clause) ||
    (/\b(?:until|unless) i\b/i.test(clause) && mergeVerb.test(clause)) ||
    forbids(clause) ||
    (waits.test(clause) && mergeVerb.test(clause)) ||
    (/^(?:but )?wait\b/i.test(clause) && waits.test(clause))
  )
}

function asksToLand(text: string) {
  const clause = shortLinks(text).replace(wordList, ' ')
  return (
    !/^(?:can|could|will|would) you\s+(?:please\s+)?(?:give|make|write|show|send|prepare|put together)\b.*\b(?:report|page|summary|list|overview)\b/i.test(
      clause,
    ) &&
    !mergeNothing.test(clause) &&
    !undecided.test(clause) &&
    (!clause.endsWith('?') || polite.test(clause)) &&
    (landing.test(clause) ||
      permitted.test(clause) ||
      asked.test(clause) ||
      outcome.test(clause) ||
      escorted.test(clause))
  )
}

function waitsForSomeone(clause: string) {
  const instruction = clause.replace(/\b(?:let me know|(?:tell|ping|message|notify) me|report back)\b.*/i, '')
  // A comma can separate another gate from the first condition, not end the owner's restriction.
  const manualGate = /\b(?:maintainers?|reviewers?|release[ -]windows?)\b/i
  return [...instruction.matchAll(condition)].some(
    (match) =>
      !checkedSubject.test(match[1]) ||
      !checkedOutcome.test(match[1]) ||
      person.test(match[1]) ||
      manualGate.test(instruction.slice(match.index)),
  )
}

function targetIn(texts: string[]) {
  const asks = texts.map(shortLinks)
  const bases = asks.flatMap((clause) =>
    [
      ...clause.matchAll(
        /\b(?:merg\w*|land|ship)\b[^.!?\n]*?\b(?:into\s+(?:the\s+)?|to\s+(?=`?[\w/.-]+`?(?:\s+branch)?\s*(?:$|[,;.!?])|`?(?:main|master|staging|dev|develop)`?\s))`?([\w/-]+(?:\.[\w/-]+)*)/gi,
      ),
    ].map(([, base]) => base),
  )
  const heads = asks.flatMap((clause) =>
    [...clause.matchAll(/\b(?:at|commit|head|sha|revision)\s+`?([a-f0-9]{7,40})\b/gi)].map(([, head]) =>
      head.toLowerCase(),
    ),
  )
  return {
    bases: [...new Set(bases.filter((base) => !/^(?:one|an?|this|that|our|my|each|single)$/i.test(base)))],
    heads: [...new Set(heads)],
  }
}

// Owners also write “merge 15487” or “resolve convos on 15487 and merge it”. A plain number counts only where
// it can be nothing but a pull request, so “merge 3 PRs” and “fix the 404” still name none.
const plainNumber = String.raw`([1-9]\d{1,8})`
const numberEnds = String.raw`(?=\s*(?:$|[;,!?)]|\.(?!\d))|\s+(?:(?:in)?to|and|or|then|but|not|once|when|after|if|please|now|today)\b)`
const plainRefs = [
  String.raw`\b((?:prs?|pull requests?)\s+)([1-9]\d{0,8})${numberEnds}`,
  String.raw`\b((?:merge|merging|land|landing|ship|shipping)\s+(?:(?:the|just|only)\s+)*)${plainNumber}${numberEnds}`,
  String.raw`\b((?:convos?|conversations?|comments?|threads?|feedback|reviews?|findings|checks?|conflicts?)\s+(?:on|for|of)\s+)${plainNumber}${numberEnds}`,
  String.raw`\b((?:hold(?: off)?(?: on)?|skip|pause|park|drop|ignore|not|except(?: for)?|without|leave(?: out)?)\s+)${plainNumber}${numberEnds}`,
  String.raw`(^|[\s(])${plainNumber}(?=\s+(?:(?:can|should|must|has to|needs to)\s+(?:not|wait|hold|stay|sit)|waits|(?:is |stays )?on hold)\b)`,
].map((pattern) => new RegExp(pattern, 'gim'))
const plainListed = new RegExp(
  String.raw`(#\d+(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or|&)\s+))${plainNumber}${numberEnds}`,
  'gim',
)
const unclearNumber =
  /\b(?:merge|merging|land|landing|ship|shipping)\s+(?:(?:the|just|only|prs?|pull requests?)\s+)*\d/i
function plainNumbers(message: string) {
  // A message that also holds something back keeps its widest reading: it holds everything it might mean.
  if (clauses(message).some(refuses)) return message
  let text = plainRefs.reduce((words, pattern) => words.replace(pattern, '$1#$2'), message)
  for (let before = ''; before !== text;) {
    before = text
    text = text.replace(plainListed, '$1#$2')
  }
  // “Resolve convos on 15487 and merge 42” must not approve #15487.
  return unclearNumber.test(text) ? message : text
}

// “Merge #42. Do not merge any other PR.” limits the request to #42. It only counts beside a request that names pull
// requests, and only when nothing follows it, so “don't merge any others until #7 is fixed” still holds everything.
const limit =
  /(?:[\s,;—–-]+(?:and|but)|[,;—–])?\s*(?<![\w#])(?:please\s+)?(?:(?:do not|don['’]?t|never)\s+(?:merge|land|ship)\s+(?:any(?:thing|\s+of\s+the)?\s+(?:others?|else)|the\s+(?:others?|rest))|(?:merge|land|ship)\s+nothing\s+else|no\s+other\s+(?:merges|prs?|pull requests?))(?:\s+(?:prs?|pull requests?|ones?))?(?=\s*(?:[.!]+(?:\s|$)|\n|$))/gi
function limited(text: string) {
  const rest = text.replace(limit, '')
  if (rest === text) return
  const asks = clauses(ownWords(rest)).filter(asksToLand)
  const refs = asks.flatMap(askedFor)
  return asks.length && asks.every((clause) => refsIn(clause).length) ? { rest, refs } : undefined
}

// A sentence that opens with “#42” would lose the number to list-marker cleanup.
const keepNumber = (text: string) => text.replace(/(^|[.!?]\s+|\n[ \t]*)#(?=[1-9])/g, '$1PR #')
// “You have my approval to merge #42” gives it. “Once you have my approval” still waits for it.
const given =
  /(^|[.!?]\s+|\n[ \t]*)((?:(?:yes|yep|yeah|ok(?:ay)?)[\s,]+)*)you(?:['’]ve| have)(?: got)? (?:my|our) (?:full )?(?:ok(?:ay)?|approval|permission|go[- ]?ahead) to (?=(?:merge|land|ship)\b)/gi
// Agents' notes under a Daily Howl or Workshop order quote old approvals. They are not the owner's words.
const normal = (message: string) =>
  keepNumber(plainNumbers(withoutPage(withoutHowlBackground(message)))).replace(given, '$1$2you can ')
const holding = (clause: string) => refuses(clause) || withdrawal.test(clause)
const isOrder = (clause: string) => !holding(clause) && asksToLand(clause)
const heldFor = (clause: string) => {
  const withdrawn = withdrawal.exec(clause)
  return withdrawn ? refsIn(withdrawn.slice(1).find(Boolean) ?? '') : heldBy(clause)
}
const orderClauses = (words: string) =>
  clauses(words)
    .flatMap((clause) => clause.split(/;\s*/))
    .filter(Boolean)
const openOrder =
  /\b(?:merge|land|ship)\s+(?:it all|everything|them all|all (?:of (?:it|them|(?:the |these |those )?(?:prs?|pull requests?))|(?:the |these |those )?(?:prs?|pull requests?)))\b/i

// A merge order whose condition can't be checked. No refs means it covers every pull request.
function uncheckedOrder(message: string) {
  const text = normal(message)
  if (requestedReadOnlyScope(text)) return
  const parts = orderClauses(ownWords(limited(text)?.rest ?? text))
  const orders = parts.filter(asksToLand)
  if (!orders.length || approvalGate(parts, isOrder)) return
  const refs = orders.flatMap(askedFor)
  return refs.length || orders.some((order) => openOrder.test(order)) ? { refs } : undefined
}

export function mergeApprovalQuestion(message: string) {
  const order = uncheckedOrder(message)
  if (!order) return
  const labels = [...new Set(order.refs.map(({ repo, number }) => `${repo ?? ''}#${number}`))]
  if (!labels.length) return 'What must happen before I merge those pull requests?'
  const list = labels.length === 1 ? labels[0] : labels.slice(0, -1).join(', ') + ' and ' + labels.at(-1)
  return `What must happen before I merge ${list}?`
}

export function ownerSimpleMerge(p: Pack, task: Row, isSimple: (text: string) => boolean) {
  const request = ownerRequest(p, task)
  return !!request && isSimple(request.updates.at(-1)?.text ?? String(request.owner.text))
}

export function mergeScope(messages: string[], selected?: { url?: string }): Scope | undefined {
  const read = messages.map((message) => {
    const text = normal(message)
    const only = limited(text)
    return { text: only?.rest ?? text, only: !!only }
  })
  const texts = read.map(({ text }) => text)
  let scope: Scope | undefined
  const chosen = selected && githubItemLink(selected.url ?? '')
  for (const [index, text] of texts.entries()) {
    if (requestedReadOnlyScope(text)) return
    const words = ownWords(text)
    const own = new Set(orderClauses(words))
    const parts = orderClauses(text)
    const gate = approvalGate([...own], isOrder)
    if (!gate && ([...own].some(asksToLand) || scope)) {
      scope = undefined
      continue
    }
    const holds = parts.filter(holding)
    if (holds.some((clause) => !heldFor(clause).length)) {
      scope = undefined
      continue
    }
    const held = holds.flatMap(heldFor)
    const asks = parts.filter((clause) => own.has(clause) && isOrder(clause))
    held.push(...asks.flatMap((clause) => refsMatching(clause, leftOut)), ...postponed(text))
    if (asks.length) {
      const named = asks.flatMap(askedFor)
      let refs = asks.every((clause) => refsIn(clause).length) ? named : refsIn([...own].join('\n'))
      if (!refs.length && text === texts[0] && selected) {
        if (chosen?.kind !== 'PR') continue
        refs = [{ repo: chosen.repo, number: chosen.number }]
      }
      const { bases, heads } = targetIn(asks)
      const unclear =
        (!refs.length && !codeWork.test(words) && !openOrder.test(words)) || bases.length > 1 || heads.length > 1
      if (unclear || (heads.length && (heads[0].length !== 40 || refs.length !== 1))) {
        scope = undefined
        continue
      }
      const before: Scope | undefined = scope
      const repeated = before?.base && refs.length && refs.every((ref) => before.refs.some((prior) => same(prior, ref)))
      scope = {
        open: !refs.length,
        refs,
        held,
        ...(read[index].only && { only: true as const }),
        base: bases[0] ?? (repeated ? before.base : undefined),
        head: heads[0],
        approved: index,
        savedGate: gate,
      }
    } else if (scope) scope = { ...scope, held: [...scope.held, ...held] }
  }
  return scope
}

// Returns the pull request to merge, taking the repository from the owner's link when the caller omits it.
export function mergeTarget(scope: Scope, target: Ref) {
  if (scope.held.some((ref) => same(ref, target))) return
  const matches = scope.refs.filter((ref) => same(ref, target))
  if (!scope.open && !matches.length) return
  const repos = new Set([scope.repository, target.repo, ...matches.map((ref) => ref.repo)].filter(Boolean))
  if (repos.size > 1) return
  const [repo] = repos
  return repo ? 'https://github.com/' + repo + '/pull/' + target.number : '#' + target.number
}

// Wolfpack also files briefs in the owner's name. Those quote agents and documents, so they never approve a merge.
const typed = `json_extract(e.body,'$.ownerHandoff') is null and json_extract(e.body,'$.firstAssignment') is null
  and json_extract(e.body,'$.composed') is null`

function composedTask(p: Pack, task: string) {
  return ['library_garden_runs', 'library_runs', 'live_message_actions'].some(
    (table) =>
      p.rows("select 1 from sqlite_master where type='table' and name=?", table).length > 0 &&
      p.rows(`select 1 from ${table} where task=?`, task).length > 0,
  )
}

function handoffAbove(p: Pack, task: Row) {
  // A lead resumes in a new task after a teammate replies. It is still the same request.
  const resumed = p.rows(
    `select lead.* from consultations c join tasks child on child.id=c.child join tasks lead on lead.id=child.parent
      where c.continuation=? and lead.owner=? and lead.root=?`,
    task.id,
    task.owner,
    task.root,
  )[0]
  if (resumed) return { above: resumed }
  if (!task.parent) return
  const link = p.rows(
    `select child.input from work_handoffs w join tasks child on child.id=w.child and child.input=w.question
      join tasks lead on lead.id=child.parent and lead.root=child.root
      join events e on e.id=w.request and e.task=lead.id
      where child.id=? and not exists(select 1 from hidden_messages where event=e.id)
        and not exists(select 1 from kit_disabled where tool='team.consult')
        and not exists(select 1 from kit_denials where member in (lead.owner,child.owner) and resource='team.consult')
        and not exists(select 1 from public_issue_handoffs h where h.child=child.id)
        and not exists(select 1 from model_evaluation_workers where task=child.id)`,
    task.id,
  )[0]
  const above = link && p.rows('select * from tasks where id=?', task.parent)[0]
  return { above, step: link && String(link.input) }
}

function watchedBase(p: Pack, ref: Ref) {
  const bases = p
    .rows("select repository,json_extract(snapshot,'$.baseBranch') base from github_watches where number=?", ref.number)
    .filter((watch) => watch.base && (!ref.repo || String(watch.repository).toLowerCase() === ref.repo))
    .map((watch) => String(watch.base))
  return new Set(bases).size === 1 ? bases[0] : undefined
}

// The owner asked for #1 to land on staging, but #1 targets main. A pull request this
// assignment opened to get it onto staging carries the same approval, for staging only.
function companions(p: Pack, root: string, scope: Scope): Ref[] {
  if (!scope.base || scope.open || scope.head || scope.only) return []
  const elsewhere = scope.refs.filter((ref) => {
    const base = watchedBase(p, ref)
    return base && base !== scope.base
  })
  if (!elsewhere.length) return []
  return p
    .rows(
      `select distinct pr.url from consultation_pr_targets pr join tasks t on t.id=pr.task
        where t.root=? and pr.opened=1 and pr.home_repo=1`,
      root,
    )
    .flatMap(({ url }) => {
      const link = githubItemLink(String(url))
      if (link?.kind !== 'PR') return []
      const ref = { repo: link.repo, number: link.number }
      return elsewhere.some((named) => !named.repo || named.repo === ref.repo) &&
        watchedBase(p, ref) === scope.base &&
        !scope.refs.some((named) => same(named, ref))
        ? [ref]
        : []
    })
}

const mergeQuestion =
  /^(?:(?:should|can|may|shall|could) (?:i|we)|(?:do you )?want me to|(?:is it )?ok(?:ay)? to|do you approve|approve)?\s*(?:please )?(?:to )?(?:merg(?:e|ing)|land(?:ing)?|ship(?:ping)?)\b/i
const newDecision =
  /\b(?:or|despite|even|though|although|anyway|without|before|bypass\w*|skip\w*|overrid\w*|admin|fail\w*|red|risk\w*|conflict\w*|deploy\w*|releas\w*|production)\b/i

// Returns the pull requests when a question only asks for a merge the owner already approved.
export function alreadyApprovedMerge(p: Pack, task: Row, question: string) {
  if (!mergeQuestion.test(question.trim()) || newDecision.test(question)) return
  const refs = refsIn(question)
  const scope = refs.length ? ownerMerge(p, task)?.scope : undefined
  if (!scope || scope.head) return
  const urls = refs.map((ref) => mergeTarget(scope, ref))
  if (urls.some((url) => !url)) return
  if (scope.base && refs.some((ref) => watchedBase(p, ref) !== scope.base)) return
  const { bases } = targetIn([question])
  if (bases.some((base) => refs.some((ref) => watchedBase(p, ref) !== base))) return
  return urls as string[]
}

const agrees =
  /^\s*(?:(?:yes|yep|yeah|yup|ok(?:ay)?|sure|approved?|go ahead|go for it|do it|lgtm|(?:ship|merge|land|send) it)\b|👍|✅|:\+1:|:thumbsup:|:white_check_mark:)(?:[\s,.!]|:(?=\s))*/iu

// “End with 'merge' or 'do not merge'” asks for a word. It is not an order to hold anything.
const quotedWord = /(?<!\w)'[^'\n]{1,60}'(?!\w)/g
const plainYes =
  /^(?:please|pls|plz|thanks?|thank you|ty|thx|now|right now|today|asap|yes|yep|yeah|yup|ok(?:ay)?|sure|approved?|go|go ahead|go for it|do|please do|do it|do that|sounds good|looks good|lgtm|perfect|great|good|for me|that['’]?s fine|(?:when|once|if|after) (?:it['’]?s |its |the |all )*(?:ci|checks?|tests?|reviews?|green|ready)(?: (?:is|are|pass(?:es)?|green|done|ready))*)$/i
const lead = String.raw`(?:(?:and|then|but|also|please|just|go ahead and|you can)\s+)*`
const branch = String.raw`(?:in)?to (?:the )?[\w/-]+(?: branch)?`
const sideRemark = String.raw`(?:(?:no|do not|don['’]?t|without|skip)\s+)?(?:(?:the|a|any)\s+)?(?:deploy|releas|publish|announc)\w*(?:\s+(?:it|this|that|the|site|app|docs|server|to|production|prod|staging|now|yet|after|afterwards|too|as well|please|today|[\w-]+(?:\.[\w-]+)+))*`
const mergeOrder = String.raw`(?:squash[- ]?merge|merge|land|ship)(?:\s+(?:it|this|that|them|both|now|today|please|prs?|pull requests?|the|and|#\d+|when ready|${branch}))*`
const wholeRemark = new RegExp(
  `^${lead}(?:${sideRemark}|${mergeOrder}(?:\\s+(?:and|but|then)\\s+${lead}${sideRemark})?)$`,
  'i',
)

const onlyLeavesOut = new RegExp(
  String.raw`^(?:(?:and|but)\s+)*(?:(?:not|skip|hold|ignore|leave(?: out)?|except(?: for)?)\s+(?:prs?\s+)?${refList}|${refList}\s+(?:can|should|must|will|has to)\s+(?:wait|hold))$`,
  'i',
)

// Only friendly marks are ignored. Any other symbol, such as 👎 or ❌, leaves the answer unclear.
const cheer =
  /[👍✅☑✔🚀🎉🎊🥳🙏👌💯🔥🙌👏🤝🤘🤙💪🫡🙂😊😀😃😄😁😎😉😍🤩🤗✨⭐🌟❤💚💙💜🧡💛🖤🐺🫶]|[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]|:(?:\+1|thumbsup|white_check_mark|heavy_check_mark|rocket|tada|pray|ok_hand|slightly_smiling_face|smile|muscle|fire|100):|(?<!\S)[:;]-?[)D](?!\S)/gu

// The commas in “merge #1, #2 and #3 into dev” separate pull requests, not remarks. A list that runs into other
// words, such as “merge #1, #2 can wait”, is left alone.
const mergeList = new RegExp(
  String.raw`\b(?:merge|land|ship)\s+(?:(?:the|prs?|pull requests?)\s+)*${refList}(?=\s*(?:$|[.!]|(?:in)?to\b))`,
  'gi',
)

// After the yes, every remaining piece has to be, from start to end, a pleasantry, a merge instruction or a remark
// about a deploy or release. “Ok, scratch that” and “ok, deploy is broken” open like a yes, so anything else is not one.
function staysYes(rest: string, asked: Ref[]) {
  return clauses(rest.replace(cheer, ' '))
    .flatMap((clause) =>
      shortLinks(clause)
        .replace(mergeList, (list) => list.replaceAll(',', ' '))
        .split(/\s*[,;—–]\s*|\s+-\s+/),
    )
    .map((piece) => piece.replace(/[\s.!]+$/, '').trim())
    .filter((piece) => /[^\s\p{P}]|\?/u.test(piece))
    .every(
      (piece) =>
        plainYes.test(piece) ||
        wholeRemark.test(piece) ||
        // “Merge #42, not #7” is still a clear yes to #42.
        (onlyLeavesOut.test(piece) && !refsIn(piece).some((ref) => asked.some((named) => named.number === ref.number))),
    )
}

// “Yes: merge #26 into dev, and Proof, review #27” answers a question about both. The merge it spells out
// counts, limited to the question's branch, and the question's other pull requests stay unapproved.
// When the question names several branches, the answer has to say which one it means.
function namedInAnswer(answer: string, asked: string, named: Ref[]) {
  if (!agrees.test(answer) || postponed(answer).length) return
  const parts = clauses(answer)
  const waiting = (clause: string) => refuses(clause) || (asksToLand(clause) && waitsForSomeone(clause))
  const refs = parts.filter((clause) => asksToLand(clause) && !waiting(clause)).flatMap(askedFor)
  const blocked = (clause: string) => {
    const held = heldBy(clause)
    return !held.length || held.some((ref) => refs.some((one) => same(one, ref)))
  }
  if (!refs.length || !refs.every((ref) => named.some((one) => same(one, ref)))) return
  if (parts.filter(waiting).some(blocked)) return
  const list = (some: Ref[]) => some.map((ref) => '#' + ref.number).join(' and ')
  const left = named.filter((ref) => !refs.some((one) => same(one, ref)))
  const bases = targetIn(parts).bases.length ? [] : targetIn([asked]).bases
  if (bases.length > 1) return
  const [base] = bases
  return (
    (left.length ? 'Do not merge ' + list(left) + '.\n' : '') +
    (base ? 'Merge ' + list(refs) + ' into ' + base + '.\n' : '') +
    answer
  )
}

// “Yes” to “Merge PR #42?” approves exactly what the question named. An answer that is neither a clear yes nor its own
// request to merge a named pull request holds what the question named, even if an earlier message approved it.
function answered(answer: string, question: string) {
  const asked = question.trim().replace(/\?$/, '.')
  const single = /^(?:merge|land|ship)\b/i.test(asked) && !/\?|\bor\b|\n|[.!]\s/i.test(asked) && refsIn(asked).length
  if (!single) return answer
  const named = refsIn(asked)
  if (agrees.test(answer) && staysYes(answer.replace(agrees, ''), named))
    return asked + '\n' + answer.replace(agrees, '')
  if (staysYes(answer, named) && clauses(answer).some((clause) => refsIn(clause).length && asksToLand(clause)))
    return answer
  const own = namedInAnswer(answer, asked, named)
  if (own) return own
  return 'Do not merge ' + named.map((ref) => '#' + ref.number).join(' and ') + '.\n' + answer
}

// Rebuilt from stored events on every use, so cancelling, hiding or steering the
// original request also ends what each delegate may do.
function ownerRequest(p: Pack, task: Row, own = typed) {
  const steps: string[] = []
  const chain = [String(task.id)]
  let current = task
  for (let hops = 0; hops < 12; hops++) {
    const link = handoffAbove(p, current)
    if (!link) break
    if (!link.above) return
    if (link.step !== undefined) steps.push(link.step)
    current = link.above
    chain.push(String(current.id))
  }
  if (telegramTaskScope(p, current.root) || composedTask(p, current.id)) return
  const owner = p.rows(
    `select e.id,e.rowid position,json_extract(e.body,'$.text') text,json_extract(e.body,'$.appContext') selected
      from tasks t join roots r on r.id=t.root and r.cancelled=0
      join active_agents a on a.id=t.owner
      join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
      join events e on e.task=t.id and e.thread=h.id and e.author='owner' and e.kind='text'
      where t.id=? and t.parent is null and t.state!='cancelled' and json_extract(e.body,'$.text')=t.input
        and r.read_only_scope is null and not context_expired(t.id)
        and not exists(select 1 from groups where id=h.id)
        and (json_extract(e.body,'$.slackOwnerDM')=1 or not exists(select 1 from slack_conversations where thread=h.id))
        and not exists(select 1 from hidden_messages where event=e.id)
        and ${own}
      order by e.rowid limit 1`,
    current.id,
  )[0]
  if (!owner) return
  const updates = p
    .rows(
      `select i.text,null question,e.rowid position,e.thread,e.id event from conversation_instructions i join events e on e.id=i.event where i.task=? and e.author='owner' and not exists(select 1 from hidden_messages where event=e.id)
        union all select json_extract(e.body,'$.text'),coalesce(json_extract(c.scope,'$.question'),''),e.rowid,e.thread,e.id
          from events e join cards c on c.id=json_extract(e.body,'$.request') and c.task=e.task
          where e.task in (select value from json_each(?)) and e.author='owner' and e.kind='text' and not exists(select 1 from hidden_messages where event=e.id)
        order by position`,
      current.id,
      JSON.stringify(chain),
    )
    .map((row) => ({
      position: Number(row.position),
      thread: String(row.thread),
      event: String(row.event),
      said: withoutPage(String(row.text)),
      // A bare “no” or “don't” sent to working agents takes the request back. On a card it only answers that card.
      text:
        row.question === null
          ? withoutPage(String(row.text)).replace(bareNo, 'Stop.')
          : answered(withoutPage(String(row.text)), String(row.question)),
    }))
  const later = p.rows(
    `select e.rowid position,json_extract(e.body,'$.text') text,e.task task from events e where e.thread=? and e.rowid>? and e.author='owner'
      and e.kind='text' and e.id not in (select value from json_each(?))
      and not exists(select 1 from hidden_messages where event=e.id) and ${typed}`,
    current.thread,
    owner.position,
    // Words added to another task in this chat still count. Only what was already read above is left out.
    JSON.stringify(updates.map((update) => update.event)),
  )
  return { owner, current, steps, updates, later }
}

// Asking for a change is not always asking for it to land. These words keep the last step with the owner. Waiting for
// them by mistake costs a click, and landing work they wanted to see first can't be taken back, so unclear words wait.
const prNoun = String.raw`(?:prs?|pull requests?|branch(?:es)?)`
const prThing = String.raw`(?:it|this|that|these|those|them|#\d+|(?:(?:the|this|that|my|your|these|those|every|both|all)\s+)?(?:[\w-]+\s+){0,3}${prNoun})`
const looks = String.raw`(?:seen?|look\w*|review\w*|check\w*|tr(?:y|ied)|test\w*|approv\w*|ok(?:ay)?|sa(?:y|id)|sign\w*|confirm\w*|read|back|decid\w*|g[ai]ve)`
const keepsForOwner = new RegExp(
  [
    String.raw`\b(?:hold|pause|park|freeze)(?:\s+(?:off|on|onto|up))*\s+${prThing}\b|\bhold off\b|^(?:please\s+)?wait\b`,
    String.raw`\b(?:leave|keep)\s+${prThing}\s+(?:\w+\s+){0,2}?(?:open|unmerged|parked|pending|on hold|in draft|up(?! to)|for (?:me|us|now|later|review|my)|as is|alone|there|until|till)\b`,
    String.raw`\bunmerged\b|\b(?:just|only)\s+(?:\w+\s+){0,2}?(?:(?:an?|the)\s+)?(?:${prNoun}|draft)\b`,
    String.raw`\b(?:i['’]?ll|i will|let me(?! know)|i['’]?d (?:like|love|prefer|want) to|i (?:want|need|would like|plan|prefer|have) to|i (?:can|should|must|wanna|gotta)|for me to|so (?:that )?i can)\s+(?:\w+\s+){0,3}?(?:review\w*|merge|land|approve|decide|verify|(?:look|check|see|test|try|read|take|handle|finish|do)\b(?=[^.!?\n]*\b(?:it|this|that|them|these|those|first|before|over|diff|changes|${prNoun})\b|[^.!?\n]*#\d))`,
    String.raw`\b(?:until|till|unless|before|after|once|when|if|as soon as)\s+(?:i|we)(?:['’](?:ve|m|re)| have| am| had)?\s+(?:\w+\s+)?${looks}\b`,
    String.raw`\b(?:as|open|make|publish|leave|keep|in)\s+(?:(?:it|this|them|that)\s+)?(?:(?:as|in)\s+)?(?:a\s+)?draft\b|\bdraft ${prNoun}\b`,
    String.raw`\b(?:for|needs?|want|get) (?:my|our) (?:review|approval|eyes|ok)\b|\b(?:my|our) (?:call|decision)\b|\bshow me (?:it|first|before|the ${prNoun})\b|\bby me first\b`,
    String.raw`\b(?:prototype|mock-?ups?|proof of concept|poc)\b`,
  ].join('|'),
  'i',
)
// “Ask me before you send the email” is about the email.
const elsewhere =
  /\b(?:before|until|unless)\s+(?:you|we|they|it|any\w*)\s+(?:\w+\s+)?(?:send|post|e-?mail|pay|buy|spend|book|invite|call|deploy|releas|publish|delet|announc)\w*/i
const aboutLanding = new RegExp(String.raw`${mergeVerb.source}|\b${prNoun}\b|#\d`, 'i')
// “Leave the merge to me” and “don't let it go live yet” name the landing and a reason to wait, in any order.
const landingWord = new RegExp(
  String.raw`\b(?:merg\w*|land(?:s|ed|ing)?|ship(?:s|ped|ping)?|go(?:es|ing)? (?:live|in|out)|${prNoun})\b`,
  'i',
)
const caution =
  /\b(?:not|no|never|nothing|don['’]?t|do not|won['’]?t|can['’]?t|cannot|shouldn['’]?t|isn['’]?t|without|leave|left|wait\w*|yet|later|first|hold\w*|stop\w*|until|till|unless|before|to me|for me|with me|myself|my|careful|slow)\b/i
const cautious = (clause: string) =>
  (landingWord.test(clause) && caution.test(clause.replace(machineGate, ' '))) ||
  /\bwait(?:ing|s)?\s+(?:for|on|until|till)\b(?![^.!?\n]*\b(?:ci|checks?|tests?|green)\b)/i.test(clause)
// After the request, a short reply such as “hang on”, “not so fast” or “stop the avatar work” is about the work under way.
const reined =
  /^(?:(?:please|pls|ok(?:ay)?|actually|hey|yo|no|and|but|so|hmm+|um+)[\s,]+)*(?:stop|cancel|park|pause|drop|kill|scrap|shelve|abandon|forget|undo|revert|hold|wait|hang|sit)\b/i
const shortCaution =
  /\b(?:hang|hold|wait|stop|pause|sit|easy|whoa|slow|careful|undo|revert|cancel|not|no|nope|don['’]?t|yet|later|first)\b/i
const reinsIn = (clause: string) =>
  !pleased.test(clause.replace(/[\s.!]+$/, '')) &&
  !progress.test(clause) &&
  (reined.test(clause) || (clause.split(/\s+/).length <= 8 && shortCaution.test(clause)))

function keepsOpen(clause: string) {
  if (elsewhere.test(clause) && !aboutLanding.test(clause)) return forbids(clause)
  return refuses(clause) || keepsForOwner.test(clause) || cautious(clause)
}

// “PR 42” and “#42” mean the same, and a number that opens a line is not a list marker.
const namedPulls = (text: string) =>
  text
    .replace(/\b(?:prs?|pull requests?)\s+#?([1-9]\d{0,8})\b/gi, '#$1')
    .replace(/(?<![\w/#])#([1-9]\d{0,8})\b/g, 'PR #$1')

// Another pull request's number excuses a sentence only when holding that one is all it says. “Don't merge #41” leaves
// #42 alone. “Don't merge until #41 is in” and “hold #41 and the avatar change” do not.
const onlyHolds = new RegExp(
  String.raw`^(?:(?:please|pls|ok(?:ay)?|and|but|also)[\s,]+)*(?:(?:do not|don['’]?t|never)\s+(?:merge|land|ship)|hold(?: off)?(?: on)?|pause|park|skip|leave|keep|let me (?:review|see|check|test|read|look at))\s+(?:(?:the|prs?|pull requests?|both)\s+)*${refList}(?:\s+(?:yet|please|for now|open|alone|out|first|for me|for my review))*$`,
  'i',
)
const onlyWaits = new RegExp(
  String.raw`^(?:prs?\s+)?${refList}\s+(?:(?:can|should|must|will|has to|needs to)\s+(?:wait|hold|stay open)|stays? open|(?:is )?on hold)(?:\s+(?:please|for now))*$`,
  'i',
)
function aboutOthers(clause: string, target: Ref) {
  const refs = refsIn(clause)
  if (!refs.length || refs.some((ref) => same(ref, target))) return false
  const plain = shortLinks(clause).replace(/[\s.!]+$/, '')
  return onlyHolds.test(plain) || onlyWaits.test(plain)
}

const changes = String.raw`(?:fix|add|make|change|build|implement|create|update|remove|delete|drop|rename|replace|move|improve|clean|polish|refactor|redesign|rework|rewrite|write|swap|switch|turn|enable|disable|support|handle|stop|keep|show|hide|raise|lower|round|animate|wire|hook|ship|merge|land|finish|complete|continue|resume|solve|repair|resolve|restore|revert|upgrade|bump|migrate|convert|port|extend|simplify|speed|reduce|increase|let|put|get|use|set|open|close|address|tackle|take over|remember|own|work on)`
const wantsChange = new RegExp(String.raw`\b${changes}\b`, 'i')
const courtesy =
  /^(?:(?:please|pls|hey|yo|hi|ok(?:ay)?|so|and|also|then|now|just|\w+,)\s+|(?:can|could|will|would) (?:you|u|we|ya)\s+(?:please\s+)?)+/i
const wantsAnswer =
  /^(?:i wonder|i['’]?m (?:wondering|curious|thinking)|wondering|curious|maybe|don['’]?t|do not|never|no|draft|sketch|explain|tell|show me|give me|list|summari[sz]e|research|investigate|look into|find|figure out|check|audit|review|compare|describe|think|plan|propose|what|why|how|is|are|was|were|does|do (?:you|we|i)|did|should|who|where|when|which|can|could|would|has|have (?:you|we|they|i)|any)\b/i
const thenChange = new RegExp(String.raw`\b(?:and|then)\s+(?:(?:please|also|then|just)\s+)*${changes}\b`, 'i')
const goAhead =
  /^have\b|\b(?:let['’]?s|go ahead|do (?:it|so|that|both|all)|approved?|(?:i|we) (?:want|need)(?! to (?:know|understand|learn|discuss|talk|ask)))\b/i

const noChange =
  /\b(?:don['’]?t|do not|without|no need to) (?:chang|touch|edit|modif|build|implement)\w*\b(?! (?:the|how|what|when)\b)|\bno (?:code|changes?|edits?)\b/i
const onlyThinking =
  /\b(?:if|whether) (?:we|i|you|it|they) (?:should|could|can|might)\b|\b(?:plan|proposal|spec|outline|options|ideas?|estimate) (?:for|to|on|of|about)\b/i

// A question can lead an agent to open a pull request. Answering it was asked for, landing the change was not.
function asksForChange(text: string) {
  if (noChange.test(unquoted(text))) return false
  if (agrees.test(text)) return true
  return clauses(ownWords(text)).some((clause) => {
    const asked = clause.replace(courtesy, '')
    if (wantsAnswer.test(asked)) return thenChange.test(asked)
    if ((clause.endsWith('?') && asked === clause) || onlyThinking.test(asked)) return false
    return wantsChange.test(asked) || goAhead.test(asked)
  })
}

// No list of words covers everything an owner might say after asking, so only three things are passed over: thanks, a
// plain question about progress, and approval to land. The agent in that chat reads the rest before anything lands.
const pleased =
  /^(?:thanks?(?: you)?|ty|thx|love (?:it|this|that)|nice|sweet|cool|great|awesome|perfect|amazing|beautiful|brilliant|good (?:job|work|stuff)|well done|no (?:worries|problem|rush)|not bad|(?:it |this |that )?looks? (?:great|good|nice|amazing|perfect)|ok(?:ay)? cool|(?:yes|yep|yeah|sure|ok(?:ay)?)[\s,]+(?:please|thanks?|go ahead|do it)|haha|lol|yay|woo+)(?:[\s,]+(?:thanks?|thank you|man|so much|work|job|team|everyone|cool|great))*$/i
const subject = String.raw`(?:(?:it|this|that|(?:the )?(?:pr|pull request))|(?:prs?\s+)?#\d+)`
const progress = new RegExp(
  String.raw`^(?:(?:what['’]?s|what is) the (?:status|progress|latest)(?: (?:on|of|for|with) ${subject})?|how(?:['’]?s| is) ${subject} (?:going|coming|coming along|looking)|(?:is|did|has|was) ${subject} (?:been )?(?:live|done|merged|merge|finished|deployed|landed|land)(?: yet)?|any updates?)\s*\?*$`,
  'i',
)
const harmless = (clause: string) => {
  const plain = shortLinks(clause)
    .replace(cheer, ' ')
    .replace(/[\s.!]+$/, '')
    .trim()
  return !plain || pleased.test(plain) || plainYes.test(plain) || progress.test(plain) || wholeRemark.test(plain)
}
// “Third button” beside a screenshot, or “I click this and it brings me here”, asks for a fix without saying so. The
// agent in that chat decides what it meant. Questions, thoughts and thanks are never taken as a request.
function mightAskForChange(text: string) {
  if (noChange.test(unquoted(text))) return false
  return clauses(ownWords(text)).some((clause) => {
    const said = clause.replace(courtesy, '')
    return (
      !clause.endsWith('?') &&
      !wantsAnswer.test(said) &&
      !/^(?:look|read|see|watch|peek)\b/i.test(said) &&
      !onlyThinking.test(said) &&
      !harmless(clause)
    )
  })
}
const places = 'prod(?:uction)?|live|users|everyone|customers'
const place = new RegExp(`^(?:${places})$`, 'i')
const placeBranch = new RegExp(
  String.raw`\binto\s+(?:the\s+)?[\x60"“']?(${places})\b|\b(${places})[\x60"”']?\s+branch\b`,
  'gi',
)
export type OwnerWants = {
  plain: boolean
  event: string
  thread: string
  member: string
  asked: number
  unclear: number
}

// Where the owner lets finished pull requests land by themselves, their request for the work is the approval.
// Returns nothing when nobody traceable asked for a change, or when the owner's words hold it. `unclear` is the position
// of their newest message that might ask to wait. The agent in that chat reads everything up to it before anything lands.
// A merge the owner approves in plain words goes through ownerMerge instead and needs no second reading.
export function ownerWantsLanded(p: Pack, task: Row, target: Ref): OwnerWants | undefined {
  // Handing over a stuck assignment is the owner's own act, even though the brief quotes agents.
  const own = typed.replace("json_extract(e.body,'$.ownerHandoff') is null and ", '')
  const request = ownerRequest(p, task, own)
  if (!request) return
  const said = [String(request.owner.text), ...request.updates.map((update) => update.text)].map(withoutPage)
  const plain = said.some(asksForChange)
  if (!plain && !said.some(mightAskForChange)) return
  const holds = (text: string, scope: 'request' | 'later' | 'separate' | 'elsewhere') =>
    clauses(namedPulls(text)).some((clause) => {
      if (aboutOthers(clause, target) || progress.test(clause.replace(/[\s.!]+$/, ''))) return false
      // What starts its own pull request, or comes from another chat, has to name this one to hold it outright.
      const named = refsIn(clause).some((ref) => same(ref, target))
      if (scope === 'elsewhere' && !named) return false
      if (scope === 'separate' && !named) return false
      return forbids(clause) || keepsOpen(clause) || putsOff(clause) || (scope !== 'request' && reinsIn(clause))
    })
  // The request itself always gets that reading, so no wording of it can land a pull request alone.
  const asked = Number(request.owner.position)
  let unclear = asked
  const heard = (text: string, position: number, check: (clause: string) => boolean) => {
    // Quoted words may be the owner's own or someone else's. Symbols alone, such as 👎, are an answer too.
    const symbols = !clauses(text).length && !!text.replace(cheer, '').trim()
    if (symbols || unquoted(text) !== text) unclear = Math.max(unclear, position)
    if (clauses(namedPulls(text)).some((clause) => !aboutOthers(clause, target) && check(clause)))
      unclear = Math.max(unclear, position)
  }
  if ([...said, ...request.steps].some((text) => requestedReadOnlyScope(text) || holds(text, 'request'))) return
  const branch = ownerMerge(p, task)?.scope.base
  // “Ship it to production” names where it runs. “Into production” and “the production branch” name a branch.
  const base = watchedBase(p, target)
  if (
    said.some((text) =>
      [...text.matchAll(placeBranch)].some(([, into, named]) => (into ?? named).toLowerCase() !== base),
    )
  )
    return
  if (branch && !place.test(branch) && base !== branch) return
  for (const update of request.updates) {
    const before = unclear
    heard(withoutPage(update.text), update.position, (clause) => !harmless(clause))
    // An answer given in a teammate's chat can't be read from this one.
    if (unclear !== before && update.thread !== request.current.thread) return
  }
  for (const row of request.later) {
    const text = withoutPage(String(row.text)).replace(quotedWord, ' ')
    // “Open it as a draft” beside a new request is about the pull request that request opened.
    const opened = row.task
      ? p.rows(
          `select x.url from consultation_pr_targets x join tasks t on t.id=x.task
            where x.opened=1 and t.root=(select root from tasks where id=?)`,
          row.task,
        )
      : []
    const separate = opened.some(({ url }) => {
      const link = githubItemLink(String(url))
      return link?.kind === 'PR' && !same(link, target)
    })
    if (holds(text, separate ? 'separate' : 'later')) return
    heard(withoutPage(String(row.text)), Number(row.position), (clause) => !harmless(clause))
  }
  // Naming it counts wherever the owner says it. The agent in this chat can't read those words, so doubt holds.
  const elsewhereSaid = p.rows(
    `select json_extract(e.body,'$.text') text from events e where e.rowid>? and e.thread!=? and e.author='owner' and e.kind='text'
      and e.body like ? and not exists(select 1 from hidden_messages where event=e.id) and ${typed}`,
    request.owner.position,
    request.current.thread,
    '%' + target.number + '%',
  )
  const doubted = (text: string) =>
    clauses(namedPulls(text)).some(
      (clause) => refsIn(clause).some((ref) => same(ref, target)) && !harmless(clause.replace(/^PR (?=#\d)/, '')),
    )
  if (
    elsewhereSaid.some((row) => {
      const text = withoutPage(String(row.text)).replace(quotedWord, ' ')
      return holds(text, 'elsewhere') || doubted(text)
    })
  )
    return
  return {
    plain,
    event: String(request.owner.id),
    thread: String(request.current.thread),
    member: String(request.current.owner),
    asked,
    unclear,
  }
}

export function ownerMergeClarification(p: Pack, task: Row, question: (text: string) => string | undefined) {
  const request = ownerRequest(p, task)
  if (!request || request.current.id !== task.id) return
  return question(request.updates.at(-1)?.text ?? String(request.owner.text))
}

export function ownerMerge(p: Pack, task: Row): OwnerMerge | undefined {
  const request = ownerRequest(p, task)
  if (!request) return
  const { owner, current, steps, updates, later } = request
  const selected = owner.selected ? (JSON.parse(owner.selected) as { source?: string; url?: string }) : undefined
  const scope = mergeScope(
    [String(owner.text), ...updates.map((update) => update.text)],
    selected?.source === 'GitHub' ? selected : undefined,
  )
  if (!scope?.savedGate) return
  const held: Ref[] = []
  // “Do not merge” sent as a new message in the same chat stops work that is already under way.
  // A yes the owner gave after that message settles it, for the pull requests the yes named.
  const approvedAt = scope.approved ? updates[scope.approved - 1].position : Number(owner.position)
  for (const row of later) {
    const text = withoutPage(String(row.text)).replace(quotedWord, ' ')
    const settled = Number(row.position) < approvedAt
    const orders = clauses(text)
      .filter((clause) => forbids(clause) || withdrawal.test(clause))
      .map(heldFor)
    const unchecked = settled ? undefined : uncheckedOrder(text)
    if (unchecked) orders.push(unchecked.refs)
    if (!settled && orders.some((refs) => !refs.length)) return
    held.push(
      ...[...orders.flat(), ...postponed(text)].filter(
        (ref) => !settled || !scope.refs.some((named) => same(named, ref)),
      ),
    )
  }
  let { refs: named, open, only } = scope
  for (const step of steps) {
    if (requestedReadOnlyScope(step)) return
    const limits = limited(keepNumber(step))
    if (limits) {
      named = open ? limits.refs : named.filter((ref) => limits.refs.some((one) => same(one, ref)))
      open = false
      only = true
    }
    for (const clause of clauses(limits?.rest ?? step).filter(refuses)) {
      const refs = heldBy(clause)
      if (!refs.length) return
      held.push(...refs)
    }
  }
  const narrowed: Scope = { ...scope, refs: named, open, ...(only && { only }) }
  const event = scope.approved ? updates[scope.approved - 1].event : String(owner.id)
  const at = scope.savedGate ? p.rows('select at from events where id=?', event)[0]?.at : undefined
  const saved =
    scope.savedGate && typeof at === 'number'
      ? { event, expires: at + mergeApprovalLifetime, gate: scope.savedGate }
      : undefined
  if (scope.savedGate && (!saved || saved.expires <= Date.now())) return
  if (saved) {
    // Bare numbers are tied to the repository saved when the owner spoke. A Pack that works from a local
    // folder saves none, so there the GitHub lookup must match the PR to that folder's repository.
    const origin = p.rows('select repository from merge_owner_repositories where event=?', event)[0]?.repository
    if (scope.open && origin) narrowed.repository = origin
    if (origin) named = named.map((ref) => ({ ...ref, repo: ref.repo ?? origin }))
    if (!named.length && !open) return
    // An explicit withdrawal remains effective even if the owner subsequently hides that message.
    // Only the decision is used here, never the text in another conversation.
    const withdrawals = p.rows(
      `select e.thread,json_extract(e.body,'$.text') text,m.repository from events e
        join threads h on h.id=e.thread and h.peer is null
        left join merge_owner_repositories m on m.event=e.id
        where e.rowid>? and e.author='owner' and e.kind='text' and ${typed}
          and (json_extract(e.body,'$.slackOwnerDM')=1 or not exists(select 1 from slack_conversations where thread=h.id))
          and not exists(select 1 from groups where id=h.id) and not exists(select 1 from telegram_owner_chats where thread=h.id)
          and (lower(e.body) like '%withdraw%' or lower(e.body) like '%revoke%' or lower(e.body) like '%rescind%'
            or lower(e.body) like '%revoking%' or lower(e.body) like '%cancel%' or lower(e.body) like '%back%approval%')`,
      approvedAt,
    )
    for (const row of withdrawals) {
      for (const clause of clauses(withoutPage(String(row.text)).replace(quotedWord, ' ')).filter((line) =>
        withdrawal.test(line),
      )) {
        const refs = heldFor(clause)
        if (!refs.length) return
        held.push(
          ...refs.map((ref) => {
            const repo = ref.repo ?? (row.thread === current.thread ? origin : row.repository)
            return repo ? { ...ref, repo } : ref
          }),
        )
      }
    }
  }
  const refs = [...named, ...companions(p, current.root, narrowed)]
  return { event: owner.id, lead: current, scope: { ...narrowed, refs, held: [...scope.held, ...held] }, saved }
}

// Says which of the owner's sentences kept a pull request they named from being merged, so the agent can ask about
// that instead of retrying. Only the agent the owner wrote to sees their words.
export function mergeHeldBy(p: Pack, task: Row, target: Ref) {
  const request = ownerRequest(p, task)
  if (!request || request.current.id !== task.id) return
  const texts: { text: string; said?: string[] }[] = [
    { text: normal(String(request.owner.text)) },
    // An answer to a card is read together with its question. Only the owner's own sentences are quoted.
    ...request.updates.map((update) => ({ text: normal(update.text), said: clauses(normal(update.said)) })),
    ...request.later.map((row) => ({ text: normal(String(row.text)) })),
  ]
  if (!texts.some(({ text }) => refsIn(text).some((ref) => same(ref, target)))) return
  for (const { text, said } of texts.reverse()) {
    const clause = clauses(limited(text)?.rest ?? text).find((one) => {
      const refs = heldBy(one)
      return holding(one) && (!refs.length || refs.some((ref) => same(ref, target)))
    })
    if (!clause) continue
    if (said && !said.includes(clause)) return
    return clause.length > 200 ? clause.slice(0, 200) + '…' : clause
  }
}

export function ownerMergeGuidance(scope: Scope) {
  const names = scope.refs.map((ref) => (ref.repo ? ref.repo : '') + '#' + ref.number)
  return (
    '\nThe owner’s request already approves merging ' +
    (scope.open ? 'the pull requests it asks to land' : names.join(', ')) +
    (scope.base ? ' into ' + scope.base : '') +
    '. Wolfpack verified this from the owner’s message, through every handoff. Do not ask the owner to approve it again or in another chat. ' +
    'Once your review passes, call github.watch with action=merge_when_ready and the exact PR as target. It still waits for required checks and reviews. ' +
    'A teammate you hand this work to has the same approval. It does not cover a deploy, a release or a different pull request.' +
    (scope.base && !scope.open && !scope.head
      ? ' If a named pull request targets another branch, one you open and watch in this assignment to land the work on ' +
        scope.base +
        ' is covered too. Do not merge the named one into its other branch.'
      : '')
  )
}
