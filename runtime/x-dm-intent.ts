const quotedText = /^[ \t]*>[^\n]*|```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gmu
const xDestination = /\s+(?:on|via|over|in)\s+(?:X(?:\s+Chat)?|Twitter)(?=\s*(?:$|[.!?;,:]|\b(?:and|about|through|with|using|please|pls|now|from|as|once)\b))/iu

export function namesXDestination(route: string) {
  return xDestination.test(route) || requestsNativeX(route)
}

export function xMessageRecipient(text: string) {
  const request = text.replace(quotedText, ' ')
  if (/\b(?:do not|don['’]t|never|how (?:would|do|can)|pretend|hypothetical)\b/iu.test(request)) return
  const destination = xDestination.exec(request)
  if (!destination) return
  const person = String.raw`@?[\p{L}\p{N}][\p{L}\p{M}\p{N}_.’'-]*(?:\s+[\p{L}\p{N}][\p{L}\p{M}\p{N}_.’'-]*){0,3}?`
  const action = String.raw`(?:send\s+(?:(?:an?|the)\s+)?(?:(?:short|quick|funny)\s+)?(?:direct message|dm|message|note|joke)\s+to|dm(?:\s+to)?|message)`
  const before = request.slice(0,destination.index)
  const match = new RegExp(String.raw`\b${action}\s+(${person})$`, 'iu').exec(before) ??
    new RegExp(String.raw`\bsend\s+(${person})\s+(?:(?:an?|the)\s+)?(?:direct message|dm|message|note|joke)$`, 'iu').exec(before)
  if (!match || /\b(?:find|look (?:for|up)|read|summarize|preview|draft)\b/iu.test(before.slice(0,match.index))) return
  return {recipient:match[1], topic:match[0]+destination[0]}
}


const nativeRoute = /\b(?:(?:on|via|over|in|through|using)\s+(?:the\s+)?native\s+X(?:\s+Chat)?|(?:on|via|over|in)\s+(?:X(?:\s+Chat)?|Twitter)\s+(?:using|with)\s+native\s+input)\b/iu
const noPlaywright = /[.!;]\s*no\s+playwright\s*[.!]?\s*$/iu
export function requestsNativeX(text: string) {
  const request = text.replace(quotedText, ' ')
  return /\bnative\s+X\b/iu.test(request) || nativeRoute.test(request) ||
    xDestination.test(request) && noPlaywright.test(request)
}

// Only the original owner command can select the sender, recipient and account.
// A colon separates explicitly supplied message text from the route.
export function nativeXHandoffIntent(text: string) {
  const [raw, ...tail] = text.trim().split(':')
  const negative = noPlaywright.test(raw)
  const head = raw.replace(noPlaywright, '')
  if (/\b(?:if|unless|until|once|before|after|when|do not|don['’]t|not (?:yet|send)|without sending|provided that|as long as|subject to|never|instead|draft|preview|read.only|hypothetical|example)\b/iu.test(head) ||
      head.replace(quotedText,' ') !== head) return
  const route = nativeRoute.exec(head) ?? (negative ? xDestination.exec(head) : null)
  if (!route) return
  const routeEnd = route.index+route[0].length
  const prefix = /^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:(?:ask|tell)\s+(.+?)\s+to\s+|have\s+(.+?)\s+)(?=(?:message|dm|send)\s)(.+)$/iu.exec(head.slice(0,route.index).trim())
  if (!prefix) return
  const who = /^(?<sender>[\p{L}\p{M}\p{N}_.’-]+(?: [\p{L}\p{M}\p{N}_.’-]+)*?)(?: in (?<pack>[^.!?;\r\n]+))?$/iu.exec(prefix[1] ?? prefix[2])?.groups
  const person = String.raw`(@?[\p{L}\p{M}\p{N}_.’'-]+(?:\s+[\p{L}\p{M}\p{N}_.’'-]+){0,3}?)`
  const recipient = new RegExp(String.raw`^(?:message|dm(?:\s+to)?|send\s+(?:a\s+)?(?:dm|direct message|message)\s+to)\s+${person}$`, 'iu').exec(prefix[3]) ??
    new RegExp(String.raw`^send\s+${person}\s+(?:a\s+)?(?:dm|direct message|message)$`,'iu').exec(prefix[3])
  const detail = /^(?:\s+(?:as|from)\s+@([a-z0-9_]{1,15}))?(?:\s+about\s+([^\r\n!?;]+?))?\s*[.!?]?$/iu.exec(head.slice(routeEnd))
  if (!who || !recipient || !detail) return
  const literal = tail.length ? tail.join(':').trim().replace(/^(?:"([^\r\n]*)"|“([^”\r\n]*)”)$/u, (_,plain,curly)=>plain ?? curly) : undefined
  if (literal !== undefined && (!literal.trim() || literal.length>2000 || /[\r\n\0]/.test(literal))) return
  return {sender:who.sender, pack:who.pack?.trim(), contact:recipient[1], account:detail[1]?.toLowerCase(), topic:detail[2], literal}
}
