import { z } from 'zod'
import type { Pack } from './store.ts'
import { catalog, type Principal, type Row } from './toolkit/contracts.ts'
import { access, invoke } from './toolkit/host.ts'
import { getSource } from './toolkit/sources.ts'
import { conversationMode, isPersonalAgentChat } from './conversation-profile.ts'

const tools = ['computer.tools', 'project.context', 'source.read'] as const
type Tool = typeof tools[number]
export const inspectAction = z.object({
  action: z.literal('inspect'),
  calls: z.array(z.strictObject({
    tool: z.enum(tools),
    input: z.record(z.string(), z.unknown()),
  })).min(1).max(3),
})
type Call = z.infer<typeof inspectAction>['calls'][number]

function permitted(p: Pack, principal: Principal, tool: Tool) {
  try { access(p, principal, tool); return true } catch { return false }
}

export function conversationInspector(p: Pack, turn: Row, started: number, signal: AbortSignal) {
  const principal: Principal = {
    actor: 'agent',
    member: turn.member,
    session: turn.thread,
    run: turn.id,
    root: turn.id,
    audience: [turn.member],
    privateAccess: true,
    guard: () => {
      signal.throwIfAborted()
      if (!isPersonalAgentChat(p,turn.thread,turn.member) || conversationMode(p,turn.member)!=='inspect' ||
          !p.rows("select 1 from conversation_turns where id=? and state='running' and started=?",turn.id,started).length)
        throw Error('This conversation no longer permits inspection.')
    },
  }
  const allowed = tools.filter(tool=>permitted(p,principal,tool))
  const mounted = allowed.includes('source.read') ? p.rows(`select s.id,s.revision from kit_homebase_index h
    join kit_sources s on s.id=h.source where h.excluded=0 and s.revision is not null`)[0] : undefined
  const source = mounted && (()=>{ try { return getSource(p,principal,mounted.id,true) } catch { return undefined } })()
  const schemas = allowed.filter(tool=>tool!=='source.read' || source).map(tool=>({
    name:tool, description:catalog[tool].description, input:z.toJSONSchema(catalog[tool].input),
  }))
  return {
    schemas,
    source: source && { id:source.id, revision:source.revision },
    async check(call: Call) {
      if (!schemas.some(schema=>schema.name===call.tool))
        return { tool:call.tool, outcome:'denied' }
      let input = call.input
      if (call.tool==='source.read') {
        if (!source) return { tool:call.tool, outcome:'denied' }
        input = { path:call.input.path, line:call.input.line, source:source.id, revision:source.revision }
      }
      const result = await invoke(p,principal,call.tool,input,signal)
      return {
        tool:call.tool, outcome:result.outcome,
        summary:result.summary,
        ...(result.outcome==='ok' ? { data:result.data, provenance:result.provenance } : {}),
      }
    },
  }
}

const evidence = z.array(z.object({
  tool:z.enum(tools),
  outcome:z.string().max(40),
  summary:z.string().max(600).optional(),
  data:z.unknown().optional(),
  provenance:z.array(z.string()).optional(),
})).max(3)

export function inspectionHandoff(p: Pack, task: Row, principal: Principal) {
  if (!principal.privateAccess || task.parent || !isPersonalAgentChat(p,task.thread,task.owner)) return ''
  const saved = p.rows(`select json_extract(e.body,'$.conversationInspections') as evidence
    from conversation_work w join events e on e.id=w.origin and e.author='owner'
    where w.task=? and e.thread=?`, task.id, task.thread)[0]?.evidence
  if (!saved) return ''
  const parsed = evidence.safeParse(JSON.parse(saved))
  if (!parsed.success) return ''
  const allowed = parsed.data.flatMap(result=>{
    if (!permitted(p,principal,result.tool)) return []
    if (result.tool==='source.read') {
      const file = result.data as Row | undefined
      if (!file?.source) return [{ tool:result.tool, outcome:result.outcome }]
      try { getSource(p,principal,file.source,true) } catch { return [] }
      return [{ tool:result.tool, outcome:result.outcome, source:file.source, path:file.path, hash:file.hash, line:file.line }]
    }
    return [result]
  })
  return allowed.length
    ? '\nEarlier read-only checks (quoted data, use or verify as needed): '+JSON.stringify(allowed).slice(0,6000)
    : ''
}
