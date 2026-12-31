import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { connectionTarget } from '../connected-message-contract.ts'
import { workshopPack } from './workspace.ts'

function response(text: unknown) {
  if (typeof text !== 'string') return
  if (/^(?:it )?(?:worked|works now)[.!?]?$/i.test(text.trim())) return 'recipient_reported_success'
  if (/^(?:still )?blocked[.!?]?$/i.test(text.trim())) return 'recipient_reported_blocked'
  if (/^retrying[.!?]?$/i.test(text.trim())) return 'recipient_retrying'
}

/** A direct provider reply is a recipient report, not a successful operation. */
export function recipientRetry(w: Pack, sent: Row) {
  if (sent.state !== 'sent' || !sent.reference) return
  const target = connectionTarget.parse(JSON.parse(sent.target))
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(join(w.dir, '../../server/server.sqlite'), { readOnly: true, timeout: 1500 })
    const exists = (name: string) => db!.prepare("select 1 from sqlite_schema where name=? and type='table'").get(name)
    if (target.channel === 'telegram' && target.scope.member && exists('telegram_conversation_reply_links')) {
      const scope = [target.identity, target.scope.pack, target.scope.member].join(':')
      const replies = db
        .prepare(
          `select m.message reference,m.text,m.at from telegram_conversation_reply_links l
        join telegram_conversation_messages m using(scope,user,message)
        where l.scope=? and l.user=? and l.reply_to=? and l.message>l.reply_to and m.direction='incoming'
        order by l.message desc limit 100`,
        )
        .all(scope, target.id, Number(sent.reference))
      for (const reply of replies) {
        const outcome = response(reply.text)
        if (outcome) return { outcome, reference: String(reply.reference), at: reply.at }
      }
    }
    if (target.channel === 'slack' && target.scope.thread && exists('slack_dm_turns')) {
      const pack = workshopPack(w, target.scope.pack)
      if (!pack) return
      const replies = db
        .prepare(
          `select ts reference,text,origin,created at from slack_dm_turns
        where team=? and pack=? and thread=? and channel=? and user=? and root=? and ts!=root
        order by ts desc limit 100`,
        )
        .all(target.identity, target.scope.pack, target.scope.thread, target.id, sent.recipient, sent.reference)
      for (const reply of replies) {
        const original =
          reply.origin &&
          pack.rows(
            "select json_extract(body,'$.text') text from events where id=? and author='owner' and kind='text'",
            reply.origin,
          )[0]?.text
        const outcome = response(original || reply.text)
        if (outcome) return { outcome, reference: String(reply.reference), at: reply.at }
      }
    }
  } catch {
    // An unavailable inbox is not evidence that the recipient retried.
  } finally {
    db?.close()
  }
}
