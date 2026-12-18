import { z } from 'zod'
import type { Pack } from './store.ts'
import { scrub } from './credential-redaction.ts'
import { sentryItemLink } from './toolkit/evidence-url.ts'

export const packOutcomesSchema = `
  CREATE TABLE IF NOT EXISTS pack_outcomes(
    kind TEXT NOT NULL, source_key TEXT NOT NULL, url TEXT NOT NULL,
    title TEXT NOT NULL, occurred_at INTEGER NOT NULL,
    reporter TEXT NOT NULL REFERENCES agents, reporter_name TEXT NOT NULL, invocation TEXT NOT NULL,
    PRIMARY KEY(kind,source_key)
  );
  CREATE INDEX IF NOT EXISTS pack_outcomes_recent ON pack_outcomes(occurred_at DESC);
  CREATE TABLE IF NOT EXISTS sentry_outcome_candidates(
    revision TEXT NOT NULL, url TEXT NOT NULL, seen INTEGER NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(revision,url)
  );`

const week = 7 * 86400_000
const activity = z.object({
  id: z.string().regex(/^[\w-]{1,120}$/),
  type: z.enum(['set_resolved', 'set_resolved_by_age']),
  dateCreated: z.string().datetime({offset:true}),
})
const history = z.object({
  organizationSlug: z.string(),
  issueId: z.string(),
  issueUrl: z.string(),
  activity: z.array(z.unknown()).max(100),
})

export type SentryResolution = {
  key: string
  url: string
  title: string
  at: number
}

export function sentryResolutions(data: unknown, org: string, issueId: string, title?: string, now = Date.now()): SentryResolution[] {
  const parsed = history.safeParse(data)
  if (!parsed.success) return []
  const result = parsed.data
  const issue = sentryItemLink(result.issueUrl)
  if (result.organizationSlug !== org || result.issueId.toUpperCase() !== issueId.toUpperCase() ||
      issue?.host !== org + '.sentry.io' || issue.id.toUpperCase() !== issueId.toUpperCase()) return []
  const label = scrub(title ?? '').replace(/\s+/gu, ' ').trim().slice(0, 180) || 'Sentry issue ' + issue.id
  return result.activity.flatMap(entry => {
    const parsedEvent = activity.safeParse(entry)
    if (!parsedEvent.success) return []
    const at = Date.parse(parsedEvent.data.dateCreated)
    if (!Number.isFinite(at) || at < now - week || at > now) return []
    // The provider activity ID is shared by the issue's short and numeric URLs.
    return [{ key: org + '/' + parsedEvent.data.id, url: issue.url, title: label, at }]
  })
}

// Commit only after the scoped provider read has been accepted as a tool receipt.
export function recordSentryOutcomes(p: Pack, resolutions: SentryResolution[], reporter: string, invocation: string) {
  const member = p.rows('select name from active_agents where id=?', reporter)[0]
  if (!member) return
  for (const resolution of resolutions) {
    p.run(`insert into pack_outcomes(kind,source_key,url,title,occurred_at,reporter,reporter_name,invocation)
      values('sentry.resolved',?,?,?,?,?,?,?) on conflict(kind,source_key) do nothing`,
      resolution.key, resolution.url, resolution.title, resolution.at, reporter, member.name, invocation)
  }
}

export function dashboardOutcomes(p: Pick<Pack, 'rows'>) {
  return p.rows(`select kind,source_key id,url,title,occurred_at at,reporter_name reporter
    from pack_outcomes
    order by occurred_at desc,source_key desc limit 12`).map(row => ({
    kind: row.kind as string,
    id: row.id as string,
    url: row.url as string,
    title: row.title as string,
    at: row.at as number,
    reporter: row.reporter as string,
  }))
}
