import { setTimeout as pause } from 'node:timers/promises'
import type { Pack } from './store.ts'
import type { Principal, ToolId } from './toolkit/contracts.ts'

// What only one chat of an agent can use at a time. Its main chat goes first. A side session takes a turn when nobody
// else has it, and otherwise sleeps until it is free. Nothing here is saved: a turn is only worth something while the
// step that took it runs, and a restart ends every step.
export const sharedThings = ['screen', 'browser', 'homebase'] as const
export type Shared = (typeof sharedThings)[number]
export const sharedName: Record<Shared, string> = {
  screen: 'the screen',
  browser: 'the browser window',
  homebase: 'the homebase checkout',
}

const shared: Partial<Record<ToolId, Shared>> = {
  'desktop.app': 'screen',
  'computer.window': 'screen',
  'computer.chrome': 'browser',
  'workspace.edit': 'homebase',
  'workspace.push': 'homebase',
  'computer.terminal': 'homebase',
}
/** What a call needs alone. computer.run asks for itself, because it can also run without writing. */
export const sharedBy = (tool: ToolId) => shared[tool]

/** A step that has not touched it for this long has given it up. */
export const quietAfter = 5 * 60_000
/** How long the main chat lets a side session's command go on before it stops it. */
const grace = 30_000

/** Why a session's command ended early. The session reads this as the result of its call. */
export class StoppedForMainChat extends Error {}
const stopped = (what: Shared) =>
  new StoppedForMainChat(
    `Your command was stopped, because your main chat needed ${sharedName[what]}. It may have done part of its work, so look before you run it again. Wait for your turn with {"on":"turn","what":"${what}"}.`,
  )

type Running = { stop?: (why: StoppedForMainChat) => void }
type Turn = {
  member: string
  what: Shared
  session: string
  run: string
  side: boolean
  at: number
  calls: Map<string, Running>
}
const turns = new WeakMap<Pack, Turn[]>()

const stepRuns = (p: Pack, run: string) =>
  p.rows(
    `select 1 from segments s join tasks t on t.id=s.task where s.id=? and t.state='running'
      and s.rowid=(select max(rowid) from segments where task=t.id)`,
    run,
  ).length > 0

function current(p: Pack, now: number) {
  const live = (turns.get(p) ?? []).filter(
    ({ calls, at, run }) => calls.size > 0 || (now - at < quietAfter && stepRuns(p, run)),
  )
  turns.set(p, live)
  return live
}

/** Who a side session has to wait for. */
function ahead(p: Pack, member: string, session: string, what: Shared, now = Date.now()) {
  const same = current(p, now).filter((turn) => turn.member === member && turn.what === what)
  const mine = same.some((turn) => turn.session === session)
  return same.find((turn) => turn.session !== session && (!mine || !turn.side || turn.calls.size > 0))
}
export const turnTaken = (p: Pack, member: string, session: string, what: Shared, now?: number) =>
  !!ahead(p, member, session, what, now)

const refused = new Map<string, { run: string; what: Set<Shared> }>()
/** What this step asked for and did not get. */
export const missedTurns = (session: string, run: string) => {
  const missed = refused.get(session)
  refused.delete(session)
  return missed?.run === run ? [...missed.what] : []
}

function miss(session: string, run: string, what: Shared) {
  const missed = refused.get(session)
  refused.set(session, { run, what: new Set([...(missed?.run === run ? missed.what : []), what]) })
}

type Wanted = {
  p: Pack
  c: Principal
  key: string
  signal: AbortSignal
  /** For a call that can go on for long and may be cut off. Without it, the main chat lets the call finish. */
  stop?: (why: StoppedForMainChat) => void
  /** Holds the call's own time limit while it waits, and tells the owner. */
  waiting?: (on: boolean) => void
}

/**
 * Takes the turn for one call, or says who has it. The main chat never gets a no: from the moment it asks no side session
 * starts anything new, and it goes on once what they were doing has ended. Give it back with endTurn.
 */
export async function takeTurn(
  { p, c, key, signal, stop, waiting }: Wanted,
  what: Shared,
): Promise<string | undefined> {
  if (c.actor !== 'agent' || !c.member || !c.run) return
  const { member, session, run } = c as { member: string; session: string; run: string }
  const side = c.side === 'side'
  const other = side && ahead(p, member, session, what)
  if (other) {
    miss(session, run, what)
    return other.side ? 'Another side session of yours' : 'Your main chat'
  }
  const live = current(p, Date.now())
  let turn = live.find((mine) => mine.member === member && mine.what === what && mine.run === run)
  if (!turn) live.push((turn = { member, what, session, run, side, at: Date.now(), calls: new Map() }))
  turn.calls.set(key, { stop })
  turn.at = Date.now()
  if (side) return
  const asked = Date.now()
  const busy = () =>
    current(p, Date.now()).filter(
      (held) =>
        held.side && held.member === member && held.what === what && held.session !== session && held.calls.size,
    )
  if (!busy().length) return
  waiting?.(true)
  try {
    for (let held = busy(); held.length; held = busy()) {
      const waited = Date.now() - asked
      if (waited >= grace)
        for (const { calls, session: theirs, run: step } of held)
          for (const call of calls.values()) {
            if (!call.stop) continue
            const { stop } = call
            call.stop = undefined
            miss(theirs, step, what)
            stop(stopped(what))
          }
      await pause(50, undefined, { signal })
    }
  } finally {
    waiting?.(false)
  }
}

export function endTurn(p: Pack, key: string) {
  for (const turn of turns.get(p) ?? []) if (turn.calls.delete(key)) turn.at = Date.now()
}
