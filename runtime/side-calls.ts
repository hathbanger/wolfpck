import { connectedTool } from './extensions/connected.ts'
import { effectOf } from './outside-content.ts'
import { repairOn } from './side-holds.ts'
import { confirmNews, giveNews, meaning } from './side-news.ts'
import { sideOfThread, type SideSession } from './side-sessions.ts'
import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { toolSpec, type Principal, type Row, type ToolId } from './toolkit/contracts.ts'
import { scrubSource } from './credential-redaction.ts'

// Wolfpack keeps no tool inputs and few results. A side session is the exception: its main session may read all of it,
// and it has to remember its own work on providers that start over at every step.
const inputLimit = 8_000
const resultLimit = 20_000

// These touch only Wolfpack's own records or a working copy.
const local = new Set([
  'read',
  'index',
  'source',
  'external docs',
  'verify',
  'ask',
  'record',
  'compose',
  'suggest',
  'edit',
  'check permissions',
  'list channels',
  'read message',
])

/** What this call changes outside the session's own notes, from the tool's own description. */
export const changes = (tool: ToolId, input: Row) =>
  effectOf(tool, input) ??
  (connectedTool(tool)?.spec.verb === 'write' ? 'publish' : undefined) ??
  (local.has(toolSpec(tool).permission) || ['github.issue_update', 'github.watch', 'work.side'].includes(tool)
    ? undefined
    : 'change')

/**
 * Holds a change back once when the owner has written in the parent chat since, and while a repair works on the same
 * pull request. The agent reads what is new and decides. Nothing here judges the wording.
 */
export function holdChange(p: Pack, c: Principal, tool: ToolId, input: Row, call: string) {
  if (c.side !== 'side') return
  confirmNews(p, c.run, call)
  const side = sideOfThread(p, c.session)
  if (!side || tool === 'work.side' || !changes(tool, input)) return
  if (side.stage === 'stopping')
    return {
      outcome: 'cancelled' as const,
      summary: 'Your main session stopped this work. End your step now.',
      data: null,
    }
  const news = giveNews(p, side, c.run)
  if (news)
    return {
      outcome: 'stale' as const,
      summary:
        'Nothing was changed. There are new messages you had not read. Read them, and make this call again only if it still fits.',
      data: { ...news, meaning: meaning(side) },
    }
  if (repairOn(p, side, githubItemLink(input.target)?.url))
    return {
      outcome: 'conflict' as const,
      summary:
        'Nothing was changed. A repair is working on this pull request now. Wait for the pull request to change.',
      data: null,
    }
}

const kept = (value: unknown, limit: number) => {
  const text =
    value === undefined || value === null ? '' : scrubSource(typeof value === 'string' ? value : JSON.stringify(value))
  return { text: text.slice(0, limit), cut: text.length > limit }
}

function checkState(outcome: string, exit: unknown) {
  if (outcome === 'ok' && exit === 0) return 'passed'
  if (outcome === 'stale' || outcome === 'denied') return 'skipped'
  if (outcome === 'cancelled' || outcome === 'unknown') return outcome
  return outcome === 'partial' ? 'unverified' : 'failed'
}

export function recordSideCall(
  p: Pack,
  c: Principal,
  call: {
    id: string
    tool: ToolId
    input: unknown
    result: { outcome: string; summary: string; data: unknown }
    at: number
  },
) {
  const side = c.side === 'side' ? sideOfThread(p, c.session) : undefined
  const task = side && p.rows('select task from segments where id=?', c.run)[0]?.task
  if (!task) return
  const input = kept(call.input, inputLimit)
  const result = kept(call.result.data, resultLimit)
  p.tx(() => {
    p.run(
      'insert or ignore into side_calls(invocation,side,task,tool,effect,input,result,cut,outcome,summary,at) values(?,?,?,?,?,?,?,?,?,?,?)',
      call.id,
      side.id,
      task,
      call.tool,
      changes(call.tool, (call.input ?? {}) as Row) ?? null,
      input.text,
      result.text,
      Number(input.cut) + 2 * Number(result.cut),
      call.result.outcome,
      scrubSource(call.result.summary),
      call.at,
    )
    if (c.sideCheckRequest && call.tool === 'computer.run') {
      const exit = (call.result.data as Row | null)?.exitCode
      const state = checkState(call.result.outcome, exit)
      p.run(
        "update side_checks set finished=?,state=?,exit_code=? where request=? and invocation=? and state='running'",
        call.at,
        state,
        Number.isInteger(exit) ? exit : null,
        c.sideCheckRequest,
        call.id,
      )
    }
  })
}

/** After it closes, inputs and results go when the toolkit's other results do. What was called stays. */
export function expireSideCalls(p: Pack, now = Date.now()) {
  return p.run(
    `update side_calls set input=null,result=null where (input is not null or result is not null) and side in
      (select id from side_sessions where closed<?-(select retention from kit_settings)*86400000)`,
    now,
  ).changes
}

/** Whether what this run read is still open to the agent. */
export const revokedRun = `exists(select 1 from kit_exposure x join kit_epoch e on e.member=x.member and e.resource=x.resource
  where x.context=RUN and x.epoch<e.epoch)`
export const runRevoked = (run: string) => revokedRun.replace('RUN', run)
export const toolRevoked = (tool: string, member: string) =>
  `(exists(select 1 from kit_disabled where tool=${tool}) or exists(select 1 from kit_denials where resource=${tool} and member=${member}))`
