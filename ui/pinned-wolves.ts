import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { agentChatRoutes } from './agent-chat-routes.ts'
import type { Row } from './cards'

type PinStorage = Pick<Storage, 'getItem' | 'setItem'>
const pinKey = (pack: string) => 'pinned-wolves:' + pack

export function readWolfPins(pack: string, storage?: PinStorage): string[] {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(pinKey(pack)) ?? 'null')
    if (Array.isArray(value)) {
      return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    }
  } catch {
    // Invalid or unavailable storage must not affect the Pack roster.
  }
  return []
}

export function saveWolfPins(pack: string, pins: readonly string[], storage?: PinStorage) {
  try {
    const target = storage ?? localStorage
    target.setItem(pinKey(pack), JSON.stringify(pins))
  } catch {
    // Keep using the in-memory pins for this window.
  }
}

export function toggleWolfPin(pins: readonly string[], id: string): string[] {
  return pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id]
}

export function pinnedWolfChats(data: PackSnapshotView | null, pack: string, pins: readonly string[]) {
  if (!data || !pack || data.pack?.id !== pack || !pins.length) return []
  const members = new Map((data.agents as Row[]).map(agent => [agent.id, agent]))
  const { personal } = agentChatRoutes(data, pack)
  return pins.flatMap(id => {
    const agent = members.get(id)
    return agent ? [{ agent, thread: personal.get(id) }] : []
  })
}

export type PinnedWolfChat = ReturnType<typeof pinnedWolfChats>[number]
