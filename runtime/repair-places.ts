// Repairs of watched pull requests run beside an agent's own work, in places of their own.

/**
 * How many run at once on this machine, over all Packs. Their tests run here too. Four of them keep a 12-core Mac busy,
 * and it runs CI and the agents' other work as well. One the owner asked for can start when all are taken.
 */
export const repairPlaces = 4

/**
 * A repair that has waited this long keeps its place in the queue, before newer jobs and before repairs that hold up an
 * approved merge. Longer than a burst of 68 takes to clear, so a burst still goes in the better order.
 */
export const repairPatience = 4 * 3_600_000

/** SQL: whether this queued repair has waited that long, counting the time of one it replaced before that could run. */
export const waitedLongEnough = (task: string) =>
  `exists(select 1 from watch_repair_rounds round where round.task=${task}
    and coalesce(round.queued_at,round.started)<=unixepoch('subsec')*1000-${repairPatience})`

/** SQL: whether a running job is changing this pull request: it has saved edits for it, or has pushed to it. */
export const changing = (job: string, url: string) =>
  `(exists(select 1 from pr_job_drafts draft where draft.task=${job} and draft.target=${url} collate nocase
      and json_array_length(draft.edits)>0)
    or exists(select 1 from pr_push_tests pushed join tasks pusher on pusher.root=pushed.root
      where pusher.id=${job} and pushed.url=${url} collate nocase))`
