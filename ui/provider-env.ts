export const providerEnvNames = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'VERCEL_TOKEN_PASS_API_KEY'] as const
export type ProviderEnv = Partial<Record<(typeof providerEnvNames)[number], string>>
const keyPattern = /^[\x21-\x7e]{1,8192}$/

export function parseProviderEnv(text: string): ProviderEnv {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const keys: ProviderEnv = {}
  for (let index = 0; index < lines.length; index++) {
    const assignment = /^[ \t]*(?:export +)?([^=#]+?)\s*=\s*(.*)$/.exec(lines[index])
    if (!assignment) continue
    const name = providerEnvNames.find(candidate => candidate === assignment[1].trim())
    const raw = assignment[2]
    const quote = raw[0]
    let value = raw.split('#', 1)[0].trim()
    if (quote === '"' || quote === "'" || quote === '`') {
      let tail = raw.slice(1)
      let end = tail.indexOf(quote)
      const firstLine = index
      // Consume other variables' quoted lines before looking for provider keys.
      while (end < 0 && index + 1 < lines.length) {
        tail = lines[++index]
        end = tail.indexOf(quote)
      }
      value = index === firstLine && end >= 0 ? tail.slice(0, end) : ''
      if (quote === '"') value = value.replaceAll('\\n', '\n')
    }
    if (name) {
      if (keyPattern.test(value)) keys[name] = value
      else delete keys[name]
    }
  }
  return keys
}
