import type { Pack } from './store.ts'
import { isCoding } from './toolkit/coding/settings.ts'
import { KitError, type Row, type ToolId } from './toolkit/contracts.ts'

// A write that was cut off may have landed. A job can go on past one only when Wolfpack itself can find out, or can
// make sure it is not repeated:
//   sends     Wolfpack records where a comment or issue is going, and its hidden marker, just before it leaves. Nothing
//             else goes to that place until GitHub has been searched for the marker.
//   commands  Nobody can tell what a command did. Until the owner chooses Retry, only the read-only sandbox runs.
// Any other cut-off write keeps the job stopped.
const commands = ['computer.terminal', 'computer.run']
const inspections: Partial<Record<ToolId, readonly string[]>> = {
  'github.issue_update': ['inspect', 'diff'],
  'github.pull_request': ['inspect'],
}
const keep = 30 * 24 * 60 * 60_000
const minute = 60_000

/** Where a comment or issue is going, and the list that would show it. */
export type Send = { place: string; list: string; marker: string }

/** Notes a call that can only read, so losing it leaves nothing to confirm. */
export function noteInspection(p: Pack, invocation: string, root: string, tool: ToolId, input: Row, now = Date.now()) {
  if (!inspections[tool]?.includes(input.action ?? 'inspect')) return
  p.run('delete from write_attempts where at<? and (held is null or settled is not null)', now - keep)
  p.run(
    'insert into write_attempts(invocation,root,tool,at,settled) values(?,?,?,?,?)',
    invocation,
    root,
    tool,
    now,
    now,
  )
}

/** Call just before the request leaves. */
export function noteSend(p: Pack, invocation: string, root: string, tool: ToolId, send: Send, now = Date.now()) {
  p.run(
    'insert into write_attempts(invocation,root,tool,at,place,list,marker) values(?,?,?,?,?,?,?)',
    invocation,
    root,
    tool,
    now,
    send.place,
    send.list,
    send.marker,
  )
}

/** GitHub confirmed the write, or refused it. */
export function settleSend(p: Pack, marker: string, landed: boolean, now = Date.now()) {
  for (const { invocation } of p.rows(
    'update write_attempts set settled=? where marker=? and settled is null returning invocation',
    now,
    marker,
  ))
    p.run(
      "update kit_activity set outcome=? where id=? and outcome in ('unknown','interrupted','cancelled')",
      landed ? 'ok' : 'cancelled',
      invocation,
    )
}

type Lookup = (route: string) => Promise<any>

/** Searches everything GitHub lists since just before the send for its marker. */
async function lookUp(send: Row, api: Lookup) {
  const since = new Date(send.at - 5 * minute).toISOString()
  for (let page = 1; page <= 10; page++) {
    const items = await api(`${send.list}since=${since}&per_page=100&page=${page}`)
    if (!Array.isArray(items)) break
    const found: Row | undefined = items.find(
      (item) => typeof item?.body === 'string' && item.body.includes(send.marker),
    )
    if (found || items.length < 100) return { found, complete: true }
  }
  return { found: undefined, complete: false }
}

/** Whether GitHub shows that this exact send never arrived. Anything short of proof is no. */
export async function neverArrived(p: Pack, marker: string, api: Lookup) {
  const [send] = p.rows(
    'select * from write_attempts where marker=? and settled is null order by at desc limit 1',
    marker,
  )
  if (!send || Date.now() - send.at < minute) return false
  const { found, complete } = await lookUp(send, api)
  if (found || !complete) return false
  settleSend(p, marker, false)
  return true
}

/**
 * Finds out what happened to earlier unconfirmed sends to the same place. Throws unless each is known not to be there.
 */
