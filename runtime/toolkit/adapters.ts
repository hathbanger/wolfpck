import { jobBudgetSignal } from '../resource-budget.ts'
import { isExternal } from './integrations.ts'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { z } from 'zod'
import type { Pack } from '../store.ts'
import {
  packTools,
  sessionAllows,
  toolAudience,
  toolId,
  type ToolId,
  type Principal,
} from './contracts.ts'
import { desktopImageStillShared, invoke, toolPresentation, workspaceToolAccess, type DesktopImageReceipt } from './host.ts'
import { searchTools } from './tool-search.ts'
import { requestsWindowPilot } from '../browser-intent.ts'
import { randomUUID } from 'node:crypto'
import { directTools, metaDescriptions, modelSchema, toolCall, toolCallInput, toolFind, toolFindInput } from './native-wire.ts'

export function suspendsForTeam(id: string, data?:unknown) {
  if (id==='team.consult' && data && typeof data==='object' && 'mode' in data && data.mode==='assign') return false
  return id === 'team.ask_owner' || id === 'team.consult' || id === 'team.leave_message' || id === 'apps.delegate' || id === 'council.assess' || id === 'council.report'
}

function available(p: Pack, c: Principal, onConsult?: () => void) {
  const entries = packTools(p)
    .filter(
      ([id]) =>
        sessionAllows(c, toolId(id)) &&
        (!isExternal(id) || !!p.rows('select 1 from kit_integrations where tool=?',id).length) &&
        !p.rows('select 1 from kit_disabled where tool=? union all select 1 from kit_denials where resource=? and member in(select value from json_each(?))',id,id,JSON.stringify(toolAudience(c,id))).length && (!suspendsForTeam(id) || !!onConsult),
    )
  const enabled = new Set(entries.map(([id]) => id))
  const { mounted, writable } = workspaceToolAccess(p,c,enabled)
  return entries.filter(([id]) => id!=='workspace.edit' || writable).map(([id, definition]) => {
      const d = id === 'computer.run' ? {...definition, description: definition.description + (writable
        ? ' This turn has a mounted homebase with write access. Edit it with workspace.edit or this command, then run the checks.'
        : mounted ? ' This turn has read-only access to the homebase.' : ' Project edits require an accessible mounted homebase.')} : definition
      const {input,description} = toolPresentation(c,id,d)
      const schema = z.toJSONSchema(input)
      return { id, d:{...d,description}, schema }
    })
}

type Available = ReturnType<typeof available>

const generalDirect = new Set(['assignment.brief', 'project.context', 'source.read', 'code.inspect',
  'computer.run', 'workspace.edit', 'team.consult', 'team.ask_owner', 'work.proof',
  'work.swarm_read', 'work.swarm_post', 'work.swarm_wait'])

// The unshown tools remain available through exactly the same host dispatcher.
export function taskDirectTools(tools: Available, query?: string) {
  const ids = tools.map(tool => tool.id)
  if (!query || ids.length <= 20) return directTools(ids)
  const general = tools.filter(tool => generalDirect.has(tool.id)).map(tool => tool.id)
  const relevant = searchTools(query, tools.filter(tool => !generalDirect.has(tool.id)), 6).map(tool => tool.id)
  return new Set([...general, ...relevant, toolFind, toolCall])
}

