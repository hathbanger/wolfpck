import { z } from 'zod'
import { settleClearedConversationWork } from './conversation-work.ts'
import { githubLinkStates } from './github-link-states.ts'
import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { scrub } from './toolkit/contracts.ts'

export const deckSchema = `
create table if not exists deck_actions(
  root text not null, action text not null check(action in ('cleared','auto_cleared','auto_retried','restored')),
  at integer not null, detail text not null default '{}', primary key(root, action));
`

export type DeckKind = 'finished' | 'retry' | 'decide' | 'question'
export type DeckUnconfirmed = { tool: string; count: number }
export type DeckRef = { url: string; label: string; state: string; checked?: number }
export type DeckItem = {
  root: string
  task: string
  thread: string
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
const transient = [
  /Codex is finishing a previous turn/i,
  /initialize timed out/i,
  /couldn.t read the account from Codex/i,
  /Specialist evidence changed during this turn/i,
]
const done = new Set(['Merged', 'Closed'])
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)
const plain = (s: string) => s.replace(/\s+/g, ' ').trim()

function eventBody(body: string | null) {
  try {
    return (JSON.parse(body ?? '{}') ?? {}) as { text?: unknown; codexRpcTimeout?: unknown }
  } catch {
    return {}
  }
}

function text(body: string | null) {
  const value = eventBody(body).text
  return typeof value === 'string' ? value : ''
}

