import { z } from 'zod'
import { uid, type Pack } from '../store.ts'
import { draftLesson } from '../taught-catch.ts'
import {
  catchView,
  confirmCatch,
  correctCatch,
  editLesson,
  lessonsView,
  removeLesson,
  teach,
} from '../taught-lessons.ts'
import { unhandled } from './context.ts'

const text = z.string().max(2000)
const change = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('draft'), card: z.uuid() }),
  z.strictObject({ do: z.literal('teach'), card: z.uuid(), text }),
  z.strictObject({ do: z.literal('edit'), id: z.uuid(), version: z.number().int(), text }),
  z.strictObject({ do: z.literal('remove'), id: z.uuid() }),
  z.strictObject({ do: z.literal('confirm'), catch: z.uuid() }),
  z.strictObject({ do: z.literal('correct'), catch: z.uuid(), text }),
])

/** A lesson answers in the owner's name, so only they can change one: in the app on this computer, or on a device they paired. */
export async function taughtCommands(p: Pack, action: string, a: Record<string, any>) {
  if (action === 'taughtLessons')
    return a.catch === undefined ? lessonsView(p, uid(a.member)) : (catchView(p, uid(a.catch)) ?? null)
  if (action !== 'taughtLesson') return unhandled
  if (a.signedInOwner !== true || a.operator !== undefined)
    throw Error('Only the owner can teach a wolf, in the Wolfpack app.')
  const input = change.parse(a.change)
  switch (input.do) {
    case 'draft':
      return draftLesson(p, input.card)
    case 'teach':
      return { id: teach(p, input.card, input.text) }
    case 'edit':
      return editLesson(p, input.id, input.version, input.text)
    case 'remove':
      return removeLesson(p, input.id)
    case 'confirm':
      return confirmCatch(p, input.catch)
    case 'correct':
      return correctCatch(p, input.catch, input.text)
  }
}
