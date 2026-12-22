import type { Pack } from './store.ts'

export type MergedPull = { url: string; label: string }

/**
 * Text that ties a stopped job to its pull requests: the request, later updates to it and,
 * when the job itself worked on a pull request, the links its own agents reported.
 */
export function pullSources(p: Pack, root: string) {
  const text = [
    ...p.rows('select objective text from roots where id=?', root),
    ...p.rows(
      'select i.text from conversation_instructions i join tasks t on t.id=i.task where t.root=? and t.parent is null',
      root,
    ),
  ]
  if (
    p.rows("select 1 from kit_activity where root=? and tool='github.pull_request' and outcome='ok' limit 1", root)
      .length
  )
    text.push(
      ...p.rows(
        `select json_extract(e.body,'$.text') text from events e join tasks t on t.id=e.task
          where t.root=? and e.kind='text' and e.author=t.owner`,
        root,
      ),
    )
  return text.map((row) => String(row.text ?? '')).join('\n')
}

const key = (pulls: MergedPull[]) => JSON.stringify(pulls.map((pull) => pull.url).sort())

/** A job is rechecked once for each set of settled pull requests, so a recheck that stops again cannot loop. */
export function alreadyRechecked(p: Pack, root: string, pulls: MergedPull[]) {
  return p.rows('select 1 from merge_rechecks where root=? and pulls=?', root, key(pulls)).length > 0
}

export function startMergeRecheck(
  p: Pack,
  job: { root: string; task: string; thread: string },
  pulls: MergedPull[],
  retry: (task: string) => void,
) {
  p.tx(() => {
    retry(job.task)
    p.run('insert into merge_rechecks(root,pulls,task,at) values(?,?,?,?)', job.root, key(pulls), job.task, Date.now())
    p.event(job.thread, job.task, 'system', 'outcome', {
      text: `${pulls.length === 1 ? 'The pull request for this job has' : 'The pull requests for this job have'} merged. Checking whether anything is left.`,
      deckResumed: job.root,
    })
  })
}

/** Tells the resumed agent why it is running. It adds no permission, and a newer owner message replaces it. */
export function mergeRecheckContext(p: Pack, task: string) {
  const row = p.rows(
    `select pulls,at from merge_rechecks r where task=? and not exists(select 1 from events e
      where e.task=r.task and e.author='owner' and e.kind='text' and e.at>r.at) order by at desc limit 1`,
    task,
  )[0]
  if (!row) return ''
  return (
    '\nWolfpack resumed this stopped assignment because GitHub shows these pull requests are finished and at least one merged: ' +
    JSON.parse(row.pulls).join(' ') +
    '\nCheck current state before acting, and compare it with everything the assignment and its updates asked for. Merged pull requests alone do not prove the rest is done. If it is all done, or newer work replaced it, say so in one or two sentences and finish. Otherwise continue with what is left under the original limits and approvals, or name exactly what is missing. Do not repeat a merge, release, deploy, message or review that already happened.'
  )
}
