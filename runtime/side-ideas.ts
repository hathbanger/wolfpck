import { messageToSide } from './side-waits.ts'

// An idea's job completes in the same transaction as its answer. So one that stopped short still owes an answer to the
// latest message, and Wolfpack may finish that answer once by itself. After that it rests until somebody writes or
// presses Retry. These are conditions for queries over tasks, given the name of the task's table.

/** The job of an idea. */
export const ideaOf = (task: string) =>
  `select 1 from side_sessions idea where idea.kind='idea' and idea.root=${task}.root`

/** An idea the owner stopped. */
export const stoppedIdea = (task: string) => `${ideaOf(task)} and (idea.stopped_by is not null or idea.stage='stopped')`

/** The latest message in the idea's chat, as a position in events. */
const latestMessage = (idea: string) =>
  `coalesce((select max(events.rowid) from events where events.thread=${idea}.thread and ${messageToSide}),0)`

/** An idea that nothing continues by itself: stopped, answered, or already tried again for its latest message. */
export const restingIdea = (task: string) => `${ideaOf(task)} and (idea.stopped_by is not null or idea.stage='stopped'
  or ${task}.state='completed'
  or exists(select 1 from run_stops tried where tried.root=idea.root and tried.position>=${latestMessage('idea')}
    -- A run that went straight on, with another model or a newer source, was not a retry.
    and tried.resumed is not null and (tried.cause='restart' or tried.resumed>tried.at)))`

/** Where the count of automatic retries starts for this job: at an idea's latest message, and at 0 for any other job. */
export const retriesSince = (root: string) =>
  `coalesce((select ${latestMessage('idea')} from side_sessions idea where idea.kind='idea' and idea.root=${root}),0)`
