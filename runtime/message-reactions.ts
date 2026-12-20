import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseSync } from 'node:sqlite'

const choices = ['👍', '❤️', '😂', '🎉', '👀']
const actor = new AsyncLocalStorage<string>()
export const withMessageReactionActor = <T>(device: string, run: () => T): T => actor.run(device, run)

export const messageReactionSchema = `create table if not exists message_reactions (
  event text not null references events(id) on delete cascade,
  emoji text not null,
  device text not null,
  primary key (event, emoji, device)
)`

// A retry sets the same state instead of toggling twice. Only authenticated HTTP supplies the actor.
export function setMessageReaction(db: DatabaseSync, args: Record<string, unknown>) {
  const device = actor.getStore()
  const { thread, event, emoji, present } = args
  if (!device || typeof thread !== 'string' || typeof event !== 'string' ||
      typeof emoji !== 'string' || !choices.includes(emoji) || typeof present !== 'boolean')
    throw Error('Invalid message reaction')
  const target = db.prepare(`select 1 from events e join active_threads t on t.id=e.thread
    where e.id=? and t.id=? and t.peer is null and e.kind='text' and length(json_extract(e.body,'$.text'))>0
      and not exists(select 1 from hidden_messages h where h.event=e.id)
      and not exists(select 1 from issue_build_chat b where b.task=e.task)
      and not exists(select 1 from issue_build_tasks b where b.task=e.task)
      and (json_extract(e.body,'$.pair') is null or json_extract(e.body,'$.pair') in (select id from active_threads))`).get(event, thread)
  if (!target) throw Error('This message is no longer available for reactions')
  if (present) db.prepare('insert into message_reactions values(?,?,?) on conflict do nothing').run(event, emoji, device)
  else db.prepare('delete from message_reactions where event=? and emoji=? and device=?').run(event, emoji, device)
  return true
}

type ReactionRow = { event: string; emoji: string; device: string }
export function messageReactionRows(db: DatabaseSync) {
  return db.prepare('select event,emoji,device from message_reactions order by event,emoji,device').all() as ReactionRow[]
}

// The runtime snapshot is shared. Project a fresh view at the HTTP boundary without mutating it.
export function messageReactionSnapshot(result: unknown, device: string) {
  const snapshot = result as { messageReactions?: ReactionRow[]; events?: { id: string; hidden?: number }[]; hiddenEvents?: string[] } | null
  if (!Array.isArray(snapshot?.messageReactions)) return result
  const hidden = Array.isArray(snapshot.hiddenEvents) ? new Set(snapshot.hiddenEvents) : undefined
  const visible = new Set(snapshot.events?.filter(event => !event.hidden).map(event => event.id))
  const groups = new Map<string, { event: string; emoji: string; count: number; mine: boolean }>()
  for (const row of snapshot.messageReactions) {
    if (hidden ? hidden.has(row.event) : !visible.has(row.event)) continue
    const key = row.event + '/' + row.emoji
    const group = groups.get(key) ?? { event: row.event, emoji: row.emoji, count: 0, mine: false }
    group.count++
    group.mine ||= row.device === device
    groups.set(key, group)
  }
  return { ...snapshot, messageReactions: [...groups.values()] }
}
