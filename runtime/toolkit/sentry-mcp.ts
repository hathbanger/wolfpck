import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { KitError, readOnlyEffects, scrub, type Principal, type Row } from './contracts.ts'
import { sentryScope, withSentryClient } from './integrations.ts'
import { sentryResolutions, type SentryResolution } from '../pack-outcomes.ts'
import { sentryItemLink } from './evidence-url.ts'

export const sentryMedia = ['image/png','image/jpeg','image/webp'] as const
const previewLength = 16_000
const mediaLimit = 3 * 1024 * 1024

type SentryClient = Pick<Client,'listTools'|'callTool'>
type Connection = <T>(org:string, project:string, signal:AbortSignal, mode:'all',
  read:(client:SentryClient)=>Promise<T>) => Promise<T>
type Evidence = { kind:string; bytes:Buffer }
type Hooks = {
  authorizeWrite: (name:string, args:Row) => void
  save: (artifact:Evidence) => string
  resolution?: (resolutions:SentryResolution[]) => void
}

export function sentryWritesAllowed(c: Principal) {
  return c.actor === 'agent' && c.privateAccess && !c.externalConversation && !readOnlyEffects(c) &&
    !c.goalRecipient && !c.scheduled && !c.prReview && !c.monitorAssist && !c.care && !c.appDraft && !c.council
}

const readOnly = (tool:Tool) => tool.annotations?.readOnlyHint === true

async function catalog(client:SentryClient, signal:AbortSignal) {
  const found = new Map<string,Tool>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor ? {cursor} : {}, {signal})
    for (const tool of page.tools) found.set(tool.name,tool)
    cursor = page.nextCursor
    if (cursor && (cursors.has(cursor) || cursors.size >= 30))
      throw new KitError('failed','Sentry returned an invalid tool catalog cursor.')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return found
}

function dataText(value:unknown) {
  if (typeof value === 'string') {
    try { return dataText(JSON.parse(value) as object) }
    catch { return scrub(value) }
  }
  return JSON.stringify(value,(key,v) => {
    if (v !== null && /^(?:password|secret|access_?token|refresh_?token|auth_?token|api_?key|authorization|cookie|set-cookie)$/i.test(key))
      return '[redacted]'
    return typeof v === 'string' ? scrub(v) : v
  }) ?? ''
}

function allowedArguments(tool:Tool, args:Row, org:string) {
  if (JSON.stringify(args).length > 32_000) throw new KitError('limited','Narrow the Sentry tool arguments to 32,000 characters.')
  if (Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties ?? {}, key)))
    throw new KitError('failed','Use only argument names from this Sentry tool’s description.')
  // The host chooses the account and API endpoint. Sentry validates the rest against its scoped schema.
  if (args.regionUrl != null || args.organizationSlug != null || args.orgSlug != null)
    throw new KitError('denied','Use the Pack’s configured Sentry organization and region.')
  for (const field of ['issueUrl','resourceUrl', ...(tool.name === 'get_sentry_resource' ? ['url'] : [])]) {
    if (typeof args[field] !== 'string') continue
    const url = URL.parse(args[field])
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
        (url.hostname !== org+'.sentry.io' &&
          !(url.hostname === 'sentry.io' && url.pathname.startsWith('/organizations/'+org+'/'))))
      throw new KitError('denied','Use a link from the Pack’s connected Sentry organization.')
  }
}

function providerError(text:string) {
  const lower = text.toLowerCase()
  if (/401|not authenticated|unauthenticated|login required|sign in/.test(lower))
    return new KitError('setup_required','Sign in to the Sentry CLI on this host and test the connection again.')
  if (/403|missing scope|insufficient scope|permission denied|active project constraint/.test(lower))
    return new KitError('denied','Sentry denied this operation. Check the connected account and project permissions.')
  if (/429|rate limit/.test(lower))
    return new KitError('limited','Sentry rate-limited the operation. Retry after the provider cooldown.')
  return new KitError('failed',scrub(text).trim().slice(0,480) || 'Sentry rejected the operation.')
}

