// A visible frame requests snapshots roughly every 12s. The source attempt,
// shared by scoped views, governs the network cadence rather than the render.
export function issueSnapshotFeed(preview: boolean, capabilities: readonly string[]) {
  return !preview && capabilities.length === 1 && capabilities[0] === 'github'
}

export function recentSourceAttempt(attempt: number | undefined, now: number, automatic: boolean) {
  return attempt !== undefined && now - attempt < (automatic ? 5 * 60_000 : 20_000)
}
