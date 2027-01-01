import { randomUUID } from 'node:crypto'
import { continuesItself } from './run-stops.ts'
import type { Pack } from './store.ts'

// Every job and side quest of an agent gets the same worktree, so each one has to know about the others.

const kind = 'application/vnd.wolfpack.own-worktree+json'
const kept = 90 * 86400000

export type Holder = { member: string; root: string; session: string; homebase: string }

const given = `select a.root,e.id from kit_evidence e join kit_activity a on a.id=e.invocation
  where e.kind='${kind}' and e.member=? and json_extract(cast(e.bytes as text),'$.homebase')=?`

/** A side quest is open until it returns, also while it sleeps. Any job that will go on by itself is too. */
const open = (p: Pack, member: string, root: string) =>
  p.rows("select 1 from side_sessions where root=? and stage in ('open','returning','stopping')", root).length > 0 ||
  p
    .rows('select id,state from tasks where root=? and owner=?', root, member)
    .some(
      ({ id, state }) =>
        !['completed', 'cancelled', 'failed', 'blocked', 'interrupted'].includes(state) || continuesItself(p, id),
    )

// A homebase-only check cannot prove the contents of a checkout given to this agent.
export const hasOwnWorktree = (p: Pack, member: string, homebase: string) =>
  p.rows(given + ' limit 1', member, homebase).length > 0

/** How many other open jobs of this agent were given its worktree. */
export const otherHolders = (p: Pack, at: Holder) =>
  new Set(
    p
      .rows(given, at.member, at.homebase)
      .map(({ root }) => root as string)
      .filter((root) => root !== at.root && open(p, at.member, root)),
  ).size

export function giveWorktree(p: Pack, at: Holder, invocation: string) {
  for (const { id } of p.rows(given + ' and a.root=?', at.member, at.homebase, at.root))
    p.run('delete from kit_evidence where id=?', id)
  const bytes = Buffer.from(JSON.stringify({ homebase: at.homebase }))
  p.run(
    'insert into kit_evidence values(?,?,?,?,?,?,?)',
    randomUUID(),
    invocation,
    at.member,
    at.session,
    kind,
    bytes,
    Date.now() + kept,
  )
}

export function forgetWorktree(p: Pack, at: Holder) {
  for (const { id } of p.rows(given, at.member, at.homebase)) p.run('delete from kit_evidence where id=?', id)
}
