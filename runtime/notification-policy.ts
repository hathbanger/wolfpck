import { chiefChat } from './command-center.ts'
import { packAlphaContacts } from './command-center-home.ts'
import type { Pack } from './store.ts'

const hasTable = (p: Pack, name: string) => p.rows("select 1 from sqlite_master where type='table' and name=?", name).length > 0

export function notificationAlphaChat(p: Pack): { member: string; thread: string } | undefined {
  const chief = chiefChat(p)
  if (chief) return { member: String(chief.member), thread: String(chief.thread) }
  const alpha = packAlphaContacts(p).alpha
  if (alpha) return { member: alpha.member, thread: alpha.thread }
  if (hasTable(p, 'workshop_alpha')) {
    const row = p.rows('select w.member,w.thread from workshop_alpha w join active_agents a on a.id=w.member where w.id=1')[0]
    if (row) return { member: String(row.member), thread: String(row.thread) }
  }
}

export function notificationAlpha(p: Pack): string | undefined {
  return notificationAlphaChat(p)?.member
}

export const ownerNotifyKinds = ['done', 'stuck'] as const

const fromOwner = (e: string) => `${e}.author='owner' and ${e}.kind in ('text','upload')`

function ownerRequested(p: Pack, thread: string, event: string, member: string) {
  const row = p.rows('select rowid,task,body from events where id=? and thread=?', event, thread)[0]
  if (!row) return false
  const body = JSON.parse(row.body)
  if (typeof body.conversationTurn === 'string' && p.rows(`select 1 from events o where o.id=? and o.thread=? and ${fromOwner('o')}`,
    body.conversationTurn, thread).length) return true
  if (!row.task) return false
  if (p.rows(`select 1 from events o where o.task=? and o.thread=? and o.rowid<? and ${fromOwner('o')} limit 1`,
    row.task, thread, row.rowid).length) return true
  return hasTable(p, 'chat_routine_ticks') && p.rows(`select 1 from chat_routine_ticks k join chat_routines r on r.id=k.routine
    join events o on o.task=r.request_task and o.thread=r.thread
    where k.task=? and r.thread=? and r.member=? and ${fromOwner('o')} limit 1`, row.task, thread, member).length > 0
}

export function ownerNotificationAllowed(p: Pack, notice: Record<string, unknown>) {
  const thread = typeof notice.thread === 'string' ? notice.thread : undefined
  const event = typeof notice.event === 'string' ? notice.event : undefined
  if (!thread || !event) return false
  const sender = (notice.sender as { member?: unknown } | undefined)?.member
  const member = typeof sender === 'string' ? sender
    : p.rows('select author from events where id=? and thread=?', event, thread)[0]?.author
    ?? p.rows('select owner from app_threads where id=?', thread)[0]?.owner
  if (typeof member !== 'string') return false
  if (ownerRequested(p, thread, event, member)) return true
  if (member !== notificationAlpha(p)) return false
  if (notice.attention === true || notice.report !== undefined) return true
  const flag = p.rows("select json_extract(body,'$.ownerNotify') kind from events where id=? and thread=?", event, thread)[0]?.kind
  return (ownerNotifyKinds as readonly unknown[]).includes(flag)
}
