import type { Pack } from '../store.ts'
import type { Row } from './contracts.ts'

export type DraftScope = { repository: string; target: string; branch: string; revision: string; baseRevision: string }

/** Edits this agent saved for the same commit in an earlier job, or in the job this one continues. */
export function earlierDraft(
  p: Pack,
  task: string,
  scope: Omit<DraftScope, 'branch'> & { branch?: string; without?: string[] },
) {
  const where = `d.repository=? and d.target=? and d.branch=coalesce(?,d.branch) and d.revision=? and d.base_revision=?
    and d.task||case when d.base_revision='' then '' else '/merge' end not in(select value from json_each(?))`
  const values = [
    scope.repository,
    scope.target,
    scope.branch ?? null,
    scope.revision,
    scope.baseRevision,
    JSON.stringify(scope.without ?? []),
  ]
  // The host creates this continuation when an independent teammate
  // replies. Recover through verification and keep the original draft.
  const continued = p.rows(
    `select d.edits from tasks resumed
      join consultations c on c.continuation=resumed.id and c.answer is not null and c.unavailable is null
      join background_assignments b on b.child=c.child
      join tasks prior on prior.id=b.lead and prior.owner=resumed.owner and prior.root=resumed.root and prior.thread=resumed.thread
      join pr_job_drafts d on d.task=prior.id
      where resumed.id=? and prior.state='interrupted' and ${where}`,
    task,
    ...values,
  )[0]
  if (continued || !scope.target) return continued as Row | undefined
  // Each repair of a pull request is a new job. The same agent picks its own saved edits back up, tested again on the same commit.
  return p.rows(
    `select d.edits from pr_job_drafts d join tasks prior on prior.id=d.task join tasks now on now.id=?
      join roots r on r.id=prior.root
      where prior.id!=now.id and prior.owner=now.owner and prior.thread=now.thread and r.cancelled=0
        and prior.state in ('completed','blocked','failed','interrupted') and json_array_length(d.edits)>0 and ${where}
      order by d.rowid desc limit 1`,
    task,
    ...values,
  )[0] as Row | undefined
}

export const savedDraftHint = (merging: boolean) =>
  ' Staged edits are saved for this job. Use reuseDraft with the same revision' + (merging ? ' and baseRevision.' : '.')
