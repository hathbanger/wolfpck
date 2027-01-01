import { uid, type Pack } from '../store.ts'
import { changeTuning, tuningChange, tuningView } from '../profile-tuning.ts'
import { unhandled } from './context.ts'

/** A wolf proposes its own change, so only the owner can put it to use: in the app, or on a device they paired. */
export function tuningCommands(p: Pack, action: string, a: Record<string, any>) {
  if (action === 'profileTuning') return tuningView(p, uid(a.id))
  if (action !== 'profileTuningChange') return unhandled
  if (a.signedInOwner !== true || a.operator !== undefined)
    throw Error('Only the owner can change how a wolf behaves, in the Wolfpack app.')
  return changeTuning(p, tuningChange.parse(a.change))
}