function codexRecovery(method: unknown, reason: string, attempted: boolean) {
  if (method === 'thread/start' || reason === 'thread/start timed out')
    return 'Codex didn’t confirm it opened a chat. This attempt stopped before sending the task.'
  if (method === 'thread/resume' || reason === 'thread/resume timed out')
    return 'Codex didn’t confirm it reopened the chat. This attempt stopped before sending the task.'
  if (method === 'initialize' || reason === 'initialize timed out' || /couldn.t read the account from Codex/i.test(reason))
    return attempted
      ? 'Codex still couldn’t connect after Wolfpack tried to recover.'
      : 'Wolfpack couldn’t connect to Codex.'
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

function candidates(p: Pack) {
  const rows = p.rows(
    `select t.id,t.root,t.thread,t.owner,t.state,t.input,t.depth,a.name from tasks t
      join roots r on r.id=t.root join active_agents a on a.id=t.owner join active_threads h on h.id=t.thread
      where r.cancelled=0 and t.state in (${stuck.map(() => '?').join(',')})
        and not exists(select 1 from tasks x where x.root=t.root and x.state in (${busy.map(() => '?').join(',')}))
        and not exists(select 1 from councils c join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
          where c.id=t.thread and json_extract(s.config,'$.archivedAt') is not null)
      order by t.depth, t.rowid`,
    ...stuck,
    ...busy,
  )
  const byRoot = new Map<string, (typeof rows)[number]>()
  for (const r of rows) if (!byRoot.has(r.root) || (r.state === 'waiting_for_input' && byRoot.get(r.root)!.state !== 'waiting_for_input')) byRoot.set(r.root, r)
  return [...byRoot.values()]
}

export async function deckItems(p: Pack, linkStates: LinkStates = githubLinkStates): Promise<DeckItem[]> {
  const rows = candidates(p)
  const refsByRoot = new Map(rows.map((r) => [r.root, refsIn(String(r.input ?? ''))]))
  const urls = [...new Set([...refsByRoot.values()].flat().map((r) => r.url))]
  const states: Record<string, { state: string; checked?: number }> = {}
  for (let i = 0; i < urls.length; i += 32) Object.assign(states, await linkStates(p, urls.slice(i, i + 32)).catch(() => ({})))
  return rows.map((r) => {
    const last = p.rows(
      `select e.kind,e.body,e.at,e.author from events e join tasks t on t.id=e.task
        where t.root=? and e.kind in ('error','outcome') and json_extract(e.body,'$.deckCleared') is null
          and json_extract(e.body,'$.deckRestored') is null and json_extract(e.body,'$.deckResumed') is null
        order by e.rowid desc limit 1`,
      r.root,
    )[0]
    const at = p.rows('select max(e.at) at from events e join tasks t on t.id=e.task where t.root=?', r.root)[0]?.at ?? 0
    const fromOwner = p.rows(
      "select 1 from events e join tasks t on t.id=e.task where t.root=? and e.author='owner' and e.kind='text' limit 1",
      r.root,
    ).length > 0
    const card = p.rows(
      `select c.id,c.version,c.scope
        from cards c join tasks t on t.id=c.task where t.root=? and c.kind='input' and c.state='pending' order by c.rowid desc limit 1`,
      r.root,
    )[0]
    const said = p.rows(
      `select e.body from events e join tasks t on t.id=e.task
        where t.root=? and e.kind='text' and e.author=t.owner order by e.rowid desc limit 1`,
      r.root,
    )[0]
    const refs = (refsByRoot.get(r.root) ?? []).map((ref) => ({ ...ref, state: states[ref.url]?.state ?? 'Unknown',
      ...(states[ref.url]?.checked !== undefined && {checked:states[ref.url].checked}) }))
    const reason = plain(text(last?.body ?? null))
    const attempted = automaticRetryRecorded(p, r.root)
    const codexMessage = last?.kind === 'error' && last.author === 'system'
      ? codexRecovery(eventBody(last.body).codexRpcTimeout, reason, attempted)
      : undefined
    const uncertain = unconfirmed(p, r.root)
    const canResume = !resumeBlocked(p, r.root) && !hasPendingDecision(p, r.root)
    const safeToAutomate = canResume && !uncertain.length
    const watchResolved = safeToAutomate && supersededWatchCheck(p, r.root)
    const kind: DeckKind = card
      ? 'question'
      : safeToAutomate && (watchResolved || refs.length && refs.every((ref) => done.has(ref.state)))
        ? 'finished'
        : safeToAutomate && !attempted && transient.some((t) => t.test(reason))
          ? 'retry'
          : 'decide'
    return {
      root: r.root,
      task: r.id,
      thread: r.thread,
      agent: { id: r.owner, name: r.name },
      state: r.state,
      kind,
      fromOwner,
      canResume,
      ask: clip(plain(String(r.input ?? '')), 400),
      reason: watchResolved || codexMessage || clip(reason || (r.state === 'interrupted' ? 'The task stopped before it finished.' : 'The task stopped.'), 400),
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

const plural = (u: DeckUnconfirmed) => (u.count === 1 ? `a ${u.tool} call` : `${u.count} ${u.tool} calls`)

function resumeBlocked(p: Pack, root: string) {
  return p.rows(
    `select 1 from operations o join tasks t on t.id=o.task where t.root=? and o.state in ('unknown','executing')
      union all select 1 from outbox where json_extract(body,'$.root')=? and state in ('unknown','attempting','awaiting_receipt')
      union all select 1 from kit_activity where root=? and outcome='running' limit 1`,
    root, root, root,
  ).length > 0
}

function hasPendingDecision(p: Pack, root: string) {
  return p.rows(
    `select 1 from cards c join tasks t on t.id=c.task where t.root=? and c.state='pending'
      union all select 1 from operations o join tasks t on t.id=o.task where t.root=? and o.state='pending' limit 1`,
    root, root,
  ).length > 0
}

function automationBlocked(p: Pack, root: string) {
  return resumeBlocked(p, root) || unconfirmed(p, root).length > 0 || hasPendingDecision(p, root)
}

function automaticRetryRecorded(p: Pack, root: string) {
  return p.rows("select 1 from deck_actions where root=? and action='auto_retried'", root).length > 0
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
  if (failed && codexRecovery(eventBody(failed.body).codexRpcTimeout, plain(text(failed.body)), false))
    return 'A later check of ' + name + ' recorded current evidence.'
}

export function resumeDeckItem(p: Pack, root: string, retry: (task: string) => void = (task) => p.retry(task)) {
  const id = z.uuid().parse(root)
  const item = candidates(p).find((r) => r.root === id)
  if (!item) throw Error('This work is no longer waiting on you.')
  if (item.state === 'waiting_for_input') throw Error('Answer the question to continue this work.')
  if (hasPendingDecision(p, id)) throw Error('Open the chat to review the pending decision before continuing.')
  if (resumeBlocked(p, id))
    throw Error('A message or outside action from this work is still unconfirmed. Open the chat to check it.')
  const pending = unconfirmed(p, id)
  const flagged = p.rows("select id,outcome,finished from kit_activity where root=? and outcome in ('unknown','interrupted')", id)
  p.run("update kit_activity set outcome='stale',finished=coalesce(finished,?) where root=? and outcome in ('unknown','interrupted')", Date.now(), id)
  try {
    retry(item.id)
  } catch (e) {
    for (const k of flagged) p.run('update kit_activity set outcome=?,finished=? where id=?', k.outcome, k.finished, k.id)
    throw e
  }
  p.run("delete from deck_actions where root=? and action='restored'", id)
  const one = pending.length === 1 && pending[0].count === 1
  p.event(item.thread, item.id, 'system', 'outcome', {
    text: pending.length
      ? `Resumed from Clear the deck. ${pending.map(plural).join(' and ')} stopped before ${one ? 'its' : 'their'} result was confirmed. Check whether ${one ? 'it' : 'they'} took effect before repeating ${one ? 'it' : 'them'}.`
      : 'Resumed from Clear the deck.',
    deckResumed: id,
  })
  return true
}

export function clearDeckItem(p: Pack, root: string, note: string, automatic = false) {
  const id = z.uuid().parse(root)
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
  const id = z.uuid().parse(root)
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

export const finishedNote = (refs: DeckRef[]) =>
  `Cleared automatically: ${refs.map((r) => `${r.label} ${r.state === 'Merged' ? 'merged' : 'closed'}`).join(', ')}. Restore it from Clear the deck if it still matters.`

export async function sweepDeck(p: Pack, retry: (task: string) => void, linkStates: LinkStates = githubLinkStates) {
  const items = await deckItems(p, linkStates)
  let cleared = 0,
    retried = 0
  for (const item of items) {
    if ((item.kind === 'finished' || item.kind === 'retry') && automationBlocked(p, item.root)) continue
    if (item.kind === 'finished') {
      if (p.rows("select 1 from deck_actions where root=? and action='restored'", item.root).length) continue
      const superseded = supersededWatchCheck(p, item.root)
      const note = superseded
        ? superseded + ' Restore this check from Clear the deck if it still matters.'
        : item.refs.length && item.refs.every(ref => done.has(ref.state)) ? finishedNote(item.refs) : undefined
      if (note && clearDeckItem(p, item.root, note, true)) cleared++
    } else if (item.kind === 'retry') {
      const record = (status: 'queued' | 'failed') => p.run(
        "insert into deck_actions(root,action,at,detail) values(?,'auto_retried',?,?)",
        item.root, Date.now(), JSON.stringify({ task: item.task, reason: item.technicalReason ?? item.reason, status }),
      )
      try {
        retried += Number(p.tx(() => {
          if (automaticRetryRecorded(p, item.root) || automationBlocked(p, item.root)) return false
          if (!p.rows(`select 1 from tasks t join roots r on r.id=t.root
            where t.id=? and t.state in ('blocked','interrupted') and r.cancelled=0
              and not exists(select 1 from tasks busy where busy.root=r.id
                and busy.state in ('running','queued','waiting_for_teammate'))`, item.task).length) return false
          retry(item.task)
          record('queued')
          return true
        }))
      } catch {
        if (!automaticRetryRecorded(p, item.root)) record('failed')
      }
    }
  }
  return { cleared, retried }
}

export async function deckState(p: Pack, linkStates: LinkStates = githubLinkStates) {
  const items = (await deckItems(p, linkStates)).sort((a, b) => order[a.kind] - order[b.kind] || b.at - a.at)
  return { items, cleared: recentlyCleared(p) }
}
const order: Record<DeckKind, number> = { decide: 0, question: 1, retry: 2, finished: 3 }
