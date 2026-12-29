import { councilVerdictPacket } from './council.ts'
import { readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { z } from 'zod'
import { trackConversationWork } from './conversation-work.ts'
import { slackConversation, slackDMReplies } from './slack-dm.ts'
import type { Pack } from './store.ts'
import { scrub } from './credential-redaction.ts'
import { slackGithubPublisher } from './slack-github-app.ts'
import type { SlackChannelInput } from './slack-attachments.ts'
import { attachConnectorImages, parseChatFiles } from './chat-uploads.ts'
import { saveSlackForwards } from './slack-forwarding.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

import { slackChannelId, slackTimestamp, slackUser } from './slack-ids.ts'
export { slackChannelId, slackTimestamp, slackUser } from './slack-ids.ts'
export const slackChannelPolicy = z.strictObject({
  id: slackChannelId,
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/).optional(),
  app: z.string().regex(/^A[A-Z0-9]+$/),
  bot: slackUser,
  repository: z.string().regex(/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i).transform(value => value.toLowerCase()),
  councils: z.array(z.uuid()).max(24).default([]),
  access: z.literal('operator'),
  github: slackGithubPublisher.optional(),
  alphaHandoffs:z.array(z.strictObject({pack:z.uuid(),member:z.uuid()})).max(32).optional(),
  notes:z.strictObject({id:slackChannelId,name:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/)}).optional(),
  sentry:z.strictObject({
    id:slackChannelId,app:z.string().regex(/^A[A-Z0-9]+$/),bot:z.string().regex(/^B[A-Z0-9]+$/),
    organization:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),environment:z.literal('staging'),
  }).optional(),
}).refine(value=>value.notes?.id!==value.id &&
  (!value.sentry || value.sentry.id!==value.id && value.sentry.id!==value.notes?.id && value.sentry.app!==value.app),
  'Choose distinct Slack channels and separate Wolfpack and Sentry Slack apps.')
type Policy = z.infer<typeof slackChannelPolicy>

export function slackChannelIds(policy?: Policy) {
  return policy ? policy.notes ? [policy.id,policy.notes.id] : [policy.id] : []
}

export function slackReceivingChannels(policy?: Policy) {
  const channels = slackChannelIds(policy)
  if (policy?.sentry) channels.push(policy.sentry.id)
  return channels
}

export const slackChannelScope = z.object({
  team: z.string().regex(/^T[A-Z0-9]+$/),
  thread: z.uuid(),
  channel: slackChannelId,
  root: slackTimestamp,
})
type Scope = z.infer<typeof slackChannelScope>
type Request = Scope & { user: string; app: string }

const conversation = ({team, channel, root}: Scope) => [team, channel, root].join(':')

function configuredSlackChannel(p: Pack) {
  const file = resolve(p.dir,'../../server/slack.json')
  try {
    if (statSync(file).mode & 0o077) return
    const config = JSON.parse(readFileSync(file,'utf8'))
    if (config.pack !== p.id || typeof config.team !== 'string' || typeof config.thread !== 'string') return
    const policy = slackChannelPolicy.parse(config.channel)
    return {team:config.team as string,thread:config.thread as string,policy}
  } catch { /* Missing or revoked connection. */ }
}

export function currentSlackChannel(p: Pack, scope: Omit<Scope,'root'>): Policy | undefined {
  const config = configuredSlackChannel(p)
  if (config?.team === scope.team && config.thread === scope.thread && slackChannelIds(config.policy).includes(scope.channel)) return config.policy
}

export function namedSlackReportChannel(p: Pack, thread: string) {
  const config = configuredSlackChannel(p)
  if (config?.thread !== thread || !config.policy.name) return
  const {id, name, app, bot, repository} = config.policy
  return {team:config.team,thread,channel:id,name,app,bot,repository}
}

// The connector's existing paired owner is the only Slack identity allowed to
// invoke an explicitly configured cross-Pack route. Recheck on every dispatch.
export function slackPairedOwner(p: Pack, scope: Request) {
  return slackOwnerPairing(p,scope)==='paired'
}

