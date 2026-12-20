import type { Row } from './cards'
import type { WolfPose } from './wolf-shape'
import { defaultAgentColor, type AgentColor, type AgentGlasses, type AgentPattern } from '../runtime/agent-colors'
const portraits: WolfPose[] = ['scout', 'sentinel', 'howler', 'alpha']
export function coatColor(agent: Row): AgentColor {
  return agent.color ?? defaultAgentColor(agent.portrait_index, agent.name)
}
export function faceTraits(agent: Row, mark = false) {
  const index = agent?.portrait_index ?? (agent?.name === 'Vox' ? 1 : 0)
  const portrait = mark ? 'alpha' : portraits[index % portraits.length]
  const color: AgentColor | 'ink' = mark ? 'ink' : coatColor(agent ?? {})
  const pattern: AgentPattern = mark ? 'solid' : (agent?.pattern ?? 'solid')
  const glasses: AgentGlasses = mark ? 'none' : (agent?.glasses ?? 'none')
  const custom =
    agent?.avatar &&
    agent.avatar !== 'W' &&
    agent.avatar !== agent.name?.[0]?.toUpperCase()
  return { portrait, color, pattern, glasses, badge: custom ? agent.avatar : null }
}
