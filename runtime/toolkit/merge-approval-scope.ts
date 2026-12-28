export type MergeApprovalGate = 'required-checks-and-reviews' | 'checks-pass' | 'reviewed' | 'checks-pass-and-reviewed'
export const mergeApprovalLifetime = 24 * 60 * 60 * 1000

const pull = String.raw`(?:#[1-9]\d{0,8}|https://github\.com/[\w.-]+/[\w.-]+/pull/[1-9]\d{0,8})`
const list = String.raw`${pull}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)${pull})*`
const branch = String.raw`[\w/-]+(?:\.[\w/-]+)*`
const checks = String.raw`(?:once|when|after)\s+(?:(?:their|its|the)\s+)?(?:(?:required|github|hosted)\s+)*(?:checks?|tests?|ci)\s+(?:(?:all\s+)?pass(?:es)?|(?:are|is)\s+(?:all\s+)?green)`
const order = String.raw`merge\s+(?:when ready\s+)?(?:(?:prs?|pull requests?)\s+)?(${list})(?:\s+(?:into|to)\s+(${branch}))?(?:\s+at\s+([a-f0-9]{40}))?`
const separateReview = String.raw`(?:(?:[.;]\s+|,\s*(?:and\s+)?|\s+and\s+|\n\s*)review\s+(?:prs?\s+)?(${list}))?`
const tail = String.raw`(?:,\s*(?:and\s+)?(?:then\s+)?tell me)?\.?$`
const direct = new RegExp(
  String.raw`^(?:(?:yes|okay|please)[\s,.]+)*${order}(?:(?:\s*,\s*|\s+)(${checks}|when ready(?:\s+at\s+[a-f0-9]{40})?|now))?${separateReview}${tail}`,
  'i',
)
const beforeOrder = new RegExp(String.raw`^${checks}\s*,\s*(?:please\s+)?${order}${tail}`, 'i')
// The shortcut can finish a turn, so use it only for merge-only requests. It grants no authority.
export function simpleMergeOrder(text: string) {
  const match = direct.exec(text.trim())
  return (!!match && !match[5]) || beforeOrder.test(text.trim())
}

const condition =
  /\b(not before|as soon as|after|once|when|until|unless|if|before|provided(?: that)?|assuming|subject to)\s+([^.!?\n,;]+)/gi
const passing =
  /^(?:(?:their|its|the|all|required|github|hosted|status)\s+)*(?:checks?|tests?|ci)(?:\s+(?:(?:all\s+)?pass(?:es)?|(?:are|is)\s+(?:all\s+)?(?:green|passing))(?:\s+on (?:its|the|their) latest commits?)?)?$/i
