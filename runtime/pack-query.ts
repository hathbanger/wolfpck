import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

export const hiddenColumn = /token|secret|password|passphrase|credential|pubkey|private_?key|api_?key|cookie|authorization/i
export const queryTimeoutMs = 10_000
const outputCap = 120_000

const worker = `
const { parentPort, workerData } = require('node:worker_threads')
const { DatabaseSync, constants: c } = require('node:sqlite')
const hidden = new RegExp(workerData.hidden, 'i')
const blocked = /^(load_extension|readfile|writefile|edit|fts3_tokenizer)$/i
const db = new DatabaseSync(workerData.file, { readOnly: true })
let preparing = false
try {
  db.exec('pragma query_only = 1; begin')
  const restricted = !!db.prepare("select 1 from pages where revoked is not null or coalesce(access,(select page_access from pack limit 1)) is not null limit 1").get()
  db.setAuthorizer((action, a1, a2) => {
    if (action === c.SQLITE_SELECT || action === c.SQLITE_RECURSIVE) return c.SQLITE_OK
    if (action === c.SQLITE_READ) {
      if ((a1 ?? '').toLowerCase()==='pages' && (/^(body|access)$/i.test(a2) || restricted && /^title$/i.test(a2))) return c.SQLITE_IGNORE
      if (/^(?:swarm|watering|therapy)_/i.test(a1 ?? '') || ['job_coordination_artifacts', 'dexter_scope_key', 'durable_goal_receipts', 'owner_report_pages', 'page_notes', 'page_leads', 'page_work', 'page_embeds', 'page_inbox', 'page_rooms', 'page_turns', 'page_dialogue', 'page_ballots', 'page_actions', 'model_evaluation_records', 'toolkit_failure_inputs', 'routine_baselines', 'routine_delivery_reviews', 'routine_usefulness', 'reply_feedback', 'agent_role_versions'].includes((a1 ?? '').toLowerCase())) return c.SQLITE_DENY
      return hidden.test(a2 ?? '') ? c.SQLITE_IGNORE : c.SQLITE_OK
    }
    if (action === c.SQLITE_FUNCTION) return blocked.test(a2 ?? '') ? c.SQLITE_DENY : c.SQLITE_OK
    return c.SQLITE_DENY
  })
  preparing = true
  const statement = db.prepare(workerData.sql)
  preparing = false
  const rows = []
  let truncated = false
  for (const row of statement.iterate()) {
    if (rows.length >= workerData.limit) { truncated = true; break }
    rows.push(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? '<' + v.length + ' bytes>' : v])))
  }
  parentPort.postMessage({ columns: statement.columns().map((x) => x.name), rows, truncated })
} catch (e) {
  const schemaIssue = preparing && e?.errcode === 1 && /^no such (table|column):/i.exec(e.message)
  parentPort.postMessage({ failure: schemaIssue ? 'missing_' + schemaIssue[1].toLowerCase() : 'invalid_query' })
} finally {
  db.close()
}
`

type SchemaIssue = 'missing_table' | 'missing_column'

export class QueryError extends Error {
  readonly schemaIssue?: SchemaIssue
  constructor(message: string, schemaIssue?: SchemaIssue) {
    super(message)
    this.schemaIssue = schemaIssue
  }
}

function queryError(failure: unknown) {
  if (failure === 'missing_table') return new QueryError('SQLite could not find a table in this Pack query.', failure)
  if (failure === 'missing_column') return new QueryError('SQLite could not find a column in this Pack query.', failure)
  return new QueryError('SQLite could not run this as an authorized read-only query.')
}

export async function packQuery(p: Pack, sql: string, limit = 100) {
  const text = sql.trim().replace(/;\s*$/, '')
  if (!/^(select|with)\b/i.test(text) || text.includes(';')) throw new QueryError('Send one read-only SELECT or WITH statement.')
  const started = performance.now()
  const out = await new Promise<{ columns: string[]; rows: Record<string, unknown>[]; truncated: boolean }>((resolve, reject) => {
    const w = new Worker(worker, { eval: true, workerData: { file: join(p.dir, 'state.sqlite'), sql: text, limit, hidden: hiddenColumn.source } })
    const timer = setTimeout(() => { void w.terminate(); reject(new QueryError(`The query ran longer than ${queryTimeoutMs / 1000} seconds. Narrow it with WHERE, an indexed column or a LIMIT.`)) }, queryTimeoutMs)
    w.once('message', (m) => { clearTimeout(timer); void w.terminate(); if (m.failure) reject(queryError(m.failure)); else resolve(m) })
    w.once('error', () => { clearTimeout(timer); reject(new QueryError('The Pack query worker could not finish.')) })
  })
  let rows = out.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? scrub(v) : v])))
  let truncated = out.truncated
  while (rows.length && JSON.stringify(rows).length > outputCap) {
    rows = rows.slice(0, Math.floor(rows.length / 2))
    truncated = true
  }
  return { columns: out.columns, rows, truncated, ms: Math.round(performance.now() - started) }
}

