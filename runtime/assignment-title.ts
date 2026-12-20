// A display label is never an instruction, a matching key, or a task reference.
const maxLength = 72
const maxWords = 8
const action = /^(?:add|address|analyze|answer|audit|backfill|benchmark|build|check|clean|close|compare|confirm|coordinate|create|debug|deliver|deploy|diagnose|document|draft|enable|file|finish|fix|follow|gather|implement|inspect|install|investigate|list|measure|merge|migrate|monitor|open|patch|plan|prepare|publish|read|rebuild|reconcile|record|refactor|refresh|release|remove|repair|replace|report|reproduce|resolve|restore|resume|retry|review|roll back|roll out|run|schedule|send|ship|show|summarize|test|track|triage|unblock|update|validate|verify|watch|write)\b/i
const unsafe = /[\p{Cc}\p{Cf}<>`*\[\]{}|\\]|https?:|\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b|\b[\da-f]{20,}\b|(?:^|\s)\/(?:[^\s]+)|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/iu
const trailing = /\b(?:and|or|the|a|an|in|on|to|of|for|with|from|by|as|at|before|after|when|once|without|if|until|about|regarding|last|next|into|through|across)$/i
const framing = /^(?:(?:please|kindly)\s+|(?:can|could|would|will) you\s+|(?:your (?:task|assignment) is to|the goal is to|we need you to|we need to|i need you to|i want you to)\s+)+/i
const positiveCue = /\b(?:please|kindly|you are (?:clear|approved|authorized) to|can you|could you|would you)\s+/gi
const boilerplate = /^(?:review (?:the )?(?:brief|request|instructions?|following|context)\b|(?:read|use) (?:the )?(?:brief|instructions?|following|context)\b|(?:confirm|verify) receipt\b)/i

function label(candidate: string) {
  const text = candidate.trim().replace(/\s+/gu, ' ').replace(/[.!?]+$/, '').trimEnd()
  if (text.length > maxLength || !action.test(text) || boilerplate.test(text) || trailing.test(text)) return
  const words = text.split(' ')
  if (words.length < 2 || words.length > maxWords || !/\p{L}|#\d/u.test(words.slice(1).join(' '))) return
  return text[0].toUpperCase() + text.slice(1)
}

export function assignmentDisplayTitle(request: string, generated?: unknown): string {
  if (typeof generated === 'string' && generated.length <= 120 && !unsafe.test(generated) && !/[\u2028\u2029]/u.test(generated)) {
    const title = label(generated)
    if (title) return title
  }
  // Prefer an actual imperative over arbitrary metadata, URLs, or quoted context. Keep the
  // work bounded even for large briefs; a label is not a second summary run.
  const head = request.slice(0, 2400)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^\s*>.*$/gm, '')
    .replace(/"[^"\n]*"|“[^”]*”/gu, ' ')
    .replace(/(^|\s)'[^'\n]+'(?=\s|[.,;:!?]|$)/g, '$1')
    .replace(/\b(do not|don't|never|avoid)\s*:\s*/gi, '$1 ')
    .replace(/(?:https?:\/\/)?github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/(\d+)\b[^\s<>)]*/gi,
      (_url, kind, number) => `${kind === 'pull' ? 'PR' : 'issue'} #${number}`)
  for (const clause of head.split(/\r?\n|[.!?;](?=\s|$)|[—–]|:\s/).slice(0, 24)) {
    const direct = clause.trim().replace(/^(?:[-•#]+\s+|\d+[.)]\s+)/, '').replace(framing, '')
    if (/^[>"'“‘]/.test(direct)) continue
    const candidates = [direct, ...[...clause.matchAll(positiveCue)].flatMap(match => {
      const before = clause.slice(0, match.index)
      // A cue embedded in a quotation is context, not a new positive action.
      if (/[“”"`]/u.test(before)) return []
      return [clause.slice(match.index! + match[0].length)]
    })]
    for (const raw of candidates) {
      const candidate = raw.trim().replace(framing, '')
        .replace(/^do (?:the )?(?:normal )?(?:drain-and-idle )?deploy(?:ment)? (?:of )?/i, 'Deploy ')
        .replace(/^resume the deploy(?:ment)? of /i, 'Resume deployment of ')
      if (!action.test(candidate) || boilerplate.test(candidate)) continue
      let object = candidate.split(/[,;]|\s+(?:and then|then|after|before|once|when|until|without|using|but|so that)\s+/i)[0]
      if (object.length > maxLength || object.trim().split(/\s+/u).length > maxWords) {
        const brief = object.split(/\s+(?:about|regarding|covering|including|containing)\s+/i)[0]
        if (label(brief)) object = brief
      }
      const words: string[] = []
      for (const word of object.split(/\s+/u)) {
        if (unsafe.test(word) || words.length === maxWords || words.join(' ').length + word.length + 1 > maxLength) break
        words.push(word)
      }
      while (words.length && trailing.test(words.at(-1)!)) words.pop()
      const title = label(words.join(' ').replace(/[:,]+$/, ''))
      if (title) return title
    }
  }
  return request.trim() ? 'Review the assignment' : 'Review attachments'
}