const green = /^(?:(?:it|they|everything)(?:['’]s| (?:is|are))\s+)?green$/i
const ready =
  /^(?:(?:you think\s+)?(?:(?:it|they|the pr)(?:['’]s| (?:is|are))\s+)?ready(?: to merge)?|(?:your|an?|the)\s+(?:own\s+|independent\s+)?reviews?\s+(?:pass(?:es)?|(?:is|are)\s+(?:done|clean))|(?:everything|it all|all|it)(?:['’]s| is| looks?)\s+(?:all\s+)?(?:good|fine|ok(?:ay)?))$/i
const reviewed =
  /^(?:(?:(?:it|they|the pr)(?:['’]s| (?:is|are)| (?:has|have) been)\s+)?(?:approved|reviewed)(?: on github)?|(?:the )?(?:github )?(?:approval|reviews?) (?:pass(?:es)?|is approved|are approved))$/i
const outside =
  /\b(?:(?:is|are|will be) (?:still |also )?(?:required|needed|mandatory|outstanding|pending)|requires?\s+(?:[\w'-]+\s+){0,3}(?:approval|permission|clearance|consent|review)|only with|(?:approval|permission|clearance|consent|go[- ]ahead) from|sign(?:s|ed|ing)?[ -]off|release[ -]windows?|tomorrow|tonight|(?:this|next) (?:morning|afternoon|evening|week|weekend)|(?:on|by|at) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|noon|midnight|\d{1,2}(?::\d\d|\s*[ap]m))|votes?|quorum|(?:await(?:s|ing)?|pending) (?!ci\b|(?:the )?(?:checks?|tests?)\b)|(?:must|needs? to|has to)\s+(?:first\s+)?(?:look|approve|review|confirm|give|happen|finish)\b|(?:and|but)\s+(?!(?:post|publish|share|send|write|then)\b)(?:[\w'-]+\s+){1,3}(?:approves?|reviews?|confirms?)\b(?!\s+(?:prs?\b|pull\b|#|pass)))/i

// “Merge #7 when ready at <commit>” names the exact commit. Only an order's scope pins it, so anywhere else it stays
// a condition that can't be checked.
const pinned = /\s+at\s+(?:(?:the\s+)?(?:commit|head|sha|revision)\s+)?`?[a-f0-9]{7,40}`?$/i

// “Merge #7. When the sites have redeployed, run the live checks” says what follows the merge. It counts only after the order.
const afterDeploy =
  /^(?:after|once|when|as soon as) (?:it|that|they|(?:all )?(?:the|both|all|these|those)(?: (?:\d+|two|three|four|public|live|production))* (?:sites?|apps?|deploy(?:ment)?s?|redeploy(?:ment)?s?))(?:['’](?:s|re|ve)| is| are| has| have)?(?: all)? (?:been )?(?:redeployed|deployed|live|updated|finish(?:es|ed)?|done),\s*(?:please\s+)?(?=(?:run|verify|tell|report|check|confirm|test|open)\b)/i
const beforeMerging = /\b(?:first|before|merg\w*|land\w*|ship\w*|staging|preview|approv\w*|sign\w*|wait\w*|hold)\b/i

// A prerequisite may be in a separate sentence. Anything outside the observable gates stays pending.
export function approvalGate(clauses: string[], pins: (clause: string) => boolean): MergeApprovalGate | undefined {
  let checks = false
  let reviews = false
  let ordered = false
  for (const clause of clauses) {
    const text = (ordered && !beforeMerging.test(clause) ? clause.replace(afterDeploy, '') : clause)
      .replace(
        /^(?:ask|tell|message|ping|check with) me (?:first )?before (?:you )?(?:deploy|releas|publish|announc)\w*\b.*/i,
        '',
      )
      .replace(/\bwithout\s+(?:[\w'-]+\s+){0,5}reviews?\b/gi, '')
      .replace(
        /^(?:after|once|when) (?:the pr (?:is|has been) merged|merg(?:e|ing)),\s*(?=(?:verify|tell|report|check|confirm)\b)/i,
        '',
      )
      .replace(/\b(?:[,;]\s*(?:and\s+)?|(?:and|then)\s+)(?:then\s+)?(?:let me know|tell me|report back)\b.*/i, '')
    ordered ||= pins(clause)
    if (outside.test(text)) return
    for (const [, operator, phrase] of text.matchAll(condition)) {
      if (/^(?:before|unless)$/i.test(operator)) return
      const predicate = (pins(clause) ? phrase.trim().replace(pinned, '') : phrase.trim())
        .replace(
          /\s+(?:(?:and )?then\s+(?:please\s+)?(?:merge|verify|tell|report|check|turn on|deploy)|and\s+merge)\b.*$/i,
          '',
        )
        .replace(/^ready\s+(?=(?:prs?\b|#|https:)).*/i, 'ready')
      for (const part of predicate.split(/\s+and\s+/i)) {
        if (passing.test(part) || green.test(part)) checks = true
        else if (reviewed.test(part)) reviews = true
        else if (!ready.test(part)) return
      }
    }
  }
  return reviews
    ? checks
      ? 'checks-pass-and-reviewed'
      : 'reviewed'
    : checks
      ? 'checks-pass'
      : 'required-checks-and-reviews'
}
