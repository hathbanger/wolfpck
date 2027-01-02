import { randomUUID } from 'node:crypto'
import { catalog, toolId, type ToolId } from './contracts.ts'
import { allExtensionToolIds, extensionTool } from '../extensions/registry.ts'
import { z } from 'zod'
import { formatMeaning } from './field-format.ts'
// Validate a complete local Responses result before exposing any native app-server event.
// Generate only text and exact registered dynamic function calls. Unknown items fail closed.
// The dispatcher validates full argument contracts, including extra keys.
const hostChecked = new Set(['$schema', 'pattern', 'minLength', 'minItems', 'exclusiveMinimum'])
const schemaMaps = new Set(['properties', '$defs', 'definitions', 'patternProperties'])
const schemaLists = new Set(['anyOf', 'oneOf', 'allOf', 'prefixItems'])
export function modelSchema<T>(schema: T, describeFormats = false): T {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const meaning = describeFormats && formatMeaning(schema as { format?: string; pattern?: string })
  const described = meaning && !meaning.startsWith('text ') && !('description' in schema) ? { ...schema, description: meaning } : schema
  return Object.fromEntries(Object.entries(described).flatMap(([key, value]) =>
    hostChecked.has(key) || (key === 'format' && value === 'uuid') || (key === 'additionalProperties' && value === false) ? []
      : schemaMaps.has(key) && value && typeof value === 'object'
        ? [[key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, modelSchema(child, describeFormats)]))]]
        : schemaLists.has(key) && Array.isArray(value) ? [[key, value.map(child => modelSchema(child, describeFormats))]]
        : ['items', 'additionalProperties', 'not', 'contains'].includes(key) ? [[key, modelSchema(value, describeFormats)]]
        : [[key, value]])) as T
}
// A tool that repeats a field deeper in its input, such as each extra consult, explains that field once, where it first appears.
export function describedOnce<T>(schema: T): T {
  const seen = new Set<string>()
  const level = (nodes: unknown[]): void => {
    const next: unknown[] = []
    const fields: [string, Record<string, unknown>][] = []
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      if (Array.isArray(node)) { next.push(...node); continue }
      for (const [key, value] of Object.entries(node)) {
        if (schemaMaps.has(key) && value && typeof value === 'object') {
          for (const [name, child] of Object.entries(value)) {
            if (child && typeof child === 'object') fields.push([name, child as Record<string, unknown>])
            next.push(child)
          }
        } else if (value && typeof value === 'object') next.push(value)
      }
    }
    const repeated = fields.filter(([name, field]) => typeof field.description === 'string' && seen.has(name + '\n' + field.description))
    for (const [name, field] of fields) if (typeof field.description === 'string') seen.add(name + '\n' + field.description)
    for (const [, field] of repeated) delete field.description
    if (next.length) level(next)
  }
  const copy = structuredClone(schema)
  level([copy])
  return copy
}
const specs = Object.entries(catalog).map(([id, tool]) => ({
  type: 'function',
  name: 'pack_' + id.replaceAll('.', '_'),
  description: tool.description,
  inputSchema: describedOnce(modelSchema(z.toJSONSchema(tool.input))),
}))
const describedInputs = new Map(Object.entries(catalog).map(([id, tool]) =>
  ['pack_' + id.replaceAll('.', '_'), describedOnce(modelSchema(z.toJSONSchema(tool.input), true))]))
