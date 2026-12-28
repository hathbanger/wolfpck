import { packAlphaContacts } from './command-center-home.ts'
import { syncConversationLiveMessage } from './conversation-work.ts'
import type { Pack } from './store.ts'

export const ownerSummarySchema = `
  create table if not exists conversation_owner_summaries(
    task text not null references conversation_work, result text not null references events,
    text text not null, words integer not null,
    basis text not null, method text not null check(method in ('verbatim','model','fallback','full')),
    model text, created integer not null, primary key(task,result,basis));`

export const summaryWordLimit = 60
export const beatLimit = 7

/** `verified`: completed with a verified delivery receipt. `finished`: completed, no external receipt to verify. */
export type Outcome = 'verified' | 'finished' | 'failed' | 'needs_input' | 'stopped' | 'working' | 'unverified'
export type WorkRow = { id: string; thread: string; title: string; state: string; result: string | null; deliveryState?: string | null; deliveryDetail?: string | null }
export type OwnerSummary = { task: string; result: string; basis: string; text: string; words: number; method: 'verbatim' | 'model' | 'fallback' | 'full'; model: string | null }
export type Beat = { at: number; text: string; tone: 'info' | 'ok' | 'fail' | 'unconfirmed'; source: { kind: string; id: string } }

const detailAsk = /\b(detailed|in (full )?detail|(more|full|all the|every) details?|thorough(ly)?|in full|full (write-?up|report|history|breakdown|explanation|picture)|write-?up|walk me through|step[- ]by[- ]step|explain (why|how|in)|every (commit|step|change|file)|long[- ]?form|deep dive|elaborate|verbose|don['’]?t (summari[sz]e|shorten|cut))\b/i
const formatAsk = /\b(bullet(s| points?)|as a table|in a table|table of|numbered (list|steps)|(exactly|in) (one|two|three|four|five|six|seven|eight|nine|ten|\d+) (bullets?|points?|sentences?|paragraphs?|words?)|as (a )?(list|json|markdown|csv|code block)|formal(ly)?|(casual|formal|friendly) tone|in the tone)\b/i
const shortAsk = /\b(short(er)?|brief(ly)?|tl;?dr|just the (answer|gist|headline)|keep it (short|brief|tight)|one (line|sentence))\b/i

/** The owner explicitly asked for length, format or tone. The latest steering instruction wins over the original request. */
export function explicitDetail(request: string, steering: string[] = []) {
  for (const text of [...steering].reverse()) {
    if (shortAsk.test(text)) return false
    if (detailAsk.test(text) || formatAsk.test(text)) return true
  }
  return !shortAsk.test(request) && (detailAsk.test(request) || formatAsk.test(request))
}

export const words = (text: string) => text.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length

const urls = (text: string) => [...text.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)].map(m => m[0].replace(/[.,;:!?]+$/, ''))
const issues = (text: string) => new Set([...text.matchAll(/(?<![\w/])#\d+\b/g)].map(m => m[0]))
const shas = (text: string) => [...text.matchAll(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g)].map(m => m[0])
const numbers = (text: string) => new Set([...text.replace(/https?:\/\/\S+/g, ' ').matchAll(/(?<![\w.])\d+(?:[.,]\d+)*%?(?!\w)/g)].map(m => m[0].replace(/,/g, '')))
const sentences = (text: string) => text.replace(/https?:\/\/\S+/g, 'LINK').split(/(?<=[.!?;])\s+|\n+/).filter(s => s.trim())
const intent = /\b(will|would|plan(s|ned|ning)? to|going to|intend(s|ed)? to|should|could|might|may|need(s|ed)? to|want(s|ed)? to|try(ing)? to|about to|ready to|next|tomorrow|later|once|if|unless|until|pending|scheduled|proposed?)\b/i
const negated = /\b(not|never|no|nothing|none|neither|nor|without|yet|unable|couldn['’]?t|can['’]?t|cannot|didn['’]?t|doesn['’]?t|don['’]?t|hasn['’]?t|haven['’]?t|isn['’]?t|wasn['’]?t|won['’]?t|failed|fails|blocked|pending|unverified|unconfirmed)\b|n['’]t\b/i

/** Claims about effects or results. A summary may assert one only where the report asserts it in a sentence that is not negated. */
const claims: [string, RegExp][] = [
  ['merge', /\bmerg(e|ed|es|ing)\b/i], ['deploy', /\b(?:re)?deploy(?:ed|s|ment)?\b|\b(?:is|are|was|were|went|goes|gone|now)\s+(?:now\s+)?live\b/i], ['push', /\bpush(ed|es)?\b/i],
  ['publish', /\bpublish(ed|es)?\b/i], ['release', /\breleas(e|ed|es)\b/i], ['ship', /\bship(ped|s)?\b/i],
  ['send', /\b(sent|send|sends|delivered|deliver)\b/i], ['open', /\bopen(ed)?\b/i], ['create', /\bcreat(e|ed|es)\b/i],
  ['close', /\bclos(e|ed|es)\b/i], ['fix', /\bfix(ed|es)\b/i], ['pass', /\bpass(ed|es|ing)?\b/i], ['green', /\bgreen\b/i],
  ['land', /\b(landed|resolved)\b/i], ['approve', /\bapprov(e|ed|es)\b/i],
]
const successClaim = /\b(done|fixed|merged|shipped|landed|deployed|published|sent|delivered|released|all set|complete[ds]?|succeeded|passes|passing|green|live|works|resolved)\b/i

export function outcomeOf(row: Pick<WorkRow, 'state' | 'deliveryState'>): Outcome {
  if (row.state === 'completed') return row.deliveryState === 'waiting' ? 'working' : ['unverified', 'blocked'].includes(row.deliveryState ?? '') ? 'unverified' : row.deliveryState === 'verified' ? 'verified' : 'finished'
  if (row.state === 'failed' || row.state === 'blocked') return 'failed'
  if (['waiting_for_user', 'waiting_for_input', 'waiting_for_approval', 'review_pending'].includes(row.state)) return 'needs_input'
  if (['cancelled', 'interrupted', 'cancelling'].includes(row.state)) return 'stopped'
  return 'working'
}

/** Deterministic grounding checks. A summary may only restate the report, never improve on it. */
export function validateSummary(summary: string, record: { result: string; title: string; outcome: Outcome }) {
  const reasons: string[] = []
  const text = summary.trim()
  if (!text) reasons.push('empty')
  if (words(text) > summaryWordLimit) reasons.push('over ' + summaryWordLimit + ' words')
  if (/^\s*(#{1,6}\s|[-*•]\s|\d+[.)]\s)/m.test(text)) reasons.push('structured markup')
  const source = record.result + '\n' + record.title
  const knownUrls = new Set(urls(source)), knownIssues = issues(source), knownShas = shas(source)
  for (const u of urls(text)) if (!knownUrls.has(u)) reasons.push('unknown reference ' + u)
  for (const i of issues(text)) if (!knownIssues.has(i)) reasons.push('unknown reference ' + i)
  for (const h of shas(text)) if (!knownShas.some(k => k.startsWith(h) || h.startsWith(k))) reasons.push('unknown reference ' + h)
  const knownNumbers = numbers(record.result + '\n' + record.title)
  for (const n of numbers(text)) if (!knownNumbers.has(n)) reasons.push('unknown number ' + n)
  const links = urls(record.result)
  if (links.length && !urls(text).some(u => links.includes(u))) reasons.push('missing deliverable link')
  const supported = sentences(record.result).filter(s => !negated.test(s) && !intent.test(s))
  for (const sentence of sentences(text).filter(s => !negated.test(s)))
    for (const [name, re] of claims)
      if (re.test(sentence) && !supported.some(s => re.test(s))) reasons.push(`claim "${name}" not asserted by the report`)
  if (!['verified', 'finished'].includes(record.outcome) && sentences(text).some(s => successClaim.test(s) && !negated.test(s))) reasons.push('claims success for ' + record.outcome)
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] }
}

const lead: Record<Outcome, string> = {
  verified: 'Done', finished: 'Finished', failed: 'Didn’t land', needs_input: 'Waiting on your call', stopped: 'Stopped', working: 'Still on it', unverified: 'Work finished, delivery unconfirmed',
}

/** Factual line from the projection alone. Points to the card rather than cutting the record short. */
export function fallbackSummary(row: Pick<WorkRow, 'title' | 'deliveryDetail'>, outcome: Outcome) {
  const title = row.title.replace(/[.!?\s]+$/, '')
  const detail = row.deliveryDetail?.trim()
  const withDetail = `${lead[outcome]}: ${title}.${detail ? ' ' + detail.replace(/([^.!?])$/, '$1.') : ''} Full record is on the card.`
  return words(withDetail) <= summaryWordLimit ? withDetail : `${lead[outcome]}. Full record is on the card.`
}

export function summaryPrompt(input: { request: string; title: string; result: string; outcome: Outcome; deliveryDetail?: string | null }) {
  return [
    'Rewrite an agent’s finished work report as the owner-facing chat line.',
    `Rules: at most ${summaryWordLimit} words, one or two short sentences, outcome first. Plain prose, no lists, headings or preamble.`,
    'Voice: a calm, dry, competent operative. On a clean success, one understated deadpan line is welcome when it fits naturally, for example "The sidebar has agreed to stay put." Those words only show the voice: never reuse them or their facts. No wit on incidents, failures, blockers or anything unverified, and no filler.',
    'Use only facts in the report. Keep any link to the deliverable exactly. Keep numbers exact or leave them out.',
    'Never upgrade a claim: if the report says something was not merged, deployed, sent or verified, keep that negative or leave it out.',
    `The verified outcome is "${input.outcome}". Only "verified" means an external effect was confirmed. If it failed or is blocked, say plainly why.`,
    'Return only the line.',
    '',
    'Owner request: ' + input.request.slice(0, 2000),
    input.deliveryDetail ? 'Delivery status: ' + input.deliveryDetail : '',
    'Report:',
    input.result,
  ].filter(Boolean).join('\n')
}

/** Canonical Alpha (#930 pack_alpha), in that Alpha's personal owner chat. */
export function alphaOwnsTask(p: Pack, task: string) {
  const alpha = packAlphaContacts(p).alpha
  return !!alpha && p.rows('select 1 from tasks t join conversation_work w on w.task=t.id where t.id=? and t.owner=? and w.thread=?', task, alpha.member, alpha.thread).length > 0
}

/** The task's current owner-visible result and the state it is judged against, or nothing if hidden, superseded, not completed or cancelled. */
function current(p: Pack, task: string, thread: string) {
  return p.rows(`select e.id,json_extract(e.body,'$.text') text,w.revision,w.title,
      (select o.state from conversation_delivery_status o where o.task=w.task
        order by case o.state when 'unverified' then 1 when 'blocked' then 2 when 'waiting' then 3 else 4 end,o.updated desc limit 1) deliveryState,
      (select o.detail from conversation_delivery_status o where o.task=w.task
        order by case o.state when 'unverified' then 1 when 'blocked' then 2 when 'waiting' then 3 else 4 end,o.updated desc limit 1) deliveryDetail
    from conversation_work w join tasks t on t.id=w.task
      join active_threads h on h.id=w.thread join events e on e.task=t.id and e.thread=w.thread and e.author=t.owner
    where w.task=? and w.thread=? and t.state='completed' and w.cancel_requested is null
      and e.kind='text' and json_extract(e.body,'$.conversationTurn') is null
      and json_extract(e.body,'$.chiefReceipt') is null and not exists(select 1 from hidden_messages x where x.event=e.id)
    order by e.rowid desc limit 1`, task, thread)[0] as { id: string; text: string | null; revision: number; title: string; deliveryState: string | null; deliveryDetail: string | null } | undefined
}

function saved(p: Pack, task: string, result: string, basis: string): OwnerSummary | undefined {
  const row = p.rows('select task,result,basis,text,words,method,model from conversation_owner_summaries where task=? and result=? and basis=?', task, result, basis)[0]
  return row && { task: String(row.task), result: String(row.result), basis: String(row.basis), text: String(row.text), words: Number(row.words), method: row.method, model: row.model ?? null }
}

type Complete = { model: string; run: (prompt: string) => Promise<string> }
const inflight = new Map<string, Promise<OwnerSummary | null>>()

/** What a summary is valid for: the visible result, the effective instruction revision and the delivery state. */
function basisOf(p: Pack, row: WorkRow) {
  if (!row.result || !alphaOwnsTask(p, row.id)) return null
  const now = current(p, row.id, row.thread)
  return now?.id === row.result ? { ...now, basis: `${now.revision}/${now.deliveryState ?? 'none'}` } : null
}

/**
 * Owner-facing summary for the canonical Alpha's current task result. One row per (task, result, basis), where the
 * basis is the instruction revision and delivery state, so a receipt transition produces a new summary instead of a stale one.
 * `complete` is the caller's single bounded, metered model call, skipped when the record is already short or the owner asked
 * for detail. Eligibility is checked on every read, so a hidden, superseded, cancelled or reassigned result returns null.
 */
export async function ownerSummary(p: Pack, row: WorkRow, complete?: Complete): Promise<OwnerSummary | null> {
  const now = basisOf(p, row)
  if (!now) return null
  const key = [p.id, row.id, now.id, now.basis].join('\0')
  let run = inflight.get(key)
  if (!run) {
    run = summarize(p, row, now, complete).finally(() => inflight.delete(key))
    inflight.set(key, run)
  }
  const summary = await run
  return summary && basisOf(p, row)?.basis === summary.basis ? summary : null
}

async function summarize(p: Pack, row: WorkRow, now: NonNullable<ReturnType<typeof basisOf>>, complete?: Complete) {
  const existing = saved(p, row.id, now.id, now.basis)
  if (existing) return existing
  const result = String(now.text ?? '')
  const work = p.one('select request from conversation_work where task=?', row.id)
  const steering = p.rows('select text from conversation_instructions where task=? order by revision', row.id).map(r => String(r.text))
  const outcome = outcomeOf({ state: 'completed', deliveryState: now.deliveryState })
  const record = { result, title: now.title, outcome }
  let text: string, method: OwnerSummary['method'], model: string | null = null
  if (explicitDetail(String(work.request), steering)) { text = result; method = 'full' }
  else if (words(result) <= summaryWordLimit && (outcome !== 'unverified' || validateSummary(result, record).ok)) { text = result; method = 'verbatim' }
  else {
    const draft = complete ? await complete.run(summaryPrompt({ request: steering.at(-1) ?? String(work.request), title: now.title, result, outcome, deliveryDetail: now.deliveryDetail })).catch(() => '') : ''
    if (basisOf(p, row)?.basis !== now.basis) return null
    if (draft && validateSummary(draft, record).ok) { text = draft.trim(); method = 'model'; model = complete!.model }
    else { text = fallbackSummary({ title: now.title, deliveryDetail: now.deliveryDetail }, outcome); method = 'fallback' }
  }
  p.run('insert or ignore into conversation_owner_summaries(task,result,basis,text,words,method,model,created) values(?,?,?,?,?,?,?,?)',
    row.id, now.id, now.basis, text, words(text), method, model, Date.now())
  return saved(p, row.id, now.id, now.basis)!
}

const toolPhrase = (tool: string) => {
  const [family, action = ''] = tool.split('.')
  if (tool === 'workspace.edit') return 'Edited files'
  if (tool === 'workspace.push') return 'Push'
  if (tool === 'github.run_workflow') return 'Workflow start'
  if (tool === 'team.consult') return 'Brought in a teammate'
  if (tool === 'team.ask_owner') return 'Asked you'
  if (tool === 'pages.publish') return 'Page publish'
  if (tool === 'connections.send' || tool === 'agentmail.send') return 'Message send'
  if (tool === 'github.pull_request') return 'Worked the pull request'
  if (tool === 'github.watch') return 'Set a merge watch'
  if (tool === 'work.proof') return 'Recorded proof'
  if (family === 'computer') return 'Ran commands'
  if (family === 'github') return 'Checked GitHub'
  if (['source', 'code', 'coding', 'project', 'graph', 'index', 'knowledge', 'docs'].includes(family)) return 'Read the code'
  if (['sentry', 'diagnostics'].includes(family)) return 'Checked diagnostics'
  if (['browser', 'desktop'].includes(family)) return 'Checked it on screen'
  return 'Used ' + family + (action ? ' ' + action.replace(/_/g, ' ') : '')
}
/** Effects whose ok outcome is only an attempt, not a delivery. Delivery success comes from conversation_deliveries receipts. */
const effectTools = new Set(['workspace.push', 'github.run_workflow', 'pages.publish', 'connections.send', 'agentmail.send'])
const failedOutcomes = new Set(['failed', 'denied', 'limited', 'conflict', 'setup_required'])
const unconfirmedOutcomes = new Set(['unknown', 'interrupted'])
const lifecycle: Record<string, (revision: number, attempt: number | null) => string | null> = {
  accepted: () => 'Picked it up.',
  started: (revision, attempt) => revision > 1 ? 'Back on it with your changes.' : (attempt ?? 0) > 1 ? 'Took another run at it.' : null,
  steering_requested: () => 'Got your change.',
  cancellation_requested: () => 'Standing down.',
  cancelled: () => 'Stopped.',
  interrupted: () => 'Interrupted.',
  input_needed: () => 'Needs your call.',
  failed: () => 'Hit a wall.',
}

function toolBeat(tool: string, outcome: string): Pick<Beat, 'text' | 'tone'> {
  const phrase = toolPhrase(tool)
  if (failedOutcomes.has(outcome)) return { text: `${phrase} failed (${outcome.replace(/_/g, ' ')})`, tone: 'fail' }
  if (unconfirmedOutcomes.has(outcome) || outcome !== 'ok') return { text: `${phrase}: outcome unconfirmed`, tone: 'unconfirmed' }
  if (effectTools.has(tool)) return { text: `${phrase} attempted`, tone: 'info' }
  return { text: phrase, tone: 'ok' }
}

/**
 * Up to seven short beats for one task, derived only from durable records of that task's root:
 * work events, tool activity, teammate consultations and delivery receipts. The last beat is the verified outcome.
 */
export function taskBeats(p: Pack, thread: string, task: string, limit = beatLimit): Beat[] {
  const work = p.rows(`select w.task,w.title,t.root,t.state,w.cancel_requested,(select json_object('state',o.state,'detail',o.detail) from conversation_delivery_status o where o.task=w.task
      order by case o.state when 'unverified' then 1 when 'blocked' then 2 when 'waiting' then 3 else 4 end,o.updated desc limit 1) delivery
    from conversation_work w join tasks t on t.id=w.task join active_threads h on h.id=w.thread where w.thread=? and w.task=?`, thread, task)[0]
  if (!work) return []
  const raw: Beat[] = []
  for (const e of p.rows('select id,kind,revision,attempt,at from conversation_work_events where task=? order by seq', task)) {
    const text = lifecycle[e.kind]?.(e.revision, e.attempt)
    if (text) raw.push({ at: e.at, text, tone: ['failed', 'interrupted', 'cancelled'].includes(e.kind) ? 'fail' : 'info', source: { kind: 'work_event', id: e.id } })
  }
  for (const k of p.rows(`select id,tool,outcome,coalesce(finished,at) at from kit_activity where root=? and outcome not in ('running','queued') order by at`, work.root))
    raw.push({ at: k.at, ...toolBeat(k.tool, k.outcome), source: { kind: 'tool', id: k.id } })
  for (const c of p.rows(`select c.child,a.name,c.answer,c.unavailable,t.started at,(select e.at from events e where e.id=c.answer) answered
    from consultations c join tasks t on t.id=c.child join agents a on a.id=t.owner where t.root=? order by t.started`, work.root)) {
    raw.push({ at: c.at, text: `Asked ${c.name}.`, tone: 'info', source: { kind: 'consultation', id: c.child } })
    if (c.answer) raw.push({ at: c.answered ?? c.at, text: `${c.name} came back.`, tone: 'ok', source: { kind: 'consultation', id: c.child } })
    else if (c.unavailable) raw.push({ at: c.at, text: `${c.name} was unavailable.`, tone: 'fail', source: { kind: 'consultation', id: c.child } })
  }
  for (const d of p.rows('select operation,state,detail,updated from conversation_delivery_status where task=? order by updated', task))
    raw.push({ at: d.updated, text: String(d.detail), tone: d.state === 'verified' ? 'ok' : ['blocked', 'unverified'].includes(d.state) ? 'fail' : 'info', source: { kind: 'delivery', id: d.operation } })
  raw.sort((a, b) => a.at - b.at)
  const merged: (Beat & { count: number })[] = []
  for (const b of raw) {
    const last = merged.at(-1)
    if (last && last.text === b.text && last.tone === b.tone) { last.count++; last.at = b.at; last.source = b.source }
    else merged.push({ ...b, count: 1 })
  }
  const beats: Beat[] = merged.map(({ count, ...b }) => ({ ...b, text: count > 1 ? `${b.text} (${count}×).` : b.text.replace(/([^.!?])$/, '$1.') }))
  const delivery = work.delivery ? JSON.parse(work.delivery) : null
  const outcome = work.cancel_requested !== null && !['completed', 'cancelled', 'interrupted'].includes(work.state) ? 'working' : outcomeOf({ state: work.state, deliveryState: delivery?.state })
  if (outcome !== 'working') {
    const error = outcome === 'failed' ? p.rows("select json_extract(body,'$.text') text from events where task=? and kind='error' order by rowid desc limit 1", task)[0]?.text : null
    const text = outcome === 'verified' ? `Done: ${delivery.detail}`.replace(/([^.!?])$/, '$1.')
      : outcome === 'unverified' ? `Delivery unconfirmed: ${delivery?.detail ?? 'no receipt'}`.replace(/([^.!?])$/, '$1.')
      : outcome === 'failed' ? (error ? `Failed: ${String(error).split(/(?<=[.!?])\s/)[0]}` : 'Failed.')
      : lead[outcome] + '.'
    beats.push({ at: merged.at(-1)?.at ?? 0, text, tone: ['verified', 'finished'].includes(outcome) ? 'ok' : outcome === 'needs_input' ? 'info' : outcome === 'unverified' ? 'unconfirmed' : 'fail', source: { kind: 'outcome', id: task } })
  }
  return beats.slice(-limit)
}

/**
 * Summarize the Alpha's newly settled owner chat results. Work accepted before the upgrade keeps its full reply.
 * Saved rows are the only state, so a restart resumes here and a changed result, instruction or receipt is picked up again.
 */
export async function summarizeAlphaResults(p: Pack, complete: (member: string) => Complete) {
  const { alpha } = packAlphaContacts(p)
  if (!alpha) return
  const since = p.rows("select applied from schema_migrations where name='conversation-owner-summaries'")[0]?.applied
  if (since === undefined) return
  const recent = p.rows(`select w.task from conversation_work w join tasks t on t.id=w.task
    where w.thread=? and t.owner=? and w.created>=? and t.state='completed' and w.cancel_requested is null
    order by w.rowid desc limit 20`, alpha.thread, alpha.member, since).map(row => String(row.task))
  for (const id of recent) {
    const now = current(p, id, alpha.thread)
    if (!now || saved(p, id, now.id, `${now.revision}/${now.deliveryState ?? 'none'}`)) continue
    const row = { id, thread: alpha.thread, title: now.title, state: 'completed', result: now.id }
    const summary = await ownerSummary(p, row, complete(alpha.member))
    if (summary) p.tx(() => syncConversationLiveMessage(p, id))
  }
}
