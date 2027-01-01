import type { Row } from './toolkit/contracts.ts'

// A custom button sequence has no stable journey identity. Only these built-in
// scenarios exercise the same interaction on every run.
export const scoredJourneys = ['sidebar-chat-v1', 'sent-attachments-v1', 'project-library-v1', 'task-activity-v1']

// A work.proof title describes the intended check. Only a native tool result
// can identify what actually ran. Keep the opaque origin with the read ID.
export function checkOrigins(tool: string, data: Row | null | undefined) {
  if (!data) return []
  if (
    tool === 'desktop.verify' &&
    !data.flow &&
    scoredJourneys.includes(data.journey) &&
    data.capture &&
    /^[0-9a-f]{64}$/.test(data.build) &&
    data.checks &&
    Object.keys(data.checks).length &&
    Object.values(data.checks).every((v) => v === true)
  ) {
    return ['verified:desktop/' + data.journey + '@' + data.build + '/' + data.capture]
  }
  if (tool !== 'github.repository' || data.action !== 'runs' || !Array.isArray(data.items)) return []
  const repository = String(data.repository).toLowerCase()
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repository)) return []
  return data.items.flatMap((run: Row) => {
    const at = Date.parse(run.startedAt)
    if (
      run.status !== 'completed' ||
      run.conclusion !== 'success' ||
      !Number.isSafeInteger(run.workflow) ||
      !Number.isSafeInteger(run.id) ||
      !/^[0-9a-f]{40}$/i.test(run.commit) ||
      !Number.isFinite(at)
    )
      return []
    return ['verified:' + repository + '#' + run.workflow + '@' + run.commit.toLowerCase() + '/' + run.id + '/' + at]
  })
}

export function checkedAt(tool: string, refs: string[], target: string, read: number, finished: number) {
  const [where, revision] = target.toLowerCase().split(' · ')
  const prefix = 'verified:' + where + '@' + revision + '/'
  let latest = 0
  for (const ref of refs) {
    if (!ref.startsWith(prefix)) continue
    const [id, started] = ref.slice(prefix.length).split('/')
    if (tool === 'desktop.verify' && scoredJourneys.some((journey) => where === 'desktop/' + journey) && id && !started)
      return read
    // Re-reading last week's green workflow is not another run.
    if (tool === 'github.repository' && /^\d+$/.test(id)) {
      const at = Number(started)
      if (at <= finished && at > latest) latest = at
    }
  }
  return latest ? Math.min(latest, read) : undefined
}
