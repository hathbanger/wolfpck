import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import type { Pack } from './store.ts'
import type { ToolId } from './toolkit/contracts.ts'

// These calls cannot change anything, so a stopped one needs no reconciliation.
// List them by name: some tools with a read grant also accept writes.
const readTools = JSON.stringify([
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

// Continue interrupted work without asking the owner. Anything that may already
// have sent, published or changed something stays stopped until it is reconciled.
// A task that keeps stopping with the server is left alone after three attempts.
export function resumeAfterRestart(p: Pack, now = Date.now()) {
  const result = { resumed: 0, held: 0 }
  for (const row of p.rows('select * from restart_interruptions where outcome is null order by at,rowid')) {
    const settle = (outcome: string) =>
      p.run('update restart_interruptions set outcome=? where task=? and epoch=?', outcome, row.task, row.epoch)
    const task = p.rows(
      `select t.* from tasks t join roots r on r.id=t.root where t.id=? and t.epoch=? and t.state='interrupted' and r.cancelled=0
      and not exists(select 1 from task_pauses where task=t.id)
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
        if (conversationHasUnconfirmedEffects(p, task.root)) throw Error('An earlier action is unconfirmed.')
        if (
          p.one('select count(*) n from restart_interruptions where task=? and at>?', task.id, now - crashWindow).n >
          restartLimit
        )
          throw Error('This work stopped with the server repeatedly.')
        p.retry(task.id)
        p.event(task.thread, task.id, 'system', 'outcome', {
          text: 'Wolfpack restarted. Continuing this work.',
          deckResumed: task.root,
        })
        settle('resumed')
      })
      result.resumed++
    } catch {
      settle('held')
      result.held++
    }
  }
  return result
}
