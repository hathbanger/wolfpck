import { createHash } from 'node:crypto'
import { DatabaseSync, constants, type SQLInputValue, type StatementSync } from 'node:sqlite'

// Table name to the columns read from it. A read that names no column, such as count(*), leaves the set empty.
export type Reads = Map<string, Set<string>>

type Query = { sql: string; reads: Reads; custom: boolean }
type Call = { query: Query; method: 'all' | 'get'; args: SQLInputValue[]; hash: string | undefined; ms: number }
export type Recording = { calls: Call[]; hidden: Reads; stray: Reads }

const maxRows = 2000
const digest = (value: unknown) => {
  if (Array.isArray(value) && value.length > maxRows) return undefined
  try {
    return createHash('sha1')
      .update(JSON.stringify(value) ?? '')
      .digest('base64')
  } catch {
    return undefined
  }
}
function add(reads: Reads, table: string, column: string | null) {
  let columns = reads.get(table)
  if (!columns) reads.set(table, (columns = new Set()))
  if (column) columns.add(column.toLowerCase())
}

// A source is `table insert`, `table delete`, `table update` or `table.column`, as the write counters name it.
function touches(reads: Reads, source: string) {
  const dot = source.indexOf('.')
  if (dot < 0) return reads.has(source.slice(0, source.indexOf(' ')))
  return !!reads.get(source.slice(0, dot))?.has(source.slice(dot + 1).toLowerCase())
}
const touched = (reads: Reads, sources: string[]) => sources.some((source) => touches(reads, source))

// Runs a snapshot build and learns what it reads, with SQLite's authorizer (views resolve to their tables). For tables in
// `keep` it also remembers each query and a hash of its answer, so a later write to one can be checked without a rebuild.
export function recordReads<T>(
  db: DatabaseSync,
  fn: () => T,
  keep: ReadonlySet<string> = new Set(),
): { value: T; reads: Reads; recording: Recording } {
  const reads: Reads = new Map()
  const recording: Recording = { calls: [], hidden: new Map(), stray: new Map() }
  const custom = new Set(
    (db.prepare('select distinct name from pragma_function_list where builtin=0').all() as { name: string }[]).map(
      (f) => f.name.toLowerCase(),
    ),
  )
  let preparing: Query | undefined
  let executing = 0
  let active = true
  db.setAuthorizer((code, a, b, schema) => {
    if (code === constants.SQLITE_FUNCTION && preparing && b && custom.has(b.toLowerCase())) preparing.custom = true
    if (code === constants.SQLITE_READ && schema !== 'temp' && a) {
      let columns = reads.get(a)
      if (!columns) reads.set(a, (columns = new Set()))
      if (b) columns.add(b)
      // A read while a query runs comes from a function the query calls. Any other read belongs to a statement kept from earlier.
      add(executing ? recording.hidden : preparing ? preparing.reads : recording.stray, a, b)
    }
    return constants.SQLITE_OK
  })
  const prepare = DatabaseSync.prototype.prepare
  const recorded = (sql: string, ...options: []): StatementSync => {
    if (executing) return prepare.call(db, sql, ...options)
    const query: Query = { sql, reads: new Map(), custom: false }
    preparing = query
    let statement: StatementSync
    try {
      statement = prepare.call(db, sql, ...options)
    } finally {
      preparing = undefined
    }
    for (const method of ['all', 'get', 'iterate', 'run'] as const) {
      const native = statement[method] as (...args: SQLInputValue[]) => unknown
      const call = (...args: SQLInputValue[]) => {
        if (!active || executing) return native.apply(statement, args)
        const started = performance.now()
        executing++
        let value: unknown
        try {
          value = native.apply(statement, args)
        } finally {
          executing--
        }
        const ms = performance.now() - started
        const kept = query.custom || [...query.reads.keys()].some((table) => keep.has(table))
        const answer = method === 'all' || method === 'get'
        recording.calls.push({
          query,
          method: answer ? method : 'all',
          args,
          hash: kept && answer ? digest(value) : undefined,
          ms,
        })
        return value
      }
      Object.defineProperty(statement, method, { value: call, configurable: true, writable: true })
    }
    return statement
  }
  Object.defineProperty(db, 'prepare', { value: recorded, configurable: true, writable: true })
  try {
    return { value: fn(), reads, recording }
  } finally {
    active = false
    Reflect.deleteProperty(db, 'prepare')
    db.setAuthorizer(null)
  }
}

// Whether every query the changed sources can affect still gives the answer it gave during the recorded build. A build is
// decided by its answers, so if none moved, building again would give the same snapshot. Undefined when that can't be
// told, or when asking would cost more than `budget` ms.
export function sameAnswers(
  db: DatabaseSync,
  { calls, hidden, stray }: Recording,
  sources: string[],
  budget: number,
): boolean | undefined {
  if (!sources.length || touched(stray, sources)) return undefined
  const through = touched(hidden, sources)
  const affected = calls.filter(({ query }) => (through && query.custom) || touched(query.reads, sources))
  if (affected.some((call) => call.hash === undefined) || affected.reduce((sum, call) => sum + call.ms, 0) > budget)
    return undefined
  const statements = new Map<string, StatementSync>()
  for (const { query, method, args, hash } of affected) {
    let statement = statements.get(query.sql)
    if (!statement) statements.set(query.sql, (statement = db.prepare(query.sql)))
    if (digest(statement[method](...args)) !== hash) return false
  }
  return true
}
