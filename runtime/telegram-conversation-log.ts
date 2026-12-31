import type { DatabaseSync } from 'node:sqlite'

export const telegramConversationLog = `
  create table if not exists telegram_conversation_messages(
    scope text not null, user text not null, message integer not null,
    direction text not null check(direction in ('incoming','outgoing')),
    text text not null, at integer not null,
    primary key(scope,user,message)
  ) without rowid;
  create table if not exists telegram_conversation_reply_links(
    scope text not null, user text not null, message integer not null, reply_to integer not null,
    primary key(scope,user,message)
  ) without rowid;
`

export function recordTelegramConversationMessage(db: DatabaseSync, scope: string, user: string,
  message: number, direction: 'incoming' | 'outgoing', text: string, at: number) {
  db.prepare(`insert or ignore into telegram_conversation_messages(scope,user,message,direction,text,at)
    values(?,?,?,?,?,?)`).run(scope,user,message,direction,text,at)
}
