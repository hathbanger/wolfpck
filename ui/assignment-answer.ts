import { deploymentDrainMessage } from '../runtime/deployment-maintenance.ts'

// Only the answer command can establish a refusal. A later snapshot failure
// cannot tell us whether the answer was recorded.
export async function assignmentAnswerNotice(send: () => Promise<unknown>) {
  try {
    await send()
    return ''
  } catch (error) {
    if (error instanceof Error && error.message === deploymentDrainMessage)
      return 'Your answer was not recorded. Try again on this card after the server reconnects.'
    throw error
  }
}
