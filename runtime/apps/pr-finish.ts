import { randomUUID } from 'node:crypto'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { checkoutRemotes } from '../team-evidence.ts'
import { KitError, type Row } from '../toolkit/contracts.ts'
import { ownerWantsLanded, type OwnerWants } from '../toolkit/owner-merge.ts'
import { requiredEntries, type RequiredChecks } from './required-checks.ts'

// The owner can let finished pull requests land by themselves. The setting covers one repository, and each merge
// still needs an owner's own request behind it, a required check, and a teammate's review of sensitive code.
export type FinishPolicy = { consent: string; repository: string; homebase: string }

export function finishPolicy(p: Pack, repo?: string): FinishPolicy | undefined {
  const policy = p.rows('select consent,repository,homebase from pr_finish_policy where id=1')[0] as
    FinishPolicy | undefined
  if (!policy || policy.homebase !== storedWorkspace(p).homebase) return
  if (repo && repo.toLowerCase() !== policy.repository.toLowerCase()) return
  return policy
}

// Authenticated local owner control only, never an agent tool.
export async function setFinishPolicy(p: Pack, enabled: boolean, signal: AbortSignal) {
  if (!enabled) {
    p.tx(() => {
      p.run('delete from pr_finish_policy')
      p.run(`delete from watch_merge where exists(select 1 from pr_finish_watches f
        where f.watch=watch_merge.watch and f.consent=watch_merge.consent)`)
      p.run('update pr_finish_watches set consent=null')
    })
    return null
  }
  const homebase = storedWorkspace(p).homebase
  if (!homebase) throw new KitError('setup_required', 'Choose a Pack homebase connected to a GitHub repository.')
  const remotes = await checkoutRemotes(homebase, signal)
  const repository = (remotes.find((remote) => remote.name === 'origin') ?? remotes[0])?.github
  signal.throwIfAborted()
  if (!repository) throw new KitError('setup_required', 'This Pack’s homebase has no GitHub repository.')
  if (storedWorkspace(p).homebase !== homebase) throw new KitError('stale', 'The Pack homebase changed. Try again.')
  const ready = p.rows('select config from review_ready_policy where id=1')[0]
  if (ready && JSON.parse(ready.config).repository.toLowerCase() === repository.toLowerCase())
    throw new KitError('failed', 'Turn off “Fix PRs ready for review” first. It keeps every merge as your decision.')
  const current = finishPolicy(p, repository)
  if (current) return current
  const policy = { consent: randomUUID(), repository, homebase }
  p.run('insert or replace into pr_finish_policy values(1,?,?,?)', policy.consent, repository, homebase)
  return policy
}

const notShipped = /(?:^|\/)(?:tests?|__tests__|fixtures?|docs)\/|\.(?:test|spec)\.[a-z]+$|\.md$/i
const sensitive = [
  /(?:^|\/)\.github\/(?:workflows|actions)\//i,
  /(?:^|[/_-])(?:migrations?|schema)(?:[/_.-]|$)/i,
  /(?:^|[/._-])(?:auth[nz]?|authenticat\w*|authori[sz]\w*|oauth|sign-?in|login|session-policy|sessions?-auth|passkeys?|permissions?|access|credentials?|secrets?|tokens?|keychain|vault|crypto|approvals?|consent)(?:[/._-]|$)/i,
  /(?:^|\/)(?:owner-merge|watch-merge|pr-finish[\w-]*|issue-autonomy|issue-update|github-watches|outside-content|read-only|command-surface|roles|required-checks)\.[a-z]+$/i,
  /(?:^|\/)runtime\/(?:commands\/pack|toolkit\/handlers\/github)\.ts$|(?:^|\/)scripts\/(?:test|check|lint|format|verify|merge)[\w.-]*$/i,
  // Files directly in runtime/toolkit decide what every tool may do. The tools themselves live one folder down.
  /(?:^|\/)runtime\/toolkit\/[^/]+$/i,
  // These decide what the required check runs, and which outside code ships.
  /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.(?:toml|lock)|go\.(?:mod|sum))$/i,
  /(?:^|[/_-])ci(?:[/_.-]|$)/i,
]
export const sensitiveFiles = (files: string[]) =>
  files.filter((file) => !notShipped.test(file) && sensitive.some((pattern) => pattern.test(file)))

