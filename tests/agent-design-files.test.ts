import assert from 'node:assert/strict'
import test from 'node:test'
import { designFilesInput, designReferences } from '../runtime/agent-design-files.ts'

test('builder reads text references and rejects unsupported or disguised files', () => {
  const bytes = Buffer.from('Review UI').toString('base64')
  const read = (name: string) => designReferences(designFilesInput.parse([{ name, bytes }]))
  assert.deepEqual(read('brief.md'), { images: [], references: [{ name: 'brief.md', text: 'Review UI' }] })
  assert.throws(() => read('brief.pdf'))
  assert.throws(() => read('brief.png'))
  assert.throws(() => read('.env'))
})
