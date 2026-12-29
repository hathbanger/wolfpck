import { pendingSentinelApproval, requiredEntries, requirementMet } from './required-checks.ts'
import { approvalStamp } from './workflow-approval.ts'
import { leftOpen } from './pr-finish.ts'
import { managedPRWait } from './managed-pr-wait.ts'
import { careRecord, carePresentation, careStep } from './watch-care.ts'
import { githubWatchFacts } from '../ceremony-services.ts'
import { repository } from '../toolkit/github-repository.ts'
import { githubItemLink } from '../toolkit/evidence-url.ts'
import { access, invoke } from '../toolkit/host.ts'
import { allowedSources } from '../toolkit/sources.ts'
import { recordAccess } from '../toolkit/access.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { presentIssue } from './issue-presentation.ts'
import { galleryFixtures } from './templates.ts'
import { hash, type Package } from './compiler.ts'
import { recentSourceAttempt } from './issue-refresh.ts'
import { watchObservation } from '../github-watches.ts'
const feeds = { github: 'github.issues', sentry: 'sentry.issues' } as const
function feedScope(p: Pack, c: Principal, feed: keyof typeof feeds) {
  access(p, c, feeds[feed])
  const home = p.one('select homebase from pack_workspace').homebase
  const sources = allowedSources(p, c)
  if (
    feed === 'github' &&
    (!home ||
      p
        .rows(
          "select id from kit_sources where kind='disk' and location=?",
          home,
        )
        .some((s) => !sources.some((a) => s.id === a.id)))
  )
    throw Error('Choose an accessible Pack homebase to read GitHub issues.')
  const config = p.rows(
    'select target from kit_integrations where tool=?',
    feeds[feed],
  )[0]
  if (feed === 'sentry' && !config)
    throw Error('Connect Sentry in Pack integrations.')
  return hash(
    JSON.stringify([
      home,
      config?.target,
      p.one('select revision from kit_settings').revision,
      sources.map((s) => s.id).sort(),
    ]),
  )
}
const refreshes = new Map<string, Promise<void>>()
export async function backfillWatchFacts(p: Pack, c: Principal, pkg: Package, thread: string, signal: AbortSignal) {
  if (!pkg.capabilities.includes('watches')) return
  const missing = readModel(p, c, pkg, thread).records.filter((r:Row) =>
    r.watchId && r.kind === 'pull_request' && (!r.baseBranch || r.totalComments == null))
  if (!missing.length) return
  const key = p.id + '/' + c.member + '/watch-facts'
  const pending = refreshes.get(key)
  if (pending) return pending
  const work = (async () => {
    const repo = await repository(p,c,{},signal,new Set())
    const rows = missing.filter((r:Row) => githubItemLink(r.url)?.repo === repo.toLowerCase())
    const numbers = [...new Set<number>(rows.map((r:Row) => r.number))]
    for (let i = 0; i < numbers.length; i += 50) {
      const facts = await githubWatchFacts(repo,numbers.slice(i,i+50),signal)
      if (await repository(p,c,{},signal,new Set()) !== repo) return
      const visible = new Set(readModel(p,c,pkg,thread).records.map((r:Row) => r.watchId))
      p.tx(() => {
        for (const f of facts) {
          if (!f || githubItemLink(f.url)?.repo !== repo.toLowerCase() || !f.baseRefName || !Number.isSafeInteger(f.totalCommentsCount)) continue
          for (const w of rows.filter((r:Row) => r.number === f.number && visible.has(r.watchId) && (!r.providerId || r.providerId === f.id)))
            p.run("update github_watches set snapshot=json_set(snapshot,'$.baseBranch',?,'$.totalComments',?) where id=? and checked=? and url=? and (json_extract(snapshot,'$.baseBranch') is null or json_extract(snapshot,'$.totalComments') is null)", f.baseRefName,f.totalCommentsCount,w.watchId,w.checked,w.url)
        }
      })
    }
  })()
  refreshes.set(key, work)
  try { await work } finally { refreshes.delete(key) }
}
export async function refreshSources(
  p: Pack,
  c: Principal,
  pkg: Package,
  signal?: AbortSignal,
  automatic = false,
) {
  for (const feed of ['github', 'sentry'] as const) {
    if (!pkg.capabilities.includes(feed)) continue
    let scope: string
    try {
      scope = feedScope(p, c, feed)
    } catch {
      continue
    }
    const key = [p.id, c.member, feed, scope].join('/')
    const prev = refreshes.get(key)
    if (prev) {
      await prev
      continue
    }
    const last = p.rows(
      'select attempt from app_sources where member=? and source=? and scope=?',
      c.member,
      feed,
      scope,
    )[0]
    if (recentSourceAttempt(last?.attempt, Date.now(), automatic)) continue
    const run = (async () => {
      const r = await invoke(
        p,
        c,
        feeds[feed],
        feed === 'github' ? { triage: true, evidence: true } : { limit: 20 },
        signal,
      )
      signal?.throwIfAborted()
      if (feedScope(p, c, feed) !== scope)
        throw Error('Connection changed during refresh.')
      const d = r.data as Row,
        now = Date.now()
      const records: Row[] =
        r.outcome !== 'ok'
          ? []
          : feed === 'github'
            ? d.issues.map((i: Row) => ({
                id: 'github:' + (i.providerId || i.url),
                title: i.title,
                label: '#' + i.number,
                source: 'GitHub',
                url: i.url,
                detail: i.excerpt,
                assessment: i.assessment,
                ...(Array.isArray(i.labels) && { labels: i.labels.map((label: string | Row) => typeof label === 'string' ? label : label?.name).filter(Boolean) }),
                ...(Array.isArray(i.triage?.pullStatus) && { linkedPRs: i.triage.pullStatus.flatMap((pr: Row) => {
                  const match = /\/pull\/(\d+)$/.exec(pr.url || '')
                  return match ? [Number(match[1])] : []
                }) }),
                author: i.author,
                references: i.references ?? [],
                state: i.state,
                revision: i.updated,
                checked: now,
                links: [],
                resources: allowedSources(p, c)
                  .filter(
                    (s) =>
                      s.kind === 'disk' &&
                      s.location ===
                        p.one('select homebase from pack_workspace').homebase,
                  )
                  .map((s) => s.id),
              }))
            : d.items.map((i: Row) => ({
                id: 'sentry:' + i.url,
                title: i.title,
                label: new URL(i.url).pathname
                  .split('/')
                  .filter(Boolean)
                  .at(-1),
                source: 'Sentry',
                url: i.url,
                detail: i.detail,
                state: 'Observed',
                revision: hash(i.title + i.detail).slice(0, 12),
                checked: now,
                links: [],
              }))
      p.run(
        `insert into app_sources values(?,?,?,?,?,?,?) on conflict(member,source) do update set
        records=case when excluded.error is null or app_sources.scope!=excluded.scope then excluded.records else app_sources.records end,
        checked=case when excluded.error is null or app_sources.scope!=excluded.scope then excluded.checked else app_sources.checked end,
        scope=excluded.scope,attempt=excluded.attempt,error=excluded.error`,
        c.member,
        feed,
        scope,
        JSON.stringify(records),
        r.outcome === 'ok' ? now : null,
        now,
        r.outcome === 'ok' ? null : r.summary,
      )
    })()
    refreshes.set(key, run)
    try {
      await run
    } finally {
      refreshes.delete(key)
    }
  }
}
function artwork(tone: string) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 130"><rect width="240" height="130" fill="' +
    tone +
    '"/><circle cx="156" cy="42" r="22" fill="#ffdaa5"/><path d="M0 90 63 40 140 108 201 69 240 95V130H0" fill="#534654"/><path d="m0 113 91-31 61 29 88-19v38H0" fill="#362f42"/></svg>'
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
}
function enrichIssue(row: Row): Row {
  if (typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.source !== 'string') return row
  const {assessment, ...record} = row
  return {...record, presentation: presentIssue({ ...row, id: row.id, title: row.title, source: row.source, assessment })}
}
export function readModel(
  p: Pack,
  c: Principal,
  pkg: Package,
  thread: string,
  preview = false,
) {
  if (preview)
    return {
      records: pkg.id === 'issue-queue' ? pkg.fixtures.map(enrichIssue) : pkg.fixtures,
      status: ['Preview · fixture data'],
      jobs: [],
      tools: pkg.tools
        .filter((t) => t.visibility !== 'agent')
        .map((t) => t.name),
    }
  const records: Row[] = [],
    status: string[] = []
  const sources = new Set(allowedSources(p, c).map((s) => s.id)),
    exposed = new Set<string>()
  if (pkg.capabilities.includes('watches')) {
    access(p, c, 'github.watch')
    access(p, c, 'github.issues')
    exposed.add('github.issues')
    const packPaused = !!p.one('select paused from pack').paused
    const appJobs = p
      .rows(
        'select r.operation,r.task,t.state,a.name from app_requests r join tasks t on t.id=r.task join agents a on a.id=t.owner where r.app=? and r.thread=? order by r.at desc limit 100',
        pkg.id,
        thread,
      )
      .map((j) => { const op=JSON.parse(j.operation); return { ...j, subject: op.id, action: op.action } })
    for (const w of p.rows(
      `select w.*,a.name owner,(select t.state from github_watch_checks x join tasks t on t.id=x.task
          where x.watch=w.id and x.generation=w.generation and t.state in ('queued','running') limit 1) pollState,d.provider_id,d.policy,d.assist,d.attempt,d.minutes,m.consent,m.detail merge_detail,m.base merge_base,m.head merge_head from github_watches w join agents a on a.id=w.member left join watch_details d on d.watch=w.id left join watch_merge m on m.watch=w.id where w.status!='consolidated' order by w.checked desc`,
    )) {
      const baseline = JSON.parse(w.snapshot),
        resources = JSON.parse(w.resources)
      if (
        (baseline.kind !== 'pull_request' && !(pkg.watchItems === 'all' && baseline.kind === 'issue')) ||
        resources.some((id: string) => !sources.has(id))
      )
        continue
      for (const id of resources) exposed.add(id)
      const {snapshot:s,checked} = watchObservation(p,w,baseline)
      const completed = ['MERGED', 'CLOSED'].includes(s.state)
      const next = completed
        ? 'Complete'
        : w.status !== 'watching'
          ? w.status
          : w.error
            ? 'Check connection'
            : s.review === 'CHANGES_REQUESTED' ||
                ['FAILURE', 'ERROR', 'CANCELLED'].includes(s.ci) ||
                s.mergeable === 'CONFLICTING'
              ? 'Needs a decision'
              : s.ci === 'PENDING' || s.ci === 'EXPECTED'
                ? 'Waiting for CI'
                : s.review === 'APPROVED'
                  ? 'Review approved'
                  : s.review === 'REVIEW_REQUIRED'
                    ? 'Awaiting review'
                    : 'Review state unknown'
      const key = w.provider_id ? 'github:' + w.provider_id : 'watch:' + w.id
      const tasks = appJobs.filter((j) => j.subject === key)
      const feedback = p.rows('select e.id,f.detail,f.url,e.at from watch_events e join watch_feedback f on f.event=e.id left join watch_feedback_reads seen on seen.watch=f.watch and seen.thread=? where f.watch=? and e.id>coalesce(seen.event,0)',thread,w.id)[0]
      if (feedback && Number.isInteger(s.threads)) {
        feedback.detail = feedback.detail.split(' · ').filter((part:string) =>
          !/^\d+ unresolved review threads?$/.test(part) || part.startsWith(s.threads+' ')).join(' · ')
      }
      const care = careRecord(p,w.id)
      const heldSentinel = s.baseBranch ? pendingSentinelApproval(s.requiredChecks,s.head,s.baseBranch,s.reviewers?.Sentinel) : undefined
      const approvalKey = heldSentinel && approvalStamp(heldSentinel.url,heldSentinel.attempt ?? 1)
      const approvalEvents = approvalKey ? p.rows('select stamp from watch_events where watch=? and stamp in (?,?)',
        w.id,approvalKey,'declined:'+approvalKey) : []
      const workActivity = care?.root && w.thread === thread && pkg.capabilities.includes('tasks')
        ? p.rows(`select k.tool,k.outcome,coalesce(k.finished,k.at) at,step.action from kit_activity k left join watch_work_steps step on step.invocation=k.id
          where k.root=? and k.member=? and k.session=? and k.tool in ('github.issues','github.repository','github.pull_request','github.issue_update','github.watch')
          and not exists(select 1 from kit_disabled where tool=k.tool)
          and not exists(select 1 from kit_denials where member in (?,?) and resource=k.tool)
          order by k.at desc limit 5`,care.root,w.member,thread,w.member,c.member)
        : []
      const wait = care && w.status === 'watching' && !packPaused && managedPRWait(p,w,s)
      const presentation = care && carePresentation(care,w,s,packPaused,thread,workActivity[0])
      if (wait && presentation && ['following','decision','maintainer'].includes(presentation.group)) {
        const when = wait.retry_at && wait.retry_at > Date.now() ?
          ' at '+new Date(wait.retry_at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}) : ''
        presentation.summary = wait.reason+' · '+wait.signal+when
        presentation.waiting = !wait.decision
      }
      records.push({
        ...s,
        ...(care && {care:presentation,careNote:care.note}),
        ...(care && s.kind==='pull_request' && s.state==='OPEN' && w.status==='watching' && w.thread===thread && w.member===c.member && s.baseBranch &&
          {mergePolicy:{enabled:!!w.consent,draft:!!s.draft,base:s.baseBranch,detail:w.merge_head && w.merge_head!==s.head ? 'Checking merge conditions on the new commit' : w.merge_detail || (!w.consent && leftOpen(p,w)) || '',number:w.number,reviewers:s.reviewers,workflowApprovals:s.requiredChecks?.workflowApprovals,
            sentinelApprovalUrl:heldSentinel?.url, sentinelAttempt:heldSentinel?.attempt ?? 1,
            sentinelApprovalSent:approvalEvents.some(e=>e.stamp===approvalKey),
            sentinelApprovalDeclined:approvalEvents.some(e=>e.stamp==='declined:'+approvalKey),
            threadHandoffs:s.openThreads?.filter((t:Row)=>t.disposition==='access').map((t:Row)=>({path:t.path,url:t.url})),
            requiredCiMet:!!s.requiredChecks?.complete && s.requiredChecks.head===s.head && s.requiredChecks.base===s.baseBranch && requiredEntries(s.requiredChecks).every(requirementMet)}}),
        feedback: feedback?.detail && !(care && (feedback.url !== care.feedback ||
          (s.threads === 0 && feedback.url?.includes('#discussion_r')))) ? feedback : undefined,
        subscribed: !!p.rows('select 1 from watch_subscribers where watch=? and thread=?', w.id, thread).length,
        id: key,
        tasks,
        attempt: w.attempt,
        watchId: w.id,
        title: s.title,
        url: w.url,
        source: 'GitHub',
        revision: s.head || String(w.checked),
        repository: w.repository,
        number: w.number,
        watch: w.status,
        checked,
        pollState:w.pollState,
        nextCheck: w.next_at,
        error: w.error,
        owner: w.owner,
        member: w.member,
        next,
        coverage: s.coverage || 'Details not yet observed',
        events: [...workActivity.map(step=>({at:step.at,detail:careStep(step)+
          (['running','ok'].includes(step.outcome)?'':' · '+step.outcome)})),...p.rows(
          'select detail,at,task from watch_events where watch=? order by id desc limit 8',
          w.id,
        )].sort((a,b)=>b.at-a.at).slice(0,8),
        policy: w.policy,
        assist: !!w.assist,
        resources,
      })
    }
    status.push('Checks run while Wolfpack is open.')
  }
  for (const feed of ['github', 'sentry'] as const) {
    if (!pkg.capabilities.includes(feed)) continue
    const label = feed === 'github' ? 'GitHub' : 'Sentry'
    try {
      const scope = feedScope(p, c, feed),
        cache = p.rows(
          'select * from app_sources where member=? and source=? and scope=?',
          c.member,
          feed,
          scope,
        )[0]
      if (cache) {
        const items = JSON.parse(cache.records) as Row[]
        records.push(...(pkg.id === 'issue-queue' ? items.map(enrichIssue) : items))
        exposed.add(feeds[feed])
        status.push(
          label +
            (cache.error
              ? ' · ' + cache.error
              : ' · checked ' + new Date(cache.checked).toLocaleString()),
        )
      } else status.push(label + ' · refresh to load live issues')
    } catch (e) {
      status.push(label + ' · ' + (e as Error).message)
    }
  }
  const issues = records.filter((r) => r.source === 'GitHub' && !r.watchId),
    errors = records.filter((r) => r.source === 'Sentry')
  for (const row of issues)
    for (const error of errors) {
      const short = /^([A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)+)\s*·/.exec(error.title)?.[1]
      const exact =
        row.detail?.includes(error.url) ||
        error.detail?.includes(row.url) ||
        row.references?.some(
          (ref: string) =>
            ref === short ||
            ref.replace(/\/$/, '') === error.url.replace(/\/$/, ''),
        )
      const suggested =
        !exact && short
      if (exact || (suggested && row.detail?.match(/\b[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)+\b/g)?.includes(suggested))) {
        row.links.push({
          id: error.id,
          title: error.title,
          kind: exact ? 'Explicit' : 'Suggested',
        })
        error.links.push({
          id: row.id,
          title: row.title,
          kind: exact ? 'Explicit' : 'Suggested',
        })
      }
    }
  if (pkg.capabilities.includes('gallery')) {
    for (const f of p.rows(
      `select distinct json_extract(j.value,'$.hash') hash,json_extract(j.value,'$.name') name,json_extract(j.value,'$.type') mime from events e,json_each(e.body,'$.files') j where e.thread=? and e.kind='upload' and json_extract(j.value,'$.type') in ('image/png','image/jpeg','image/webp','image/gif') order by e.at desc limit 30`,
      thread,
    )) {
      const small = p.rows(
        'select bytes from chat_file_bytes where hash=? and length(bytes)<=24000',
        f.hash,
      )[0]
      records.push({
        id: 'asset:' + f.hash,
        revision: f.hash,
        title: f.name,
        source: 'Conversation upload',
        parent: null,
        ...(small && {
          image:
            'data:' +
            f.mime +
            ';base64,' +
            Buffer.from(small.bytes).toString('base64'),
        }),
      })
    }
    if (!records.some((r) => r.id.startsWith('asset:'))) {
      records.push(
        ...galleryFixtures.map((r) => ({ ...r, image: artwork(r.tone) })),
      )
      status.push(
        'Example assets · attach images in this chat to use your own.',
      )
    }
    status.push('Image editing provider unavailable.')
  }
  for (const r of records) for (const id of r.resources || []) exposed.add(id)
  recordAccess(p, c, exposed)
  const jobs = p
    .rows(
      'select r.operation,r.task,t.state from app_requests r join tasks t on t.id=r.task where r.app=? and r.thread=? order by r.at desc limit 12',
      pkg.id,
      thread,
    )
    .map((j) => ({ ...j, action: JSON.parse(j.operation).action }))
  return {
    records,
    status,
    jobs,
    tools: pkg.tools.filter((t) => t.visibility !== 'agent').map((t) => t.name),
  }
}
