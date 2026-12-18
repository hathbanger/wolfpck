export type Profile = { id: string; name: string; role?: string; ownership?: string; dayToDay?: string }
const intake = /\b(?:issue intake|file[sd]? (?:github )?issues|turns? feedback into issues)\b/i
const triage = /\b(?:issue triage|triages? (?:github )?issues)\b/i
const build = /\b(?:implementation|implements? (?:ready )?issues)\b/i
const review = /\b(?:independent (?:pr )?review|code review(?:er)?|reviews? (?:code|prs|pull requests))\b/i

function brief(profile: Profile) {
  return [profile.role, profile.ownership, profile.dayToDay].filter(Boolean).join('\n')
}

export function profileSuggestions(member: string, roster: readonly Profile[]) {
  const profile = roster.find(person => person.id === member)
  if (!profile) return []
  const role = brief(profile)
  const rules = intake.test(role) ? [
    { match: triage, label: (n: string) => `Hand this issue to ${n} for triage`, question: 'Could you triage the issue below and recommend the next step?\n\nIssue: ' },
    { match: review, label: (n: string) => `Ask ${n} to review the issue’s acceptance checks`, question: 'Could you independently review the acceptance checks for this issue?\n\nIssue: ' },
  ] : build.test(role) ? [
    { match: review, label: (n: string) => `Ask ${n} for an independent PR review`, question: 'Could you independently review this PR against its acceptance checks and flag any blockers?\n\nPR: ' },
  ] : triage.test(role) ? [
    { match: build, label: (n: string) => `Ask ${n} to assess how to implement this issue`, question: 'Could you assess how to implement this issue and flag any dependencies before it is assigned?\n\nIssue: ' },
  ] : []
  const used = new Set([member])
  return rules.flatMap(rule => {
    const teammate = roster.find(person => !used.has(person.id) && rule.match.test(brief(person)))
    if (!teammate) return []
    used.add(teammate.id)
    return [{ recipient: teammate.id, label: rule.label(teammate.name), question: rule.question }]
  })
}
