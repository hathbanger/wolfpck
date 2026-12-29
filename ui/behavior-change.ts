const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Ids of the agents a message names, as whole words in any letter case. */
export function namedAgents(text: string, agents: { id?: string; name?: string }[]) {
  return agents.flatMap((agent) =>
    agent.id && agent.name && new RegExp(`(?<![\\p{L}\\p{N}])${escape(agent.name)}(?![\\p{L}\\p{N}])`, 'iu').test(text)
      ? [agent.id]
      : [],
  )
}
