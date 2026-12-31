import { conversationHasUnconfirmedEffects, memberHasUnconfirmedEffects } from './conversation-work.ts'
import { noteRestartResume } from './run-stops.ts'
import { restingIdea, stoppedIdea } from './side-ideas.ts'
import type { Pack } from './store.ts'
import type { ToolId } from './toolkit/contracts.ts'
import { heldWrites, holdUnknownWrites } from './unknown-writes.ts'
import { failWorkWatchDelivery } from './work-watches.ts'

// These calls cannot change anything, so a stopped one needs no reconciliation.
// List them by name: some tools with a read grant also accept writes.
export const readTools = JSON.stringify([
  'assignment.brief',
  'bird.search',
  'code.inspect',
  'docs.lookup',
  'github.issues',
  'graph.query',
  'index.coverage',
  'index.status',
  'knowledge.guide',
  'knowledge.search',
  'memory.search',
  'pack.query',
  'pack.schema',
  'project.context',
  'sessions.inspect',
  'skills.list',
  'skills.read',
  'source.read',
  'toolkit.check',
  'toolkit.list',
  'workshop.activity',
] satisfies ToolId[])
const crashWindow = 3600000
export const restartLimit = 3

// Work running when Wolfpack stops, whether by an update, a crash or a reboot.
export function noteRestart(p: Pack, now = Date.now()) {
  p.run(
    `insert or ignore into restart_interruptions(task,epoch,at)
    select id,epoch,? from tasks where state='running'`,
    now,
  )
}

// Continue interrupted work without asking the owner. A comment or issue that may already have landed is looked up on
// GitHub before anything else goes to the same place. Any other write, and any command, keeps the job stopped.
// A task that keeps stopping with the server is left alone after three attempts.
export function resumeAfterRestart(p: Pack, now = Date.now()) {
  const result = { resumed: 0, held: 0 }
  for (const row of p.rows('select * from restart_interruptions where outcome is null order by at,rowid')) {
    const settle = (outcome: string) =>
      p.run('update restart_interruptions set outcome=? where task=? and epoch=?', outcome, row.task, row.epoch)
    const task = p.rows(
      `select t.* from tasks t join roots r on r.id=t.root where t.id=? and t.epoch=? and t.state='interrupted' and r.cancelled=0
      and not exists(select 1 from task_pauses where task=t.id)
      and not exists(${restingIdea('t')})
      and not exists(select 1 from conversation_work w where w.task=t.id and w.cancel_requested is not null)`,
      row.task,
      row.epoch,
    )[0]
    if (!task) {
      settle('not-needed')
      continue
    }
    try {
      p.tx(() => {
        p.run(
          `update kit_activity set outcome='cancelled' where root=? and outcome='interrupted' and tool in (select value from json_each(?))`,
          task.root,
          readTools,
        )
        if (!holdUnknownWrites(p, task.root, {}, now) || conversationHasUnconfirmedEffects(p, task.root))
          throw Error('An earlier action is unconfirmed.')
        if (
          p.one('select count(*) n from restart_interruptions where task=? and at>?', task.id, now - crashWindow).n >
          restartLimit
        )
          throw Error('This work stopped with the server repeatedly.')
        p.retry(task.id)
        noteRestartResume(p, task, now)
        p.event(task.thread, task.id, 'system', 'outcome', {
          text: heldWrites(p, task.root).length
            ? 'Wolfpack restarted while something was being sent. Continuing, and checking GitHub before it is sent again.'
            : 'Wolfpack restarted. Continuing this work.',
          deckResumed: task.root,
        })
        settle('resumed')
      })
      result.resumed++
    } catch (error) {
      p.tx(() => {
        settle('held')
        // This check stays stopped, but what woke it still needs one.
        failWorkWatchDelivery(
          p,
          task.id,
          'A restart cut this check off. ' + (error instanceof Error ? error.message : 'It could not go on.'),
        )
      })
      result.held++
    }
  }
  return result
}

const pausable =
  () => `select 1 from tasks t join roots r on r.id=t.root where t.id=? and t.epoch=? and t.state='running' and r.cancelled=0
  and not exists(${stoppedIdea('t')})
  and not exists(select 1 from conversation_work w where w.task=t.id and w.cancel_requested is not null)
  and not exists(select 1 from consultations where child=t.id and unavailable is not null)
  and not exists(select 1 from kit_activity k where k.root=t.root and k.outcome in ('running','queued')
    and (k.member is null or k.member=t.owner))
  and (select count(*) from restart_interruptions where task=t.id and at>?)<?`

/**
 * Put work back in the queue for a server update, but only between steps: this agent has no tool call in flight and no
 * unconfirmed action, so nothing can be sent or published twice. A teammate's stuck call on the same job does not count.
 * The queue starts it again after the update, or as soon as the update is cancelled. The caller aborts the attempt in the same tick, before another tool call can begin.
 */
export function pauseForUpdate(
  p: Pack,
  task: { id: string; epoch: number; root: string; owner: string },
  now = Date.now(),
) {
  return p.tx(() => {
    if (!p.rows(pausable(), task.id, task.epoch, now - crashWindow, restartLimit).length) return false
    // An owner update the agent has not read yet is settled against the whole job, and would stop here to ask the owner.
    const unread = p.rows('select 1 from conversation_work where task=? and revision>applied', task.id).length > 0
    if (
      unread ? conversationHasUnconfirmedEffects(p, task.root) : memberHasUnconfirmedEffects(p, task.root, task.owner)
    )
      return false
    p.run(
      `insert or ignore into restart_interruptions(task,epoch,at,outcome) values(?,?,?,'paused')`,
      task.id,
      task.epoch,
      now,
    )
    p.finish(task, 'queued', false)
    return true
  })
}
