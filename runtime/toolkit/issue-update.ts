import { openedBy, ownerMessages } from '../side-origin.ts'
import { neverArrived, noteSend, settleEarlierSends, settleSend } from '../unknown-writes.ts'
import { finishesPull } from '../apps/pr-finish.ts'
import { checkReadOnlyAction, readOnlyEffects } from './contracts.ts'
import { slackPostApproval, type SlackApproved, type SlackPost } from '../authority/slack-request.ts'
import { slackGithubAuthor, type SlackGithubPublisher } from '../slack-github-app.ts'
import { resolveReviewThread } from './review-thread.ts'
import { githubAuthor } from './github-author.ts'
import { createHash, randomUUID } from 'node:crypto'
import { githubItemLink } from './evidence-url.ts'
import { recordReviewVerdict } from '../review-verdicts.ts'
import { noteRestPull } from './moved-pulls.ts'
import { movedSince, pinnedRevision, pinRevision } from './read-pins.ts'
import type { Pack } from '../store.ts'
import { z } from 'zod'
import { catalog, deny, KitError, scrub, type Principal, type Row } from './contracts.ts'
import {
  githubRepositoryApi,
  GithubWriteRejected,
  repository,
  supersededDraftEvidence,
} from './github-repository.ts'

type Api = (endpoint:string, method?:'GET'|'POST'|'PATCH', body?:Row)=>Promise<any>
const busy = new Map<string, Promise<void>>()

/** Updates to one item run in the order they arrive. An agent often sends several at once. */
export async function takeTurn(key: string, signal: AbortSignal, patience = 30_000) {
  const before = busy.get(key)
  let release = () => {}
  const mine = new Promise<void>((done) => { release = done })
  const tail = before ? before.then(() => mine) : mine
  busy.set(key, tail)
  void tail.then(() => { if (busy.get(key) === tail) busy.delete(key) })
  if (!before) return release
  let stop = () => {}
  try {
    await Promise.race([before, new Promise<never>((_, reject) => {
      const late = setTimeout(() => reject(new KitError('limited',
        'Another update is in progress on this item. Retry when it finishes.')), patience)
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      stop = () => { clearTimeout(late); signal.removeEventListener('abort', abort) }
      if (signal.aborted) abort()
    })])
    return release
  } catch (error) {
    release()
    throw error
  } finally {
    stop()
  }
}

type ReviewAssignment = NonNullable<Principal['prReview']>

function assignedReviewFields(assignment: ReviewAssignment) {
  return {
    action: z.enum(['diff', 'review']),
    target: z.enum([assignment.url]),
    revision: z.enum([assignment.head]),
  }
}

export function assignedReviewInput(assignment: ReviewAssignment) {
  return catalog['github.issue_update'].input.extend(assignedReviewFields(assignment))
}

export function checkAssignedReview(assignment: ReviewAssignment, args: Row) {
  const target = typeof args.target === 'string' ? args.target.toLowerCase() : undefined
  if (githubItemLink(args.target)?.url !== assignment.url ||
      !z.object(assignedReviewFields(assignment)).safeParse({
        action: args.action, target, revision: args.revision,
      }).success)
    throw new KitError('denied','This handoff permits reading the diff and posting one review on the assigned PR and commit.','context')
}

// Resolve uncertain comment deliveries against the remote issue. The marker is opaque.
// A lost response must never turn an automatic retry into a second public comment.
async function postedComment(
  api: Api,
  commentsRoute: string,
  count: number | undefined,
  marker: string,
) {
  // Reviews are ordered oldest first and the item exposes no review count.
  if (commentsRoute.endsWith('/reviews')) {
    for (let page = 1; page <= 10; page++) {
      const reviews = await api(commentsRoute + '?per_page=100&page=' + page)
      if (!Array.isArray(reviews)) break
      const match = reviews.find(
        (review) =>
          typeof review.body === 'string' && review.body.endsWith(marker),
      )
      if (match) return match
      if (reviews.length < 100) break
    }
    throw new KitError(
      'conflict',
      'Check the PR review timeline to confirm the previous submission.',
    )
  }
  const lastPage = count === undefined ? 2 : Math.max(1, Math.ceil(count / 100))
  for (let page = lastPage; page >= Math.max(1, lastPage - 1); page--) {
    const list = await api(
      commentsRoute +
        '?per_page=100' +
        (count === undefined ? '&sort=created&direction=desc' : '') +
        '&page=' +
        page,
    )
    if (!Array.isArray(list))
      throw new KitError('failed', 'GitHub did not return comments.')
    const match = list.find(
      (item: Row) =>
        typeof item.body === 'string' && item.body.endsWith(marker),
    )
    if (match) return match
  }
  throw new KitError(
    'conflict',
    'The earlier comment has no confirmed receipt. Check the GitHub discussion before sending another comment.',
  )
}

