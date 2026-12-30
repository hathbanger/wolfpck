import type { ToolId } from '../toolkit/contracts.ts'

/** What a job in an Oracle's store is. A chat that is neither is given no tools. */
export type OracleRole = { kind: 'strategist' } | { kind: 'idea'; idea: string } | { kind: 'none' }

type Reads = 'any' | readonly string[]

/**
 * Everything an Oracle may use, action by action. It thinks: it changes its own map and reads its Pack, and
 * has no way to write, send, publish, spend or run anything. A tool or action that is not listed is refused,
 * so a new one stays out until somebody adds it here. '' stands for a call that names no action.
 */
const packReads: Partial<Record<ToolId, Reads>> = {
  'pack.schema': 'any',
  'pack.query': 'any',
  'memory.search': 'any',
  'knowledge.search': 'any',
  'source.read': 'any',
  'code.inspect': 'any',
  'github.issues': 'any',
  'github.repository': ['', 'workflows', 'files', 'runs', 'jobs', 'job_diagnostics', 'job_log', 'release'],
  'github.pull_request': ['inspect'],
}
const ownTools: Record<'strategist' | 'idea', Partial<Record<ToolId, Reads>>> = {
  strategist: {
    'toolkit.list': 'any',
    'oracle.map': 'any',
    'oracle.change': 'any',
    'oracle.ask': 'any',
  },
  idea: {
    'toolkit.list': 'any',
    'oracle.map': 'any',
    'oracle.change': ['add', 'edit', 'link', 'unlink'],
  },
}

const reads = (role: OracleRole, tool: ToolId): Reads | undefined =>
  role.kind === 'none' ? undefined : (ownTools[role.kind][tool] ?? packReads[tool])

export const oracleAllows = (role: OracleRole, tool: ToolId) => reads(role, tool) !== undefined

export function oracleAllowsAction(role: OracleRole, tool: ToolId, action: unknown) {
  const allowed = reads(role, tool)
  return allowed === 'any' || !!allowed?.includes(typeof action === 'string' ? action : '')
}

/** Reads that go to the Pack. Its Oracle's own database holds none of this. */
export const readsPack = (tool: ToolId) => packReads[tool] !== undefined