// Only suggest inline columns for a single bare FROM target. A quoted name,
// alias, join, subquery or CTE is better handled by the explicit schema tool.
function simpleQueryTable(sql: string) {
  const text = sql.trim().replace(/;\s*$/, '')
  if (/['"`\[\]]|--|\/\*|\b(?:join|union|intersect|except)\b/i.test(text) ||
      text.match(/\bselect\b/gi)?.length !== 1 || text.match(/\bfrom\b/gi)?.length !== 1) return
  return /^select\b[\s\S]*?\bfrom\s+(?:main\.)?([a-z_][a-z0-9_]{0,79})(?=\s*$|\s+(?:where|group\s+by|having|order\s+by|limit)\b)/i.exec(text)?.[1]
}

const tableNames = (p: Pack) =>
  (p.rows("select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not glob 'swarm_*' and name not glob 'watering_*' and name not glob 'therapy_*' and name not in ('job_coordination_artifacts','dexter_scope_key','durable_goal_receipts','owner_report_pages','page_notes', 'page_leads','page_work','page_embeds','page_inbox','page_rooms','page_turns','page_dialogue','page_ballots','page_actions','model_evaluation_records','toolkit_failure_inputs', 'routine_baselines', 'routine_delivery_reviews', 'routine_usefulness', 'reply_feedback', 'agent_role_versions') order by name") as { name: string }[]).map(t => t.name)
const safeSchemaName = (name: string) => /^[a-z_][a-z0-9_]{0,79}$/i.test(name) && !hiddenColumn.test(name)

export function packQueryRepair(p: Pack, sql: string, issue: SchemaIssue) {
  const target = simpleQueryTable(sql)?.toLowerCase()
  const tables = target ? tableNames(p).filter(safeSchemaName) : []
  const table = issue === 'missing_column' ? tables.find(name => name.toLowerCase() === target) : undefined
  const next = {tool:'pack.schema' as const,input:table ? {table} : {}}
  if (table) {
    const columns = (p.rows('select name from pragma_table_info(?) order by cid', table) as { name: string }[])
      .map(row => row.name).filter(safeSchemaName)
    if (columns.length) return {issue, table, columns:columns.slice(0, 24), ...(columns.length > 24 ? {next} : {})}
  }
  const matches = issue === 'missing_table' && target && target.length >= 4
    ? tables.filter(name => name.length >= 4 && (name.toLowerCase().startsWith(target.slice(0, -1)) || target.startsWith(name.toLowerCase()))).slice(0, 6)
    : []
  return {issue, ...(matches.length ? {matchingTables:matches} : {}), next}
}

// Common names in owner requests. Only schema discovery resolves these hints.
// SQL still needs the actual table name, and a real table always takes precedence.
const schemaHints = new Map([
  ['tool_invocations', 'kit_activity'], ['tool_calls', 'kit_activity'],
  ['messages', 'events'], ['watches', 'github_watches'], ['members', 'agents'],
])

export function packSchema(p: Pack, table?: string) {
  const tables = tableNames(p)
  const describe = (name: string) => {
    const columns = p.rows('select name, type, pk from pragma_table_info(?)', name) as { name: string; type: string; pk: number }[]
    return { table: name, columns: columns.map((c) => ({ name: c.name, type: c.type, ...(c.pk ? { primaryKey: true } : {}), ...(hiddenColumn.test(c.name) ? { hidden: true } : {}) })) }
  }
  if (table) {
    const name = tables.includes(table) ? table : schemaHints.get(table.toLowerCase())
    if (!name || !tables.includes(name)) throw new QueryError('This table is unavailable. Call pack.schema without a table to list them.')
    return { tables: [describe(name)] }
  }
  return {
    tables: tables.map((name) => ({ table: name, columns: (p.rows('select name from pragma_table_info(?)', name) as { name: string }[]).map((c) => c.name).join(', ') })),
  }
}
