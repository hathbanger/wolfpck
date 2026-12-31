import type { Pack } from '../store.ts'
import { isSideJob, ownerChat, sideOfThread } from '../side-sessions.ts'
import { permitsSharedEvidence } from '../work-handoffs.ts'
import { inheritAccess } from './access.ts'
import { KitError, type Principal, type Row } from './contracts.ts'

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

/** The newest merge this agent left unpublished here for another state of the two branches, in this job or an earlier one. */
export const earlierMerge = (
  p: Pack,
  task: string,
  scope: { repository: string; target: string; revision: string; baseRevision: string; without?: string[] },
) =>
  p.rows(
    `select d.task,d.edits,d.revision,d.base_revision baseRevision from pr_job_drafts d
      join tasks prior on prior.id=d.task join tasks now on now.id=? join roots r on r.id=prior.root
      where d.repository=? and d.target=? and d.base_revision<>'' and not (d.revision=? and d.base_revision=?)
        and (prior.id=now.id or prior.owner=now.owner and prior.thread=now.thread and r.cancelled=0
          and prior.state in ('completed','blocked','failed','interrupted'))
        and json_array_length(d.edits)>0 and d.task||'/merge' not in(select value from json_each(?))
      order by d.rowid desc limit 1`,
    task,
    scope.repository,
    scope.target,
    scope.revision,
    scope.baseRevision,
    JSON.stringify(scope.without ?? []),
  )[0] as { task: string; edits: string; revision: string; baseRevision: string } | undefined

/** A published merge replaces the ones this agent left unfinished on that pull request in jobs that have ended. */
export const retireMerges = (p: Pack, task: string, repository: string, target: string) =>
  p.run(
    `delete from pr_job_drafts where repository=? and target=? and base_revision<>'' and task in(
      select prior.id from tasks prior join tasks now on now.id=? where prior.owner=now.owner and prior.thread=now.thread
        and prior.id<>now.id and prior.state in ('completed','blocked','failed','interrupted'))`,
    repository,
    target,
    task,
  )

export const savedDraftHint = (merging: boolean) =>
  ' Staged edits are saved for this job. Use reuseDraft with the same revision' + (merging ? ' and baseRevision.' : '.')

const finished = "('completed','review_pending','blocked','failed','interrupted')"

type Job = { root: string; thread: string; owner: string; parent: string | null }

/** The agent's own chat with the owner that a job belongs to. A side session belongs to the chat that opened it. */
function ownChat(p: Pack, job: Job) {
  const side = sideOfThread(p, job.thread)
  if (job.parent || (side && (side.kind !== 'work' || !isSideJob(side, { root: job.root, owner: job.owner })))) return
  const chat = side?.parent ?? job.thread
  return ownerChat(p, chat, job.owner) ? { chat, side } : undefined
}

/** Whether this job may pick up what another job of the same agent was given: same chat, or its returned side session. */
function carriesOn(p: Pack, now: Job, lead: Job & { cancelled: number }) {
  if (now.owner !== lead.owner) return false
  const [here, there] = [ownChat(p, now), ownChat(p, lead)]
  if (!here || !there || here.chat !== there.chat) return false
  if (now.thread === lead.thread) return !lead.cancelled
  // Returning closes a session's root, so there the stage says how it ended.
  return there.side ? there.side.stage === 'returned' : !lead.cancelled
}

