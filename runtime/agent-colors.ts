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
