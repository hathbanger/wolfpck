import { beingChecked } from './answerable.ts'
import { z } from 'zod'
import { conversationHasUnconfirmedEffects, settleClearedConversationWork } from './conversation-work.ts'
import { taskExpired } from './source-context.ts'
import { githubLinkStates } from './github-link-states.ts'
import { alreadyRechecked, pullSources, startMergeRecheck } from './merge-rechecks.ts'
import { accountSignInExpired, accountSignInNeeded } from './account-errors.ts'
import { jobToolAllowance, jobToolkitCalls } from './job-budget-renewals.ts'
import { limits, type Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { scrub } from './toolkit/contracts.ts'
import { ideaOf } from './side-ideas.ts'

export const deckSchema = `
create table if not exists deck_actions(
  root text not null, action text not null check(action in ('cleared','auto_cleared','auto_retried','restored')),
  at integer not null, detail text not null default '{}', primary key(root, action));
`

export type DeckKind = 'finished' | 'decide' | 'question'
export type DeckUnconfirmed = { tool: string; count: number }
export type DeckRef = { url: string; label: string; state: string; checked?: number }
export type DeckItem = {
  epoch?: number
  root: string
  task: string
  thread: string
  event?: string
  agent: { id: string; name: string }
  state: string
  kind: DeckKind
  fromOwner: boolean
  canResume?: boolean
  ask: string
  reason: string
  technicalReason?: string
  said: string
  refs: DeckRef[]
  unconfirmed: DeckUnconfirmed[]
  question?: { card: string; version: number; text: string; context?: string; choices?: { label: string; answer: string }[] }
  at: number
}
export type DeckCleared = { root: string; agent: string; ask: string; note: string; at: number; automatic: boolean }
type LinkStates = (p: Pack, urls: string[]) => Promise<Record<string, { state: string; checked?: number }>>

const stuck = ['blocked', 'interrupted', 'waiting_for_input']
const busy = ['running', 'queued', 'waiting_for_teammate']
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)
const plain = (s: string) => s.replace(/\s+/g, ' ').trim()

function eventBody(body: string | null) {
  try {
    return (JSON.parse(body ?? '{}') ?? {}) as { text?: unknown; codexRpcTimeout?: unknown; budgetLimit?: unknown; cause?: unknown; providerLimit?: unknown; repairAgent?: unknown; repairWorkspace?: unknown }
  } catch {
    return {}
  }
}

function text(body: string | null) {
  const value = eventBody(body).text
  return typeof value === 'string' ? value : ''
}

function codexRecovery(method: unknown, reason: string) {
  if (method === 'thread/start' || reason === 'thread/start timed out')
    return 'Codex didn’t confirm it opened a chat. This attempt stopped before sending the task.'
  if (method === 'thread/resume' || reason === 'thread/resume timed out')
    return 'Codex didn’t confirm it reopened the chat. This attempt stopped before sending the task.'
  if (method === 'initialize' || reason === 'initialize timed out' || /couldn.t read the account from Codex/i.test(reason))
    return 'Wolfpack couldn’t connect to Codex.'
}

function questionFromCard(card: { id: string; version: number; scope: string }) {
  const { question, text, context, answers, answerLabels } = JSON.parse(card.scope)
  const options = z.array(z.string().trim().min(1).max(160)).min(2).max(4).safeParse(answers)
  const labels = z.array(z.string().trim().min(1).max(32)).safeParse(answerLabels)
  const choices = options.success && options.data.every(answer => scrub(answer) === answer)
    ? options.data.map((answer, index) => ({ answer, label: labels.success ? scrub(labels.data[index] ?? answer) : answer }))
    : undefined
  return {
    card: card.id, version: Number(card.version), text: clip(plain(scrub(String(question ?? text ?? ''))), 600),
    ...(typeof context === 'string' && context.trim() && { context: clip(plain(scrub(context)), 600) }),
    ...(choices && { choices }),
  }
}

