import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { defaultOperatorLabel } from '../runtime/operator-lane.ts'

export type Call = (method: string, path: string, body?: unknown, timeout?: number) => Promise<any>

export type AgentFlags = {
  json?: boolean
  pack?: string
  name?: string
  role?: string
  avatar?: string
  provider?: string
  model?: string
  effort?: string
  specialties?: string
  ownership?: string
  'day-to-day'?: string
  description?: string
  thread?: string
  agent?: string
  text?: string
  request?: string
  as?: string
}

type PackRow = { id: string; name: string }
type Binding = { provider: string; model: string; effort?: string }
type AgentRow = { id: string; name: string; role: string; avatar: string; binding: string; portrait_index: number; description?: string; specialties?: string; ownership?: string; dayToDay?: string }
type ThreadRow = { id: string; owner: string; peer: string | null; surface: string | null }
type Snapshot = { agents: AgentRow[]; threads: ThreadRow[]; groups: { id: string }[] }

export type AgentSummary = Binding & { id: string; name: string; role: string; avatar: string; thread: string | null; threads: string[] }

const agentUsage = [
  'Usage: wolfpackctl agent list --pack <id|name>',
  '       wolfpackctl agent create --pack <id|name> --name <n> --role <text|@file> [--provider <p>] [--model <m>] [--effort <e>] [--avatar <c>] [--specialties <text|@file>] [--ownership <text|@file>] [--day-to-day <text|@file>] [--description <text|@file>] [--request <uuid>]',
  '       wolfpackctl agent message --pack <id|name> (--thread <id> | --agent <name>) --text <text|@file> [--as <label>] [--request <uuid>]',
  '       wolfpackctl agent edit --pack <id|name> --agent <name> [--name <n>] [--role <text|@file>] [--specialties …] [--ownership …] [--day-to-day …] [--description …]',
  '       wolfpackctl agent archive --pack <id|name> --agent <name>',
].join('\n')

export function readValue(value: string | undefined, flag: string) {
  if (value === undefined || !value.startsWith('@')) return value
  if (value.startsWith('@@')) return value.slice(1)
  const path = value.slice(1)
  if (path === '-') return readFileSync(0, 'utf8')
  if (!existsSync(path)) throw Error(`--${flag}: no file at ${path}. Start the value with @@ to pass text that begins with @.`)
  return readFileSync(path, 'utf8')
}

export function operatorFlag(flags: AgentFlags) {
  if (flags.as === undefined) return defaultOperatorLabel
  const label = flags.as.trim()
  if (!label || label.length > 60) throw Error('--as needs a label of 1 to 60 characters.')
  return label
}

export function resolvePack(packs: PackRow[], ref: string | undefined) {
  if (!ref) throw Error('Pass --pack <id|name>. Run `wolfpackctl packs` to list them.')
  const wanted = ref.trim().toLowerCase()
  const byId = packs.filter(p => p.id.toLowerCase() === wanted)
  const matches = byId.length ? byId : packs.filter(p => p.name.trim().toLowerCase() === wanted)
  if (!matches.length) throw Error(`No Pack "${ref}". Packs: ${packs.map(p => `${p.name} (${p.id})`).join(', ') || 'none'}.`)
  if (matches.length > 1) throw Error(`"${ref}" matches ${matches.length} Packs. Pass an id: ${matches.map(p => p.id).join(', ')}.`)
  return matches[0]
}

export function summarizeAgents(snapshot: Snapshot): AgentSummary[] {
  const groups = new Set(snapshot.groups.map(g => g.id))
  return snapshot.agents.map(a => {
    const binding = JSON.parse(a.binding) as Binding
    const threads = snapshot.threads.filter(h => h.owner === a.id && !h.peer && !h.surface && !groups.has(h.id)).map(h => h.id)
    return { id: a.id, name: a.name, role: a.role, avatar: a.avatar, ...binding, thread: threads[0] ?? null, threads }
  })
}

