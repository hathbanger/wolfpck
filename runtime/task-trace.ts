import { shownState } from './answerable.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { toolCallActivity } from './toolkit/schema.ts'

export const taskTraceSchema = `
CREATE TABLE IF NOT EXISTS task_thoughts(id INTEGER PRIMARY KEY, task TEXT NOT NULL, segment TEXT, at INTEGER NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS task_thoughts_task ON task_thoughts(task, id);
CREATE TABLE IF NOT EXISTS task_public_updates(id INTEGER PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS task_public_updates_recent ON task_public_updates(task, at DESC, id DESC);`

const feedLimit = 7
const historyStreamSize = 32
export const taskFeedRefreshLimit = 64

export function recordPublicTaskUpdate(p: Pack, task: string, raw: unknown, at = Date.now()) {
  if (typeof raw !== 'string') return
  const text = scrub(raw).replace(/\s+/g, ' ').trim()
  if (!text) return
  const last = p.rows('select text from task_public_updates where task=? order by at desc,id desc limit 1', task)[0]
  if (last?.text === text) return
  p.run('insert into task_public_updates(task,at,text) values(?,?,?)', task, at, text)
}

export type TaskFeedItem =
  | { id: string; kind: 'update'; at: number; text: string }
  | { id: string; kind: 'tool'; at: number; tool: string; outcome: string; finished?: number | null }

export type TaskFeedCursor = { updateSeq: number; toolSeq: number }
export type TaskFeedHistoryItem = TaskFeedItem & { seq: number; pending?: boolean }
export type TaskFeedPage = { items: TaskFeedHistoryItem[]; cursor: TaskFeedCursor; hasMore: boolean }

type FeedRow = { id: number | string; at: number; text?: string; tool?: string; outcome?: string; finished?: number | null }

function updateItem(row: FeedRow, preview = false): TaskFeedItem {
  const text = row.text!
  return { id: 'update:' + row.id, kind: 'update', at: row.at,
    text: preview && text.length > 180 ? text.slice(0, 179).trimEnd() + '…' : text }
}

function toolItem(row: FeedRow, state: string): TaskFeedItem {
  const outcome = row.outcome!
  return { id: 'tool:' + row.id, kind: 'tool', at: row.at, tool: row.tool!,
    ...(row.finished !== undefined ? { finished: row.finished } : {}),
    outcome: ['running','queued'].includes(outcome) && ['completed','cancelled','interrupted','blocked','failed'].includes(state)
      ? state === 'cancelled' || state === 'interrupted' ? state : 'unknown'
      : outcome }
}

export function taskFeedActivity(p: Pack, task: string): TaskFeedItem[] {
  const t = p.one('select root,state from tasks where id=?', task)
  const updates = p.rows(`select id,at,text from task_public_updates
    where task=? order by at desc,id desc limit ?`, task, feedLimit)
    .reverse().map(r => updateItem(r as FeedRow, true))
  const tools = p.rows(`select k.id,k.at,k.tool,k.outcome,k.finished from kit_activity k join segments s on s.id=k.run
    where k.root=? and s.task=? and ${toolCallActivity} order by k.at desc,k.rowid desc limit ?`, t.root, task, feedLimit)
    .reverse().map(r => toolItem(r as FeedRow, t.state))
  return [...updates, ...tools].sort((a, b) => a.at - b.at)
}

const pendingToolOutcomes = new Set(['queued', 'running', 'waiting_for_authorization'])
type HistoryRow = FeedRow & { seq: number }

function historyTool(row: HistoryRow, state: string): TaskFeedHistoryItem {
  return { ...toolItem(row, state), seq: row.seq, pending: pendingToolOutcomes.has(row.outcome!) }
}

// Poll by insertion, not display time. A tool and an update can be written in
// either order in the same millisecond, including between polls. Each stream
// advances independently; clients display by (at, kind, seq).
export function taskFeedHistory(p: Pack, task: string, after: TaskFeedCursor = { updateSeq: 0, toolSeq: 0 }): TaskFeedPage {
  const t = p.one('select root,state from tasks where id=?', task)
  const limit = historyStreamSize + 1
  const updates = p.rows(`select id,at,id seq,text from task_public_updates
    where task=? and id>? order by id limit ?`, task, after.updateSeq, limit) as HistoryRow[]
  const tools = p.rows(`select k.id,k.at,k.rowid seq,k.tool,k.outcome from kit_activity k join segments s on s.id=k.run
    where k.root=? and s.task=? and ${toolCallActivity} and k.rowid>? order by k.rowid limit ?`,
    t.root, task, after.toolSeq, limit) as HistoryRow[]
  const updatePage = updates.slice(0, historyStreamSize)
  const toolPage = tools.slice(0, historyStreamSize)
  return {
    items: [...updatePage.map(row => ({ ...updateItem(row), seq: row.seq })), ...toolPage.map(row => historyTool(row, t.state))],
    cursor: { updateSeq: updatePage.at(-1)?.seq ?? after.updateSeq, toolSeq: toolPage.at(-1)?.seq ?? after.toolSeq },
    hasMore: updates.length > historyStreamSize || tools.length > historyStreamSize,
  }
}

