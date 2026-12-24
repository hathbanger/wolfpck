import { ownerCommandText, wantsQuestionDraft } from './consultation.ts'
import { namesXDestination } from './x-dm-intent.ts'
import type { ConnectionRequest } from './connected-message-contract.ts'

const payload = '(?:this(?: (?:once|message|note|report))?|a (?:short |quick |funny )?(?:message|note|joke|update|reply|reminder|report|thank.you)|(?:the |my |our )?(?:daily |weekly |hourly )?report|the (?:message|note|reply|update))'
const contact = /^@?[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'’_-]{0,119}$/u

// Parse the authority from the current owner message. The model supplies prose,
// never the destination or an interpretation of quoted source material.
export function connectedMessageIntent(raw: string, addressee?: string) {
  const request = ownerCommandText(raw.replace(/^\/goal\s+/i,''),addressee)
  if (wantsQuestionDraft(request) || /\b(?:do not|don['’]t|never|unless|before sending|after I approve)\b/i.test(request.split(/[:“"]/u,1)[0])) return
  const command = request.replace(/^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?/iu,'')
  const delegated = /^(?:(?:ask|tell)\s+([^:!?]{1,120}?)\s+to\s+|have\s+([^:!?]{1,120}?)\s+)(?=(?:send|message|dm)\s)/iu.exec(command)
  const head = /^(send|message|dm)\s+([\s\S]+)$/iu.exec(command.slice(delegated?.[0].length ?? 0))
  if (!head) return
  // This is a reference to existing content, not a contact name or new report.
  const self = /^me\s+(?:the|that)\s+(?:link|report|page)\s+(?:(?:in\s+(?:a\s+)?(?:dm|direct message)\s+)?(?:on|via|over)\s+(slack|telegram)(?:\s+dm)?|in\s+(?:a\s+)?(slack|telegram)\s+dm)[.!?]*$/iu.exec(head[2])
  if (self) {
    if (delegated) return
    return {recipient:'me', literal:undefined, canCompose:false, via:undefined,
      channel:(self[1] ?? self[2]).toLowerCase() as ConnectionRequest['channel'], contextualLink:true as const}
  }
  if (!head[2].includes(':') && /^me\s+(?:the|that)\s+(?:link|report|page)\b/iu.test(head[2])) return
  const separator = head[2].indexOf(':')
  let route = (separator===-1 ? head[2] : head[2].slice(0,separator)).trim().replace(/[.!?]+$/u,'')
  const literal = separator===-1 ? undefined : head[2].slice(separator+1).trim().replace(/^(?:"([\s\S]*)"|“([\s\S]*)”)$/u,(_,plain,curly)=>plain ?? curly)
  if (literal!==undefined && !literal) return
  const xRequested = namesXDestination(route)
  const through = /\s+through\s+(.+)$/iu
  const onChannel = /\s+(?:on|via|over|in)\s+(?:(?:their|his|her|the|my|verified|private|connected)\s+)*(telegram|slack)(?:\s+(?:dm|chat)(?:\s+with you)?)?$/iu
  const aboutTopic = /\s+about\s+(\S.*)$/iu
  let via = through.exec(route)
  if (via && !aboutTopic.test(via[1])) route = route.slice(0,via.index)
  else via = null
  let transport = onChannel.exec(route)
  if (transport) route = route.slice(0,transport.index)
  const about = aboutTopic.exec(route)
  if (about) route = route.slice(0,about.index)
  if (!via) { via = through.exec(route); if (via) route = route.slice(0,via.index) }
  if (!transport) { transport = onChannel.exec(route); if (transport) route = route.slice(0,transport.index) }
  if (!transport && xRequested) return
  const to = new RegExp('^'+payload+'\\s+to\\s+','iu')
  const trailing = new RegExp('\\s+'+payload+'$','iu')
  const delegate = (delegated?.[1] ?? delegated?.[2])?.trim()
  const sender = via?.[1] ?? delegate
  if (via && delegate && via[1].toLowerCase()!==delegate.toLowerCase()) return
  let recipient = route.replace(to,'').replace(trailing,'').trim()
  // "Send me the report you published on Slack: <link>": with exact text after
  // the colon, the words after the recipient only describe that text.
  const described = literal!==undefined ? /^(.+?)\s+(?:the|this|that|these|those|my|our|your|a|an)\s+\S/iu.exec(recipient) : null
  if (described) recipient = described[1]
  if (!(transport ? recipient.split(/\s+and\s+/iu).every(value=>contact.test(value)) : contact.test(recipient)) || sender && !contact.test(sender)) return
  // "Send our 12-hour report to Finch on Slack" names an existing report. The
  // agent finds it and the person, then sends it with slack.dm.
  if (transport?.[1].toLowerCase()==='slack' && !sender && !literal && /\breport\s+to\s+\S/iu.test(recipient)) return
  const canCompose = !!about || !described && /\b(?:joke|thank.you|reply|update|reminder|report)\b/i.test(route.slice(0,route.indexOf(recipient)) + route.slice(route.indexOf(recipient)+recipient.length))
  if (!transport && !sender && !literal && !canCompose) return
  return {recipient,literal,canCompose,via:sender,channel:transport?.[1].toLowerCase() as ConnectionRequest['channel']}
}

// A list of explicitly named private recipients is bound by the owner's command.
export function connectedMessageRecipients(intent: {recipient:string,channel?:ConnectionRequest['channel']}) {
  const recipients = intent.channel ? intent.recipient.split(/\s+and\s+/iu) : [intent.recipient]
  if (recipients.length > 10 || recipients.some(recipient => !contact.test(recipient))) return []
  return [...new Map(recipients.map(recipient => [recipient.toLowerCase(), recipient])).values()]
}

// A chat-created delivery schedule needs an explicit cadence and contact directive.
// A routine editor supplies its cadence independently via the owner's controls.
export function connectedScheduleIntent(raw:string, addressee?:string) {
  const text = ownerCommandText(raw,addressee).replace(/^please\s+/iu,'')
  const leading = /^(every|in)\s+(?:(\d+)\s+)?(minutes?|hours?|days?|weeks?)\s*,\s*([\s\S]+)$/iu.exec(text)
  const trailing = !leading && !/[:“"]/u.test(text) && /^([\s\S]+?)\s+(every|in)\s+(?:(\d+)\s+)?(minutes?|hours?|days?|weeks?)[.!?]?$/iu.exec(text)
  const match = leading ?? (trailing && [trailing[0],trailing[2],trailing[3],trailing[4],trailing[1]])
  if (!match) return
  const unit = {minute:1,hour:60,day:1440,week:10080}[match[3].toLowerCase().replace(/s$/,'')]
  const everyMinutes = Number(match[2] ?? 1) * (unit ?? 0)
  if (!Number.isSafeInteger(everyMinutes) || everyMinutes < 1 || everyMinutes > 525600) return
  const intent = connectedRoutineIntent(match[4])
  if (!intent?.channel || (!intent.canCompose && !intent.literal) || !connectedMessageRecipients(intent).length) return
  return {intent,everyMinutes,occurrences:match[1].toLowerCase()==='in' ? 1 : null,instruction:match[4]}
}

// The first line is the owner's explicit delivery instruction. Further paragraphs
// describe the report or other work to perform before sending it.
export function connectedRoutineIntent(instruction:string, addressee?:string) {
  return connectedMessageIntent(instruction.split(/\r?\n\s*\r?\n/u,1)[0],addressee)
}
