type Profile = {
  specialties?: string
  ownership?: string
  role?: string
  dayToDay?: string
  denName?: string | null
}

// Keep profile text quoted and bounded. These are editable questions, never slash commands.
function topics(field?: string | null) {
  return (field ?? '')
    .split(/[\n,;•·]+|(?<=[.!?])\s+/u)
    .map((t) =>
      t
        .replace(/^\s*[-*]\s+|[.!?]+$/gu, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .map((t) => (t.length <= 100 ? t : t.slice(0, 98).replace(/\s+\S*$/u, '') + '…'))
}

export function chatQuestions(agent: Profile) {
  const subjects = [...new Set([...topics(agent.specialties), ...topics(agent.ownership), ...topics(agent.dayToDay)])]
  const focus = subjects[0] ?? topics(agent.role)[0] ?? 'our work together'
  const owned = topics(agent.ownership)[0] ?? subjects[1] ?? focus
  const other = subjects.find((s) => s !== focus && s !== owned)
  const team = topics(agent.denName)[0]
  const short = (s: string) => s.length <= 21 && s.split(' ').length <= 4
  return [
    {
      label: short(focus) ? focus + ' update?' : 'What changed?',
      text: `Thinking about “${focus}”, what changed since our last check-in? Show me the evidence and why it matters.`,
    },
    {
      label: short(owned) && owned !== focus ? owned + ' risks?' : 'What’s at risk?',
      text: `Where could we get stuck on “${owned}”? What’s the earliest warning sign and the smallest fix?`,
    },
    {
      label: team && short(team) ? 'Next for ' + team + '?' : 'What’s next?',
      text: `Based on your work on “${focus}”, what should ${team || 'we'} prioritize next? Give me one concrete step and how we’ll know it worked.`,
    },
    ...(other
      ? [
          {
            label: short(other) ? 'Explain ' + other : 'How does it work?',
            text: `Can you walk me through “${other}” using a recent example from this Pack? What’s easy to miss?`,
          },
        ]
      : []),
  ]
}