const filePages = 10
async function changedFiles(api: (path: string) => Promise<any>, number: number) {
  const files: string[] = []
  for (let page = 1; page <= filePages; page++) {
    const rows = await api('pulls/' + number + '/files?per_page=100&page=' + page)
    if (!Array.isArray(rows)) throw Error('GitHub did not return the changed files.')
    for (const row of rows)
      files.push(String(row.filename), ...(row.previous_filename ? [String(row.previous_filename)] : []))
    if (rows.length < 100) return files
  }
}

export function finishWatch(p: Pack, watch: string, consent: string) {
  return p.rows('select * from pr_finish_watches where watch=? and consent=?', watch, consent)[0]
}

// Turning merge on or off for one pull request is the owner's own decision, and it outlasts the Pack setting.
export function ownerSetsMerge(p: Pack, watch: string, enabled: boolean) {
  p.run(
    `insert into pr_finish_watches(watch,held) values(?,?)
      on conflict(watch) do update set consent=null,held=excluded.held`,
    watch,
    enabled ? 0 : 1,
  )
}

// A branch can be pushed before its pull request exists, so its authors are kept under the branch.
export const branchAuthor = (repo: string, branch: string) => 'https://github.com/' + repo + '/tree/' + branch

export function rememberAuthor(p: Pack, url: string, member: string) {
  p.run('insert or ignore into pr_authors(url,member) values(?,?)', url, member)
}

// The one task that was asked to finish this pull request may also close it, once GitHub shows its replacement merged.
// When the owner wants to look at it, or never asked for it, closing it stays their decision too.
export function finishesPull(p: Pack, run: string, member: string, url: string) {
  const watch = p.rows(
    `select w.repository,w.number,f.task,f.heard from pr_finish_watches f join github_watches w on w.id=f.watch join tasks t on t.id=f.finisher
      join segments s on s.task=t.id where s.id=? and t.owner=? and t.state='running' and f.held=0 and w.url=? collate nocase`,
    run,
    member,
    url,
  )[0]
  const task = watch?.task && p.rows('select * from tasks where id=?', watch.task)[0]
  if (!task || !finishPolicy(p, watch.repository)) return false
  const wants = ownerWantsLanded(p, task, {
    repo: String(watch.repository).toLowerCase(),
    number: Number(watch.number),
  })
  // Closing can be undone, so a plain request doesn't need the second reading that a merge gets.
  return !!wants && wants.unclear <= (wants.plain ? Math.max(watch.heard, wants.asked) : watch.heard)
}

// Words that might ask to wait are read by the agent in that same chat, so nothing the owner said there leaves it.
// It answers by asking to merge. No answer leaves the decision with the owner.
function hearOwner(p: Pack, w: Row, wants: OwnerWants) {
  return p.tx(() => {
    const row = p.one('select * from pr_finish_watches where watch=?', w.id)
    if (wants.unclear <= row.heard) return
    const name = p.rows('select name from active_agents where id=?', wants.member)[0]?.name
    const yours = 'Merging this is your decision. The agent in your chat wasn’t sure you want it to land'
    if (!name) return yours
    if (row.listening === wants.unclear) {
      const listener = p.rows('select id,state,epoch from tasks where id=?', row.listener)[0]
      // A restart or a provider failure is not an answer.
      if (listener && ['interrupted', 'failed'].includes(listener.state) && listener.epoch < 2) p.retry(listener.id)
      else if (!listener || !['queued', 'running'].includes(listener.state)) return yours
      return name + ' is rereading your chat before it merges'
    }
    const input =
      w.url +
      ' is ready to merge by itself into ' +
      JSON.parse(w.snapshot).baseBranch +
      '. Read what the owner asked for in this chat and everything they said since, with any screenshots. Did they ask for what this pull request changes? A bug they reported counts, a question or a thought does not. Did any of it ask to hold this pull request, look at it first, change it, wait for a person or a date, land it on a different branch, or question whether it should land? If they asked for this change and nothing asked to wait, call github.watch with action=merge_when_ready and this URL. Otherwise, or if you are unsure, leave it open. Do not ask the owner a question. End with one sentence on what you decided and which words decided it.'
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, input)
    const listener = p.task(root, wants.member, wants.thread, input)
    p.run('update pr_finish_watches set listener=?,listening=? where watch=?', listener, wants.unclear, w.id)
    return name + ' is rereading your chat before it merges'
  })
}

