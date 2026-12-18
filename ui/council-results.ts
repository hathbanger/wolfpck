export function hasCouncilResults(reportAt: number | undefined, hearing?: {
  opened: number
  state: string
  joined: boolean
}, phase?: string) {
  if (reportAt === undefined) return false
  // An invitation opens a docket, but only authenticated guest activity reconvenes it.
  return !(hearing?.joined && hearing.opened >= reportAt &&
    (hearing.state === 'open' || phase === 'reporting'))
}
