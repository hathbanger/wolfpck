import type { PackSnapshotView } from '../runtime/pack-snapshot'
import type { Row } from './cards'

/** Shared by the rail and palette; snapshots list threads in creation order. */
export function agentChatRoutes(data: PackSnapshotView | null, pack: string) {
  const personal = new Map<string, string>()
  const conversations = new Set<string>()
  if (!data || !pack || data.pack?.id !== pack) return { personal, conversations }

  const members = new Set((data.agents as Row[]).map(agent => agent.id))
  const rooms = new Set([
    ...(data.groups as Row[]).map(group => group.id),
    ...((data.councils ?? []) as Row[]).map(council => council.id),
  ])
  for (const thread of data.threads as Row[]) {
    if (thread.peer || thread.surface || rooms.has(thread.id)) {
      conversations.add(thread.id)
    } else if (members.has(thread.owner) && !personal.has(thread.owner)) {
      personal.set(thread.owner, thread.id)
    }
  }
  return { personal, conversations }
}
