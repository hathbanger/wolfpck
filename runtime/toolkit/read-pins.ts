import type { Pack } from '../store.ts'
import type { Principal } from './contracts.ts'

// A job that reads something in pages stays on the commit of its first page, even when the branch moves.
const token = (subject: string) => 'read-pin/' + subject

export function pinnedRevision(p: Pack, c: Principal, subject: string) {
  return p.rows(
    'select result from kit_receipts where member is ? and session is ? and root is ? and token=?',
    c.member,
    c.session,
    c.root,
    token(subject),
  )[0]?.result as string | undefined
}

export function pinRevision(p: Pack, c: Principal, subject: string, revision: string) {
  if (!c.member || !c.session || !c.root) return
  p.run(
    `insert into kit_receipts values(?,?,?,?,?,'read-pin',?)
      on conflict(member,session,root,token) do update set result=excluded.result`,
    c.member,
    c.session,
    c.root,
    token(subject),
    revision,
    revision,
  )
}

export const movedSince = (subject: string, read: string, now: string) =>
  `${subject} is now at ${now}. This read is from ${read}.`