// Returns why an automatic merge has to wait. Undefined means nothing here holds it.
export async function finishHold(
  p: Pack,
  w: Row,
  consent: string,
  head: string,
  required: RequiredChecks | undefined,
  api: (path: string) => Promise<any>,
  review: (reviewer: Row, files: string[]) => string | undefined,
  backlog?: Row,
) {
  // A backlog run has its own approval and its own reviews. When its reviews are off, sensitive code still gets one.
  if (backlog && finishPolicy(p, w.repository) && !finishWatch(p, w.id, consent)) {
    const author = p.rows(
      'select task from consultation_pr_targets where url=? and opened=1 order by rowid limit 1',
      w.url.toLowerCase(),
    )[0]
    p.run(
      `insert into pr_finish_watches(watch,task,consent) values(?,?,?)
      on conflict(watch) do update set task=excluded.task,consent=excluded.consent,head=null`,
      w.id,
      author?.task ?? backlog.id,
      consent,
    )
  }
  const row = finishWatch(p, w.id, consent)
  if (!row || (backlog && !finishPolicy(p, w.repository))) return
  if (!finishPolicy(p, w.repository)) return 'Finishing pull requests automatically is off'
  if (!requiredEntries(required).length) return 'This branch has no required check, so merging it is your decision'
  const task = p.rows('select * from tasks where id=?', row.task)[0]
  const wants = () => task && ownerWantsLanded(p, task, { repo: w.repository.toLowerCase(), number: w.number })
  const wanted = () => !!task && (!!backlog || !!wants())
  const yours = 'Merging this is your decision. Your request doesn’t clearly ask for it to land, or asks to hold it'
  if (!task || !wanted()) return yours
  const asked = backlog ? undefined : wants()
  const unsure = asked && hearOwner(p, w, asked)
  if (unsure) return unsure
  let files: string[] | null = row.head === head ? JSON.parse(row.sensitive) : undefined
  if (files === undefined) {
    const changed = await changedFiles(api, w.number)
    files = changed ? sensitiveFiles(changed) : null
    p.run(
      'update pr_finish_watches set head=?,sensitive=? where watch=? and consent=?',
      head,
      JSON.stringify(files),
      w.id,
      consent,
    )
    if (!wanted()) return yours
  }
  if (files && !files.length) return
  const branch = (await api('pulls/' + w.number))?.head?.ref
  if (typeof branch !== 'string') throw Error('GitHub did not return the pull request branch.')
  if (!wanted()) return yours
  const reviewer = finishReviewer(p, w, task.owner, branchAuthor(w.repository, branch))
  if (!reviewer) return 'Needs a teammate who can review ' + (files?.slice(0, 3).join(', ') ?? 'a change this large')
  return review(reviewer, files?.slice(0, 12) ?? [])
}

// The same teammate keeps a pull request across revisions. Nobody who wrote any part of it reviews it.
function finishReviewer(p: Pack, w: Row, author: string, branch: string) {
  return p.rows(
    `select a.id owner,a.name,h.id thread from roster_agents a join app_threads h on h.owner=a.id and h.peer is null
      where h.id not in (select id from groups) and a.id not in (?,?)
      and a.id not in (select member from pr_authors where url in (?,?)
        union select t.owner from tasks t join consultation_pr_targets x on x.task=t.id where x.url=? collate nocase and x.opened=1
        union select t.owner from tasks t join watch_care_jobs j on j.task=t.id where j.watch=?
        union select t.owner from tasks t join issue_batch_repairs r on r.task=t.id where r.watch=?)
      and not exists(select 1 from kit_denials d where d.member=a.id and (d.resource in ('github.issues','github.pull_request','github.review_build')
        or d.resource in (select value from json_each(?))))
      order by exists(select 1 from issue_batch_reviews r join tasks t on t.id=r.task where r.watch=? and t.owner=a.id) desc,
        exists(select 1 from pack_alpha where member=a.id) desc,
        (select count(*) from tasks t where t.owner=a.id and t.state in ('queued','running')), a.name limit 1`,
    w.member,
    author,
    w.url,
    branch,
    w.url,
    w.id,
    w.id,
    w.resources,
    w.id,
  )[0]
}
