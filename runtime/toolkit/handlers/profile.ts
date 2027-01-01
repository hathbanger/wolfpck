import { dropProfile, readyProfile, showProfile, TuningRefused, writeProfile } from '../../profile-tuning.ts'
import { sideOfThread } from '../../side-sessions.ts'
import { KitError } from '../contracts.ts'
import type { InvokeState } from '../invocation.ts'
import type { ToolHandler } from './index.ts'

async function editTool(inv: InvokeState) {
  const { p, c, a } = inv
  const chat = p.rows(
    `select t.id task,h.id thread from segments s join tasks t on t.id=s.task join app_threads h on h.id=t.thread
      where s.id=? and h.owner=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id)`,
    c.run,
    c.member,
  )[0] as { task: string; thread: string } | undefined
  if (!chat || sideOfThread(p, chat.thread))
    throw new KitError('denied', 'You change your profile in your own chat with the owner. Ask them to open it.')
  const who = { member: c.member, ...chat }
  const need = <T>(value: T | undefined, name: string) => {
    if (value === undefined) throw new KitError('failed', `Give ${name}.`)
    return value
  }
  try {
    c.guard()
    if (a.action === 'show') {
      inv.result.data = {
        ...showProfile(p, who, a.field),
        next: 'The owner is watching. role holds how you work and talk; the other fields are short descriptions of you. Write the change they asked for and keep the rest. Then use ready with one short sentence on what will be different and end your turn. They press Use this, and it applies from their next message. close puts the draft away.',
      }
      inv.result.summary = 'Your profile is open beside the chat'
    } else if (a.action === 'write') {
      inv.result.data = writeProfile(p, who, {
        field: need(a.field, 'a field'),
        text: need(a.text, 'the text'),
        find: a.find,
      })
      inv.result.summary = `Rewrote ${a.field} in the draft`
    } else if (a.action === 'ready') {
      inv.result.data = readyProfile(p, who, need(a.why, 'why: one short sentence on what will be different'))
      inv.result.summary = 'The owner has the button. Nothing has changed yet.'
    } else {
      inv.result.data = dropProfile(p, c.member)
      inv.result.summary = 'Put the draft away'
    }
  } catch (error) {
    if (error instanceof TuningRefused) throw new KitError('failed', error.message)
    throw error
  }
}

export const profileHandlers = { 'profile.edit': editTool } satisfies Record<string, ToolHandler>