function receipt(outcome: 'ok' | 'denied', summary: string, data: unknown = null): Awaited<ReturnType<typeof invoke>> {
  return { id: randomUUID(), outcome, summary: summary.slice(0, 600), data, provenance: [] as string[], artifacts: [] as string[], next: null }
}
function line(description: string) {
  const first = description.split(/(?<=[.!?])\s/)[0]
  return first.length > 140 ? first.slice(0, 137) + '...' : first
}
export function findTools(c: Principal, tools: Available, input: unknown) {
  c.guard()
  const parsed = toolFindInput.safeParse(input)
  if (!parsed.success) return receipt('denied', 'Send query, tools or both.')
  const { query, tools: named } = parsed.data
  const direct = taskDirectTools(tools, c.toolQuery)
  const full = (t: Available[number], input = t.schema) => ({
    id: t.id, direct: direct.has(t.id), category: t.d.category, description: t.d.description, input,
  })
  const wanted = new Set((named ?? []).map(name => name.trim().replace(/^pack_/, '')))
  const matchesName = (id: string, name: string) => id === name || id.replaceAll('.', '_') === name
  const queryName = query?.replace(/^pack_/, '')
  // An explicit window request is not a request for Chrome or the terminal.
  // Resolve its tool only against the assignment's available surface.
  const windowQuery = query !== undefined && requestsWindowPilot(query)
  if (windowQuery) wanted.add('computer.window')
  else if (queryName && (matchesName('computer.window', queryName) || tools.some(t => matchesName(t.id, queryName)))) wanted.add(queryName)
  const exact = tools.filter(t => [...wanted].some(name => matchesName(t.id, name)))
  const ranked = query && !windowQuery && !wanted.has(queryName ?? '')
    ? searchTools(query, tools.filter(t => !exact.includes(t)), 6)
    : []
  let schemaBytes = 6_000
  const matchSummary = (tool: Available[number]) => ({
    id: tool.id, direct: direct.has(tool.id), description: line(tool.d.description),
  })
  const results = [...exact.map(tool => full(tool)), ...ranked.map((candidate, rank) => {
    if (rank >= 3) return matchSummary(candidate)
    const spec = full(candidate, modelSchema(candidate.schema))
    const bytes = Buffer.byteLength(JSON.stringify(spec))
    if (bytes > schemaBytes) return matchSummary(candidate)
    schemaBytes -= bytes
    return spec
  })]
  const missing = [...wanted].filter(name => !exact.some(t => matchesName(t.id, name)))
  const matches = [...exact, ...ranked]
  const index = query || wanted.size ? [] : tools.map(matchSummary)
  const summary = matches.length
    ? 'Found ' + matches.map(t => t.id).join(', ') + '. Use tools.find with exact tool IDs for any remaining input schemas, and tools.call to run a discovered tool.'
    : query || wanted.size ? 'No matching tools on this turn. Try a different query, or omit it to list available tools.'
      : 'Listed tools available on this turn. Search by intent or specify tool IDs for full input schemas.'
  return receipt('ok', summary + (missing.length ? ' Unavailable on this turn: ' + missing.join(', ') + '.' : ''),
    { tools: results, index, missing })
}

async function callTool(p: Pack, c: Principal, tools: Available, input: unknown, signal: AbortSignal, callId: string | undefined, onConsult?: () => void) {
  const parsed = toolCallInput.safeParse(input)
  if (!parsed.success) return receipt('denied', 'Send tool, the tool id from tools.find, and input, its arguments.')
  const name = parsed.data.tool.replace(/^pack_/, '')
  const target = tools.find(t => t.id === name || t.id.replaceAll('.', '_') === name)
  if (!target) return receipt('denied', parsed.data.tool + ' is not available on this turn. Use tools.find to see the tools you can run.')
  const id = target.id as ToolId
  const r = await invoke(p, c, id, parsed.data.input ?? {}, signal, callId)
  if ((r.outcome === 'ok' && suspendsForTeam(id, r.data)) ||
      (id === 'team.consult' && r.outcome === 'waiting_for_authorization')) onConsult?.()
  return r
}
function metaFields() {
  return [
    { id: toolFind, description: metaDescriptions[toolFind],
      fields: modelSchema(z.toJSONSchema(toolFindInput)).properties },
    { id: toolCall, description: metaDescriptions[toolCall], fields: modelSchema(z.toJSONSchema(toolCallInput)).properties },
  ]
}
function withJobBudget<T extends object>(p:Pack,c:Principal,provider:'managed' | 'native',result:T) {
  const jobBudget = jobBudgetSignal(p,c,provider)
  return jobBudget ? {...result,jobBudget} : result
}

