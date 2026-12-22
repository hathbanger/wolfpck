import { realpathSync, statSync } from 'node:fs'
import { conversationHasUnconfirmedEffects } from '../conversation-work.ts'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { mountedRoot, allowedSources, missingMount, replacedMount, SourceMountUnavailable } from './sources.ts'
import { KitError, type Principal, type Row } from './contracts.ts'

const mount = (p: Pack) => p.rows(`select s.* from kit_homebase_index h join kit_sources s on s.id=h.source
  where h.id=1 and h.excluded=0 and h.path=? and s.location=h.path and s.owner is null and s.kind='disk' and s.state='ready'`,
  storedWorkspace(p).homebase)[0]

export function legacySourceCards(p: Pack) {
  const s = mount(p)
  if (!s) return { identity: '', cards: [] }
  const identity = JSON.stringify([s.id, s.location, s.device, s.inode])
  // Historical question text is a display filter, not evidence of source identity.
  // Only an explicit owner selection can associate these exact cards with the mount.
  const cards = p.rows(`select c.id,c.version,c.task,t.owner,t.root,t.thread,
      json_extract(c.scope,'$.question') question
    from cards c join tasks t on t.id=c.task join roots r on r.id=t.root join active_threads h on h.id=t.thread
    where c.state='pending' and c.kind='input' and t.state='waiting_for_input' and r.cancelled=0
    and json_extract(c.scope,'$.assignmentQuestion')=1
    and not exists(select 1 from cards x where x.task=t.id and x.id!=c.id and x.state='pending')
    and not exists(select 1 from task_event_waits x where x.task=t.id and x.event is null)
    and not exists(select 1 from team_message_batches b where b.task=t.id)
    order by c.rowid`).filter(c => {
    const question = String(c.question ?? '')
    const source = /toolkit|homebase|workspace source/i.test(question)
    const approval = /re.?approv|re.?authoriz/i.test(question)
      || /\bapprove\b[^.!?\n]*\breplacement\b[^.!?\n]*\bmount\b/i.test(question)
    return source && approval
  })
  return { identity, cards }
}

export const sourceContinuation = 'The approved Toolkit homebase is ready again. Continue from the existing checkpoint. Recheck access and observe the destination before attempting any external effect.'

export function canWakeSourceTask(p: Pack, root: string, source: string, tool: string, audience: string[]) {
  const members = JSON.stringify(audience)
  return !conversationHasUnconfirmedEffects(p, root) && !p.rows(`select 1 from kit_disabled where tool=?
    union all select 1 from kit_denials where resource in (?,?) and member in (select value from json_each(?))
    union all select 1 from json_each(?) m where not exists(select 1 from active_agents a where a.id=m.value)`,
    tool, source, tool, members, members).length
}

// Only a host-observed read failure may register a typed wait. The agent's
// invocation ID is checked against its own current task and segment.
export function recordSourceFailure(p: Pack, c: Principal, key: string, tool: string, error: unknown) {
  if (c.actor !== 'agent' || !(error instanceof SourceMountUnavailable) ||
      !['source.read','knowledge.search','code.inspect','docs.lookup','computer.run','workspace.edit'].includes(tool)) return false
  const s = error.source
  if (!allowedSources(p,c).some(x => x.id===s.id && x.location===s.location && x.device===s.device && x.inode===s.inode)) return false
  return !!p.run(`insert or ignore into kit_source_failures
    select ?, t.id, ?, ?, ?, ?, ?, ? from tasks t join segments g on g.task=t.id
    join kit_homebase_index h on h.source=? and h.path=? and h.excluded=0
    where g.id=? and t.thread=? and t.owner=? and t.root=? and t.state='running' and h.path=?`,
    key,s.id,s.location,s.device,s.inode,tool,JSON.stringify(c.audience),s.id,s.location,c.run,c.session,c.member,c.root,storedWorkspace(p).homebase).changes
}

// The owner sees one question about an unavailable homebase. Every other task
// blocked by it waits for the same recovery.
export function sharedSourceBlocker(p: Pack, task: Row, c: Principal, question: string) {
  if (!/toolkit|homebase|checkout|\bmount\b|workspace source/i.test(question) || !/approv|authori[sz]|restore|replacement/i.test(question)) return
  const failure = p.rows(`select f.invocation,f.source from kit_source_failures f join kit_activity a on a.id=f.invocation
    join kit_sources s on s.id=f.source where f.task=? and a.run=? and a.outcome='stale' and s.issue in (?,?) order by a.rowid desc limit 1`,
    task.id, c.run, replacedMount, missingMount)[0]
  if (!failure) return
  const asked = p.rows(`select 1 from cards k join tasks t on t.id=k.task join roots r on r.id=t.root
    join kit_source_failures f on f.invocation=json_extract(k.scope,'$.sourceBlocker')
    where k.state='pending' and t.state='waiting_for_input' and r.cancelled=0 and f.source=? limit 1`, failure.source).length > 0
  return { token: String(failure.invocation), asked }
}

export const tagSourceCard = (p: Pack, card: string, token: string) =>
  p.run("update cards set scope=json_set(scope,'$.sourceBlocker',?) where id=?", token, card)

