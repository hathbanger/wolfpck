import { slackTimestamp, slackUser } from '../runtime/slack-channel.ts'
import { scrub } from '../runtime/credential-redaction.ts'

export type SlackSentryPolicy = {
  id:string
  app:string
  bot:string
  organization:string
  environment:'staging'
}

const clean = (line: string, limit: number) => scrub(line).replace(/[<>*`\x00-\x1f\x7f]+/g,' ').trim().slice(0,limit)

export function slackSentryAlert(envelope: any, team: string, receiverApp: string, policy: SlackSentryPolicy) {
  const payload = envelope?.payload
  const event = payload?.event
  if (envelope?.type!=='events_api' || payload?.team_id!==team || payload.api_app_id!==receiverApp ||
      payload.is_ext_shared_channel===true || event?.type!=='message' || event.channel!==policy.id ||
      (event.team && event.team!==team) || event.bot_id!==policy.bot || (event.app_id ?? event.bot_profile?.app_id)!==policy.app ||
      (event.subtype && !['bot_message','thread_broadcast'].includes(event.subtype)) ||
      !slackTimestamp.safeParse(event.ts).success ||
      (event.thread_ts!==undefined && !slackTimestamp.safeParse(event.thread_ts).success) ||
      !Array.isArray(event.blocks)) return

  const blocks = event.blocks.slice(0,20)
  const sections = blocks.filter((block:any)=>block?.type==='section' && typeof block.text?.text==='string')
    .map((block:any)=>String(block.text.text).slice(0,1200))
  const context = blocks.filter((block:any)=>block?.type==='context' && Array.isArray(block.elements))
    .flatMap((block:any)=>block.elements.slice(0,8).flatMap((element:any)=>
      typeof element?.text==='string' ? [element.text.slice(0,1200)] : [])) as string[]
  const title = sections[0]?.match(/<(https:\/\/[^<>|\s]+)\|\*([^*]{1,250})\*>/)
  if (!title) return
  const issue = URL.parse(title[1].replaceAll('&amp;','&'))
  if (!issue || issue.origin!=='https://'+policy.organization+'.sentry.io' || !/^\/issues\/[1-9]\d+\/$/.test(issue.pathname) ||
      issue.searchParams.get('environment')!==policy.environment || issue.searchParams.get('alert_type')!=='issue') return
  const shortId = context.map(line=>line.match(/\bShort ID:\s*([A-Z][A-Z0-9-]{2,45})\b/)?.[1]).find(Boolean)
  const project = context.map(line=>line.match(/\bProject: <https:\/\/[^<>|\s]+\|([a-z0-9_.-]{1,80})>/)?.[1]).find(Boolean)
  if (!shortId || !project) return

  const label = clean(title[2],200)
  if (!label) return
  const component = sections.join(' ').match(/\b(?:component|job|lane):\s*`([^`]{1,120})`/)?.[1]
  const location = context.find(line=>/^(GET|HEAD|POST|PUT|PATCH|DELETE)\s+\//.test(line))?.split('?')[0]
  const state = context.map(line=>line.match(/\bState:\s*\*([A-Za-z ]{1,40})\*/)?.[1]).find(Boolean)
  const count = context.map(line=>line.match(/\bEvents:\s*\*([\d,]{1,15})\*/)?.[1]).find(Boolean)
  const root = event.thread_ts ?? event.ts
  const permalink = 'https://app.slack.com/archives/'+policy.id+'/p'+String(event.ts).replace('.','')
  const description = [
    `**${shortId} · ${label}**`,
    `Sentry reported this in ${policy.environment} for \`${project}\`.`+
      (component ? ' Component or job: `'+clean(component,100)+'`.' : '')+
      (location ? ' Surface: `'+clean(location,120)+'`.' : ''),
    [state && 'State: '+state+'.',count && count+' recorded events.','Cause and user impact are unverified.'].filter(Boolean).join(' '),
    '[Open the Sentry issue]('+issue.origin+issue.pathname+'?environment='+policy.environment+') · [Alert]('+permalink+')',
  ].join('\n\n')
  return {channel:policy.id,ts:String(event.ts),root:String(root),user:slackUser.safeParse(event.user).success
    ? String(event.user) : policy.bot,text:description}
}