export function piToolkit(
  p: Pack,
  c: Principal,
  signal: AbortSignal,
  onConsult?: () => void,
): ToolDefinition[] {
  const tools = available(p, c, onConsult)
  const direct = taskDirectTools(tools, c.toolQuery)
  const meta: ToolDefinition[] = metaFields().filter(m => direct.has(m.id)).map(m => ({
    name: 'pack_' + m.id.replaceAll('.', '_'),
    label: m.id,
    description: m.description,
    parameters: { type: 'object', properties: m.fields } as ToolDefinition['parameters'],
    async execute(callId, args, local) {
      const result = m.id === toolFind ? findTools(c, tools, args)
        : await callTool(p, c, tools, args, local ? AbortSignal.any([local, signal]) : signal, callId, onConsult)
      const {visualImage,...metadata} = result
      return {
        content: [{ type: 'text', text: JSON.stringify(withJobBudget(p,c,'managed',metadata)) },
          ...(visualImage ? [{type:'image' as const,data:visualImage,mimeType:'image/jpeg'}] : [])],
        details: { invocation: result.id },
      }
    },
  }))
  return [...tools.filter(t => direct.has(t.id)).map(({ id, d, schema }): ToolDefinition => ({
    name: 'pack_' + id.replaceAll('.', '_'),
    label: id,
    description: d.description,
    parameters: schema as ToolDefinition['parameters'],
    async execute(callId, args, local) {
      const result = await invoke(
        p,
        c,
        id as ToolId,
        args,
        local ? AbortSignal.any([local, signal]) : signal,
        callId,
      )
      if ((result.outcome === 'ok' && suspendsForTeam(id, result.data)) ||
          (id === 'team.consult' && result.outcome === 'waiting_for_authorization')) onConsult?.()
      const {visualImage,...metadata} = result
      return {
        content: [{ type: 'text', text: JSON.stringify(withJobBudget(p,c,'managed',metadata)) },
          ...(visualImage ? [{type:'image' as const,data:visualImage,mimeType:'image/jpeg'}] : [])],
        details: { invocation: result.id },
      }
    },
  })), ...meta]
}
export function accountToolkit(
  p: Pack,
  c: Principal,
  signal: AbortSignal,
  onConsult?: () => void,
) {
  const entries = available(p, c, onConsult)
  const tools = [...entries.map(({ id, d, schema }) => ({
    id: id as string,
    description: d.description,
    fields: modelSchema({ properties: schema.properties }).properties,
    ...(id === 'work.watch' && c.workWatch && {required:schema.required}),
  }))]
  // Native Codex keeps this registration if the next turn has a different scope.
  tools.push(...metaFields())
  return {
    tools,
    ...(c.toolQuery && { direct: [...taskDirectTools(entries, c.toolQuery)] }),
    nonce: c.run,
    desktopImageStillShared: (image: DesktopImageReceipt, caller: AbortSignal) =>
      desktopImageStillShared(p,c,image,AbortSignal.any([signal,caller])),
    async call(id: string, input: unknown, callId?: string) {
      if (id === toolFind) return withJobBudget(p,c,'native',findTools(c, entries, input))
      if (id === toolCall) return withJobBudget(p,c,'native',await callTool(p, c, entries, input, signal, callId, onConsult))
      if (suspendsForTeam(id) && !onConsult)
        throw Error('Teammate consultation is unavailable on this turn.')
      const r = await invoke(p, c, toolId(id), input, signal, callId)
      if ((r.outcome === 'ok' && suspendsForTeam(id, r.data)) ||
          (id === 'team.consult' && r.outcome === 'waiting_for_authorization')) onConsult?.()
      return withJobBudget(p,c,'native',r)
    },
  }
}
