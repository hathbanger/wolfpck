import { finishInterruptedChecks } from './side-checks.ts'
import { noteRestart } from './restart-recovery.ts'
import { defaultPackColor } from './pack-colors.ts'
import { recoverSwarmWaits } from './swarm-state.ts'
import { goalForTask, hasPendingOwnerGoalWake } from './durable-goals.ts'
import { conversationHasUnconfirmedEffects, reconcileConversationCancellation } from './conversation-work.ts'
import { recoverDocumentDecisions } from './document-proposals.ts'
import { mkdirSync, readFileSync, readdirSync, lstatSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Pack } from './store.ts'

export function recoverInterruptedWork(p: Pack, name?: string) {
  finishInterruptedChecks(p)
  p.run("update kit_coding set state='check connection' where state='starting'")
  p.run("update kit_activity set outcome='cancelled',finished=? where outcome='queued'", Date.now())
  p.run("update kit_receipts set result='unknown' where kind='browser.verify' and result='running'")
  p.run(
    "update kit_activity set outcome='unknown',finished=? where outcome='running' and tool='browser.verify'",
    Date.now(),
  )
  p.run(
    `update kit_activity set outcome='unknown',finished=? where outcome='running' and tool='computer.chrome'
      and id in (select invocation from kit_chrome_receipts where kind='action')`,
    Date.now(),
  )
  p.run(
    `update kit_activity set outcome='unknown',finished=? where outcome='running' and tool='computer.window'
      and id in (select invocation from kit_window_receipts where kind='action')`,
    Date.now(),
  )
  p.run("update kit_coding_edits set state='unknown' where state='applying'")
  p.run("update kit_activity set outcome='unknown' where id in(select id from kit_coding_edits where state='unknown')")
  p.run("update operations set state='unknown' where kind='coding.edit' and state='executing'")
  p.run("update kit_activity set outcome='interrupted',finished=? where outcome='running'", Date.now())
  if (!p.rows('select * from pack').length) p.run('insert into pack(name) values(?)', name ?? 'Untitled Pack')
  p.run('update pack set colorTheme=? where colorTheme is null', defaultPackColor(p.id))
  mkdirSync(join(p.dir, 'knowledge'), { recursive: true, mode: 0o700 })
  p.tx(() => {
    p.run("update outbox set state='unknown' where state='attempting'")
    p.run("update operations set state='unknown' where state='executing'")
    p.run(
      `update conversation_deliveries set state='unverified',detail='X DM delivery is unconfirmed.',updated=?
        where state='waiting' and operation glob 'x-dm/*'`,
      Date.now(),
    )
    noteRestart(p)
    // Charge elapsed time conservatively on recovery. Never replay interrupted provider requests.
    for (const t of p.rows("select * from tasks where state='running'")) {
      const pending = p.rows(
        `select 1 from swarm_wakes w join roots r on r.id=?
          where w.task=? and w.consumed=0 and r.cancelled=0 limit 1`,
        t.root,
        t.id,
      ).length
      const goal = goalForTask(p, t.id)
      const goalWake =
        goal &&
        !p.one('select cancelled from roots where id=?', t.root).cancelled &&
        (goal.state === 'done' || hasPendingOwnerGoalWake(p, t.id))
      const uncertain = goalWake && conversationHasUnconfirmedEffects(p, t.root)
      p.finish(t, pending || (goalWake && !uncertain) ? 'queued' : 'interrupted', false)
      if (uncertain)
        p.event(t.thread, t.id, 'system', 'error', {
          text: 'Goal wake retained. Reconcile unconfirmed actions before retrying.',
        })
    }
    recoverSwarmWaits(p)
    for (const op of p.rows(
      "select o.id,o.task,t.thread from operations o join tasks t on t.id=o.task where o.state='completed' and t.state='waiting_for_approval'",
    )) {
      p.run("update tasks set state='completed' where id=?", op.task)
      p.event(op.thread, op.task, 'system', 'outcome', {
        text: 'Recovered confirmed operation',
        operation: op.id,
      })
    }
    for (const row of p.rows(
      'select distinct t.root from conversation_work w join tasks t on t.id=w.task where w.cancel_requested is not null',
    ))
      reconcileConversationCancellation(p, row.root)
  })
}

export function recoverNotes(p: Pack) {
  // A link from the journal inode proves this exact create reached its destination.
  for (const op of p.rows("select * from operations where kind='note.create' and state='unknown'")) {
    try {
      const { title, text } = JSON.parse(op.args),
        dir = p.knowledgeDir()
      const path = join(dir, title + '.md'),
        temp = join(p.dir, '.note-' + op.id)
      if (!/^[\w -]{1,80}$/.test(title) || !existsSync(temp) || !existsSync(path)) continue
      if (lstatSync(temp).ino === lstatSync(path).ino && readFileSync(temp, 'utf8') === text) {
        p.tx(() => {
          p.knowledge.recordCreation(title + '.md', text, op.id, path)
          p.run("update operations set state='completed' where id=?", op.id)
          p.run("update tasks set state='completed' where id=?", op.task)
        })
        unlinkSync(temp)
      }
    } catch {
      /* Keep unresolved effects visible. */
    }
  }
  for (const entry of readdirSync(p.dir)) {
    const match = /^\.note-([\da-f-]{36})$/.exec(entry)
    if (
      match &&
      p.rows("select 1 from operations where id=? and kind='note.create' and state='completed'", match[1]).length
    )
      unlinkSync(join(p.dir, entry))
  }
  p.knowledge.recover()
  recoverDocumentDecisions(p)
}
