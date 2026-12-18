import type { Pack } from './store.ts'
import { sentryItemLink } from './toolkit/evidence-url.ts'

const retention = 7 * 86400_000
const checksPerRun = 3

// Missing from a search is a reason to check an exact issue, never evidence of resolution.
export async function checkSentryOutcomes(p: Pack, revision: string, issues: {url:string}[],
  readIssue: (url: string) => Promise<unknown>, signal: AbortSignal, listedAt = Date.now()) {
  const isCurrent = () => p.rows("select 1 from kit_integrations where tool='sentry.issues' and revision=?", revision).length > 0
  signal.throwIfAborted()
  if (!isCurrent()) return
  const urls = [...new Set(issues.flatMap(issue => sentryItemLink(issue.url)?.url ?? []))]
  const candidates = p.tx(() => {
    p.run('delete from sentry_outcome_candidates where revision!=? or seen<?', revision, listedAt - retention)
    for (const url of urls)
      p.run(`insert into sentry_outcome_candidates(revision,url,seen) values(?,?,?)
        on conflict(revision,url) do update set seen=max(seen,excluded.seen)`, revision, url, listedAt)
    return p.rows(`select url,seen from sentry_outcome_candidates where revision=?
      and url not in(select value from json_each(?))
      order by checked, seen, url limit ?`, revision, JSON.stringify(urls), checksPerRun)
  })
  for (const candidate of candidates) {
    if (!isCurrent()) return
    try { await readIssue(candidate.url) }
    catch { signal.throwIfAborted() }
    signal.throwIfAborted()
    // Rotate attempted IDs even on failure. Keep the candidate until a real
    // resolution receipt arrives or it ages out of the recent activity window.
    p.tx(() => {
      p.run('update sentry_outcome_candidates set checked=? where revision=? and url=?', Date.now(), revision, candidate.url)
      p.run(`delete from sentry_outcome_candidates where revision=? and url=? and exists(
        select 1 from pack_outcomes o where o.kind='sentry.resolved' and o.url=? and o.occurred_at>=sentry_outcome_candidates.seen
      )`, revision, candidate.url, candidate.url)
    })
  }
}