export function slackOwnerPairing(p:Pack, scope:Request): 'paired'|'revoked'|'unavailable' {
  const policy = currentSlackChannel(p,scope)
  if (!policy) return 'unavailable'
  if (policy.app!==scope.app) return 'revoked'
  try {
    const db = new DatabaseSync(resolve(p.dir,'../../server/server.sqlite'),{readOnly:true,timeout:1000})
    try { return db.prepare('select user from slack_owners where team=?').get(scope.team)?.user===scope.user ? 'paired' : 'revoked' }
    finally { db.close() }
  } catch { return 'unavailable' }
}

export function slackAlphaOwner(p: Pack, scope: Request) {
  return !!currentSlackChannel(p,scope)?.alphaHandoffs?.length && slackPairedOwner(p,scope)
}

export function slackChannelTask(p: Pack, root: string) {
  const event = p.rows(`select t.id, json_extract(e.body,'$.text') text, json_extract(e.body,'$.slackRequester') requester
    from tasks t join events e on e.task=t.id and e.thread=t.thread
    where t.root=? and t.parent is null and e.author='system' and e.kind='text'
      and json_type(e.body,'$.slackRequester')='object' limit 1`,root)[0]
  if (!event) return
  const scope = JSON.parse(event.requester) as Request & {repository:string;bot:string}
  const policy = currentSlackChannel(p,scope)
  return { scope, task:String(event.id), text:String(event.text), policy:policy?.app === scope.app && policy.bot === scope.bot &&
    policy.repository === scope.repository ? policy : undefined }
}

const named = String.raw`(?:prs?|pull(?:[ -]?requests?)?|issues?)`
const lead = String.raw`[\s:/–—-]*(?:(?:no\.?|number)\s*)?`
const end = String.raw`(?![\w%]|[.:]\d|\s*(?:times?|minutes?|mins?|hours?|days?|weeks?|months?|years?)\b)`
const numbered = new RegExp(String.raw`\b(${named})\b${lead}#?([1-9]\d{0,8})${end}((?:(?:\s*,\s*(?:and\s+)?|\s*(?:&|\+|and|or)\s*)#?[1-9]\d{0,8}${end})*)`,'gi')