const withFormats = (spec: (typeof specs)[number]) => ({ ...spec, inputSchema: describedInputs.get(spec.name) ?? spec.inputSchema })
const scopedSpecs = new Map(
  ['profile.edit', 'oracle.map', 'oracle.change', 'oracle.ask', 'wolfplan.report', 'workshop.onboard', 'workshop.permissions', 'workshop.plugin_catalog', 'workshop.plugin_inventory', 'workshop.model_metrics', 'workshop.wolf_health', 'workshop.agents', 'workshop.model_evaluation', 'chief.staff', 'connections.send', 'slack.channel', 'slack.alert_watch', 'slack.dm', 'slack.status', 'slack.channels', 'slack.read', 'slack.edit', 'slack.delete', 'slack.reply', 'slack.react', 'slack.upload', 'slack.post', 'pages.access', 'owner.notify', 'computer.chrome', 'computer.window', 'work.swarm_read', 'work.swarm_post', 'work.swarm_wait', 'team.therapy_list', 'team.therapy_open', 'team.therapy_turn', 'team.therapy_case', 'team.therapy_submit'].map(id => [id, specs.find(tool => tool.name === 'pack_' + id.replaceAll('.', '_'))!] as const),
)
export const toolFind = 'tools.find', toolCall = 'tools.call'
// Native chats register tool schemas when a provider thread starts.
export const toolSurface = 'discovery-11'
export const toolFindInput = z.strictObject({
  query: z.string().trim().max(300).optional().describe('What you need to do, in plain words. Leave out to list every tool on this turn.'),
  tools: z.array(z.string().max(80)).max(8).optional().describe('Exact tool ids to return with full inputs.'),
})
export const toolCallInput = z.strictObject({
  tool: z.string().trim().min(1).max(80).describe('Tool id from tools.find, such as github.watch.'),
  input: z.record(z.string(), z.unknown()).optional().describe('Arguments matching the input that tools.find returned for this tool.'),
})
export const metaDescriptions = {
  [toolFind]: 'Find more Pack tools for this turn. Your direct tools are the common ones; many more are available through tools.call. Search by what you need to do, or name tool ids, to get each tool\'s description and full input. Includes GitHub watches and review builds, routines, pages, Councils, apps, skills, mail, calendar, Sentry, desktop apps and Chrome. Check here before deciding a Pack capability is missing.',
  [toolCall]: 'Run any Pack tool available on this turn by id, with the input tools.find returned. Use it for any Pack tool named in your instructions that is not in your direct list. It goes through the same permission checks, receipts and results as a direct call.',
} as const
const metaSpecs = [
  { type: 'function', name: 'pack_tools_find', description: metaDescriptions[toolFind], inputSchema: modelSchema(z.toJSONSchema(toolFindInput)) },
  { type: 'function', name: 'pack_tools_call', description: metaDescriptions[toolCall], inputSchema: modelSchema(z.toJSONSchema(toolCallInput)) },
]
export const coreTools = new Set<string>([
  'github.issues', 'github.pr', 'github.repository', 'github.issue_update', 'github.watch',
  'computer.run', 'computer.terminal', 'workspace.edit', 'desktop.verify',
  'source.read', 'code.inspect', 'knowledge.search', 'project.context', 'assignment.brief',
  'toolkit.list', 'toolkit.check', 'team.consult', 'team.ask_owner', 'team.leave_message',
  'memory.search', 'memory.write', 'pack.query', 'pack.schema', 'sessions.inspect', 'skills.read',
  'routine.chat', 'work.watch', 'work.proof', 'work.brief', 'work.side',
])
const contextTools = new Set<string>(['telegram.guest_access', 'runbook.report', 'apps.author'])
const extensionDirect = (id: string) => { const e = extensionTool(id)?.spec; return !!(e?.direct || e?.context) }
const extensionSpecs = () => allExtensionToolIds().map(id => {
  const e = extensionTool(id)!
  return { type: 'function', name: 'pack_' + id.replaceAll('.', '_'), description: e.spec.description, inputSchema: describedOnce(modelSchema(z.toJSONSchema(e.input), true)) }
})
const directLimit = 20
export function directTools(ids: readonly string[]) {
  if (ids.length <= directLimit) return new Set(ids)
  return new Set(ids.filter(id => coreTools.has(id) || contextTools.has(id) || scopedSpecs.has(id as any) || extensionDirect(id) || id.startsWith('council.')).concat(toolFind, toolCall))
}
const discoveryOnly = new Set(['pack_github_pull_request', 'pack_github_pr_inspect', 'pack_github_pr_check', 'pack_github_pr_open', 'pack_github_pr_update', 'pack_team_access', 'pack_team_den', 'pack_team_hire', 'pack_people_lookup', 'pack_people_suggest', 'pack_people_remember', 'pack_people_invite', 'pack_pages_unpublish', 'pack_work_artifact_publish', 'pack_work_artifact_read', 'pack_work_side', 'pack_council_records'])
export const catalogTools = specs.filter(tool => ![...scopedSpecs.values()].includes(tool) && !discoveryOnly.has(tool.name))
export const dynamicTools = [...catalogTools.filter(tool => directTools(Object.keys(catalog)).has(registered(tool.name))).map(withFormats), ...metaSpecs]
type SessionTool = {
  id: string
  description?: string
  fields?: (typeof specs)[number]['inputSchema']['properties']
  required?: string[]
}
export function sessionDynamicTools(toolkit?: {tools: readonly SessionTool[]; direct?: readonly string[]; registersDirect?: boolean}, registeredNames?: ReadonlySet<string>) {
  if (!toolkit) return dynamicTools
  const allowed = new Set(toolkit.tools.map(tool => tool.id))
  const direct = registeredNames ? allowed : toolkit.registersDirect ? new Set<string>(toolkit.direct) : directTools([...allowed].filter(id => id !== toolFind && id !== toolCall))
  const scoped = new Map(toolkit.tools.filter(tool => tool.required).map(tool => [tool.id, tool]))
  return [
    ...[...specs.map(withFormats), ...extensionSpecs()].filter(spec => direct.has(registered(spec.name))),
    ...metaSpecs.filter(spec => allowed.has(registered(spec.name))),
  ].filter(spec => !registeredNames || registeredNames.has(spec.name)).map(spec => {
    const tool = scoped.get(registered(spec.name))
    return tool ? {
      ...spec,
      description:tool.description ?? spec.description,
      inputSchema:{...spec.inputSchema,properties:tool.fields,required:tool.required},
    } : spec
  })
}
export function nativeToolReply(result: {outcome:string; visualImage?: string}) {
  const {visualImage,...metadata} = result
  return {success:result.outcome==='ok',contentItems:[
    {type:'inputText',text:JSON.stringify(metadata)},
    ...(visualImage ? [{type:'inputImage',imageUrl:'data:image/jpeg;base64,'+visualImage}] : []),
  ]}
}
export function registered(name: string): ToolId | typeof toolFind | typeof toolCall {
  if (name === 'pack_tools_find') return toolFind
  if (name === 'pack_tools_call') return toolCall
  const id = [...Object.keys(catalog), ...allExtensionToolIds()].find(
    (id) => 'pack_' + id.replaceAll('.', '_') === name,
  )
  return toolId(id)
}
export function admittedResponse(raw: unknown, names: Set<string>) {
  const answer = z
    .object({
      usage: z
        .object({
          input_tokens: z.number(),
          output_tokens: z.number(),
          total_tokens: z.number(),
        })
        .nullish(),
      output: z.array(z.unknown()).min(1).max(8),
    })
    .parse(raw)
  const id = 'resp_' + randomUUID(),
    events: object[] = []
  const response = {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'in_progress',
    output: [] as Record<string, any>[],
  }
  events.push({
    type: 'response.created',
    response: { ...response, output: [] },
  })
  for (const [index, v] of answer.output.entries()) {
    const item = z.object({ type: z.string() }).parse(v)
    if (item.type === 'reasoning') continue
    const itemId = 'item_' + randomUUID(),
      base = { output_index: index, item_id: itemId }
    if (item.type === 'function_call') {
      const fn = z
        .object({
          name: z.string(),
          arguments: z.string().max(12000),
          call_id: z.string().min(1).max(180),
        })
        .parse(v)
      if (!names.has(fn.name)) throw Error('Unavailable local tool')
      // Only a registered dynamic host function can leave this proxy. The same
      // dispatcher used by Pi and UI tests validates its arguments and returns
      // a recoverable tool error for a missing or mistyped field.
      z.record(z.string(), z.unknown()).parse(JSON.parse(fn.arguments))
      const out = {
        type: 'function_call',
        id: itemId,
        call_id: fn.call_id,
        name: fn.name,
        arguments: fn.arguments,
        status: 'completed',
      }
      events.push(
        {
          type: 'response.output_item.added',
          ...base,
          item: { ...out, arguments: '', status: 'in_progress' },
        },
        {
          type: 'response.function_call_arguments.delta',
          ...base,
          delta: fn.arguments,
        },
        {
          type: 'response.function_call_arguments.done',
          ...base,
          arguments: fn.arguments,
        },
        { type: 'response.output_item.done', ...base, item: out },
      )
      response.output.push(out)
    } else {
      const m = z
        .object({
          type: z.literal('message'),
          role: z.literal('assistant'),
          content: z.array(
            z.object({
              type: z.literal('output_text'),
              text: z.string().max(16000),
            }),
          ),
        })
        .parse(v)
      const out = { ...m, id: itemId, status: 'completed' }
      events.push({
        type: 'response.output_item.added',
        ...base,
        item: { ...out, content: [], status: 'in_progress' },
      })
      for (const [n, part] of out.content.entries()) {
        const at = { ...base, content_index: n }
        events.push(
          {
            type: 'response.content_part.added',
            ...at,
            part: { ...part, text: '' },
          },
          { type: 'response.output_text.delta', ...at, delta: part.text },
          { type: 'response.output_text.done', ...at, text: part.text },
          { type: 'response.content_part.done', ...at, part },
        )
      }
      events.push({ type: 'response.output_item.done', ...base, item: out })
      response.output.push(out)
    }
  }
  if (!response.output.length) throw Error('Empty local response')
  events.push({
    type: 'response.completed',
    response: {
      ...response,
      status: 'completed',
      usage: answer.usage ?? undefined,
    },
  })
  return events
    .map(
      (e: any, i) =>
        'event: ' +
        e.type +
        '\ndata: ' +
        JSON.stringify({ ...e, sequence_number: i }) +
        '\n\n',
    )
    .join('')
}