/** An earlier request in this Slack thread may have posted without hearing back. Look for it before posting again. */
async function earlierSlackPost(p: Pack, c: Principal, token: string, app: SlackGithubPublisher, find: (marker: string)=>Promise<Row>) {
  for (const { root, result } of p.rows(`select root,result from kit_receipts where member=? and session=? and token=? and root<>?
      and json_extract(result,'$.id') is null and json_extract(result,'$.marker') is not null`,c.member,c.session,token,c.root)) {
    const sent = JSON.parse(result)
    const found = await find(sent.marker).catch((error) => {
      if (error instanceof KitError && error.outcome === 'conflict') return undefined
      throw error
    })
    if (!found || !slackGithubAuthor(app,found.user)) continue
    p.run('update kit_receipts set result=? where member=? and session=? and token=? and root=?',
      JSON.stringify({...sent,id:found.id}),c.member,c.session,token,root)
    return found
  }
}

function authorizesDraftRetirement(p: Pack, c: Principal, draft: string, replacement: string) {
  if (!c.privateAccess || c.goalRecipient || c.scheduled || c.care || readOnlyEffects(c) || c.monitorAssist) return false
  if (c.actor === 'owner' || finishesPull(p, c.run, c.member, draft)) return true
  const job = p.rows(`select t.* from segments s join tasks t on t.id=s.task
    join active_threads h on h.id=t.thread and h.peer is null
    where s.id=? and s.thread=? and t.owner=? and t.root=? and t.state='running' and t.parent is null
    and not exists(select 1 from groups where id=h.id) limit 1`,
    c.run,c.session,c.member,c.root,
  )[0]
  const ownerRequest = job && ownerMessages(p,job).map(({body}) => String(JSON.parse(body).text ?? '')).find(text => text === openedBy(p,job).input)
  if (!ownerRequest || !/^(?:please\s+)?(?:close|retire)\s+/i.test(ownerRequest.trim())) return false
  const urls = new Set((ownerRequest.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b/gi) ?? []).map(url => url.toLowerCase()))
  return urls.has(draft) && urls.has(replacement)
}

function confirmedClosedIssues(pr: Row, repo: string, optional = false): string[] {
  const refs = pr.closingIssuesReferences
  const nodes = refs?.nodes
  if (optional && Array.isArray(nodes) && refs.totalCount === 0) return []
  if (!Array.isArray(nodes) || !nodes.length || refs.totalCount !== nodes.length)
    throw new KitError('conflict', 'GitHub must confirm all linked issues before retiring the draft.')
  return nodes.map((node: Row) => {
    const issue = githubItemLink(node?.url)
    if (node?.state !== 'CLOSED' || issue?.kind !== 'Issue' || issue.repo !== repo)
      throw new KitError('conflict', 'Every linked issue must be closed in the Pack repository.')
    return issue.url
  })
}

// Without a linked issue to compare, the replacement has to have changed every file this one does, and merged later.
async function coversPull(api: (path: string) => Promise<any>, number: number, replacement: number) {
  const files = async (pull: number) => {
    const rows = await api('pulls/' + pull + '/files?per_page=100')
    if (!Array.isArray(rows) || rows.length >= 100)
      throw new KitError('conflict', 'This pull request is too large to compare. Leave it open and name its replacement.')
    return rows.map((row: Row) => String(row.filename)).filter((file) => !file.startsWith('.changeset/'))
  }
  const [mine, theirs, open, merged] = [await files(number), new Set(await files(replacement)), await api('pulls/' + number), await api('pulls/' + replacement)]
  if (!mine.length || mine.some((file) => !theirs.has(file)) || !(Date.parse(merged.merged_at) > Date.parse(open.created_at)))
    throw new KitError('conflict', 'That merged pull request does not cover every file this one changes. Leave this one open and say what is left.')
}

const diffSubject = (url: string) => 'diff/' + url
async function diffAt(api: Api, base: string, head: string) {
  const { files } = await api('compare/' + base + '...' + head)
  if (!Array.isArray(files)) throw new KitError('failed','GitHub did not return the diff of the revision this read began on.')
  if (files.length >= 300) throw new KitError('stale','The PR head changed, and GitHub does not serve a diff this large at an earlier commit. Read the first diff page again.')
  return files as Row[]
}

const missingVerdict = 'Nothing was posted. Send the review again with a verdict: '+
  'changes if the author has to fix something before this merges, '+
  'ready if you found nothing that has to change, '+
  'or waiting if you cannot decide yet, for example because a check or evidence is missing.'

