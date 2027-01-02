import { randomUUID } from 'node:crypto'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { noteStop } from '../taught-stops.ts'
import { checkoutRemotes } from '../team-evidence.ts'
import { KitError, type Row } from '../toolkit/contracts.ts'
import {
  landAuthority,
  landingLeftOpen,
  recordedLanding,
  type MergeApprovalGate,
  type PullTarget,
} from '../authority/merge.ts'
import { requiredEntries, type RequiredChecks } from './required-checks.ts'
import { canAutoMerge, type AutoMergeFile } from '../workshop/auto-merge-policy.ts'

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
      noteStop(p, 'merges')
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
  /(?:^|\/)(?:watch-merge|pr-finish[\w-]*|issue-autonomy|issue-update|github-watches|outside-content|read-only|command-surface|roles|required-checks)\.[a-z]+$/i,
  /(?:^|\/)runtime\/(?:commands\/pack|toolkit\/handlers\/github)\.ts$|(?:^|\/)scripts\/(?:test|check|lint|format|verify|merge)[\w.-]*$/i,
  // What the owner has authorized is decided here.
  /(?:^|\/)runtime\/authority\/[^/]+$/i,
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
    `select w.repository,w.number,f.task from pr_finish_watches f join github_watches w on w.id=f.watch join tasks t on t.id=f.finisher
      join segments s on s.task=t.id where s.id=? and t.owner=? and t.state='running' and f.held=0 and w.url=? collate nocase`,
    run,
    member,
    url,
  )[0]
  const task = watch?.task && p.rows('select * from tasks where id=?', watch.task)[0]
  if (!task || !finishPolicy(p, watch.repository)) return false
  return recordedLanding(p, task, { repo: String(watch.repository).toLowerCase(), number: Number(watch.number) })
}

export const finishTarget = (w: Row, state: Row): PullTarget => ({
  repo: String(w.repository).toLowerCase(),
  number: Number(w.number),
  base: String(state.baseBranch),
  head: String(state.head).toLowerCase(),
  title: String(state.title ?? ''),
})

/** Why Wolfpack follows this pull request but leaves the merge to the owner. */
export const leftOpen = (p: Pack, w: Row) =>
  finishPolicy(p, w.repository) &&
  p.rows('select 1 from pr_finish_watches where watch=? and consent is null and held=0', w.id).length
    ? landingLeftOpen(p, String(w.repository), Number(w.number))
    : undefined

/** The last check before a write. An automatic merge stops if the owner wrote anything since their words were read. */
export function unreadLanding(p: Pack, w: Row, consent: string, state: Row, backlog?: Row) {
  const row = !backlog && finishWatch(p, w.id, consent)
  if (!row) return
  const task = p.rows('select * from tasks where id=?', row.task)[0]
  return task && recordedLanding(p, task, finishTarget(w, state))
    ? undefined
    : 'Reading your newest message before merging'
}

/** Reads the owner's request for an automatic merge. Undefined means it does not apply or may go ahead. */
export async function landingHold(
  p: Pack,
  w: Row,
  consent: string,
  state: Row,
  signal: AbortSignal,
  backlog?: Row,
  passes?: (gate: MergeApprovalGate) => string | undefined,
) {
  const row = !backlog && finishWatch(p, w.id, consent)
  if (!row) return
  const task = p.rows('select * from tasks where id=?', row.task)[0]
  if (!task) return 'Merging this is your decision'
  const landing = await landAuthority(p, task, finishTarget(w, state), signal, true)
  return landing.lands ? passes?.(landing.gate) : landing.why
}

async function changedFileStats(
  api: (path: string) => Promise<any>,
  number: number,
): Promise<AutoMergeFile[] | undefined> {
  const files: AutoMergeFile[] = []
  for (let page = 1; page <= filePages; page++) {
    const rows = await api('pulls/' + number + '/files?per_page=100&page=' + page)
    if (!Array.isArray(rows)) throw Error('GitHub did not return the changed files.')
    for (const row of rows) {
      files.push({
        path: String(row.filename),
        added: row.additions,
        deleted: row.deletions,
        removed: row.status === 'removed',
      })
      if (row.previous_filename) {
        // The old path still needs review. A move out of tests removes a test from the suite.
        files.push({
          path: String(row.previous_filename),
          added: 0,
          deleted: 0,
          removed: row.status === 'removed' || !String(row.filename).startsWith('tests/'),
        })
      }
    }
    if (rows.length < 100) return files
  }
}

/**
 * Checks whether a Workshop fix PR may proceed through automatic finishing.
 * Reuses the repository's existing owner opt-in (`finishPolicy`) and canonical
 * `sensitiveFiles()` patterns on top of `canAutoMerge()`.
 */
export async function workshopAutoMergeHold(
  p: Pack,
  w: Row,
  candidate: {
    slipId?: string
    draft: boolean
    ciPassed: boolean
    reproPassed: boolean
    report: string
    files?: ReadonlyArray<AutoMergeFile>
  },
  api: (path: string) => Promise<any>,
): Promise<{ allowed: boolean; hold?: string; reasons: string[] }> {
  if (!finishPolicy(p, w.repository)) {
    const reason = 'Finishing pull requests automatically is off'
    return { allowed: false, hold: reason, reasons: [reason] }
  }
  const files = candidate.files ?? (await changedFileStats(api, w.number))
  if (!files) {
    const reason = 'PR changed too many files to inspect for auto-merge'
    return { allowed: false, hold: reason, reasons: [reason] }
  }
  const verdict = canAutoMerge({ ...candidate, files }, sensitiveFiles)
  return verdict.allowed
    ? { allowed: true, reasons: [] }
    : { allowed: false, hold: verdict.reasons[0], reasons: verdict.reasons }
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
  if (!task) return 'Merging this is your decision'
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
  }
  if (files && !files.length) return
  const branch = (await api('pulls/' + w.number))?.head?.ref
  if (typeof branch !== 'string') throw Error('GitHub did not return the pull request branch.')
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
