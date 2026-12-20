export const agentColors = [
  'coral',
  'jade',
  'blue',
  'gold',
  'violet',
  'ice',
  'rose',
  'tangerine',
  'lime',
  'lagoon',
  'indigo',
  'orchid',
  'clay',
  'slate',
] as const
export type AgentColor = (typeof agentColors)[number]

const defaultCoats: readonly AgentColor[] = ['coral', 'jade', 'blue', 'gold']
export function defaultAgentColor(portrait: number | null | undefined, name?: string | null): AgentColor {
  const index = Math.max(0, portrait ?? (name === 'Vox' ? 1 : 0))
  return defaultCoats[index % defaultCoats.length]!
}
export const agentPatterns = [
  'solid',
  'band',
  'freckles',
  'blaze',
  'chevrons',
  'saddle',
  'patch',
  'stripes',
  'ruff',
  'diamond',
] as const
export type AgentPattern = (typeof agentPatterns)[number]

export const agentGlasses = ['none', 'round', 'square', 'aviator'] as const
export type AgentGlasses = (typeof agentGlasses)[number]