export function checkIssueUpdateScope(p: Pack,c: Principal,a: Row) {
  checkReadOnlyAction(c,'github.issue_update',a)
  const action = a.action ?? 'inspect'
  const link = githubItemLink(a.target)
  const assignment = c.prReview
  const managed = c.batchReview
  const suffix = typeof a.target === 'string' ? a.target.slice(link?.url.length ?? 0).toLowerCase() : ''
  if (managed && (link?.kind !== 'PR' || link.url !== managed.url || a.revision !== managed.head ||
      !['inspect','diff'].includes(action) ||
      (suffix && (action !== 'inspect' || !/^#(?:issuecomment-|discussion_r|pullrequestreview-)[1-9]\d*$/.test(suffix)))))
    throw new KitError('denied','This managed review permits reading evidence on the assigned PR and commit.','context')
  if (assignment) {
    checkAssignedReview(assignment,a)
    const grant = p.rows('select * from consultation_pr_reviews where child=? and url=? and head=?',
      assignment.child,assignment.url,assignment.head)[0]
    if (!grant) throw new KitError('stale','The assigned PR review is no longer available. Ask the lead to verify the current handoff.','context')
    if (action==='review' && !grant.receipt && (grant.diff_page!==0 || !grant.base))
      throw new KitError('failed','Read the assigned diff through its last page before publishing the review.')
    if (action==='diff' && ((a.page ?? 1)!==1 || (a.offset ?? 0)!==0) &&
        (grant.diff_page!==(a.page ?? 1) || grant.diff_offset!==(a.offset ?? 0)))
      throw new KitError('stale','Use the returned diff cursor, or restart at page 1 and offset 0.')
  }
  // The host knows which commit this job is paging through.
  if (action==='diff' && !assignment && !managed && ((a.page ?? 1)!==1 || (a.offset ?? 0)!==0) && !a.revision && link)
    a.revision = pinnedRevision(p,c,diffSubject(link.url))
  if (action==='diff' && (assignment || managed) && ((a.page ?? 1)!==1 || (a.offset ?? 0)!==0) && !a.revision)
    throw new KitError('failed','Use the revision returned by the first diff page together with nextPage and nextOffset.')
  if (['comment','review','line_comment'].includes(action) && !a.body?.trim())
    throw new KitError('failed','Supply the evidence or update to post as a comment.')
  if (action==='review' && c.actor==='agent' && !a.verdict) throw new KitError('failed',missingVerdict)
  if (action==='line_comment' && (!a.path || !a.line || !a.revision))
    throw new KitError('failed','A new inline comment needs the PR head revision, file path and diff line.')
  const shortNumber = /^#([1-9]\d{0,8})$/.exec(a.target ?? '')?.[1]
  if (a.target && !link && !shortNumber)
    throw new KitError(
      'failed',
      'Choose a GitHub issue or pull request URL, or a #number in the Pack repository.',
    )
  if (action === 'edit_pr_description' &&
      (!c.privateAccess || c.care || readOnlyEffects(c) || link?.kind !== 'PR' || String(a.target).toLowerCase() !== link.url))
    throw new KitError('denied','Use a writable personal assignment and the exact Pack pull request URL to edit a PR description.','context')
  const replacement = action === 'retire_draft' ? githubItemLink(a.replacement) : undefined
  if (action === 'retire_draft' &&
      (link?.kind !== 'PR' || String(a.target).toLowerCase() !== link.url || a.directory ||
       replacement?.kind !== 'PR' || String(a.replacement).toLowerCase() !== replacement.url ||
       replacement.repo !== link.repo || replacement.number === link.number ||
       !authorizesDraftRetirement(p,c,link.url,replacement.url)))
    throw new KitError('denied','Retiring a draft requires the owner’s direct request naming the exact draft and replacement pull requests.','context')
  const useHomebase = !link || action === 'close' || action === 'edit_pr_description' || action === 'retire_draft'
  return {action,link,assignment,managed,suffix,shortNumber,replacement,useHomebase}
}

export async function updateIssue(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  resources: Set<string>,
  guard: () => void,
  connect: (repo:string, signal:AbortSignal)=>Promise<Api> = githubRepositoryApi,
  readDraftEvidence = supersededDraftEvidence,
  invocation: string = randomUUID(),
) {
  const {action,link,assignment,managed,suffix,shortNumber,replacement,useHomebase} = checkIssueUpdateScope(p,c,a)
  const selectedReview = /^#pullrequestreview-([1-9]\d*)$/.exec(suffix)?.[1]
  const repo = useHomebase
    ? await repository(p, c, a, signal, resources)
    : link!.repo
  if (link && link.repo !== repo.toLowerCase())
    throw new KitError(
      'denied',
      action === 'edit_pr_description' ? 'Only Pack pull request descriptions can be edited.' : 'Only issues in the Pack homebase can be closed.',
    )
  const root = 'https://github.com/' + repo
  const api = await connect(repo, signal)
  const watched = githubItemLink(c.care?.url)?.repo
  // A watch posts to its own repository, so what it reads elsewhere must not be more private than that.
  if (watched && watched !== repo.toLowerCase()) {
    const [there, here] = await Promise.all([api(''), connect(watched, signal).then(own => own(''))])
    if (there.private !== false && here.private !== true)
      throw new KitError('denied','That repository is private and this watch works in a public one.','context')
  }
  const check = async () => {
    if (useHomebase && (await repository(p, c, a, signal, resources)) !== repo)
      throw new KitError(
        'stale',
        'The Pack repository changed. Read the item again.',
      )
    guard()
    signal.throwIfAborted()
  }
  if (!a.target && action === 'inspect') {
    const data = await api('')
    await check()
    if (data.has_issues !== true)
      throw new KitError(
        'setup_required',
        'GitHub Issues is unavailable for this repository.',
      )
    return {
      url: root + '/issues',
      status: 'tracker available',
      updated: null,
      comment: null,
      text: null,
    }
  }
  const number = link?.number ?? Number(shortNumber)
  if (!number)
    throw new KitError('failed', 'Supply the issue or pull request to update.')
  const route = 'issues/' + number
  const lock = repo.toLowerCase() + '/' + number
  // Reading never waits for a writer. An assigned review keeps its turn because each page moves its saved place.
  const reads = !assignment && (action === 'inspect' || action === 'diff')
  const release = reads ? () => {} : await takeTurn(lock, signal)
  try {
    await check()
    if (action === 'retire_draft' && link && replacement) {
      if (!a.updated || !a.revision)
        throw new KitError('failed', 'Read the draft PR and supply its current updated time and head revision.')
      const evidence = await readDraftEvidence(repo, number, replacement.number, signal)
      const {draft, replacement: merged, defaultBranchRef} = evidence
      const base = defaultBranchRef?.name
      if (evidence.nameWithOwner?.toLowerCase() !== link.repo || !base ||
          draft?.url?.toLowerCase() !== link.url || draft.baseRefName !== base ||
          merged?.url?.toLowerCase() !== replacement.url || merged.baseRefName !== base || merged.state !== 'MERGED')
        throw new KitError('conflict', 'GitHub must confirm the replacement is merged into this repository’s default branch.')
      if (draft.headRefOid !== a.revision)
        throw new KitError('stale', 'The draft head changed. Recheck its current work before retiring it.')
      const finishing = finishesPull(p, c.run, c.member, link.url)
      const closedIssues = confirmedClosedIssues(draft, link.repo, finishing)
      const delivered = new Set(confirmedClosedIssues(merged, link.repo, finishing && !closedIssues.length))
      if (closedIssues.some(issue => !delivered.has(issue)))
        throw new KitError('conflict', 'The merged replacement must cover every linked issue on the draft.')
      const receipt = { url:link.url, replacement:replacement.url, revision:a.revision, closedIssues, comment:null, text:null }
      await check()
      if (draft.state === 'CLOSED') return {...receipt,status:'already closed',updated:String(draft.updatedAt)}
      if (draft.state !== 'OPEN' || (draft.isDraft !== true && !finishing))
        throw new KitError('conflict', 'The pull request must still be an open draft.')
      if (draft.updatedAt !== a.updated)
        throw new KitError('stale', 'Read the current draft again before retiring it.')
      const pull = 'pulls/' + number
      if (finishing && !closedIssues.length) await coversPull(api, number, replacement.number)
      const current = await api(pull)
      if (current.html_url?.toLowerCase() !== link.url || current.head?.sha !== a.revision ||
          current.updated_at !== a.updated || (current.draft !== true && !finishing) || current.state !== 'open' ||
          current.base?.ref !== base || current.base?.repo?.full_name?.toLowerCase() !== link.repo)
        throw new KitError('stale', 'The draft changed after verification. Read it again before retiring it.')
      await check()
      const confirms = (pr: Row) => pr.html_url?.toLowerCase() === link.url && pr.head?.sha === a.revision &&
        pr.state === 'closed' && pr.merged === false
      let closed: Row
      try {
        closed = await api(pull, 'PATCH', {state:'closed'})
      } catch (error) {
        if (error instanceof GithubWriteRejected || signal.aborted) throw error
        closed = await api(pull)
        if (!confirms(closed)) throw error
      }
      if (!confirms(closed))
        throw new KitError('conflict', 'GitHub did not confirm closure for the selected draft head. Read the PR before retrying.')
      p.run("update github_watches set next_at=min(next_at,?) where url=? collate nocase and status='watching'", Date.now(), link.url)
      return {...receipt,status:'superseded draft closed',updated:String(closed.updated_at)}
    }
    // Canonical PR reads need no issue lookup to discover the item type.
    const initialPull = (action === 'diff' || action === 'inspect') && link?.kind === 'PR' ? await api('pulls/' + number) : undefined
    noteRestPull(p, c, repo, initialPull)
    const issue = initialPull ?? await api(route)
    await check()
    const item = githubItemLink(issue.html_url)
    if (
      !item ||
      item.repo !== repo.toLowerCase() ||
      item.number !== number ||
      (item.kind === 'PR') !== !!(initialPull || issue.pull_request) ||
      (link?.kind === 'PR' && item.kind !== 'PR') ||
      !['open', 'closed'].includes(issue.state)
    )
      deny()
    const url: string = issue.html_url
    const inline =
      link?.kind === 'PR' && /#discussion_r([1-9]\d*)$/i.exec(a.target)?.[1]
    let threadBody: string | undefined
    let selectedReport: string | undefined
    let replyTo: number | undefined
    const report = action === 'inspect' && /#issuecomment-([1-9]\d*)$/i.exec(a.target)?.[1]
    if (report) {
      const note = await api('issues/comments/' + report)
      if (String(note.id) !== report || note.issue_url?.toLowerCase() !==
        'https://api.github.com/repos/' + item.repo + '/issues/' + number) deny()
      selectedReport = String(note.body ?? '').slice(0,3500)
      await check()
    }
    if (action === 'resolve_thread') {
      await resolveReviewThread(a, signal, check)
      await check()
      p.run("update github_watches set next_at=min(next_at,?) where url=? collate nocase and status='watching'", Date.now(), url)
      return {url: a.target, status: 'thread resolved', updated: issue.updated_at, comment: null, text: 'GitHub confirmed the thread is resolved.'}
    }
    if (inline) {
      const original = await api('pulls/comments/' + inline)
      if (
        original.pull_request_url?.toLowerCase() !==
          'https://api.github.com/repos/' + item.repo + '/pulls/' + number ||
        String(original.id) !== inline
      )
        deny()
      threadBody = original.body
      replyTo = original.in_reply_to_id ?? original.id
      if (!Number.isSafeInteger(replyTo) || Number(replyTo) <= 0) deny()
      await check()
    }
    const result = {
      url,
      status: String(issue.state),
      updated: String(issue.updated_at),
      comment: null as string | null,
      text: null as string | null,
    }
    const grant = assignment && p.one('select * from consultation_pr_reviews where child=? and url=? and head=?',
      assignment.child,assignment.url,assignment.head)
    const slackPublisher = c.slackOperator?.github
    if (slackPublisher && !['inspect','diff'].includes(action) &&
        link?.kind!==item.kind) deny()
    const slackToken = 'github.issue_update/'+createHash('sha256').update('slack-github/'+action+'/'+url).digest('hex')
    const slackApproval = (head?: string) => slackPostApproval(p,c,{action:action as SlackPost['action'],
      repo:item.repo,number,url:item.url,title:String(issue.title ?? ''),head},slackToken,signal)
    const slackDiff = slackPublisher && item.kind==='PR'
      ? [c.member,c.session,c.root,'slack-review-diff/'+item.url] : undefined
    const readDiff = () => {
      const saved = slackDiff && p.rows('select result from kit_receipts where member=? and session=? and root=? and token=?',...slackDiff)[0]
      return saved ? JSON.parse(saved.result) as {head:string;base:string;page:number;offset:number} : undefined
    }
    if (action === 'diff') {
      if (item.kind !== 'PR') throw new KitError('failed','Choose a pull request to read its diff.')
      const page = a.page ?? 1, offset = a.offset ?? 0
      const pull = 'pulls/'+number
      const pr = initialPull ?? await api(pull)
      if (pr.html_url?.toLowerCase() !== item.url || !/^[a-f0-9]{40}$/.test(pr.head?.sha) ||
          !/^[a-f0-9]{40}$/.test(pr.base?.sha) || !Number.isSafeInteger(pr.changed_files)) deny()
      const start = page === 1 && offset === 0
      const exact = assignment || managed || slackDiff
      let head: string = exact ? pr.head.sha : a.revision ?? pr.head.sha
      if ((exact && a.revision && pr.head.sha !== a.revision) || ((assignment || managed) && pr.state !== 'open'))
        throw new KitError('stale','The PR head changed. Read the first diff page for the current revision.')
      if (pr.changed_files > 3000) throw new KitError('limited','GitHub limits the files API to 3,000 files. The complete diff is unavailable here.')
      if (grant && !start && (grant.diff_page !== page || grant.diff_offset !== offset || grant.base !== pr.base.sha))
        throw new KitError('stale','Use the returned diff cursor, or restart at page 1 and offset 0.')
      if (slackDiff && !start) {
        const previous = readDiff()
        if (!previous || previous.head!==pr.head.sha || previous.base!==pr.base.sha || previous.page!==page || previous.offset!==offset)
          throw new KitError('stale','Use the returned diff cursor, or restart at page 1 and offset 0.')
      }
      let count: number = pr.changed_files
      let files = head === pr.head.sha ? await api(pull+'/files?per_page=10&page='+page) : undefined
      const fresh = await api(pull)
      noteRestPull(p, c, repo, fresh)
      if (!exact && (!files || fresh.head?.sha !== head)) {
        const all = await diffAt(api,pr.base.sha,head)
        count = all.length
        files = all.slice((page-1)*10,page*10)
      }
      if (!Array.isArray(files) || (!files.length && count && page <= Math.ceil(count/10))) throw new KitError('failed','GitHub did not return the requested diff page.')
      const text = scrub(files.map((file:Row) => JSON.stringify({
        path:file.filename, previousPath:file.previous_filename, status:file.status, additions:file.additions, deletions:file.deletions,
        patch:file.patch ?? 'GitHub supplied no textual patch for this file.',
      })).join('\n'))
      const end = Math.min(offset+12000,text.length)
      const nextPage = end<text.length ? page : page*10<count ? page+1 : 0
      const nextOffset = end<text.length ? end : 0
      await check()
      if (exact && (fresh.head?.sha !== pr.head.sha || fresh.base?.sha !== pr.base.sha))
        throw new KitError('stale','The PR changed during the diff read. Refresh before reviewing.')
      if (start) pinRevision(p,c,diffSubject(item.url),head)
      const notes = [
        fresh.head?.sha !== head && movedSince('The pull request',head,String(fresh.head?.sha)),
        (offset > text.length || page > Math.max(1,Math.ceil(count/10))) && 'Nothing is left here: this page of the diff has '+text.length+' characters.',
      ].filter(Boolean)
      if (grant) p.run('update consultation_pr_reviews set base=?,diff_page=?,diff_offset=? where child=?',
        pr.base.sha,nextPage,nextOffset,grant.child)
      if (slackDiff) p.run(`insert into kit_receipts values(?,?,?,?,?,'slack-review-diff',?)
        on conflict(member,session,root,token) do update set result=excluded.result`,
        ...slackDiff,pr.head.sha,JSON.stringify({head:pr.head.sha,base:pr.base.sha,page:nextPage,offset:nextOffset}))
      return {...result, revision:head, baseBranch:pr.base.ref, text:[...notes,text.slice(offset,end)].filter(Boolean).join('\n'), ...(nextPage && {nextPage,nextOffset})}
    }
    if (action === 'inspect') {
      let revision: string | undefined
      const parts: string[] = []
      let baseBranch: string | undefined
      let baseRevision: string | undefined
      let totalComments: number | undefined = issue.comments
      if (item.kind === 'PR') {
        const pr = initialPull ?? await api('pulls/' + number)
        if (pr.html_url?.toLowerCase() !== url.toLowerCase()) deny()
        if (managed && (pr.head?.sha !== managed.head || pr.state !== 'open'))
          throw new KitError('stale','The assigned PR changed. Inspect the current head before continuing.')
        if (managed && selectedReview) {
          const review = await api('pulls/' + number + '/reviews/' + selectedReview)
          if (String(review.id) !== selectedReview || review.html_url?.toLowerCase() !== item.url + suffix ||
              review.state === 'PENDING') deny()
          parts.push('Selected GitHub review at ' + String(review.commit_id ?? 'unknown revision') + ': ' +
            String(review.body ?? '').slice(0,3500))
        }
        parts.push(
          'Current PR head: ' + pr.head.sha + ' · base: ' + pr.base.ref,
        )
        revision = pr.head.sha
        baseBranch = pr.base.ref
        baseRevision = pr.base.sha
        totalComments = Number.isSafeInteger(pr.comments) && Number.isSafeInteger(pr.review_comments) ? pr.comments + pr.review_comments : undefined
        if (pr.merged_at) result.status = 'merged'
      }
      parts.push(
        String(issue.title ?? ''),
        String(issue.body ?? '').slice(0, 3500),
      )
      if (threadBody)
        parts.push('Selected review comment: ' + threadBody.slice(0, 1500))
      if (selectedReport) parts.unshift('Selected PR or issue comment: ' + selectedReport)
      if (issue.comments > 0) {
        // The item endpoint orders by ascending ID. Request the last two
        // pages when the final page alone contains fewer than five comments.
        const page = Math.ceil(issue.comments / 5)
        const end = await api(route + '/comments?per_page=5&page=' + page)
        if (!Array.isArray(end))
          throw new KitError('failed', 'GitHub did not return recent comments.')
        const earlier =
          page > 1 && end.length < 5
            ? await api(route + '/comments?per_page=5&page=' + (page - 1))
            : []
        if (!Array.isArray(earlier))
          throw new KitError('failed', 'GitHub did not return recent comments.')
        for (const note of [...earlier, ...end].slice(-5).reverse()) {
          parts.push(
            String(note.user?.login ?? 'GitHub user') +
              ' · ' +
              (note.html_url ?? '') +
              '\n' +
              String(note.body ?? '')
                .replace(/<!-- wolfpack:[a-f0-9-]+ -->/g, '')
                .trim()
                .slice(0, 900),
          )
        }
      }
      if (managed) {
        const fresh = await api('pulls/' + number)
        if (fresh.html_url?.toLowerCase() !== item.url || fresh.head?.sha !== managed.head || fresh.base?.sha !== baseRevision || fresh.state !== 'open')
          throw new KitError('stale','The assigned PR changed while reading evidence.')
      }
      await check()
      return {
        ...result,
        revision,
        author: githubAuthor(issue.user),
        ...(baseBranch && {baseBranch}),
        ...(Number.isSafeInteger(totalComments) && {totalComments}),
        text: scrub(parts.filter(Boolean).join('\n\n')).slice(0, 10000),
      }
    }
    if (action === 'edit_pr_description') {
      if (!a.body || !a.beforeText || !a.updated || !a.revision)
        throw new KitError('failed', 'Read the PR and supply updated, revision, beforeText, and its replacement body.')
      const pull = 'pulls/' + number
      const pr = await api(pull)
      if (pr.html_url?.toLowerCase() !== item.url || pr.state !== 'open') deny()
      if (issue.updated_at !== a.updated || pr.updated_at !== a.updated || pr.head?.sha !== a.revision)
        throw new KitError('stale', 'Read the current PR description and head before editing it.')
      const current = String(pr.body ?? '')
      const visible = scrub(current)
      const start = current.indexOf(a.beforeText)
      if (start === -1 || current.indexOf(a.beforeText, start + 1) !== -1 || !visible.includes(a.beforeText))
        throw new KitError('conflict', 'The visible passage must match the PR description exactly once.')
      const body = current.slice(0, start) + a.body + current.slice(start + a.beforeText.length)
      if (scrub(a.body) !== a.body || scrub(body) !== visible.replace(a.beforeText, () => a.body))
        throw new KitError('denied', 'Use replacement text that does not add or change protected content.')
      if (body === current || (a.body.startsWith(a.beforeText) && current.startsWith(a.body, start)))
        return {...result, revision:a.revision, status:'description already up to date'}
      await check()
      const confirm = (changed: Row) => changed.html_url?.toLowerCase() === item.url &&
        changed.state === 'open' && changed.head?.sha === a.revision && changed.body === body
      let changed: Row
      try {
        changed = await api(pull, 'PATCH', {body})
      } catch (error) {
        if (error instanceof GithubWriteRejected || signal.aborted) throw error
        changed = await api(pull)
        if (!confirm(changed)) throw error
      }
      if (!confirm(changed)) throw new KitError('conflict','GitHub did not confirm the description on the requested head. Read the PR before retrying.')
      p.run("update github_watches set next_at=min(next_at,?) where url=? collate nocase and status='watching'", Date.now(), item.url)
      return {...result, revision:a.revision, status:'description updated', updated:String(changed.updated_at)}
    }
    if (action === 'close') {
      if (item.kind !== 'Issue')
        throw new KitError(
          'denied',
          'Close is for issues. Use comment for this pull request.',
        )
      if (a.body)
        throw new KitError(
          'failed',
          'Post the evidence with the comment action before closing the issue.',
        )
      if (issue.state === 'closed')
        return { ...result, status: 'already closed' }
      if (a.updated !== issue.updated_at)
        throw new KitError(
          'stale',
          'Read the current issue and reassess its updated contents before closing.',
        )
      const approval = slackPublisher && await slackApproval()
      if (approval) {
        const fresh = await api(route)
        if (fresh.state !== 'open' || fresh.updated_at !== issue.updated_at)
          throw new KitError('stale', 'The issue changed. Read it again before closing.')
        await check()
        p.run('insert into kit_receipts values(?,?,?,?,?,?,?) on conflict(member,session,root,token) do update set result=excluded.result',
          c.member, c.session, c.root, slackToken, 'slack-close', 'github.issue_update', JSON.stringify({ ...approval.confirm(), closed: true }))
      }
      const closed = await api(route, 'PATCH', {
        state: 'closed',
        state_reason: a.reason ?? 'completed',
      }).catch((error) => {
        if (approval && error instanceof GithubWriteRejected)
          p.run('delete from kit_receipts where member=? and session=? and root=? and token=?', c.member, c.session, c.root, slackToken)
        throw error
      })
      if (
        closed.state !== 'closed' ||
        closed.html_url?.toLowerCase() !== url.toLowerCase()
      )
        throw new KitError(
          'failed',
          'GitHub did not confirm closure. Read the issue to check its current state.',
        )
      return { ...result, status: 'closed', updated: String(closed.updated_at) }
    }
    const review = action === 'review'
    const lineComment = action === 'line_comment'
    if ((review || lineComment) && (item.kind !== 'PR' || replyTo))
      throw new KitError(
        'failed',
        'Use the pull request URL for a new review or line comment. Use comment to reply to an existing thread.',
      )
    if (a.verdict && !review) throw new KitError('failed', 'A verdict belongs to a review.')
    if (lineComment && (!a.path || !a.line || !a.revision))
      throw new KitError(
        'failed',
        'A new inline comment needs the PR head revision, file path and diff line.',
      )
    if (!(action === 'comment' || review || lineComment) || !a.body?.trim())
      throw new KitError(
        'failed',
        'Supply the evidence or update to post as a comment.',
      )
    if (grant?.receipt) return { ...result, comment: String(grant.receipt) }
    if (grant && (grant.diff_page !== 0 || !grant.base))
      throw new KitError('failed','Read the assigned diff through its last page before publishing the review.')
    const reviewed = slackPublisher && review ? readDiff() : undefined
    const body = scrub(a.body.trim())
    if (body !== a.body.trim())
      throw new KitError(
        'denied',
        'Remove credential material from the comment.',
      )
    if (action === 'comment' && !replyTo && c.care?.url.toLowerCase() === url.toLowerCase() &&
        /^\s*@sentry\s+review\b/im.test(body)) {
      return { ...result, status: 'Review request managed by the watch', comment: null,
        text: 'The watch checks CI and requests Sentry once per commit when needed. Record the review as pending.' }
    }
    const inlineComment = Boolean(replyTo) || lineComment
    const anchor = review
      ? '#pullrequestreview-'
      : inlineComment
        ? '#discussion_r'
        : '#issuecomment-'
    const pullRoute = 'pulls/' + number
    const commentsRoute = review
      ? pullRoute + '/reviews'
      : inlineComment
        ? pullRoute + '/comments'
        : route + '/comments'
    const location = lineComment
      ? JSON.stringify([a.revision, a.path, a.side ?? 'RIGHT', a.line])
      : review
        ? '#review' + (a.revision ?? '')
        : replyTo
          ? '#discussion_r' + replyTo
          : ''

    const fingerprint = createHash('sha256')
      .update(assignment ? 'assigned-review/'+assignment.child : slackPublisher
        ? 'slack-github/'+action+'/'+url : url + location + '\n' + body)
      .digest('hex')
    const key = [
      c.member,
      c.session,
      c.root,
      'github.issue_update/' + fingerprint,
    ]
    const receipt = p.rows(
      'select result from kit_receipts where member=? and session=? and root=? and token=?',
      ...key,
    )[0]
    let prior = receipt ? JSON.parse(receipt.result) : undefined
    if (prior && !prior.id && (await neverArrived(p, prior.marker, api))) {
      await check()
      p.run('delete from kit_receipts where member=? and session=? and root=? and token=?', ...key)
      prior = undefined
    }
    const publisher = slackPublisher && JSON.stringify(slackPublisher.app)
    if (prior && slackPublisher && (prior.publisher ? prior.publisher!==publisher : 'mode' in slackPublisher.app))
      throw new KitError('denied','The GitHub publisher changed after this request. Verify the review or comment in GitHub.')
    if (prior?.id) return { ...result, comment: url + anchor + prior.id,
      ...(slackPublisher && prior.revision && {revision:prior.revision}) }
    if (slackPublisher && review && (!reviewed || reviewed.page!==0 || reviewed.head!==a.revision))
      throw new KitError('failed','Read the pull request diff through its last page and include that head SHA before publishing.')
    const lost = slackPublisher && !prior
      ? await earlierSlackPost(p,c,slackToken,slackPublisher.app,
        (sent)=>postedComment(api,commentsRoute,review ? undefined : issue.comments,sent)) : undefined
    if (lost) return { ...result, comment: url + anchor + lost.id, ...(review && {revision:lost.commit_id}) }
    const approval = slackPublisher && !prior ? await slackApproval(reviewed?.head) : undefined
    let approved: Partial<SlackApproved> | undefined = prior?.through && {through:prior.through,approvedBy:prior.approvedBy}
    const marker = prior?.marker ?? '<!-- wolfpack:' + randomUUID() + ' -->'
    let comment
    if (prior) {
      comment = await postedComment(
        api,
        commentsRoute,
        inlineComment || review ? undefined : issue.comments,
        marker,
      )
    } else {
      if (a.updated && a.updated !== issue.updated_at)
        throw new KitError(
          'stale',
          'Read the current issue or pull request before commenting.',
        )
      const payload: Row = { body: body + '\n\n' + marker }
      if (review || lineComment) {
        const pr = await api(pullRoute)
        if (
          !/^[\da-f]{40}$/.test(pr.head?.sha) ||
          pr.html_url?.toLowerCase() !== item.url
        )
          deny()
        if (a.revision && a.revision !== pr.head.sha)
          throw new KitError(
            'stale',
            'The PR head changed. Refresh the diff before posting this review.',
          )
        if ((grant || reviewed) && (pr.state !== 'open' || (grant?.base ?? reviewed?.base) !== pr.base?.sha))
          throw new KitError('stale','The PR base or state changed. Read the diff again before publishing.')
        payload.commit_id = pr.head.sha
        if (review) payload.event = 'COMMENT'
        if (lineComment)
          Object.assign(payload, {
            path: a.path,
            line: a.line,
            side: a.side ?? 'RIGHT',
          })
        await check()
      }
      await settleEarlierSends(p, c.root, item.url, api, check)
      if (approval) {
        await check()
        approved = approval.confirm()
      }
      noteSend(p, invocation, c.root, 'github.issue_update', {place:item.url, list:commentsRoute + '?', marker})
      p.run(
        'insert into kit_receipts values(?,?,?,?,?,?,?)',
        ...key,
        fingerprint,
        'github.issue_update',
        JSON.stringify({ marker, ...(reviewed && {revision:reviewed.head}), ...(publisher && {publisher}), ...approved }),
      )
      try {
        const endpoint = replyTo
          ? 'pulls/' + number + '/comments/' + replyTo + '/replies'
          : commentsRoute
        comment = await api(endpoint, 'POST', payload)
      } catch (error) {
        if (error instanceof GithubWriteRejected) {
          p.run(
            'delete from kit_receipts where member=? and session=? and root=? and token=?',
            ...key,
          )
          settleSend(p, marker, false)
        }
        throw error
      }
    }
    if (
      (assignment && (comment.commit_id !== assignment.head || String(comment.state).toUpperCase() !== 'COMMENTED')) ||
      (slackPublisher && (!slackGithubAuthor(slackPublisher.app,comment.user) || review &&
        (comment.commit_id !== (prior?.revision ?? reviewed?.head) || comment.state !== 'COMMENTED'))) ||
      !Number.isSafeInteger(comment.id) ||
      comment.id <= 0 ||
      comment.html_url?.toLowerCase() !==
        url.toLowerCase() + anchor + comment.id
    )
      throw new KitError(
        'failed',
        'GitHub did not confirm the comment. Read the discussion to verify delivery.',
      )
    p.tx(() => {
      settleSend(p, marker, true)
      p.run('update kit_receipts set result=? where member=? and session=? and root=? and token=?',
        JSON.stringify({ id: comment.id, ...approved,
          ...(publisher && {publisher,author:{login:comment.user.login,id:comment.user.id}}),
          ...(slackPublisher && review && {revision:comment.commit_id}) }), ...key)
      if (assignment) p.run('update consultation_pr_reviews set receipt=? where child=?',comment.html_url,assignment.child)
      if (review && a.verdict && c.member && /^[a-f0-9]{40}$/.test(comment.commit_id))
        recordReviewVerdict(p,{review:comment.id,url:item.url,link:url + anchor + comment.id,head:comment.commit_id,verdict:a.verdict,member:c.member})
    })
    return {
      ...result,
      comment: url + anchor + comment.id,
      updated: null,
      ...(slackPublisher && review && {revision:comment.commit_id}),
    }
  } finally {
    release()
  }
}
