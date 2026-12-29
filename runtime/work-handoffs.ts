// Handoffs store versioned pointers to shared evidence. Resolve them for the
// actual participants each time the brief is opened or supplied to a worker.
import { currentTelegramOwner } from './telegram-guest-access.ts'
import { chainBriefs, wordingDigest } from './lead-brief.ts'
import type { Pack } from './store.ts'
import type { Principal, Row } from './toolkit/contracts.ts'
import { KitError, scrub } from './toolkit/contracts.ts'
import { githubItemLink, sentryItemLink } from './toolkit/evidence-url.ts'
import { inheritAccess, recordAccess } from './toolkit/access.ts'
import { contextExpired, rememberSources, sourcesFor } from './source-context.ts'
import { indexedMemoryVersion, vaultCitation, sourcePathResources } from './toolkit/sources.ts'

export const workMigration = `
  CREATE TABLE IF NOT EXISTS work_handoffs(child TEXT PRIMARY KEY REFERENCES tasks,
    request TEXT NOT NULL REFERENCES events, question TEXT NOT NULL, checks TEXT NOT NULL, reply_checks TEXT NOT NULL DEFAULT '[]', answer TEXT REFERENCES events);
  CREATE TABLE IF NOT EXISTS work_outcomes(task TEXT PRIMARY KEY REFERENCES tasks, event TEXT NOT NULL UNIQUE REFERENCES events);
  CREATE INDEX IF NOT EXISTS activity_by_run ON kit_activity(run,at);
  CREATE INDEX IF NOT EXISTS segments_by_task ON segments(task);
  CREATE INDEX IF NOT EXISTS kit_version_origin ON kit_versions(origin);
  CREATE INDEX IF NOT EXISTS task_parent ON tasks(parent);
  PRAGMA user_version=35;`

const checkLabels = {
  'knowledge.search': 'Searched Pack knowledge',
  'source.read': 'Read a project source',
  'memory.search': 'Checked Pack memory',
  'github.issues': 'Read the filed issue',
  'sentry.issues': 'Read the Sentry issue',
}
type Check = { tool: keyof typeof checkLabels; refs: string[]; outcome: string; receipt?: string; revision?: string }
export type WorkEvidence = {
  id: string
  title: string
  revision: string
  excerpt?: string
  resources: string[]
}
export type WorkBrief = {
  question: string
  criteria: string
  attempts: string[]
  evidence: WorkEvidence[]
  telegramUpload?: { event: string; thread: string; task: string }
  attachedReply?: ConsultationReply | null
  contextReply?: ConsultationReply | null
}
type ConsultationReply = { id: string; text: string; segment: string; resources: string[]; readOnly?: boolean }