/** Edits a teammate saved in work this agent assigned. They become this job's own once they are checked. */
export function teammateDraft(
  p: Pack,
  c: Principal,
  task: string,
  id: string,
  here: Omit<DraftScope, 'baseRevision'> & { into?: string },
): { rows: Row[]; edits: Row[]; revision: string; onTarget: boolean } {
  const now = p.one('select root,thread,owner,parent from tasks where id=?', task) as Job
  const lead = p.rows(
    `select lead.root,lead.thread,lead.owner,lead.parent,r.cancelled from tasks made
      join tasks lead on lead.id=made.parent and lead.root=made.root and lead.state!='cancelled'
      join work_handoffs w on w.child=made.id join roots r on r.id=lead.root
      where made.id=? and made.state in ${finished}`,
    id,
  )[0] as (Job & { cancelled: number }) | undefined
  const made =
    lead && c.privateAccess && !c.externalConversation && carriesOn(p, now, lead)
      ? p.rows(
          `select d.*,made.owner from pr_job_drafts d join tasks made on made.id=d.task
            where d.task=? and d.repository=? and json_array_length(d.edits)>0 order by d.rowid desc`,
          id,
          here.repository,
        )
      : []
  if (!made.length)
    throw new KitError('failed', 'No finished work that you assigned from this chat has a saved draft with that id.')
  const resources = p
    .rows('select distinct e.resource from kit_exposure e join segments s on s.id=e.context where s.task=?', id)
    .map((row) => String(row.resource))
  if (!permitsSharedEvidence(p, [c.member, made[0].owner], resources))
    throw new KitError(
      'denied',
      'That draft depends on evidence that is not shared with you. Ask the teammate to publish it.',
    )
  const fits = (draft: Row) =>
    here.target
      ? draft.target === here.target
        ? draft.revision === here.revision && !!draft.base_revision === !!here.into
        : !draft.target && !!here.into && draft.branch === here.into
      : !draft.target && draft.branch === here.branch
  const draft = made.find(fits)
  if (!draft)
    throw new KitError(
      'conflict',
      `That draft was made for ${made
        .map((one) => `${one.target || 'a new pull request into ' + one.branch} at ${one.revision.slice(0, 12)}`)
        .join(', and ')}. ${
        here.target && !here.into && !made[0].target
          ? 'To use it on this pull request, bring in the target branch in the same call.'
          : 'Use it there, or ask the teammate for the edits on this commit.'
      }`,
    )
  inheritAccess(p, c.run, [id])
  const edits: Row[] = JSON.parse(draft.edits)
  // Made on the target branch, so each file it edits starts from the target's version.
  const starts = here.into && !draft.target ? [...new Set(edits.map((edit) => edit.path))] : []
  return {
    rows: [...starts.map((path) => ({ path, take: 'target' })), ...edits],
    edits,
    revision: draft.revision,
    onTarget: starts.length > 0,
  }
}

/** Names each edit that does not fit these files. The others are tried as if it had been left out. */
export async function unfitEdits(edits: Row[], read: (path: string) => Promise<string | undefined>) {
  const files = new Map<string, string | undefined>()
  const unfit: string[] = []
  for (const [at, edit] of edits.entries()) {
    if (!files.has(edit.path)) files.set(edit.path, await read(edit.path))
    const text = files.get(edit.path)
    const label = `edit ${at + 1} in ${edit.path}`
    if (!edit.before) {
      if (text === undefined) files.set(edit.path, edit.after)
      else unfit.push(label + ' (the file already exists)')
      continue
    }
    const found = text === undefined ? 0 : text.split(edit.before).length - 1
    if (found === 1)
      files.set(
        edit.path,
        text!.replace(edit.before, () => edit.after),
      )
    else
      unfit.push(
        label +
          (text === undefined
            ? ' (no such file)'
            : found
              ? ' (its text is there more than once)'
              : ' (its text has changed)'),
      )
  }
  return unfit
}

/** What a finished teammate left unpublished, for the agent that assigned the work. */
export const leftDrafts = (p: Pack, task: string) =>
  p
    .rows(
      'select target,branch,revision,edits from pr_job_drafts where task=? and json_array_length(edits)>0 order by rowid',
      task,
    )
    .map((draft) => ({
      fromDraft: task,
      madeFor: draft.target || 'a new pull request into ' + draft.branch,
      revision: draft.revision as string,
      files: new Set((JSON.parse(draft.edits) as Row[]).map((edit) => edit.path)).size,
    }))

export const savedWork = (p: Pack, task: string): { savedDrafts?: ReturnType<typeof leftDrafts> } => {
  const drafts = leftDrafts(p, task)
  return drafts.length ? { savedDrafts: drafts } : {}
}