export function taskFeedHistoryOutcomes(p: Pack, task: string, ids: string[]): TaskFeedHistoryItem[] {
  if (!ids.length) return []
  if (ids.length > taskFeedRefreshLimit) throw Error('Too many activity rows')
  const t = p.one('select root,state from tasks where id=?', task)
  const rows = p.rows(`select k.id,k.at,k.rowid seq,k.tool,k.outcome from kit_activity k join segments s on s.id=k.run
    where k.root=? and s.task=? and ${toolCallActivity} and k.id in (${ids.map(() => '?').join(',')})`,
    t.root, task, ...ids) as HistoryRow[]
  return rows.map(row => historyTool(row, t.state))
}

const thoughtLimit = 600
const thoughtsPerTask = 400
const stepLimit = 300

export function thoughtText(raw: unknown) {
  const parts = Array.isArray(raw) ? raw : [raw]
  const text = parts.map(part => typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : '').filter(Boolean).join('\n')
  const clean = scrub(text).replace(/\*\*([^*]+)\*\*/g, '$1').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim()
  return clean.length > thoughtLimit ? clean.slice(0, thoughtLimit - 1).trimEnd() + '…' : clean
}

export function recordThought(p: Pack, task: string, segment: string | null, raw: unknown, at = Date.now()) {
  const text = thoughtText(raw)
  if (!text) return false
  const { n } = p.one('select count(*) n from task_thoughts where task=?', task)
  if (n >= thoughtsPerTask) return false
  const last = p.rows('select text from task_thoughts where task=? order by id desc limit 1', task)[0]
  if (last?.text === text) return false
  p.run('insert into task_thoughts(task,segment,at,text) values(?,?,?,?)', task, segment, at, text)
  return true
}

export function latestThought(p: Pack, task: string) {
  return (p.rows('select text from task_thoughts where task=? order by id desc limit 1', task)[0]?.text as string | undefined) ?? null
}

export type TraceStep =
  | { kind: 'thought'; at: number; text: string }
  | { kind: 'tool'; at: number; finished: number | null; tool: string; outcome: string }

export function taskTrace(p: Pack, task: string) {
  const t = p.rows(`select t.id,${shownState()} state,t.started from tasks t where t.id=?`, task)[0]
  if (!t) throw Error('No such task')
  const thoughts = p.rows('select at,text from task_thoughts where task=? order by id desc limit ?', task, stepLimit + 1)
    .map(r => ({ kind: 'thought' as const, at: Number(r.at), text: String(r.text) }))
  const tools = p.rows(`select k.at,k.finished,k.tool,k.outcome from kit_activity k join segments s on s.id=k.run
    where s.task=? and ${toolCallActivity} order by k.at desc limit ?`, task, stepLimit + 1)
    .map(r => ({ kind: 'tool' as const, at: Number(r.at), finished: r.finished === null ? null : Number(r.finished), tool: String(r.tool), outcome: String(r.outcome) }))
  const counts = p.one(`select (select count(*) from task_thoughts where task=?) thoughts,
    count(*) tools,
    count(*) filter (where k.outcome in ('failed','denied','limited','conflict','setup_required')) failed,
    count(*) filter (where k.outcome in ('unknown','interrupted')) unconfirmed
    from kit_activity k join segments s on s.id=k.run where s.task=? and ${toolCallActivity}`, task, task)
  const all: TraceStep[] = [...thoughts, ...tools].sort((a, b) => a.at - b.at || (a.kind === b.kind ? 0 : a.kind === 'thought' ? -1 : 1))
  const usage = p.one(`select count(*) calls, coalesce(sum(input),0) input, coalesce(sum(cached),0) cached, coalesce(sum(output),0) output,
    coalesce(sum(reasoning),0) reasoning, coalesce(sum(total),0) total, coalesce(sum(ms),0) ms, sum(cost) cost from model_usage where task=?`, task)
  return {
    task: t.id as string,
    state: t.state as string,
    started: t.started === null ? null : Number(t.started),
    last: all.length ? Math.max(...all.map(x => x.kind === 'tool' ? x.finished ?? x.at : x.at)) : null,
    steps: all.slice(-stepLimit),
    truncated: Number(counts.thoughts) + Number(counts.tools) > stepLimit,
    stats: {
      thoughts: Number(counts.thoughts), tools: Number(counts.tools),
      failedTools: Number(counts.failed), unconfirmedTools: Number(counts.unconfirmed),
    },
    usage: {
      calls: Number(usage.calls), input: Number(usage.input), cached: Number(usage.cached), output: Number(usage.output),
      reasoning: Number(usage.reasoning), total: Number(usage.total), ms: Number(usage.ms), cost: usage.cost === null ? null : Number(usage.cost),
    },
  }
}

export type TaskTrace = ReturnType<typeof taskTrace>