export function defaultBinding(agents: AgentRow[], provider?: string, model?: string, effort?: string): Binding {
  if (provider && model) return { provider, model, ...(effort && { effort }) }
  const ranked = new Map<string, { binding: Binding; count: number; latest: number }>()
  for (const a of agents) {
    const b = JSON.parse(a.binding) as Binding
    if (provider && b.provider !== provider) continue
    if (model && b.model !== model) continue
    const key = JSON.stringify([b.provider, b.model, b.effort ?? null])
    const entry = ranked.get(key) ?? { binding: b, count: 0, latest: -Infinity }
    entry.count++
    entry.latest = Math.max(entry.latest, a.portrait_index)
    ranked.set(key, entry)
  }
  const best = [...ranked.values()].sort((x, y) => y.count - x.count || y.latest - x.latest)[0]?.binding
  if (best) return { provider: best.provider, model: best.model, ...((effort ?? best.effort) && { effort: effort ?? best.effort }) }
  if (model && !provider) {
    const fallback = defaultBinding(agents)
    return { provider: fallback.provider, model, ...(effort && { effort }) }
  }
  if (provider) throw Error(`No agent in this Pack uses ${provider}. Pass --model too.`)
  throw Error('This Pack has no agents to copy a model from. Pass --provider and --model.')
}

export function resolveAgent<T extends { id: string; name: string }>(agents: T[], ref: string | undefined) {
  if (!ref) throw Error('Pass --agent <name|id>.')
  const wanted = ref.trim().toLowerCase()
  const matches = agents.filter(a => a.name.toLowerCase() === wanted || a.id === wanted)
  if (!matches.length) throw Error(`No agent "${ref}". Agents: ${agents.map(a => a.name).join(', ') || 'none'}.`)
  if (matches.length > 1) throw Error(`"${ref}" matches ${matches.length} agents: ${matches.map(a => a.id).join(', ')}. Pass an id.`)
  return matches[0]
}

export function resolveThread(agents: AgentSummary[], flags: AgentFlags) {
  if (flags.thread && flags.agent) throw Error('Pass --thread or --agent, not both.')
  if (flags.thread) return flags.thread
  if (!flags.agent) throw Error('Pass --thread <id> or --agent <name>.')
  const agent = resolveAgent(agents, flags.agent)
  if (!agent.threads.length) throw Error(`${agent.name} has no personal chat.`)
  if (agent.threads.length > 1) throw Error(`${agent.name} has ${agent.threads.length} personal chats. Pass --thread: ${agent.threads.join(', ')}.`)
  return agent.threads[0]
}

export async function command(call: Call, action: string, args: Record<string, unknown>, timeout = 30_000) {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await call('POST', '/v1/command', { action, args }, timeout)).result
    } catch (e) {
      const transport = e instanceof Error && (e.name === 'TypeError' || e.name === 'TimeoutError')
      if (!transport || attempt === 3) throw e
      await delay(1000 * attempt)
    }
  }
}

export const packView = (call: Call, pack: string) => command(call, 'snapshot', { pack, history: 'list' })

export const excerpt = (text: string, width: number) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > width ? line.slice(0, width - 1) + '…' : line
}

export const output = (flags: AgentFlags, data: unknown, text: string) => console.log(flags.json ? JSON.stringify(data) : text)

export async function runPacksCommand(call: Call, flags: AgentFlags) {
  const packs: (PackRow & { paused: number })[] = await command(call, 'packs', {})
  output(flags, packs.map(p => ({ id: p.id, name: p.name, paused: !!p.paused })),
    packs.length ? packs.map(p => `${p.id}  ${p.name}${p.paused ? '  (paused)' : ''}`).join('\n') : 'No Packs.')
}

