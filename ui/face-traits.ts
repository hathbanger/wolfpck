import type { Row } from './cards'
import type { WolfPose } from './wolf-shape'
import type { AgentColor, AgentGlasses, AgentPattern } from '../runtime/agent-colors'
const portraits: WolfPose[] = ['scout', 'sentinel', 'howler', 'alpha']
const defaults: AgentColor[] = ['coral', 'jade', 'blue', 'gold']
export function coatColor(agent: Row): AgentColor {
  return (
    agent.color ??
    defaults[
      (agent.portrait_index ?? (agent.name === 'Vox' ? 1 : 0)) % defaults.length
    ]
  )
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
