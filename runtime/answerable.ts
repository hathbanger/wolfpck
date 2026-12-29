/** The owner can answer card c on task t. */
export const answerable = `(t.state='waiting_for_input' or json_extract(c.scope,'$.assignmentQuestion')=1
  and t.state not in ('completed','cancelled','failed'))`