export async function settleEarlierSends(
  p: Pack,
  root: string,
  place: string,
  api: Lookup,
  check: () => void | Promise<void>,
) {
  const open = p.rows(
    `select w.* from write_attempts w where w.root=? and w.place=? and w.settled is null
      and not exists(select 1 from kit_activity k where k.id=w.invocation and k.outcome in ('queued','running')) order by w.at`,
    root,
    place,
  )
  for (const send of open) {
    if (Date.now() - send.at < minute)
      throw new KitError(
        'conflict',
        'An earlier write here was cut off less than a minute ago. Wait a minute, then repeat this call. Wolfpack will first check whether it landed.',
        undefined,
        undefined,
        { code: 'unconfirmed' },
      )
    const { found, complete } = await lookUp(send, api)
    await check()
    if (!found && !complete)
      throw new KitError(
        'conflict',
        'An earlier write here was cut off and Wolfpack could not check all of GitHub’s list for it. Leave this step and say that it is unconfirmed.',
        undefined,
        undefined,
        { code: 'unconfirmed' },
      )
    settleSend(p, send.marker, !!found)
    if (found)
      throw new KitError(
        'conflict',
        'The earlier write that was cut off did land: ' + String(found.html_url) + '. Use it. Nothing new was sent.',
        undefined,
        undefined,
        { code: 'unconfirmed' },
      )
  }
}

/**
 * Lets a job continue past its cut-off writes. All or nothing: one that Wolfpack cannot settle or contain keeps the job
 * stopped.
 */
export function holdUnknownWrites(p: Pack, root: string, { commands: allowCommands = false } = {}, now = Date.now()) {
  const writes = p.rows(
    `select k.id,k.tool,w.place,w.settled from kit_activity k left join write_attempts w on w.invocation=k.id
      where k.root=? and k.outcome in ('unknown','interrupted')`,
    root,
  )
  if (writes.some((w) => !w.place && !w.settled && !(allowCommands && commands.includes(w.tool)))) return false
  for (const { id, tool, settled } of writes) {
    if (!settled)
      p.run(
        `insert into write_attempts(invocation,root,tool,at,held) values(?,?,?,?,?)
          on conflict(invocation) do update set held=excluded.held`,
        id,
        root,
        tool,
        now,
        now,
      )
    p.run("update kit_activity set outcome='cancelled' where id=?", id)
  }
  return true
}

export const commandHeld = (p: Pack, root: string) =>
  p.rows(
    'select 1 from write_attempts where root=? and place is null and held is not null and settled is null limit 1',
    root,
  ).length > 0

/** While a cut-off command is unexplained, computer.run stays in its read-only sandbox and nothing else runs commands. */
export function refuseCommandWhileHeld(p: Pack, root: string, tool: ToolId) {
  if ((tool === 'computer.terminal' || isCoding(tool)) && commandHeld(p, root))
    throw new KitError(
      'conflict',
      'An earlier command was cut off and may have worked, so only read-only commands run now. Use computer.run to inspect, finish what needs no command, and report what you found. Commands run again when the owner chooses Retry on this job.',
      undefined,
      undefined,
      { code: 'unconfirmed' },
    )
}

/** The owner chose Retry on this job. Commands may run again. Sends are still checked before they are repeated. */
export function ownerRetriesUnknownWrites(p: Pack, task: string, now = Date.now()) {
  const root = p.rows('select root from tasks where id=?', task)[0]?.root
  if (!root || !holdUnknownWrites(p, root, { commands: true }, now)) return
  p.run(
    'update write_attempts set settled=? where root=? and place is null and held is not null and settled is null',
    now,
    root,
  )
}

/** A job that ends with a held write still has an unconfirmed action, however it ended. */
export function reinstateUnknownWrites(p: Pack, root: string, ended = false) {
  // A teammate finishing does not end the job. The hold lasts while any part of it can still run.
  if (
    !ended &&
    p.rows(
      "select 1 from tasks where root=? and state not in ('completed','blocked','interrupted','review_pending','cancelled','failed') limit 1",
      root,
    ).length
  )
    return
  for (const { invocation } of p.rows(
    'update write_attempts set held=null where root=? and held is not null and settled is null returning invocation',
    root,
  ))
    p.run("update kit_activity set outcome='unknown' where id=? and outcome='cancelled'", invocation)
}

export function heldWrites(p: Pack, root: string) {
  return p
    .rows('select tool from write_attempts where root=? and held is not null and settled is null order by at', root)
    .map((row) => row.tool as string)
}

/** Commands the owner let through again after this time. The agent should still look before repeating one. */
export const releasedCommands = (p: Pack, root: string, since: number) =>
  p.rows(
    'select 1 from write_attempts where root=? and place is null and held is not null and settled>=? limit 1',
    root,
    since,
  ).length > 0