export async function sentryMcp(target:string, input:Row, c:Principal, signal:AbortSignal,
  hooks:Hooks, connect:Connection = withSentryClient) {
  const {org, project} = sentryScope(target)
  const action = input.action ?? 'list'
  const mayWrite = sentryWritesAllowed(c)
  return connect(org,project,signal,'all',async client => {
    const tools = await catalog(client,signal)
    const result = {provider:'Sentry MCP',scope:org+'/'+(project || 'all projects')}
    const info = (tool:Tool) => ({name:tool.name, mode:readOnly(tool) ? 'read' : 'write',
      sessionAllowed:readOnly(tool) || mayWrite, destructive:tool.annotations?.destructiveHint === true})
    if (action === 'list') {
      const query = String(input.query ?? '').trim().toLowerCase()
      const items = [...tools.values()].filter(tool => (tool.name+' '+tool.description).toLowerCase().includes(query))
        .map(tool => ({...info(tool),description:scrub(tool.description ?? '').slice(0,180)}))
      return {...result,items,total:tools.size,summary:items.length+' Sentry MCP tools'}
    }
    const tool = tools.get(input.name)
    if (!tool) throw new KitError('failed','Choose a method from the connected Sentry MCP catalog.')
    if (action === 'describe') return {...result,tool:info(tool),description:tool.description,
      inputSchema:tool.inputSchema,summary:tool.name+' schema'}

    const args = input.arguments ?? {}
    allowedArguments(tool,args,org)
    const writes = !readOnly(tool)
    if (writes && !mayWrite) throw new KitError('denied','Sentry writes require a private owner task with write access.')
    signal.throwIfAborted()
    if (writes) hooks.authorizeWrite(tool.name,args)
    let reply: Awaited<ReturnType<SentryClient['callTool']>>
    try {
      reply = await client.callTool({name:tool.name,arguments:args},undefined,{signal,timeout:150_000})
    } catch (error) {
      if (writes) throw new KitError('unknown','Sentry may have accepted the write. Read the destination before retrying.')
      throw error
    }
    const blocks = Array.isArray(reply.content) ? reply.content : []
    if (reply.isError) throw providerError(blocks.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    if (!writes && tool.name === 'get_issue_activity' && hooks.resolution) {
      const requestedIssue = args.issueUrl ? sentryItemLink(args.issueUrl)?.id : args.issueId
      if (typeof requestedIssue === 'string') {
        let history: unknown = reply.structuredContent
        if (history === undefined) {
          const block = blocks.find(block => block.type === 'text')
          if (block?.type === 'text') {
            try { history = JSON.parse(block.text) } catch { /* No structured activity to record. */ }
          }
        }
        hooks.resolution(sentryResolutions(history,org,requestedIssue))
      }
    }

    const outputs = reply.structuredContent !== undefined ? [dataText(reply.structuredContent)] :
      blocks.flatMap(block => {
        if (block.type === 'text') return [dataText(block.text)]
        if (block.type === 'resource_link') return [dataText({uri:block.uri,name:block.name,mimeType:block.mimeType})]
        if (block.type === 'resource' && 'text' in block.resource) return [dataText(block.resource.text)]
        return []
      })
    const text = outputs.join('\n')
    const artifacts: {id:string; kind:string}[] = []
    const save = (artifact:Evidence) => artifacts.push({id:hooks.save(artifact),kind:artifact.kind})
    for (const block of blocks) {
      if (block.type !== 'image' || !sentryMedia.some(kind => kind === block.mimeType)) continue
      const bytes = Buffer.from(block.data,'base64')
      if (bytes.length > 0 && bytes.length <= mediaLimit) save({kind:block.mimeType,bytes})
    }
    if (text.length > previewLength) save({kind:'text/plain',bytes:Buffer.from(text)})
    return {...result,tool:info(tool),text:text.slice(0,previewLength),
      truncated:text.length > previewLength,artifacts,summary:tool.name+' completed'}
  })
}
