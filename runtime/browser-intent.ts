import { ownerCommandText } from './consultation.ts'

const quotedText = /^[ \t]*>[^\n]*|```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gmu
const politeLead = /^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?/iu
const action = /^(?:find|look (?:at|for|up)|search|read|inspect|check|verify|click|scroll|select|type)\b/iu
const currentTarget = /(?:^|\b(?:in|on|from|within|through|up|down)\s+)(?:this (?:(?:browser|Chrome) )?tab|(?:the|my|this) (?:open|current|active|selected) (?:(?:browser|Chrome) )?tab|this (?:web ?)?page|(?:the|my) (?:current|open) (?:web ?)?page)\b/iu

export function requestsCurrentBrowserPage(text: string) {
  // Only a direct action in the opening clause should bypass fast conversation.
  const request = ownerCommandText(text.replace(quotedText, ' ')).replace(politeLead, '')
  const clause = request.split(/[.!?;\n]/, 1)[0]
  const command = action.exec(clause)
  return command !== null && currentTarget.test(clause.slice(command[0].length).trimStart())
}

// A request for this tool selects a workflow, not a local-origin grant or a
// window approval. Fast chat, discovery and the host share this narrow intent.
export function requestsWindowPilot(text: string) {
  const command = ownerCommandText(text.replace(quotedText, ' ').replace(/^\s*\/goal\s+/iu, '')).replace(politeLead, '')
  return /^(?:use|share)\s+(?:(?:a|the|my)\s+)?(?:Mac window|native Mac window(?: tool| pilot)?|native window pilot|computer\.window)\b/iu.test(command) ||
    /^use\s+(?:the\s+)?native(?: Mac)? computer use\s+to\s+(?:inspect|read|check|observe|look at|capture)\s+(?:the|my|this)\s+(?:(?:open|current|active|focused|frontmost)\s+(?:app\s+)?window|Mac window)\b/iu.test(command) ||
    /^(?:use|read|open|check|inspect|look at|point to|click|press|verify)\b[^.!?;\n]{0,100}\b(?:Calculator|TextEdit)\b/iu.test(command) ||
    /^(?:capture|take a screenshot of|read|inspect|check|click|press|scroll|type|look at)\b[^.!?;\n]{0,100}\b(?:(?:this|the|my) Mac window|(?:the|my) (?:current|frontmost) app window)\b/iu.test(command)
}
