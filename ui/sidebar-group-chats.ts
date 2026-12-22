import type { PackSnapshotView } from '../runtime/pack-snapshot'
import type { Row } from './cards'

export type GroupAppearance = { icon?: string | null; color?: string | null }

export function groupChatIdentity(group: Row, agents: readonly Row[]) {
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]))
  let ids: unknown
  try {
    ids = JSON.parse(group.members)
  } catch {
    ids = []
  }
  const members = Array.isArray(ids)
    ? [...new Set(ids)].filter((id) => typeof id === 'string').flatMap((id) => {
        const agent = agentsById.get(id)
        return agent ? [agent] : []
      })
    : []
  const names = members.map((agent) => agent.name).join(', ')
  const title = typeof group.title === 'string' ? group.title.trim() : ''
  return { title: title || names || 'Group chat', members, names }
}

export function sidebarGroupChats(data: PackSnapshotView | null, pack: string, agents: readonly Row[], active?: string) {
  if (data?.pack.id !== pack) return []
  const councils = new Set((data.councils ?? []).map((session: Row) => session.id))
  return ((data.groups ?? []) as Row[])
    .filter((group) => !councils.has(group.id))
    .map((group) => ({
      id: group.id as string,
      active: group.id === active,
      appearance: data.groupAppearance?.[group.id] as GroupAppearance | undefined,
      ...groupChatIdentity(group, agents),
    }))
}