// Number the items a person named, however they wrote them. GitHub numbers are
// unique across a repository's pull requests and issues.
export function slackGithubTargets(repository: string, messages: string[]) {
  const link = (kind: 'pull' | 'issues', number: string) =>
    githubItemLink('https://github.com/'+repository+'/'+kind+'/'+number)!.url
  for (const text of messages) {
    const urls = [
      ...[...text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/[1-9]\d*/gi)].map(match=>match[0]),
      ...[...text.matchAll(/(?<![\w./-])([\w.-]+\/[\w.-]+)#([1-9]\d{0,8})\b/g)]
        .map(([,repo,number])=>'https://github.com/'+repo+'/pull/'+number),
    ].map(githubItemLink)
    if (urls.some(url=>url?.repo !== repository)) return []
    if (urls.length) return [...new Set(urls.map(url=>url!.url))]
    const plain = text.replace(/https?:\/\/\S+/gi,' ')
    const kinded = [...plain.matchAll(numbered)].flatMap(([,word,first,rest])=>{
      const more = [...rest.matchAll(/(#?)([1-9]\d*)/g)].filter(([,hash])=>hash || /s$/i.test(word)).map(match=>match[2])
      return [first,...more].map(number=>link(/^issue/i.test(word) ? 'issues' : 'pull',number))
    })
    if (kinded.length) return [...new Set(kinded)]
    const bare = [...plain.matchAll(/(?<![\w/&#-])#([1-9]\d{0,8})\b/g)].map(match=>match[1])
    if (bare.length) return [...new Set(bare)].flatMap(number=>[link('pull',number),link('issues',number)])
    const reviewed = /\breview\s*:?\s*([1-9]\d{2,8})(?![\w%]|[.:]\d)/i.exec(plain) ?? /^\s*([1-9]\d{2,8})\s*[.!]?\s*$/.exec(plain)
    if (reviewed) return [link('pull',reviewed[1])]
  }
  return []
}

export function slackChannelMessage(p: Pack, scope: Request, key: string, text: string, sources: SlackChannelInput = {}) {
  const policy = currentSlackChannel(p,scope)
  if (!policy || policy.app !== scope.app) return null
  return p.tx(() => {
    const thread = slackConversation(p,conversation(scope),scope.thread)
    const prior = p.rows('select e.id,e.thread from commands c join events e on e.id=c.result where c.id=?',key)[0]
    if (prior) {
      if (prior.thread !== thread) throw Error('This request belongs to a different conversation.')
      return String(prior.id)
    }
    const member = p.one('select owner from active_threads where id=?',thread).owner
    const input = scrub(text)
    p.run(`insert into roots(id,objective,context_root) values(?,?,(
      select coalesce(r.context_root,r.id) from threads h join roots r on r.id=h.root where h.id=?))`,key,input,thread)
    p.run('update threads set root=? where id=?',key,thread)
    const task = p.task(key,member,thread,input)
    const origin = p.event(thread,task,'system','text',{
      text:input, requestKey:key,
      ...(sources.files?.length && {slackFiles:sources.files.map(file=>({...file,name:scrub(file.name),...(file.text && {text:scrub(file.text)})}))}),
      ...(sources.threadContext?.length && {slackThreadContext:sources.threadContext.map(row=>({...row,text:scrub(row.text)}))}),
      slackRequester:{...scope,bot:policy.bot,repository:policy.repository},
    })
    if (sources.documents?.length && slackAlphaOwner(p,scope)) {
      const files = parseChatFiles(sources.documents).map(({raw,...file})=>{
        p.run('insert or ignore into chat_file_bytes values(?,?)',file.hash,raw)
        return file
      })
      p.event(thread,task,'owner','upload',{files,captionEvent:origin,slackSharedDocument:true})
    }
    if (sources.images?.length) attachConnectorImages(p,thread,task,origin,sources.images)
    saveSlackForwards(p,origin,sources.forwards)
    p.run('insert into commands values(?,?)',key,origin)
    trackConversationWork(p,thread,task,input,origin)
    return origin
  })
}

export function slackChannelReplies(p: Pack, scope: Scope, origins: string[]) {
  if (!currentSlackChannel(p,scope)) return []
  return slackDMReplies(p,scope.thread,origins,conversation(scope),false)
    .map(reply => ({...reply,text:scrub(reply.text)}))
}

export type SlackChannelBinding = Omit<Scope,'root'>

export function slackChannelReports(p: Pack, scope: SlackChannelBinding, event?:string) {
  const policy = currentSlackChannel(p,scope)
  if (policy?.id!==scope.channel) return []
  return p.rows(`select e.id,q.origin,json_extract(o.body,'$.slackRequester.root') root,r.id report,r.markdown,json_extract(o.body,'$.text') request
    from events e
    join council_reports r on r.id=json_extract(e.body,'$.slackCouncilReport')
    join council_requests q on q.session=r.session and q.thread=e.thread and q.member=e.author
    join events o on o.id=q.origin and o.thread=e.thread and o.author='system'
    where q.watch='' and q.delivered is not null and json_extract(e.body,'$.slackReportDelivery') is null
      and json_extract(o.body,'$.slackRequester.team')=? and json_extract(o.body,'$.slackRequester.thread')=?
      and json_extract(o.body,'$.slackRequester.channel')=? and json_extract(o.body,'$.slackRequester.app')=?
      and json_extract(o.body,'$.slackRequester.bot')=? and json_extract(o.body,'$.slackRequester.repository')=?
      and (? is null or e.id=?) order by e.rowid limit 12`,
    scope.team,scope.thread,scope.channel,policy.app,policy.bot,policy.repository,event ?? null,event ?? null)
    .flatMap(row=>{
      if (!slackTimestamp.safeParse(row.root).success) return []
      const markdown = /\bmarkdown\b|\.md\b/i.test(row.request) && !/\bpdf\b/i.test(row.request)
      return [{id:String(row.id),origin:String(row.origin),root:String(row.root),
        file:markdown ? {name:'council-report.md',text:scrub(row.markdown)} :
          {name:'council-verdict.pdf',text:councilVerdictPacket(p,row.report)},
      }]
    })
}

export function acknowledgeSlackChannelReport(p: Pack, scope: SlackChannelBinding, event: string,
  status:'confirmed'|'unavailable'|'uncertain') {
  if (slackChannelReports(p,scope,event).length)
    p.run("update events set body=json_set(body,'$.slackReportDelivery',?) where id=?",status,event)
}
