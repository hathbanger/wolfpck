import { z } from 'zod'
import type { Pack } from './store.ts'
import { githubRoutine } from './routine-kinds.ts'
import { findingAction, type GithubDigest } from './github-triage-model.ts'
import { access, ownerPrincipal } from './toolkit/host.ts'
import { projectLookup } from './toolkit/project.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { manageWatches } from './github-watches.ts'

const input = z.object({
  event: z.uuid(),
  issue: z.string().max(350),
  member: z.uuid(),
  answer: z.string().trim().min(1).max(3000).optional(),
})

export function triageAssignmentKey(event: string, issue: string) {
  return event + '/' + issue
}

export function githubTriageReceipts(p: Pack) {
  const assignments = p.rows(`select json_extract(e.body,'$.triageAssignment') key,
    e.id event,e.thread,t.state,a.name
    from events e join tasks t on e.task=t.id join active_agents a on t.owner=a.id
    where e.author='owner' and e.kind='text' and json_type(e.body,'$.triageAssignment')='text'
    and e.thread in (select id from active_threads)`)
  const watches = p.rows(`select lower(w.url) url,a.name,w.thread,w.number from github_watches w
    join active_agents a on w.member=a.id join active_threads h on w.thread=h.id
    where w.status='watching' and json_extract(w.snapshot,'$.kind')='pull_request'
    and not exists(select 1 from kit_disabled where tool in ('github.watch','github.issues'))
    and not exists(select 1 from kit_denials d where d.member=w.member
      and (d.resource in ('github.watch','github.issues') or d.resource in (select value from json_each(w.resources))))
    and not exists(select 1 from json_each(w.resources) r where r.value!='github.issues'
      and not exists(select 1 from kit_sources s where s.id=r.value)) order by w.checked`)
  return {
    assignments: Object.fromEntries(assignments.map(row => [row.key, row])),
    // Rows come in check order so the latest check wins a shared URL; keys are sorted so a poll alone changes nothing.
    watches: Object.fromEntries(
      [...new Map(watches.map((row) => [String(row.url), row] as const))].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  }
}

export async function actOnGithubFinding(p: Pack, raw: unknown, lookup = projectLookup) {
  const a = input.parse(raw)
  const issue = githubItemLink(a.issue)
  const event = p.rows(`select e.body from events e join tasks t on e.task=t.id and e.author=t.owner
    join routine_runs r on r.task=t.id join active_threads h on h.id=e.thread and h.id=t.thread
    where e.id=? and e.kind='text' and r.routine=? and r.outcome='attention'
    and not exists(select 1 from hidden_messages where event=e.id)`,a.event,githubRoutine)[0]
  const digest = event && JSON.parse(event.body).githubDigest as GithubDigest | undefined
  const finding = digest?.issues.find(entry => githubItemLink(entry.url)?.url === issue?.url)
  if (issue?.kind !== 'Issue' || issue.repo !== digest?.repository.toLowerCase() || !finding)
    throw Error('This GitHub finding is no longer available.')
  const recipient = p.one(`select a.name,h.id thread from active_agents a join app_threads h on a.id=h.owner
    where a.id=? and h.peer is null and h.id not in (select id from groups)`,a.member)
  const action = findingAction(finding)
  if (action === 'watch') {
    const pr = githubItemLink(finding.pull?.url)
    if (pr?.kind !== 'PR' || pr.repo !== issue.repo) throw Error('The linked PR is no longer available.')
    const principal = ownerPrincipal(p,a.member)
    const resources = new Set<string>()
    const signal = AbortSignal.timeout(30000)
    const guard = () => {
      signal.throwIfAborted()
      access(p,principal,'github.watch')
      access(p,principal,'github.issues')
    }
    guard()
    const result = await manageWatches(p,principal,{action:'start',target:pr.url},async number => {
      const data = await lookup(p,principal,'github.issues',{number},signal,undefined,resources)
      const current = 'issues' in data && data.issues?.[0]
      if (!current || githubItemLink(current.url)?.url !== pr.url || current.kind !== 'pull_request')
        throw Error('GitHub could not confirm this linked PR in the current Pack repository.')
      if (current.state !== 'OPEN') throw Error('This PR is ' + String(current.state).toLowerCase() + ' on GitHub.')
      if (!data.configuredRepository) throw Error('The Pack repository is unavailable.')
      return data
    },guard,Date.now(),resources)
    const saved = githubTriageReceipts(p).watches[pr.url]
    if (result.watches[0]?.status !== 'watching' || !saved) throw Error('Could not confirm the PR watch.')
    return saved
  }
  if (action === 'decide' && !a.answer) throw Error('Enter the decision to send to the agent.')
  return p.tx(() => {
    const key = triageAssignmentKey(a.event,issue.url)
    const prior = p.rows(`select e.id event,e.thread,t.state,a.name from events e
      join tasks t on t.id=e.task join agents a on a.id=t.owner
      where json_extract(e.body,'$.triageAssignment')=?`,key)[0]
    if (prior) return prior
    const text = action === 'decide'
      ? 'Follow up on this GitHub triage decision in the Pack. Read the issue, verify the relevant context, and report the next action.\n\n' + issue.url + '\n\nMy decision\n' + a.answer
      : 'Triage this GitHub issue. Read its current scope, assignee, and any linked PRs. Take the next permitted step and return what you verified.\n\n' + issue.url
    const task = p.message(recipient.thread,text,true)
    const sent = p.one("select id from events where task=? and thread=? and author='owner' and kind='text'",task,recipient.thread).id
    p.run("update events set body=json_set(body,'$.triageAssignment',?) where id=?",key,sent)
    const saved = p.one('select state from tasks where id=?',task)
    return { event: sent, thread: recipient.thread, state: saved.state, name: recipient.name }
  })
}