export function holdForSource(p: Pack, task: Row, c: Principal, token: string) {
  const f = p.rows(`select f.source from kit_source_failures f join kit_activity a on a.id=f.invocation
    where f.invocation=? and f.task=? and a.run=? and a.outcome='stale'`,token,task.id,c.run)[0]
  if (!f || !allowedSources(p,c).some(s=>s.id===f.source) ||
      p.rows("select 1 from cards where task=? and state='pending' union all select 1 from task_event_waits where task=? and event is null",task.id,task.id).length)
    throw new KitError('stale','No current homebase wait can be linked to that failed read.')
  p.finish(task,'queued')
  p.waitForTaskEvent(task.id,token)
  return { waitingForSource: true }
}

export async function recoverSourceWaits(p: Pack, audience: (task: string) => string[]) {
  const s = mount(p)
  if (!s) return 0
  for (const card of p.rows(`select k.id,k.task,f.invocation from cards k join tasks t on t.id=k.task join roots r on r.id=t.root
    join kit_source_failures f on f.invocation=json_extract(k.scope,'$.sourceBlocker') and f.task=t.id
    where k.state='pending' and t.state='waiting_for_input' and r.cancelled=0 and f.source=? and f.path=? and f.inode=?`, s.id, s.location, s.inode))
    p.tx(() => {
      p.run("update cards set state='cancelled' where id=? and state='pending'", card.id)
      p.run("update tasks set state='queued' where id=? and state='waiting_for_input'", card.task)
      p.waitForTaskEvent(card.task, card.invocation)
    })
  const waits = p.rows(`select f.*,t.root from kit_source_failures f
    join task_event_waits w on w.token=f.invocation and w.task=f.task and w.event is null
    join tasks t on t.id=f.task join roots r on r.id=t.root join active_threads h on h.id=t.thread
    where f.source=? and f.path=? and f.inode=? and t.state='waiting_for_event' and r.cancelled=0`,s.id,s.location,s.inode)
  if (!waits.length) return 0
  try { await mountedRoot(p,s) } catch { return 0 }
  return p.tx(() => {
    const current = mount(p)
    if (!current || current.id!==s.id || current.location!==s.location || current.device!==s.device || current.inode!==s.inode) return 0
    try {
      if (realpathSync(s.location)!==s.location) return 0
      const stat=statSync(s.location)
      if (!stat.isDirectory() || stat.dev!==s.device || stat.ino!==s.inode) return 0
    } catch { return 0 }
    let recovered=0
    for (const w of waits) {
      if (!p.rows(`select 1 from task_event_waits e join tasks t on t.id=e.task join roots r on r.id=t.root
        where e.token=? and e.event is null and t.state='waiting_for_event' and r.cancelled=0
        and not exists(select 1 from cards where task=t.id and state='pending')`,w.invocation).length) continue
      if (w.device!==s.device && !p.rows(`select 1 from kit_receipts r join kit_jobs j on j.id=json_extract(r.result,'$.job')
        where r.member='owner' and r.session='toolkit' and r.root=? and r.kind='toolkit.homebase.reapprove'
        and j.source=r.root and j.state='completed' and json_extract(r.result,'$.path')=?
        and json_extract(r.result,'$.inode')=? and json_extract(r.result,'$.previousDevice')=? and json_extract(r.result,'$.device')=?`,s.id,s.location,s.inode,w.device,s.device).length) continue
      if (!canWakeSourceTask(p,w.root,s.id,w.tool,[...new Set<string>([...JSON.parse(w.audience),...audience(w.task)])])) continue
      p.continueTaskFromEvent(w.task,w.invocation,sourceContinuation,'system')
      recovered++
    }
    return recovered
  })
}

export async function recoverLegacySourceCards(p: Pack, selection: { identity: string; cards: string[] }, audience: (task: string) => string[]) {
  const s = mount(p)
  if (!s) throw Error('The configured homebase is not ready.')
  await mountedRoot(p,s)
  const reviewed = new Set(selection.cards)
  return p.tx(() => {
    const preview = legacySourceCards(p)
    if (selection.identity !== preview.identity || preview.identity !== JSON.stringify([s.id,s.location,s.device,s.inode]))
      throw Error('Homebase identity changed. Review the current source and cards.')
    const stat = statSync(s.location)
    if (realpathSync(s.location) !== s.location || !stat.isDirectory() || stat.dev !== s.device || stat.ino !== s.inode)
      throw Error('The approved homebase identity changed.')
    let recovered = 0
    for (const card of preview.cards) {
      if (!reviewed.has(`${card.id}:${card.version}`) ||
          !canWakeSourceTask(p,card.root,s.id,'source.read',audience(card.task))) continue
      p.run("update cards set state='cancelled' where id=? and version=? and state='pending'", card.id, card.version)
      p.run("update tasks set state='queued' where id=? and state='waiting_for_input'", card.task)
      p.waitForTaskEvent(card.task, card.id)
      p.continueTaskFromEvent(card.task, card.id, sourceContinuation, 'system')
      recovered++
    }
    return { recovered, skipped: reviewed.size - recovered }
  })
}