// Private work stays inside the Pack, so teammates may still receive it. Only wording about how to work, or about
// an agent's own material, counts. Any other use of "private" may be meant for one person and keeps the text from them.
const privateWork =
  /(?<=^|[.!?\n,;:]\s*|\b(?:and|then|to|please|also|you|must|should)\s+)(?:fix|repair|reproduce|test|retest|verify|investigate|debug|diagnose|triage|build|work|handle|review|run|rerun)\b[^.!?\n]{0,60}\bprivately\b|(?<!(?:['’]s|\bis|\bare|\bin|\bstay|\bkeep) (?:\w+ )?)(?<![\w/])private\s+(?:(?:working|test)\s+)?(?:notes?|notebooks?|findings?|evidence|screenshots?|repros?|repo(?:sitor(?:y|ies))?s?|branch(?:es)?|builds?|previews?|prs?|pull requests?|runners?|reruns?|routes?|paths?)\b(?!\s*:)|\brepo(?:sitory)?(?: is)? private\b|\b(?:safe|authorized)\s+private\s+(?:work|analysis)\b|\b(?:avoid|no|without|exclude|omit|remove|redact)\s+(?:(?:any|real|using)\s+)?private\s+(?:material|data|details?|information|content|message text)\b/giu
const onePerson =
  /\b(?:with|to|for|between|just|only)\s+(?:you|me|us)\b|\b(?:tell|told|telling|show\w*|send\w*|sent|giv\w+|gave|confid\w+)\s+you\b|\b(?:you|me|us|eyes|ears)\s+(?:only|alone)\b|\b(?:with|to|for)\s+@?[\p{L}\p{N}_-]+\s+(?:only|alone)\b|\b(?:not|never|without|don['’]?t|nobody|no one|except)\b[^.!?\n]{0,40}\b(?:team|teammates?|pack|others?|anyone|anybody|everyone|else|wol(?:f|ves)|agents?)\b|\b(?:anyone|anybody) else\b|\byour (?:eyes|ears)\b|\b(?:is|are|was|were|meant|intended)\s+(?:\w+\s+)?for\b|\b(?:stay|stays|remain|remains|belong|belongs|keep|keeps|kept|left|leave)\b[^.!?\n]{0,40}\b(?:with|to|between|among)\b|\bsay nothing\b|\bleave\b[^.!?\n]{0,40}\bout\b/iu
const markedPrivate = /(?<![\w/])private(?:ly)?\b(?!\/)/iu
// Asks to keep something in this chat without saying "private". "Keep updates in this chat" only says where to reply.
const staysHere =
  /\b(?:keep|leave|hold)\s+(?!(?:the |all |any |your |our )?(?:\w+ )?(?:updates?|repl(?:y|ies)|discussion|status|progress|reports?|answers?|questions?|follow-?ups?)\b)[^.!?\n]{1,50}?\s(?:within|inside|in|to)\s+(?:this|our)\s+(?:chat|conversation|thread|dm)\b|\b(?:stays?|remains?)\s+(?:here|(?:within|inside|in|between)\s+(?:this|our|us)\b)|\bbetween (?:you and me|me and you|the two of us|ourselves)\b|\b(?:do not|don['’]?t|never)\s+(?:repeat|forward|pass|relay|mention|disclose|reveal)\s+(?:this|it|that|these|those|them|any of (?:this|it)|the (?:findings|results|numbers|details))\s+(?:on\b|to (?:anyone|anybody|others?|the (?:team|pack|others?)|\p{Lu}))|\bfor your eyes\b|\bnot for (?:the (?:team|pack|others?)|anyone else|sharing)\b/iu
const limitedDistribution =
  /\b(?:exclusively|solely|strictly)\s+for\s+(?!(?:testing|review|verification|this|that|it|wolfpack|the (?:test|build|release))\b)[\p{L}@]|\b(?:no|not for|without|limit(?:ed)?|restrict(?:ed)?)\s+(?:any\s+)?(?:further\s+|wider\s+|onward\s+|broader\s+)?(?:distribution|circulation|dissemination|disclosure)\b|\b(?:do not|don['’]?t|never|must not|should not|shouldn['’]?t|not to be|avoid)\s+(?:be\s+)?(?:circulat|distribut|disseminat|divulg|leak|spread)\w*\s+(?:(?:this|it|that|these|those|them|any|anything|the (?:findings|results|numbers|details|notes?))\b|$|[.,;!])|\bnot to be (?:circulated|distributed|shared|disclosed|forwarded|passed on)\b|\bneed[- ]to[- ]know\b|\bunder wraps\b|\bon the (?:quiet|down ?low)\b|\bunder embargo\b/iu
export const keptFromTeam = (text: string) =>
  staysHere.test(text) ||
  limitedDistribution.test(text) || (markedPrivate.test(text) && (onePerson.test(text) || markedPrivate.test(text.replace(privateWork, ''))))

// Agents write "private preview" and "return it privately" about ordinary work, and Pack members share freely.
// So an agent's own words are held only when they say who may not see them. The owner's words keep the stricter rule.
const passedInConfidence =
  /\b(?:told|tells?|said|says|shared|mentioned|confided|disclosed|revealed|admitted)\b[^.!?\n]{0,60}\bprivate(?:ly)?\b|\b(?:is|are|was|were|stays?|remains?|keep|kept)\s+(?:\w+\s+)?private\b(?!\s+[\p{L}\d])|\bprivate(?:ly)?\s+(?:about|matter|conversation|message|remark)\b|(?:^|[.!?\n]\s*)private(?:ly)?\s*[:,]/iu
export const agentKeptFromTeam = (text: string) =>
  staysHere.test(text) ||
  limitedDistribution.test(text) ||
  (markedPrivate.test(text) && (onePerson.test(text) || passedInConfidence.test(text)))

// The sender can nominate its own published replies. Resolve them again for the
// recipient on delivery so hidden messages and revoked sources stay out of briefs.
export function consultationReplies(p: Pack, task: string, ids: string[], audience: string[]): ConsultationReply[] {
  if (!ids.length) return []
  const rows = p.rows(
    `select e.id,json_extract(e.body,'$.text') text,source.input,source.id task,s.id segment from tasks lead
     join active_threads h on h.id=lead.thread and h.peer is null
     join events request on request.task=lead.id and request.author='owner' and request.kind='text'
     join events e on e.id in (select value from json_each(?)) and e.thread=h.id
       and e.rowid<request.rowid and e.author=lead.owner and e.kind='text'
     join tasks source on source.id=e.task and source.owner=lead.owner and source.state='completed'
     join segments s on s.id=json_extract(e.body,'$.segment') and s.task=source.id and s.thread=h.id
     join conversation_roots_view origin on origin.id=source.root
     join conversation_roots_view current on current.id=lead.root and current.context=origin.context
     where lead.id=? and json_extract(request.body,'$.text')=lead.input
       and json_extract(e.body,'$.forwardedFrom') is null and json_extract(e.body,'$.verbatim') is null
       and coalesce(json_extract(s.manifest,'$.heldMessage'),0)=0 and coalesce(json_extract(s.manifest,'$.chiefDeckReview'),0)=0
       and e.rowid > (select boundary from private_revisions where member=lead.owner order by rowid desc limit 1)
       and not exists(select 1 from hidden_messages where event=e.id)
       and not expired_task(source.id)
     order by e.rowid`,
    JSON.stringify(ids), task,
  )
  const results = p.rows(`select e.id,json_extract(e.body,'$.text') text,child.input,child.id task,s.id segment,
    child.owner author,step.read_only readOnly
    from work_handoffs w join tasks child on child.id=w.child
    left join consultations c on c.child=child.id
    join events e on e.id=w.answer and e.task=child.id and e.author=child.owner and e.kind='text'
    join segments s on s.id=(select id from segments where task=child.id and thread=child.thread order by rowid desc limit 1)
    left join consultation_steps step on step.child=child.id
    where ((c.continuation=? and c.answer=w.answer and c.unavailable is null and child.state='completed') or
        (c.child is null and child.parent=? and child.state in ('review_pending','completed')))
      and e.id in (select value from json_each(?))
      and json_extract(e.body,'$.verbatim') is null
      and coalesce(json_extract(s.manifest,'$.heldMessage'),0)=0 and coalesce(json_extract(s.manifest,'$.chiefDeckReview'),0)=0
      and not exists(select 1 from hidden_messages where event=e.id)
      and not expired_task(child.id)
    order by e.rowid`, task, task, JSON.stringify(ids))
  const confidential = /\b(?:confidential|between us|off the record|do not share|don['’]t share|secret)\b/i
  const askedByOwner = (source: string, input: string) =>
    p.rows("select 1 from events where task=? and author='owner' and kind='text' and json_extract(body,'$.text')=? limit 1", source, input).length > 0
  return [...rows,...results].flatMap(({ id, text, input, task: source, segment, author, readOnly }) => {
    if (!text || [input, text].some((part) => confidential.test(part)) || scrub(text) !== text) return []
    // A lead's request for confidence holds for the answer and for every answer below it.
    const briefs = chainBriefs(p, source)
    if (briefs.some((brief) => brief.confidential || (brief.note && (confidential.test(brief.note) || agentKeptFromTeam(brief.note))))) return []
    if (agentKeptFromTeam(text) || (askedByOwner(source, input) ? keptFromTeam : agentKeptFromTeam)(input)) return []
    const resources = p.rows('select distinct resource from kit_exposure where context=?', segment).map(r => String(r.resource))
    if (author) resources.push('team.consult')
    return permitsSharedEvidence(p, author ? [...audience,author] : audience, resources) ? [{ id, text, segment, resources, readOnly:!!readOnly }] : []
  })
}
// A saved message is stored with the teammate who holds it, so its sources must be ones that teammate may see.
export function checkHeldMessageSources(p: Pack, task: Row, context: string) {
  const recipient = String(p.one('select recipient from message_handoffs where task=? and child is null', task.id).recipient)
  const resources = p
    .rows('select distinct resource from kit_exposure where context=?', context)
    .map((row) => String(row.resource))
  if (!permitsSharedEvidence(p, [String(task.owner), recipient], resources))
    throw Error('This message draws on something that teammate can’t see. Leave it with someone else, or send the exact words to pass on.')
}
// Lacking a test or edit tool stops a teammate from running it, not from seeing what it showed.
const actionTools = JSON.stringify(['desktop.verify', 'browser.verify', 'workspace.edit', 'workspace.push'])

export function permitsSharedEvidence(p: Pack, audience: string[], resources: string[]) {
  const keys = JSON.stringify(resources)
  return !p.rows(
    `select 1 from kit_disabled where tool in(select value from json_each(?))
    union all select 1 from kit_denials where member in(select value from json_each(?)) and resource in(select value from json_each(?))
      and resource not in(select value from json_each(?))
    union all select 1 from kit_sources where kind='disk' and owner is not null and id in(select value from json_each(?))
    union all select 1 from removed_members where member in(select value from json_each(?)) limit 1`,
    keys,
    JSON.stringify(audience),
    keys,
    actionTools,
    keys,
    JSON.stringify(audience),
  ).length
}

// Older GitHub lookups tracked mount access on the producing segment instead
// of the individual invocation.
function issueResources(p: Pack, call: Row, audience: string[]) {
  const scoped = p.rows('select resource from kit_exposure where context=?', call.id)
  const context = scoped.length ? call.id : call.run
  if (contextExpired(p, context)) return
  const mounts = scoped.length ? scoped : p.rows(
    "select x.resource from kit_exposure x join kit_sources s on x.resource=s.id where x.context=? and s.kind='disk'", context)
  const disks = mounts.map(r => String(r.resource)).filter(r => r !== 'github.issues')
  if (disks.some(id => !p.rows("select 1 from kit_sources where id=? and kind='disk' and owner is null",id).length)) return
  const resources = ['github.issues', ...disks]
  if (permitsSharedEvidence(p, audience, resources)) return resources
}

export class MissingIssueLookup extends KitError {
  readonly lookup: {number:number,expectedRepository:string}
  constructor(number:number,repo:string) {
    super('failed','Use github.issues to read the selected issue with shared Pack access, then retry team.consult with its canonical URL in issueTarget.')
    this.lookup={number,expectedRepository:repo}
  }
}

export function implementationIssue(p: Pack, task: Row, member: string, target?: string, receipt?: string): Check | undefined {
  const calls = p.rows(
    `select a.id,a.run,pr.refs from segments s join kit_activity a on a.run=s.id and a.session=s.thread
     join kit_provenance pr on pr.invocation=a.id where s.task=? and a.member=? and a.root=?
     and a.actor='agent' and a.tool='github.issues' and a.outcome='ok' and (? is null or a.id=?) order by a.rowid desc`,
    task.id, task.owner, task.root, receipt ?? null, receipt ?? null)
  if (!target && !calls.length) return // A replyId can also designate a real chat reply.
  const selected = githubItemLink(target)
  let observed=false
  const targets = new Map<string, string>()
  for (const call of calls) {
    const matches = (JSON.parse(call.refs) as string[]).map(githubItemLink)
      .filter(item => item?.kind === 'Issue' && (!target || selected?.url === item.url))
    if (matches.length) observed=true
    if (matches.length && issueResources(p, call, [task.owner, member]))
      for (const item of matches) if (item && !targets.has(item.url)) targets.set(item.url, call.id)
  }
  if (observed && targets.size===0) {
    if (!permitsSharedEvidence(p,[task.owner,member],['github.issues']))
      throw new KitError('denied','The lead and recipient both need the github.issues grant to share this issue.')
    throw new KitError('denied','This issue receipt depends on a private, changed or revoked source. Use a fresh lookup from a source shared with the recipient.')
  }
  if (selected?.kind==='Issue' && !observed && !receipt) throw new MissingIssueLookup(selected.number,selected.repo)
  if (targets.size !== 1)
    throw new KitError('failed', 'Use github.issues to read the selected issue with shared Pack access, then retry team.consult with its canonical URL in issueTarget.')
  const [[url, id]] = targets
  return {tool:'github.issues', refs:[url], outcome:'ok', receipt:id}
}
// Only auto-read a missing recommendation target when this task just
// filed it. The fresh github.issues receipt still has to pass both grants.
export function recommendationIssue(p: Pack, task: Row, member: string, url: string) {
  try {
    return implementationIssue(p, task, member, url)
  } catch (error) {
    if (!(error instanceof MissingIssueLookup)) throw error
    const filed = p.rows(
      `select 1 from segments s join kit_activity a on a.run=s.id and a.session=s.thread
       join kit_provenance pr on pr.invocation=a.id join json_each(pr.refs) ref
       where s.task=? and a.member=? and a.root=? and a.actor='agent'
       and a.tool='github.create_issue' and a.outcome='ok' and lower(ref.value)=? limit 1`,
      task.id, task.owner, task.root, url)
    if (filed.length && permitsSharedEvidence(p, [task.owner, member], ['github.issues'])) throw error
    throw new KitError('denied','Quote the issue from the owner’s request or read it with github.issues using shared access.', undefined, 'topic-not-shared')
  }
}

function resolveEvidence(
  p: Pack,
  ref: string,
  tool: string,
  audience: string[],
): WorkEvidence | undefined {
  const memory = /^memory\/([\w-]+)@(\d+)$/.exec(ref)
  if (memory) {
    const resources = [
      tool,
      'memory.search',
      'memory/' + memory[1],
      ...p
        .rows("select id from kit_sources where kind='memory'")
        .map((s) => s.id),
    ]
    if (!permitsSharedEvidence(p, audience, resources)) return
    const m = p.rows(
      `select v.title,substr(v.body,1,300) excerpt from kit_memory m join kit_versions v
      on v.memory=m.id and v.version=m.head where m.id=? and m.head=? and m.visibility='shared' and v.state='active'`,
      memory[1],
      Number(memory[2]),
    )[0]
    if (m)
      return {
        id: 'memory/' + memory[1],
        title: m.title,
        excerpt: m.excerpt,
        revision: memory[2],
        resources,
      }
    return
  }
  const note = /^vault\/([\w-]+)@([\w-]+)$/.exec(ref)
  if (note) {
    const resources = [tool, 'knowledge.search', 'vault']
    if (!permitsSharedEvidence(p, audience, resources)) return
    const n = p.rows(
      `select d.name from knowledge_docs d where d.id=? and d.head=? and d.active=1`,
      note[1],
      note[2],
    )[0]
    if (n)
      return {
        id: 'note/' + note[1],
        title: n.name,
        revision: note[2],
        resources,
      }
    return
  }
  const file = /^([^/]+)\/(.+)#([a-f0-9]{64})(?:@(\d+))?$/.exec(ref)
  if (!file) return
  const [, source, path, hash, pinned] = file
  const s = p.rows(
    "select * from kit_sources where id=? and owner is null and state in ('ready','degraded','indexing')",
    source,
  )[0]
  if (!s) return
  const resources = [tool, 'source.read', ...sourcePathResources(p,s,path)]
  if (!permitsSharedEvidence(p,audience,resources)) return
  if (s.kind === 'memory') {
    const version = indexedMemoryVersion(p, path, hash)
    if (!version || (pinned && Number(pinned) !== version)) return
    const current = resolveEvidence(
      p,
      'memory/' + path + '@' + version,
      tool,
      audience,
    )
    if (current)
      return {
        ...current,
        resources: [...new Set([...current.resources, ...resources])],
      }
    return
  }
  if (s?.kind === 'vault') {
    try {
      const n = vaultCitation(p, path, hash)
      return resolveEvidence(
        p,
        'vault/' + n.id + '@' + n.version,
        tool,
        audience,
      )
    } catch {
      return
    }
  }
  if (
    s?.kind === 'disk' &&
    p.rows(
      'select 1 from kit_files where source=? and path=? and hash=?',
      source,
      path,
      hash,
    ).length
  )
    return {
      id: 'file/' + source + '/' + path,
      title: path,
      revision: hash,
      resources,
    }
}
function capturePullRequest(p: Pack, parent: Row, audience: string[]): Check | undefined {
  if (!p.rows(`select 1 from events where task=? and author='owner' and kind='text'
    and json_extract(body,'$.text')=?`, parent.id, parent.input).length) return
  const urls = String(parent.input).match(/https:\/\/github\.com\/[^\s<>()"'`]+/gi) ?? []
  const links = urls.map(url => url.replace(/[.,!?;:]+$/, ''))
    .map(url => ({ url, item: githubItemLink(url) }))
  const targets = p.rows('select url,head from consultation_pr_targets where task=? and home_repo=1', parent.id)
    .filter(target => links.some(link => link.item?.url === target.url))
  if (targets.length !== 1) return
  const { url, head } = targets[0]
  const calls = p.rows(`select a.id,a.run,pr.refs from segments s join kit_activity a on a.run=s.id and a.session=s.thread
    join kit_provenance pr on pr.invocation=a.id where s.task=? and a.member=? and a.root=?
    and a.actor='agent' and a.tool='github.issues' and a.outcome='ok' order by a.rowid desc`,
    parent.id, parent.owner, parent.root)
  const receipt = calls.find(call => (JSON.parse(call.refs) as string[]).some(ref => githubItemLink(ref)?.url === url)
    && issueResources(p, call, audience))
  if (!receipt) return
  const comments = [...new Set(links
    .filter(link => link.item?.url === url && link.url.includes('#'))
    .map(link => link.url))]
  return { tool: 'github.issues', refs: [url, ...comments], outcome: 'ok', receipt: receipt.id, revision: head }
}

// Use only an issue returned by this lead's successful scoped Sentry read.
export function sentryHandoffIssue(p: Pack, parent: Row, recipient: string, value: string): Check {
  const issue = sentryItemLink(value)
  const audience = [parent.owner, recipient]
  if (!permitsSharedEvidence(p, audience, ['sentry.issues']))
    throw new KitError('denied', 'The lead and specialist both need access to the Pack’s Sentry reader.', 'grant')
  const call = issue && p.rows(`select a.id,a.run,i.revision from segments s
    join kit_activity a on a.run=s.id and a.session=s.thread
    join kit_provenance pr on pr.invocation=a.id
    join kit_integrations i on i.tool=a.tool
    where s.task=? and a.member=? and a.root=? and a.actor='agent' and a.tool='sentry.issues'
      and a.outcome='ok' and a.config=(select revision from kit_settings)
      and exists(select 1 from json_each(pr.refs) where rtrim(value,'/')=?)
    order by a.rowid desc`, parent.id,parent.owner,parent.root,issue.url)
      .find(row => !contextExpired(p,row.id) && !contextExpired(p,row.run))
  if (!call || !issue)
    throw new KitError('failed', 'Read the exact issue with sentry.issues in this assignment, then pass the returned URL as sentryIssue.')
  return {tool:'sentry.issues',refs:[issue.url],outcome:'ok',receipt:call.id,revision:call.revision}
}

function captureChecks(p: Pack, parent: Row, recipient: string): Check[] {
  const audience = [parent.owner, recipient]
  const checks: Check[] = []
  for (const call of p.rows(
    `select a.tool,a.outcome,a.run,a.id,pr.refs from segments s join kit_activity a on a.run=s.id
    join kit_provenance pr on pr.invocation=a.id where s.task=? and a.member=? and a.actor='agent'
    and a.tool in ('knowledge.search','memory.search','source.read') order by a.at desc,a.rowid desc limit 12`,
    parent.id,
    parent.owner,
  )) {
    if (contextExpired(p,call.run) || contextExpired(p,call.id) || !permitsSharedEvidence(p, audience, [call.tool])) continue
    const original = JSON.parse(call.refs) as string[]
    const refs = original
      .flatMap((ref) => {
        const e = resolveEvidence(p, ref, call.tool, audience)
        if (!e) return []
        return [
          e.id.startsWith('note/')
            ? 'vault/' + e.id.slice(5) + '@' + e.revision
            : e.id.startsWith('memory/') && !ref.startsWith('memory/')
              ? ref + '@' + e.revision
              : ref,
        ]
      })
      .slice(0, 6)
    if (original.length && !refs.length) continue
    checks.push({ tool: call.tool, refs, outcome: call.outcome })
  }
  checks.reverse()
  const pull = capturePullRequest(p, parent, audience)
  if (pull) checks.push(pull)
  return checks
}
export function captureHandoff(
  p: Pack,
  child: string,
  parent: Row,
  recipient: string,
  request: string,
) {
  p.run(
    'insert into work_handoffs(child,request,question,checks) select id,?,input,? from tasks where id=?',
    request,
    JSON.stringify(captureChecks(p, parent, recipient)),
    child,
  )
}
export function recordWorkReply(p: Pack, t: Row, envelope: Row, event: string) {
  if (
    !p.rows(
      `select 1 from work_handoffs w join outbox q on q.id=?
    where w.child=? and w.answer is null and json_extract(q.body,'$.kind')='question'
    and json_extract(q.body,'$.task')=w.child and json_extract(q.body,'$.from')=? and json_extract(q.body,'$.to')=?`,
      envelope.parent,
      t.id,
      envelope.to,
      envelope.from,
    ).length
  )
    return
  p.run(
    'update work_handoffs set answer=?,reply_checks=? where child=?',
    event,
    JSON.stringify(captureChecks(p, t, envelope.to)),
    t.id,
  )
}
// A direct teammate may read the file on the original request, never the surrounding inbox.
// Pin the immutable upload metadata (including the file hashes) and recheck the owner binding on use.
export function telegramRequestUpload(p: Pack, request: string, root: string, member: string) {
  const row = p.rows(
    `select u.id event,u.body,u.thread,u.task,c.source,c.repository,c.member from events e
     join tasks t on t.id=e.task and t.thread=e.thread
     join active_threads h on h.id=e.thread and h.owner=t.owner
     join telegram_owner_chats c on c.thread=h.id and c.member=t.owner
     join events u on u.thread=e.thread and u.task=e.task and u.author='owner' and u.kind='upload'
       and json_extract(u.body,'$.captionEvent')=e.id and json_type(u.body,'$.telegram')='object'
     where e.id=? and e.kind='text' and e.author='owner' and t.parent is null and t.root=? and t.owner=?
       and not expired_task(t.id) and not exists(select 1 from hidden_messages where event in (e.id,u.id))`,
    request, root, member,
  )[0]
  if (!row || !currentTelegramOwner(p, {source:row.source,repository:row.repository,member:row.member})) return
  return {event:row.event,thread:row.thread,task:row.task,revision:wordingDigest(row.body)}
}

export function workBrief(
  p: Pack,
  child: string,
  viewer?: string,
  includeReply = false,
): WorkBrief | undefined {
  const h = p.rows(
    `select w.checks,w.reply_checks,w.request,t.root,
    (select json_extract(n.body,'$.telegramUpload') from events n where n.task=w.child
      and n.author='system' and n.kind='lead_note' and json_type(n.body,'$.telegramUpload')='object' limit 1) upload,
    attachment.reply_event,attachment.context_event,lead.id leadTask,exists(select 1 from goal_consultations g where g.child=w.child) consulted,w.question,t.criteria,t.owner recipient,lead.owner sender from work_handoffs w
    join tasks t on t.id=w.child join active_threads pair on pair.id=t.thread join tasks lead on lead.id=t.parent
    left join consultation_attachments attachment on attachment.child=w.child where w.child=?`,
    child,
  )[0]
  if (!h) return
  const audience = [h.sender, h.recipient, ...(viewer ? [viewer] : [])]
  if (h.consulted && !permitsSharedEvidence(p, audience, ['team.consult'])) return
  let telegramUpload: WorkBrief['telegramUpload']
  if (h.consulted && h.upload && !viewer && !includeReply) {
    const pin = JSON.parse(h.upload)
    const source = telegramRequestUpload(p,h.request,h.root,h.sender)
    if (!source || pin.event!==source.event || pin.revision!==source.revision) return
    telegramUpload = {event:source.event,thread:source.thread,task:source.task}
  }
  const attempts = new Set<string>(),
    evidence = new Map<string, WorkEvidence>()
  const checks: Check[] = JSON.parse(h.checks)
  if (includeReply) checks.push(...JSON.parse(h.reply_checks))
  for (const c of checks) {
    if (c.tool === 'sentry.issues') {
      const issue = sentryItemLink(c.refs[0])
      if (!issue || !c.receipt || !c.revision || !permitsSharedEvidence(p,audience,['sentry.issues'])) continue
      const call = p.rows(`select a.run from kit_activity a join kit_integrations i
        on i.tool=a.tool and i.revision=? where a.id=? and a.tool='sentry.issues' and a.outcome='ok'`,
        c.revision,c.receipt)[0]
      if (!call || contextExpired(p,c.receipt) || contextExpired(p,call.run)) continue
      evidence.set(issue.url,{id:issue.url,title:'Sentry issue '+issue.id,revision:c.revision,
        excerpt:issue.url,resources:['sentry.issues']})
      attempts.add(checkLabels[c.tool])
      continue
    }
    if (c.tool === 'github.issues') {
      const call = p.rows('select id,run from kit_activity where id=?', c.receipt ?? '')[0]
      const item = githubItemLink(c.refs[0])
      const resources = call && issueResources(p, call, audience)
      if (c.revision) {
        if (!resources || item?.kind !== 'PR' || !/^[a-f0-9]{40}$/.test(c.revision)) continue
        const proof = c.refs.slice(1).filter(ref => ref.includes('#') && githubItemLink(ref)?.url === item.url)
        evidence.set(item.url, {
          id: item.url,
          title: item.repo + ' PR #' + item.number,
          revision: c.revision,
          excerpt: [item.url, ...proof].join('\n'),
          resources,
        })
        attempts.add('Read the pull request')
        continue
      }
      if (!resources || item?.kind !== 'Issue') return
      evidence.set(item.url, {id:item.url, title:item.repo+' #'+item.number, revision:String(item.number), excerpt:item.url, resources})
      attempts.add(checkLabels[c.tool])
      continue
    }
    const refs = c.refs
      .map((ref) => resolveEvidence(p, ref, c.tool, audience))
      .filter((e) => e !== undefined)
    if (!permitsSharedEvidence(p, audience, [c.tool]) || (c.refs.length && !refs.length))
      continue
    attempts.add(
      checkLabels[c.tool] + (c.outcome === 'ok' ? '' : ' · ' + c.outcome),
    )
    for (const e of refs) if (evidence.size < 6) evidence.set(e.id, e)
  }
  const replies = consultationReplies(p, h.leadTask, [h.reply_event, h.context_event].filter(Boolean), audience)
  return {
    question: h.question,
    ...(telegramUpload && {telegramUpload}),
    criteria: h.criteria,
    attempts: [...attempts],
    evidence: [...evidence.values()],
    ...(h.reply_event && { attachedReply: replies.find(reply => reply.id === h.reply_event) ?? null }),
    ...(h.context_event && { contextReply: replies.find(reply => reply.id === h.context_event) ?? null }),
  }
}
export function recordBriefAccess(
  p: Pack,
  principal: Principal,
  brief: WorkBrief,
) {
  recordAccess(
    p,
    principal,
    new Set(
      brief.evidence.flatMap((e) =>
        e.id.startsWith('memory/')
          ? [...e.resources, 'directory-' + e.id]
          : e.resources,
      ),
    ),
  )
  rememberSources(
    p,
    principal.run,
    brief.evidence
      .filter((e) => e.id.startsWith('note/'))
      .map((e) => ({ id: e.id.slice(5), version: e.revision, name: e.title })),
  )
  for (const reply of [brief.attachedReply, brief.contextReply]) {
    if (!reply) continue
    inheritAccess(p, principal.run, [], [reply.segment])
    recordAccess(p, principal, new Set(reply.resources))
    rememberSources(p, principal.run, sourcesFor(p, { contexts: [reply.segment] }))
  }
}
function publicReply(reply: ConsultationReply | null) {
  return reply && { id: reply.id, text: reply.text }
}
export function publicBrief(brief: WorkBrief) {
  const { attachedReply, contextReply, telegramUpload: _privateUpload, ...rest } = brief
  return {
    ...rest,
    ...(attachedReply !== undefined && { attachedReply: publicReply(attachedReply) }),
    ...(contextReply !== undefined && { contextReply: publicReply(contextReply) }),
    evidence: brief.evidence.map(({ resources, ...source }) => source),
  }
}
export function handoffPrompt(brief: WorkBrief) {
  const { evidence, attachedReply, contextReply } = publicBrief(brief)
  return JSON.stringify({
    usefulResult: brief.criteria,
    alreadyChecked: brief.attempts,
    sharedEvidence: evidence,
    ...(attachedReply !== undefined && { attachedReply: attachedReply ?? 'Unavailable' }),
    ...(contextReply !== undefined && { contextReply: contextReply ?? 'Unavailable' }),
  })
}
