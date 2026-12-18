import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

// A suggested reply must not attest to an operation that clicking cannot perform.
export function claimsSetupChange(option: string) {
  return /^(?:I(?:['’]ve| have| just)?|We(?:['’]ve| have| just)?)\s+(?:already\s+)?(?:mounted|enabled|installed|configured|connected|granted|approved|authenticated|signed in|updated|fixed|changed|restarted|set up)\b/i.test(option)
}

/** Attach confirmed GitHub writes from this agent's task, including a resumed turn. */
export function replyActions(
  pack: Pack,
  task: string,
  thread: string,
  member: string,
  segment: string,
) {
  const rows = pack.rows(
    `select pr.refs from kit_activity a
     join kit_provenance pr on pr.invocation=a.id join segments s on s.id=a.run
     where s.task=? and a.session=? and a.member=? and a.tool='github.issue_update'
     and a.outcome='ok' order by a.rowid`,
    task,
    thread,
    member,
  )
  const comments = new Set<string>()
  for (const row of rows) {
    const [url, target] = JSON.parse(row.refs)
    const item = githubItemLink(url)
    if (
      item &&
      item.url === githubItemLink(target)?.url &&
      /#(?:issuecomment-|discussion_r|pullrequestreview-)\d+$/.test(url)
    )
      comments.add(url)
  }
  const { options, labels, pending, blocked } = pack.one(
    "select json_extract(manifest,'$.replyOptions') options, json_extract(manifest,'$.replyLabels') labels, json_extract(manifest,'$.pendingReview') pending, json_extract(manifest,'$.replyBlocked') blocked from segments where id=?",
    segment,
  )
  return {
    ...(comments.size ? { githubComments: [...comments] } : {}),
    ...(pending &&
    ![...comments].some((url) => githubItemLink(url)?.url === pending)
      ? { pendingReview: pending }
      : {}),
    ...(blocked && options ? { replyBlocked: true } : {}),
    ...(options ? { replyOptions: JSON.parse(options) as string[] } : {}),
    ...(labels ? { replyLabels: JSON.parse(labels) as Record<string, string> } : {}),
  }
}
