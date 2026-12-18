import assert from 'node:assert/strict'
import test from 'node:test'
import { deploymentDrainMessage } from '../runtime/deployment-maintenance.ts'
import { assignmentAnswerNotice } from '../ui/assignment-answer.ts'

test('an explicit drain refusal reports that the answer was not recorded and makes no automatic retry', async () => {
  const requests: string[] = []
  const notice = await assignmentAnswerNotice(async () => {
    requests.push('Azure')
    throw Error(deploymentDrainMessage)
  })
  assert.match(notice, /not recorded.*this card after the server reconnects/)
  assert.deepEqual(requests, ['Azure'])
  assert.equal(await assignmentAnswerNotice(async () => { requests.push('Azure') }), '')
  assert.deepEqual(requests, ['Azure', 'Azure'])
})

test('an uncertain transport failure or another refusal is not reported as a drain rejection', async () => {
  for (const message of ['Runtime disconnected', 'Runtime restarted. Refresh the conversation.', 'This question has closed']) {
    const error = Error(message)
    await assert.rejects(assignmentAnswerNotice(async () => { throw error }), caught => caught === error)
  }
})
