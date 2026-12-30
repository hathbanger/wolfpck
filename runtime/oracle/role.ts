import { sideOfThread } from '../side-sessions.ts'
import type { Pack } from '../store.ts'
import { ideaOfSide } from './map.ts'
import type { OracleRole } from './policy.ts'
import { oracleHost } from './store.ts'

/** Decided by which chat a job is in, never by what it says. Undefined outside an Oracle's store. */
export function oracleRole(p: Pack, thread: string): OracleRole | undefined {
  if (!oracleHost(p)) return
  if (p.rows('select 1 from oracle where thread=?', thread).length) return { kind: 'strategist' }
  const side = sideOfThread(p, thread)
  const idea = side && ideaOfSide(p, side.id)
  return idea ? { kind: 'idea', idea: idea.id } : { kind: 'none' }
}
