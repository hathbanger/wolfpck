import { limits, type Pack } from './store.ts'
import { finishConversationWork, recordConversationDelivery } from './conversation-work.ts'

export const teamMessageMigration = `
  CREATE TABLE IF NOT EXISTS team_message_batches (
    task TEXT PRIMARY KEY REFERENCES tasks(id), origin TEXT NOT NULL REFERENCES events(id),
    message TEXT NOT NULL, interval INTEGER NOT NULL, recipients TEXT NOT NULL,
    cursor INTEGER NOT NULL DEFAULT 0, latest TEXT REFERENCES outbox(id), delivered INTEGER NOT NULL DEFAULT 0
  );
  PRAGMA user_version=85;
`

export function canSendTeamNote(p: Pack, from: string, to: string) {
  return p.rows('select id from roster_agents where id in (?,?)', from, to).length === 2 &&
    !p.rows(`select 1 from kit_disabled where tool='team.leave_message'
      union all select 1 from kit_denials where resource='team.leave_message' and member in (?,?)`, from, to).length
}

export function dispatchTeamMessages(p: Pack, at = Date.now()) {
  if (p.one('select paused from pack').paused) return
  for (const batch of p.rows(`select b.*,t.root,t.thread,t.owner from team_message_batches b join tasks t on t.id=b.task
      join roots r on r.id=t.root where t.state='waiting_for_teammate' and r.cancelled=0 and b.message<>''`)) {
    p.tx(() => {
      const task = p.one('select * from tasks where id=?', batch.task)
      const recipients = JSON.parse(batch.recipients) as string[]
      const finish = (delivered: number, stalled = false) => {
        const total = recipients.length
        const people = (n: number) => `${n} ${n === 1 ? 'teammate' : 'teammates'}`
        const quoted = `“${batch.message.length > 160 ? batch.message.slice(0, 157) + '…' : batch.message}”`
        const skipped = total - delivered
        const state = stalled ? 'blocked' : 'completed'
        const deliveryState = stalled ? 'unverified' : skipped ? 'blocked' : 'verified'
        const deliveryDetail = `${delivered} of ${total} messages verified${stalled ? '. Last delivery unconfirmed.' : skipped ? '. Some recipients were unavailable.' : '.'}`
        p.run('update team_message_batches set delivered=?,cursor=? where task=?',delivered,stalled ? batch.cursor : total,task.id)
        p.run('update tasks set state=? where id=?',state,task.id)
        p.event(task.thread, task.id, task.owner, 'text', {
          text: stalled
            ? `Stopped after sending ${quoted} to ${delivered} of ${people(total)}. Delivery of the last message could not be confirmed, so I didn’t send the rest.`
            : delivered === total
              ? `Done. Sent ${quoted} to ${total === 1 ? 'your teammate' : total === 2 ? 'both teammates' : `all ${total} teammates`}.`
              : `Done. Sent ${quoted} to ${delivered} of ${people(total)}. ${skipped === 1 ? 'One was' : `${skipped} were`} skipped because Pack messages are turned off for ${skipped === 1 ? 'them' : 'those teammates'}.`,
          deliveryState, deliveryDetail,
        })
        recordConversationDelivery(p,task.id,'pack-messages',deliveryState,deliveryDetail)
        finishConversationWork(p,task,state)
      }
      let delivered = batch.delivered
      if (batch.latest) {
        const previous = p.one('select state,confirmed_at,tries,next from outbox where id=?', batch.latest)
        if (previous.state !== 'persisted') {
          if (previous.state === 'cancelled' || previous.state === 'expired' ||
              (previous.state === 'unknown' && previous.tries > limits.retries && previous.next <= at)) finish(delivered, true)
          return
        }
        delivered++
        if (batch.cursor < recipients.length && at < previous.confirmed_at + batch.interval) return
      }
      let cursor = batch.cursor
      while (cursor < recipients.length && !canSendTeamNote(p, task.owner, recipients[cursor])) cursor++
      if (cursor === recipients.length) {
        finish(delivered)
        return
      }
      const message = p.sendTeamNote(task, recipients[cursor], batch.origin, batch.message, at)
      p.run('update team_message_batches set cursor=?,latest=?,delivered=? where task=?',cursor+1,message,delivered,task.id)
      recordConversationDelivery(p,task.id,'pack-messages','waiting',`${delivered} of ${recipients.length} messages verified. Waiting for delivery.`)
    })
  }
}
