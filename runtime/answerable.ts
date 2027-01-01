/** The owner can answer card c on task t. One whose wolf's lessons are still being read is not theirs yet. */
export const answerable = `(t.state='waiting_for_input' or json_extract(c.scope,'$.assignmentQuestion')=1
  and t.state not in ('completed','cancelled','failed')) and json_extract(c.scope,'$.checking') is null`

/** A card on this job is being read against its wolf's lessons, which takes seconds. Nothing waits on the owner yet. */
export const beingChecked = (task = 't') =>
  `exists(select 1 from cards checked where checked.task=${task}.id and checked.state='pending'
    and json_extract(checked.scope,'$.checking') is not null)`

/** The job's state as the owner should see it in a list or a count. Until the check is over, the job is still at work. */
export const shownState = (task = 't') =>
  `case when ${task}.state='waiting_for_input' and ${beingChecked(task)} then 'running' else ${task}.state end`
