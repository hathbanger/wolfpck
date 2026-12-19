import { statSync, realpathSync } from 'node:fs'
import { checkoutRemotes } from './team-evidence.ts'
import { approvedRoot } from './toolkit/sources.ts'
import { githubRepositoryApi } from './toolkit/github-repository.ts'
import type { Pack } from './store.ts'

export type ScopedIssue = { repo: string; number: number; url: string }
const tools = ['team.consult', 'github.issue_update', 'github.repository', 'github.pull_request', 'source.read']

// The Pack uses the same host GitHub broker for each member. Combine it with
// member-specific grant checks; a successful broker read alone is insufficient.
export function scopedIssueAccess(p: Pack, lead: string, recipient: string) {
  const source = p.rows(`select s.id,s.location,s.device,s.inode from pack_workspace w
    join kit_homebase_index h on h.id=1 and h.path=w.homebase and h.excluded=0
    join kit_sources s on s.id=h.source and s.kind='disk' and s.location=w.homebase and s.owner is null
    where w.id=1 and w.location in ('local','server') and s.state in ('ready','degraded','indexing')`)[0]
  if (!source || !p.rows('select 1 from roster_agents where id=?', recipient).length) return
  try {
    const stat=statSync(source.location)
    if (realpathSync(source.location)!==source.location || !stat.isDirectory() || stat.dev!==source.device || stat.ino!==source.inode) return
  } catch { return }
  const ids = JSON.stringify([lead, recipient])
  const resources = JSON.stringify([...tools, source.id])
  if (p.rows(`select 1 from kit_disabled where tool in (select value from json_each(?))
    union all select 1 from kit_denials where member in (select value from json_each(?))
    and resource in (select value from json_each(?))`, resources, ids, resources).length) return
  return { source: source.id as string, homebase: source.location as string, device:source.device, inode:source.inode, epochs: p.rows(`select member,resource,epoch from kit_epoch
    where member in (select value from json_each(?)) and resource in (select value from json_each(?))
    order by member,resource`, ids, resources) }
}

export async function verifyScopedIssue(p: Pack, issue: ScopedIssue, homebase: string, connect = githubRepositoryApi, readRemotes = checkoutRemotes) {
  if (await approvedRoot(p, homebase) !== homebase) return false
  const signal = AbortSignal.timeout(8000)
  const origins = (await readRemotes(homebase, signal)).filter(remote => remote.name === 'origin')
  if (origins.length !== 1 || origins[0].github?.toLowerCase() !== issue.repo) return false
  const api = await connect(issue.repo, signal)
  const found = await api(`issues/${issue.number}`, 'GET')
  return !found.pull_request && found.state === 'open' && found.number === issue.number &&
    found.html_url?.toLowerCase() === issue.url.toLowerCase() &&
    found.repository_url?.toLowerCase() === `https://api.github.com/repos/${issue.repo}`
}
