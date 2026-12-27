import type { Pack } from './store.ts'

// A job that lost the GitHub sign-in has not done its GitHub work, whatever its reply says.
const missing = /Missing GitHub access|GitHub access is missing/

export function recordGithubSignIn(
  p: Pack,
  run: string,
  session: string,
  tool: string,
  outcome: string,
  summary: string,
) {
  // github.watch can succeed without reaching GitHub, so its success does not show the sign-in works.
  if (!tool.startsWith('github.') || (outcome === 'ok' && tool === 'github.watch')) return
  if (outcome !== 'ok' && !missing.test(summary)) return
  p.run(
    "update segments set manifest=json_set(manifest,'$.githubSignIn',?) where id=? and thread=?",
    outcome === 'ok' ? '' : summary,
    run,
    session,
  )
}

export function githubSignInReason(p: Pack, segment: string) {
  const row = p.rows("select json_extract(manifest,'$.githubSignIn') reason from segments where id=?", segment)[0]
  return row?.reason ? 'Blocked, not completed. ' + row.reason : ''
}

// Returns true when the turn must end blocked. Says why in the chat.
export function noticeGithubSignIn(p: Pack, t: Record<string, any>, segment: string) {
  const reason = githubSignInReason(p, segment)
  if (!reason) return false
  p.event(t.thread, t.id, 'system', 'error', { text: reason })
  return true
}
