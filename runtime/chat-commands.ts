import type { Pack } from './store.ts'
import { commandCenterPack } from './command-center-id.ts'
import { skillCatalog } from './workshop/skills.ts'
import { sideSessionsOn } from './side-sessions.ts'
import { enabledExtensions } from './extensions/registry.ts'

export type ChatCommand = {
  id: string
  kind: 'skill' | 'extension'
  description: string
  members: { id: string; name: string }[]
  everyone: boolean
  /** Another word that finds it while typing. */
  also?: string
}

// The apps answer /skills and /plugins themselves.
const reserved = ['goal', 'note', 'plugins', 'quest', 'side', 'skills']
// The command may follow the "@Name" that addresses a group member.
const leading = /^(?:@[^\s]+\s+)?\/([a-z0-9][a-z0-9._-]*)(?=\s|$)/i

/** What one conversation can invoke. Listing grants nothing: every use is checked again. */
export function chatCommands(p: Pack, thread: string): ChatCommand[] {
  const group = p.rows('select members from groups where id=?', thread)[0]
  const ids: string[] = group
    ? JSON.parse(group.members)
    : p.rows('select owner from app_threads where id=? and peer is null', thread).map((row) => row.owner)
  const members = ids.flatMap((id) =>
    p
      .rows('select id,name from active_agents where id=?', id)
      .map((row) => ({ id: String(row.id), name: String(row.name) })),
  )
  const found = new Map<string, Omit<ChatCommand, 'everyone'>>()
  const add = (id: string, kind: ChatCommand['kind'], description: string, member: ChatCommand['members'][number]) => {
    if (reserved.includes(id)) return
    const entry = found.get(id) ?? { id, kind, description, members: [] }
    if (entry.kind !== kind) return
    entry.members.push(member)
    found.set(id, entry)
  }
  const blocked = (audience: string[], tool: string) =>
    p.rows(
      'select 1 from kit_disabled where tool=? union all select 1 from kit_denials where resource=? and member in(select value from json_each(?))',
      tool,
      tool,
      JSON.stringify(audience),
    ).length > 0
  for (const member of members) {
    // A group turn checks denials against everyone in the group and cannot read private skills.
    const audience = group ? ids : [member.id]
    for (const skill of skillCatalog(p, member.id, audience, !!group))
      add(String(skill.name), 'skill', String(skill.description), member)
    for (const extension of enabledExtensions(p))
      for (const [id, spec] of Object.entries(extension.definition.tools ?? {}))
        if (!spec.allowed && !blocked(audience, id)) add(id, 'extension', spec.description, member)
  }
  const side: ChatCommand[] =
    !group && members.length && p.id !== commandCenterPack && sideSessionsOn(p)
      ? [
          {
            id: 'quest',
            also: 'side',
            kind: 'extension',
            description: 'Start a side quest with a goal',
            members,
            everyone: true,
          },
        ]
      : []
  return [...found.values()]
    .map((command) => ({ ...command, everyone: command.members.length === members.length }))
    .concat(side)
    .sort((a, b) => a.id.localeCompare(b.id))
}

function chosen(text: unknown) {
  const name = typeof text === 'string' ? leading.exec(text)?.[1] : undefined
  return name && !reserved.includes(name.toLowerCase()) ? name : undefined
}

/** A quick reply cannot load a skill or call an extension, so a chosen command always starts a task. */
export function choosesCommand(p: Pack, thread: string, text: string) {
  const name = chosen(text)
  return !!name && chatCommands(p, thread).some((command) => command.id === name)
}

export function commandNote(p: Pack, thread: string, root: string, member: string) {
  const name = chosen(
    p.rows(
      `select json_extract(e.body,'$.text') text from events e join tasks t on t.id=e.task
      where t.root=? and e.thread=? and e.author='owner' and e.kind='text' order by e.rowid desc limit 1`,
      root,
      thread,
    )[0]?.text,
  )
  if (!name) return ''
  const command = chatCommands(p, thread).find(
    (item) => item.id === name && item.members.some((agent) => agent.id === member),
  )
  // Sending never fails: a path or an ordinary sentence may start with a slash.
  if (!command)
    return `\nThe owner's message starts with /${name}, which is not a command you can use here. If they meant it as a command, say it is not available and do not substitute another skill or tool. Otherwise read it as ordinary text.`
  return command.kind === 'skill'
    ? `\nThe owner chose the skill ${JSON.stringify(name)}. Load it with skills.read using that exact id and follow it.`
    : `\nThe owner chose the extension tool ${JSON.stringify(name)}. Use that exact tool (through tools.call if it is not a direct tool) within your current permissions.`
}
