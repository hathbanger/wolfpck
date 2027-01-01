import { createHash } from 'node:crypto'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

export function workProofSource(c: { root: string; member: string; session: string }, subject: string) {
  return (
    'work-proof/' +
    createHash('sha256')
      .update(JSON.stringify([c.root, c.member, c.session, subject]))
      .digest('hex')
  )
}

// Older Alpha assignments created verification cards without an anchor. A
// receipt gives us a candidate, but it can refer to an earlier operation.
// Only link the card if the original source key proves the assignment too.
export function alphaProofAnchor(p: Pack, row: Row) {
  const { rows, title } = JSON.parse(row.body)
  if (!Array.isArray(rows) || typeof title !== 'string') return
  const attempt = rows.find((r) => r?.label === 'Attempt')
  if (attempt && typeof attempt.value !== 'string') return
  const checked = new Set<string>()
  for (const receipt of rows) {
    if (receipt?.label !== 'Evidence' || typeof receipt.value !== 'string') continue
    const invocation = receipt.value.split(' · ').at(-1)
    const [job] = p.rows(
      `select w.origin, t.root from kit_activity k join segments s on s.id=k.run and s.thread=k.session
       join tasks t on t.id=s.task and t.root=k.root and t.owner=k.member
       join conversation_work w on w.task=t.id and w.thread=k.session
       join events e on e.id=w.origin and e.task=t.id and e.thread=k.session
       where k.id=? and k.member=? and k.session=? and e.author='system' and e.kind='text'
         and e.body->>'$.alphaAssignment.id'=t.root and not exists(select 1 from hidden_messages where event=e.id)`,
      invocation,
      row.author,
      row.thread,
    )
    if (!job || checked.has(job.root)) continue
    checked.add(job.root)
    const c = { root: job.root, member: row.author, session: row.thread }
    // An action card uses the attempt ID as its subject. Only consider
    // calls on this assignment and require an exact source match.
    const subjects = attempt
      ? p
          .rows(
            `select id from kit_activity where root=? and member=? and session=? and tool=?
            order by at desc limit 64`,
            job.root,
            row.author,
            row.thread,
            attempt.value.split(' · ')[0],
          )
          .map((call) => call.id)
      : [title]
    if (subjects.some((subject) => workProofSource(c, subject) === row.source)) return job.origin
  }
}
