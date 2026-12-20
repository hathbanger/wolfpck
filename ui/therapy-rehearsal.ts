type Baseline = {
  case: string
  pass: boolean
  reply?: string
  suggestion?: { prompt: string; failures: string[] }
}

export function rehearsalCallout(proposal: {
  before: Baseline | null
  rehearsal: { case: string; pass: boolean }[]
  passed: boolean
}) {
  const { before, rehearsal, passed } = proposal
  if (!before) return null
  if (before.pass) return {
    message: 'Baseline already passes; this check doesn’t distinguish the fix.',
    suggestion: before.suggestion,
  }
  if (before.reply !== undefined && passed && rehearsal.some(result => result.case === before.case && result.pass)) {
    return { message: 'Fix proven in rehearsal: the baseline failed this case and the fix passed.', suggestion: undefined }
  }
  return null
}