export async function runAgentCommand(call: Call, argv: string[], flags: AgentFlags) {
  const [sub, ...extra] = argv
  if (!['list', 'create', 'message', 'edit', 'archive'].includes(sub) || extra.length) throw Error(agentUsage)
  const pack = resolvePack(await command(call, 'packs', {}), flags.pack)
  const snapshot: Snapshot = await packView(call, pack.id)
  const agents = summarizeAgents(snapshot)
  if (sub === 'list') {
    const width = Math.max(4, ...agents.map(a => a.name.length))
    output(flags, agents.map(a => ({ ...a, pack: pack.id })),
      agents.length ? agents.map(a => `${a.name.padEnd(width)}  ${(a.provider + '/' + a.model + (a.effort ? ' ' + a.effort : '')).padEnd(28)}  ${a.thread ?? '-'.padEnd(36)}  ${excerpt(a.role, 60)}`).join('\n') : `${pack.name} has no agents.`)
    return
  }
  if (sub === 'edit') {
    const current = resolveAgent(snapshot.agents, flags.agent)
    const wanted = {
      name: flags.name?.trim(),
      role: readValue(flags.role, 'role'),
      specialties: readValue(flags.specialties, 'specialties'),
      ownership: readValue(flags.ownership, 'ownership'),
      dayToDay: readValue(flags['day-to-day'], 'day-to-day'),
      description: readValue(flags.description, 'description'),
    }
    const changes = Object.fromEntries(Object.entries(wanted).filter(([, v]) => v !== undefined)
      .map(([field, value]) => [field, { base: current[field as keyof AgentRow] ?? '', value }]))
    if (!Object.keys(changes).length) throw Error('agent edit needs at least one of --name, --role, --specialties, --ownership, --day-to-day or --description.')
    const result = await command(call, 'agentProfileEdit', { pack: pack.id, id: current.id, changes })
    if (result.conflicts?.length) throw Error(`${current.name} changed while you edited: ${result.conflicts.join(', ')}. Run agent list and try again.`)
    output(flags, { pack: pack.id, id: current.id, ...result.profile }, `Updated ${result.profile.name}.`)
    return
  }
  if (sub === 'archive') {
    const current = resolveAgent(snapshot.agents, flags.agent)
    const impact = await command(call, 'agentArchiveImpact', { pack: pack.id, id: current.id })
    const result = await command(call, 'removeMember', { pack: pack.id, id: current.id, expected: impact.token })
    if (result?.status !== 'archived') throw Error(`${current.name}'s work changed while archiving. Run the command again.`)
    output(flags, { pack: pack.id, id: current.id, name: current.name, impact }, `Archived ${current.name}.`)
    return
  }
  const request = flags.request ?? randomUUID()
  if (sub === 'create') {
    const name = flags.name?.trim()
    const role = readValue(flags.role, 'role')
    if (!name || !role) throw Error('agent create needs --name and --role.')
    const binding = defaultBinding(snapshot.agents, flags.provider, flags.model, flags.effort)
    const optional = {
      specialties: readValue(flags.specialties, 'specialties'),
      ownership: readValue(flags.ownership, 'ownership'),
      dayToDay: readValue(flags['day-to-day'], 'day-to-day'),
      description: readValue(flags.description, 'description'),
    }
    const thread: string = await command(call, 'agent', {
      pack: pack.id, request, name, role, avatar: flags.avatar ?? [...name][0].toUpperCase(), binding,
      ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined)),
    })
    output(flags, { pack: pack.id, name, thread, request, ...binding }, thread)
    return
  }
  const thread = resolveThread(agents, flags)
  const text = readValue(flags.text, 'text')
  if (!text?.trim()) throw Error('agent message needs --text.')
  const result = await command(call, 'message', { pack: pack.id, thread, key: request, text, connectedOwner: true, operator: operatorFlag(flags) })
  output(flags, { pack: pack.id, thread, key: request, result }, `Sent to ${agents.find(a => a.threads.includes(thread))?.name ?? thread} (${thread}).`)
}