function refsIn(input: string) {
  const seen = new Map<string, string>()
  for (const m of input.matchAll(/https:\/\/github\.com\/[^\s)>"'\]]+/g)) {
    const ref = githubItemLink(m[0].replace(/[.,;:]+$/, ''))
    if (ref && !seen.has(ref.url)) seen.set(ref.url, `${ref.kind === 'PR' ? 'PR' : 'Issue'} #${ref.number}`)
  }
  return [...seen].map(([url, label]) => ({ url, label }))
}

const untouched = `not exists(select 1 from cards c join tasks x on x.id=c.task where x.root=t.root and c.state='pending')
    and not exists(select 1 from operations o join tasks x on x.id=o.task where x.root=t.root and o.state='pending')
    and not exists(select 1 from kit_activity k where k.root=t.root and k.outcome in ('unknown','interrupted'))`
/**
 * A pull request repair belongs to its watch, which starts the next one by itself. Once that has happened, or the watch
 * has ended, a stopped repair waits on nobody. One with a question, a message from the owner, or an action nobody could
 * confirm stays.
 */
const repairTakenOver = `select 1 from watch_care_jobs job join tasks own on own.id=job.task and own.root=t.root
  join github_watches w on w.id=job.watch
  where t.state in ('blocked','interrupted')
    and (w.status not in ('watching','paused') or exists(select 1 from watch_care_jobs next join tasks later on later.id=next.task
      where next.watch=job.watch and later.rowid>own.rowid
        and later.state in ('completed','running','queued','waiting_for_teammate')))
    and not exists(select 1 from events e join tasks x on x.id=e.task where x.root=t.root and e.author='owner')
    and ${untouched}`
/** Work Wolfpack opened for itself that stopped before it began: nobody asked for it and it left nothing to decide. */
const neverBegan = `select 1 where t.state in ('blocked','interrupted') and t.depth=0
    and not exists(select 1 from events e join tasks x on x.id=e.task where x.root=t.root)
    and not exists(select 1 from segments s join tasks x on x.id=s.task where x.root=t.root)
    and ${untouched}`

/** `forOwner` leaves out stopped work that waits on nobody. Resuming and rechecking still find it. */
function candidates(p: Pack, forOwner = false) {
  const rows = p.rows(
    `select t.id,t.root,t.thread,t.owner,t.state,t.epoch,t.input,t.depth,a.name,
      t.state='waiting_for_input' and exists(
        select 1 from cards c where c.task=t.id and c.kind='input' and c.state='pending'
      ) has_question from tasks t
      join roots r on r.id=t.root join active_agents a on a.id=t.owner join active_threads h on h.id=t.thread
      where r.cancelled=0 and t.state in (${stuck.map(() => '?').join(',')})
        and not exists(select 1 from tasks x where x.root=t.root and x.state in (${busy.map(() => '?').join(',')}))
        and not exists(select 1 from councils c join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
          where c.id=t.thread and json_extract(s.config,'$.archivedAt') is not null)
        ${forOwner ? `and not ${beingChecked()} and not exists(${repairTakenOver}) and not exists(${neverBegan})` : ''}
      order by t.depth, t.rowid`,
    ...stuck,
    ...busy,
  )
  const byRoot = new Map<string, (typeof rows)[number]>()
  for (const r of rows) {
    const present = byRoot.get(r.root)
    if (!present || (r.has_question && !present.has_question) ||
      (!present.has_question && r.state === 'waiting_for_input' && present.state !== 'waiting_for_input')) byRoot.set(r.root, r)
  }
  return [...byRoot.values()]
}

export async function deckItems(p: Pack, linkStates: LinkStates = githubLinkStates): Promise<DeckItem[]> {
  const initial = candidates(p, true)
  const urls = [...new Set(initial.flatMap(r => refsIn(String(r.input ?? '')).map(ref => ref.url)))]
  const states: Record<string, { state: string; checked?: number }> = {}
  for (let i = 0; i < urls.length; i += 32) Object.assign(states, await linkStates(p, urls.slice(i, i + 32)).catch(() => ({})))
  return (urls.length ? candidates(p, true) : initial).map((r) => {
    const last = latestStop(p, r.root)
    const at = p.rows('select max(e.at) at from events e join tasks t on t.id=e.task where t.root=?', r.root)[0]?.at ?? 0
    const fromOwner = p.rows(
      "select 1 from events e join tasks t on t.id=e.task where t.root=? and e.author='owner' and e.kind='text' limit 1",
      r.root,
    ).length > 0
    const card = r.has_question ? p.rows(
      `select id,version,scope,task from cards
        where task=? and kind='input' and state='pending' order by rowid desc limit 1`,
      r.id,
    )[0] : undefined
    const questionEvent = card && p.rows(`select e.id,e.thread,e.author,a.name,json_extract(e.body,'$.routedBuildQuestion') routed
      from events e join active_threads h on h.id=e.thread left join active_agents a on a.id=e.author
      where e.task=? and e.kind='card' and json_extract(e.body,'$.id')=?
        and e.thread=coalesce(json_extract(?,'$.originThread'),?)
        and not exists(select 1 from hidden_messages m where m.event=e.id)
      order by e.rowid desc limit 1`, card.task, card.id, card.scope, r.thread)[0]
    const said = p.rows(
      `select e.body from events e join tasks t on t.id=e.task
        where t.root=? and e.kind='text' and e.author=t.owner order by e.rowid desc limit 1`,
      r.root,
    )[0]
    const refs = refsIn(String(r.input ?? '')).map((ref) => ({ ...ref, state: states[ref.url]?.state ?? 'Unknown',
      ...(states[ref.url]?.checked !== undefined && {checked:states[ref.url].checked}) }))
    const reason = plain(text(last?.body ?? null))
    const codexMessage = last?.kind === 'error' && last.author === 'system'
      ? codexRecovery(eventBody(last.body).codexRpcTimeout, reason)
      : undefined
    const uncertain = unconfirmed(p, r.root)
    const reconcile = conversationHasUnconfirmedEffects(p, r.root) || ambiguousDispatch(last)
    const prerequisite = missingPrerequisite(p, r.root, last)
    const exhausted = !!eventBody(last?.body ?? null).budgetLimit || !retryBudgetAvailable(p, r.root)
    const canResume = r.state !== 'waiting_for_input' && !reconcile && !hasPendingDecision(p, r.root) && !prerequisite && !exhausted
    const watchResolved = canResume && supersededWatchCheck(p, r.root)
    const kind: DeckKind = card
      ? 'question'
      : watchResolved
        ? 'finished'
        : 'decide'
    const recovery = reconcile ? 'Reconcile the original receiving side before retrying.'
      : prerequisite ?? (exhausted ? 'The existing job budget is exhausted.' : undefined)
    return {
      root: r.root,
      epoch: r.epoch,
      task: r.id,
      thread: questionEvent?.thread ?? r.thread,
      ...(questionEvent && { event: questionEvent.id }),
      agent: questionEvent?.routed && questionEvent.name
        ? { id: questionEvent.author, name: questionEvent.name } : { id: r.owner, name: r.name },
      state: r.state,
      kind,
      fromOwner,
      canResume,
      ask: clip(plain(String(r.input ?? '')), 400),
      reason: watchResolved || [
        recovery,
        clip(scrub(codexMessage || reason || (r.state === 'interrupted' ? 'The task stopped before it finished.' : 'The task stopped.')), 400),
      ].filter(Boolean).join(' '),
      ...(codexMessage && reason && { technicalReason: clip(reason, 400) }),
      said: clip(plain(text(said?.body ?? null)), 400),
      refs,
      unconfirmed: uncertain,
      ...(card && { question: questionFromCard({ id: card.id, version: card.version, scope: card.scope }) }),
      at,
    }
  })
}

function unconfirmed(p: Pack, root: string): DeckUnconfirmed[] {
  return p
    .rows("select tool,count(*) n from kit_activity where root=? and outcome in ('unknown','interrupted') group by tool order by tool", root)
    .map((r) => ({ tool: String(r.tool), count: Number(r.n) }))
}

function latestStop(p: Pack, root: string) {
  return p.rows(`select e.task,e.kind,e.body,e.author from events e join tasks t on t.id=e.task
    where t.root=? and e.kind in ('error','outcome') and json_extract(e.body,'$.deckCleared') is null
      and json_extract(e.body,'$.deckRestored') is null and json_extract(e.body,'$.deckResumed') is null
    order by e.rowid desc limit 1`, root)[0]
}

type Stop = ReturnType<typeof latestStop> | undefined

function ambiguousDispatch(stop: Stop) {
  return stop?.author === 'system' && stop.kind === 'error' &&
    (eventBody(stop.body).codexRpcTimeout === 'turn/start' || plain(text(stop.body)) === 'turn/start timed out')
}

function missingPrerequisite(p: Pack, root: string, stop: Stop, pastDenials = true) {
  const reason = plain(text(stop?.body ?? null))
  const data = eventBody(stop?.body ?? null)
  if (/accepted[- ]push evidence/i.test(reason) && /\b(missing|required|409)\b/i.test(reason))
    return 'Missing prerequisite: accepted-push evidence. Do not retry until it is available.'
  if (stop?.author === 'system' && (data.repairAgent || data.repairWorkspace || data.providerLimit || data.cause === 'signed-out' ||
    [accountSignInNeeded, accountSignInExpired].some(message => reason.startsWith(message))))
    return 'A setup or access prerequisite needs to be restored before retrying.'
  if (stop?.task && taskExpired(p, stop.task)) return 'A referenced source changed or lost access. Obtain fresh authorized evidence before retrying.'
  if (p.rows('select 1 from task_pauses a join tasks t on t.id=a.task where t.root=? limit 1', root).length)
    return 'Work is paused. Resume it explicitly before any automatic recovery.'
  if (pastDenials && p.rows("select 1 from kit_activity where root=? and outcome in ('denied','setup_required','waiting_for_authorization') limit 1", root).length)
    return 'An access or setup prerequisite was not met. If sharing is needed, ask the owner privately which exact recipients may receive which exact material; do not include private material in the request or send anything without approval and a current grant.'
}

function retryBudgetAvailable(p: Pack, root: string) {
  return p.rows(`select 1 from roots where id=? and ms<budget_windows*?
    and (request_limit is null or requests<budget_windows*request_limit)`, root, limits.computeMs).length > 0
}

function toolCallsLeft(p: Pack, root: string) {
  return jobToolkitCalls(p, root, jobToolAllowance(p, root)) < p.one('select budget from kit_settings').budget
}

function hasPendingDecision(p: Pack, root: string) {
  return p.rows(
    `select 1 from cards c join tasks t on t.id=c.task where t.root=? and c.state='pending'
      union all select 1 from operations o join tasks t on t.id=o.task where t.root=? and o.state='pending' limit 1`,
    root, root,
  ).length > 0
}

function automationBlocked(p: Pack, root: string) {
  return conversationHasUnconfirmedEffects(p, root) || hasPendingDecision(p, root)
}

function supersededWatchCheck(p: Pack, root: string) {
  const watch = p.rows(`select w.title,w.status,
      exists(select 1 from chat_routine_ticks later
        join tasks finished on finished.id=later.task and finished.state='completed'
        join segments s on s.task=finished.id join kit_activity k on k.run=s.id and k.outcome='ok'
        where later.routine=old.routine and later.slot>old.slot
        and k.id in (select json_extract(value,'$.id') from json_each(w.evidence))) verified,
      w.status!='done' and exists(select 1 from chat_routine_ticks later
        join tasks retry on retry.id=later.task and retry.state in ('blocked','interrupted')
        join roots retryRoot on retryRoot.id=retry.root and retryRoot.cancelled=0
        where later.routine=old.routine and later.slot>old.slot
        and not exists(select 1 from tasks busy where busy.root=retry.root and busy.state in ('running','queued','waiting_for_teammate'))
        and (select body from events where task=retry.id and kind='error' and author='system' order by rowid desc limit 1)
           =(select body from events where task=t.id and kind='error' and author='system' order by rowid desc limit 1)
      ) repeated
    from tasks t
    join chat_routine_ticks old on old.task=t.id
    join work_watches w on w.routine=old.routine
    where t.root=? and t.state in ('blocked','interrupted')`, root)[0]
  if (!watch || automationBlocked(p, root)) return
  const name = '“' + clip(plain(watch.title), 150) + '”'
  if (watch.verified && watch.status === 'done') return 'A later check of ' + name + ' verified completion.'
  if (watch.repeated) return 'A newer check of ' + name + ' stopped for the same reason.'
  if (!watch.verified) return
  // A later evidenced run replaces a missed check. The watch retains its
  // current status and finish condition, including any outstanding blocker.
  const failed = p.rows(`select e.body from events e join tasks t on t.id=e.task
    where t.root=? and e.kind='error' and e.author='system'
      and not exists(select 1 from segments where task=t.id)
    order by e.rowid desc limit 1`, root)[0]
  if (failed && codexRecovery(eventBody(failed.body).codexRpcTimeout, plain(text(failed.body))))
    return 'A later check of ' + name + ' recorded current evidence.'
}

/** Jobs people start use UUIDs. Jobs Wolfpack starts itself use a digest. */
export const rootId = z.string().regex(/^[\w-]{8,128}$/)

export function resumeDeckItem(p: Pack, root: string, retry: (task: string) => void = (task) => p.retry(task), byItself = false) {
  const id = rootId.parse(root)
  const item = candidates(p).find((r) => r.root === id)
  if (!item) throw Error('This work is no longer waiting on you.')
  if (item.state === 'waiting_for_input') throw Error('Answer the question to continue this work.')
  if (hasPendingDecision(p, id)) throw Error('Open the chat to review the pending decision before continuing.')
  const stop = latestStop(p, id)
  if (conversationHasUnconfirmedEffects(p, id) || ambiguousDispatch(stop))
    throw Error('A prior attempt is still unconfirmed. Check the original receiving side before retrying.')
  const prerequisite = missingPrerequisite(p, id, stop)
  if (prerequisite) throw Error(`${prerequisite} Open the original chat to continue once it is resolved.`)
  if (eventBody(stop?.body ?? null).budgetLimit || !retryBudgetAvailable(p, id))
    throw Error('The existing job budget is exhausted. Open the original chat to review it.')
  retry(item.id)
  p.run("delete from deck_actions where root=? and action='restored'", id)
  p.event(item.thread, item.id, 'system', 'outcome', {
    text: byItself ? 'This job stopped, so Wolfpack started it again.' : 'Resumed from Clear the deck.',
    deckResumed: id,
    ...(byItself && { resumedItself: true }),
  })
  return true
}

export function clearDeckItem(p: Pack, root: string, note: string, automatic = false) {
  const id = rootId.parse(root)
  const tasks = p.rows('select id,state,thread from tasks where root=? order by depth,rowid', id)
  if (!tasks.length) throw Error('That work no longer exists.')
  if (p.rows('select 1 from roots where id=? and cancelled=1', id).length) return false
  if (tasks.some((t) => busy.includes(t.state))) throw Error('This work is running again. Leave it to finish or stop it from its chat.')
  const cards = p.rows("select c.id from cards c join tasks t on t.id=c.task where t.root=? and c.state='pending'", id).map((c) => c.id)
  const lead = tasks[0]
  p.cancel(id)
  settleClearedConversationWork(p, id, note)
  const detail = JSON.stringify({ tasks: tasks.map((t) => ({ id: t.id, state: t.state })), cards, note })
  p.run("delete from deck_actions where root=? and action='restored'", id)
  p.run('insert or replace into deck_actions(root,action,at,detail) values(?,?,?,?)', id, automatic ? 'auto_cleared' : 'cleared', Date.now(), detail)
  p.event(lead.thread, lead.id, 'system', 'outcome', { text: note, deckCleared: id })
  return true
}

export function restoreDeckItem(p: Pack, root: string) {
  const id = rootId.parse(root)
  const row = p.rows("select detail from deck_actions where root=? and action in ('cleared','auto_cleared') order by at desc limit 1", id)[0]
  if (!row) throw Error('Only work cleared from the deck can be restored.')
  const detail = JSON.parse(row.detail) as { tasks: { id: string; state: string }[]; cards: string[] }
  p.run('update roots set cancelled=0 where id=?', id)
  for (const t of detail.tasks) p.run("update tasks set state=? where id=? and state='cancelled'", t.state, t.id)
  for (const c of detail.cards) p.run("update cards set state='pending' where id=? and state='cancelled'", c)
  p.run("delete from deck_actions where root=? and action in ('cleared','auto_cleared')", id)
  p.run("insert or replace into deck_actions(root,action,at,detail) values(?,'restored',?,'{}')", id, Date.now())
  const lead = p.one('select id,thread from tasks where root=? order by depth,rowid limit 1', id)
  p.event(lead.thread, lead.id, 'system', 'outcome', { text: 'Restored from the deck. Retry it or stop it from here.', deckRestored: id })
  return true
}

export function recentlyCleared(p: Pack, since = Date.now() - 7 * 86_400_000): DeckCleared[] {
  return p
    .rows(
      `select d.root,d.action,d.at,d.detail,a.name,t.input from deck_actions d
        join tasks t on t.root=d.root and t.id=(select id from tasks where root=d.root order by depth,rowid limit 1)
        left join agents a on a.id=t.owner
        where d.action in ('cleared','auto_cleared') and d.at>=? order by d.at desc limit 200`,
      since,
    )
    .map((r) => ({
      root: r.root,
      agent: r.name ?? 'Agent',
      ask: clip(plain(String(r.input ?? '')), 200),
      note: String(JSON.parse(r.detail).note ?? ''),
      at: r.at,
      automatic: r.action === 'auto_cleared',
    }))
}

export async function sweepDeck(p: Pack, retry: (task: string) => void, linkStates: LinkStates = githubLinkStates) {
  const items = await deckItems(p, linkStates)
  let cleared = 0
  for (const item of items) {
    if (item.kind === 'finished' && !automationBlocked(p, item.root)) {
      const stop = latestStop(p, item.root)
      if (ambiguousDispatch(stop) || missingPrerequisite(p, item.root, stop)) continue
      if (p.rows("select 1 from deck_actions where root=? and action='restored'", item.root).length) continue
      const superseded = supersededWatchCheck(p, item.root)
      if (superseded && clearDeckItem(p, item.root, superseded + ' Restore this check from Clear the deck if it still matters.', true)) cleared++
    }
  }
  return { cleared, rechecked: await recheckMerged(p, retry, linkStates) }
}

const rechecksPerSweep = 2
const settleFor = 10 * 60_000

const autoResumes = 2
const resumesPerSweep = 3
const resumeWithin = 2 * 86_400_000

/**
 * Presses Resume for the owner on jobs that just stopped. Each job gets two goes; after that it waits in Clear the
 * deck. Everything that makes the button refuse, such as an open question or an unconfirmed action, holds it back here.
 */
export function resumeStopped(p: Pack, retry: (task: string) => void, now = Date.now()) {
  let resumed = 0
  for (const job of candidates(p, true)) {
    if (resumed >= resumesPerSweep) break
    const root = String(job.root)
    if (!restartable(p, root, job) || unconfirmed(p, root).length || hasPendingDecision(p, root)) continue
    const { last, goes } = p.one(
      `select max(e.at) last,coalesce(sum(json_extract(e.body,'$.resumedItself') is not null),0) goes
        from events e join tasks t on t.id=e.task where t.root=?`,
      root,
    )
    if (goes >= autoResumes || now - Number(last) > resumeWithin) continue
    try {
      resumeDeckItem(p, root, retry, true)
      resumed++
    } catch (error) {
      console.error('Automatic resume:', error instanceof Error ? error.message : 'unexpected error')
    }
  }
  return resumed
}

/**
 * Resumes stopped jobs whose pull requests have all finished, so the agent can close them or
 * carry on. An earlier denied tool call does not hold one back: the agent sees the same
 * grants as before. Unconfirmed actions, open questions, pauses and spent budgets do.
 */
/** A stopped job that may start again without its owner, or nothing. */
function restartable(p: Pack, root: string, job = candidates(p).find((r) => r.root === root)) {
  const stop = latestStop(p, root)
  return job && job.depth === 0 && job.state !== 'waiting_for_input' && !automationBlocked(p, root) && !ambiguousDispatch(stop) &&
    !missingPrerequisite(p, root, stop, false) && !eventBody(stop?.body ?? null).budgetLimit && retryBudgetAvailable(p, root) && toolCallsLeft(p, root) &&
    !p.rows("select 1 from deck_actions where root=? and action='restored'", root).length &&
    !p.rows(`select 1 from tasks t where t.id=? and exists(${ideaOf('t')})`, job.id).length &&
    !p.rows('select 1 from events e join tasks t on t.id=e.task where t.root=? and e.at>? limit 1', root, Date.now() - settleFor).length
    ? { root, task: String(job.id), thread: String(job.thread) } : undefined
}

async function recheckMerged(p: Pack, retry: (task: string) => void, linkStates: LinkStates) {
  const ready = (root: string, job?: ReturnType<typeof candidates>[number]) => restartable(p, root, job)
  const jobs = candidates(p).flatMap((r) => {
    if (!ready(r.root, r)) return []
    const pulls = refsIn(pullSources(p, r.root)).filter((ref) => ref.label.startsWith('PR '))
    if (!pulls.length || alreadyRechecked(p, r.root, pulls)) return []
    return [{ root: String(r.root), pulls, at: p.one('select max(e.at) at from events e join tasks t on t.id=e.task where t.root=?', r.root).at ?? 0 }]
  }).sort((a, b) => b.at - a.at)
  const urls = [...new Set(jobs.flatMap((job) => job.pulls.map((pull) => pull.url)))]
  const states: Awaited<ReturnType<LinkStates>> = {}
  for (let i = 0; i < urls.length; i += 32) Object.assign(states, await linkStates(p, urls.slice(i, i + 32)).catch(() => ({})))
  let rechecked = 0
  for (const { root, pulls } of jobs) {
    if (rechecked >= rechecksPerSweep) break
    const finished = pulls.map((pull) => states[pull.url]?.state)
    if (!finished.includes('Merged') || !finished.every((state) => state === 'Merged' || state === 'Closed')) continue
    const job = ready(root)
    if (!job) continue
    try {
      startMergeRecheck(p, job, pulls, retry)
      rechecked++
    } catch (error) {
      console.error('Merged work recheck:', error instanceof Error ? error.message : 'unexpected error')
    }
  }
  return rechecked
}

function reconcileObservations(p: Pack, items: DeckItem[]) {
  const eligible = items.flatMap(item => {
    if (item.kind !== 'decide' || !item.canResume || item.fromOwner || item.unconfirmed.length) return []
    const stop = latestStop(p, item.root)
    if (stop?.task !== item.task || stop.author !== 'system' || stop.kind !== 'error' ||
      eventBody(stop.body).budgetLimit || missingPrerequisite(p, item.root, stop) || !retryBudgetAvailable(p, item.root) ||
      p.rows(`select 1 from cards c join tasks t on t.id=c.task where t.root=?
        union all select 1 from operations o join tasks t on t.id=o.task where t.root=?
        union all select 1 from tasks where root=? and depth>0
        union all select 1 from deck_actions where root=? and action='restored' limit 1`, item.root, item.root, item.root, item.root).length) return []
    const observation = p.rows(`select s.rowid sequence,x.watch,x.generation,w.url,
        json_extract(s.manifest,'$.deckObservation.head') head
      from segments s join github_watch_checks x on x.task=s.task
      join github_watches w on w.id=x.watch and w.generation=x.generation
      where s.task=? and json_extract(s.manifest,'$.githubWatch')=x.watch
        and json_extract(s.manifest,'$.deckObservation.generation')=x.generation
        and json_extract(s.manifest,'$.deckObservation.head')=json_extract(w.snapshot,'$.head')
        and w.member=? and w.thread=? and w.status in ('watching','finished')
        and not exists(select 1 from kit_denials d where d.member=w.member and
          (d.resource in ('github.watch','github.issues') or d.resource in (select value from json_each(w.resources))))
      order by s.rowid desc limit 1`, item.task, item.agent.id, item.thread)[0]
    return observation?.head ? [{ item, stop, observation }] : []
  }).sort((a, b) => b.observation.sequence - a.observation.sequence)
  const hidden = new Set<string>()
  const newest = new Map<string, DeckItem>()
  const superseded: { root: string; task: string; thread: string; watch: string; url: string; head: string; replacementTask: string; receipt?: string }[] = []
  for (const { item, stop, observation: o } of eligible) {
    const success = p.rows(`select s.task,k.id receipt from segments s
      join github_watch_checks x on x.task=s.task join tasks t on t.id=s.task and t.state='completed'
      join roots r on r.id=t.root and r.cancelled=0
      join kit_activity k on k.id=json_extract(s.manifest,'$.deckObservation.receipt')
        and k.run=s.id and k.tool='github.issues' and k.outcome='ok'
      where x.watch=? and x.generation=? and s.rowid>?
        and json_extract(s.manifest,'$.githubWatch')=x.watch
        and json_extract(s.manifest,'$.deckObservation.generation')=x.generation
        and json_extract(s.manifest,'$.deckObservation.head')=?
      order by s.rowid desc limit 1`, o.watch, o.generation, o.sequence, o.head)[0]
    const key = JSON.stringify([o.watch, o.generation, o.head, stop.body])
    const duplicate = newest.get(key)
    if (!success && !duplicate) {
      newest.set(key, item)
      continue
    }
    hidden.add(item.root)
    superseded.push({ root: item.root, task: item.task, thread: item.thread, watch: o.watch, url: o.url, head: o.head,
      replacementTask: success?.task ?? duplicate!.task, ...(success && { receipt: success.receipt }) })
  }
  return { items: items.filter(item => !hidden.has(item.root)), superseded }
}

export async function deckState(p: Pack, linkStates: LinkStates = githubLinkStates) {
  const deck = reconcileObservations(p, await deckItems(p, linkStates))
  return { ...deck, items: deck.items.sort((a, b) => order[a.kind] - order[b.kind] || b.at - a.at), cleared: recentlyCleared(p) }
}
const order: Record<DeckKind, number> = { decide: 0, question: 1, finished: 2 }
