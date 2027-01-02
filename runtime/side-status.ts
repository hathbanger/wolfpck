import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import { jobToolAllowance, jobToolkitCalls } from './job-budget-renewals.ts'
import { pausedBy } from './paused-jobs.ts'
import { lastRefusal } from './side-returns.ts'
import { currentWait, sideState, sideTask, sideWakeTimes, type SideSession } from './side-sessions.ts'
import { waitingFor } from './side-teammates.ts'
import { limits, type Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

// What the owner is told about a side session, from saved facts. The session's own notes are written for itself.

/** What it sleeps on, with the pull request's number instead of the watch's ID. */
export const ownerWaits = (p: Pack, conditions: Row[]) =>
  conditions.map(({ on, watch, changes, at, what }) => ({
    on,
    ...(what && { what }),
    ...(changes && { changes }),
    ...(at && { at }),
    ...(watch && { number: p.rows('select number from github_watches where id=?', watch)[0]?.number }),
  }))

/** Why a message would not start it again, or 'message' when it would. */
function restart(p: Pack, side: SideSession) {
  const task = sideTask(p, side)
  const held = pausedBy(p, task.id)
  if (held) return { restart: 'job-paused', heldBy: held.title }
  if (p.one('select paused from pack').paused) return { restart: 'pack-paused' }
  const wait = currentWait(p, side.id)
  const helping = wait?.help && !wait.told && !wait.tried
  if (task.state === 'waiting_for_event') return { restart: helping ? 'help' : 'message' }
  if (!['blocked', 'interrupted'].includes(task.state)) return { restart: helping ? 'help' : 'over' }
  if (
    conversationHasUnconfirmedEffects(p, side.root) ||
    p.rows("select 1 from operations where task=? and state='unknown'", task.id).length
  )
    return { restart: 'unconfirmed' }
  const root = p.one('select * from roots where id=?', side.root)
  const allowance = jobToolAllowance(p, side.root)
  const spent =
    p.rows("select 1 from run_stops where task=? and epoch=? and cause='allowance'", task.id, task.epoch).length ||
    jobToolkitCalls(p, side.root, allowance) >= p.one('select budget from kit_settings').budget ||
    (root.request_limit !== null && root.requests >= root.budget_windows * root.request_limit) ||
    root.ms >= root.budget_windows * limits.computeMs
  return { restart: spent ? 'allowance' : helping ? 'help' : 'message' }
}

type SideStatus = {
  /** What the session wrote to itself about the wait. */
  note?: string
  waits?: ReturnType<typeof ownerWaits>
  since?: string
  waitingOn?: { name: string; state: string; at: number | null }[]
  question?: string
  restart?: string
  externalBlocker?: boolean
  heldBy?: string
}

export function sideStatus(p: Pack, side: SideSession): SideStatus {
  const state = sideState(p, side)
  if (state === 'waiting')
    return {
      waitingOn: waitingFor(p, sideTask(p, side).id).map(({ name, state, at, child }) => ({
        name,
        at,
        state: pausedBy(p, child) ? 'paused' : state,
      })),
    }
  const wait = ['sleeping', 'stuck'].includes(state) && currentWait(p, side.id)
  const asked =
    state === 'needs you' &&
    p.rows(
      `select json_extract(c.scope,'$.question') question from cards c join tasks t on t.id=c.task
        where t.root=? and c.state='pending' order by c.rowid desc limit 1`,
      side.root,
    )[0]?.question
  return {
    ...(wait && { note: wait.missing }),
    ...(wait && lastRefusal(p, side, sideTask(p, side))?.external && { externalBlocker: true }),
    ...(wait &&
      wait.slept && {
        waits: ownerWaits(p, sideWakeTimes(JSON.parse(wait.conditions))),
        since: new Date(wait.slept).toISOString(),
      }),
    ...(asked && { question: asked }),
    ...(state === 'stuck' && restart(p, side)),
  }
}
