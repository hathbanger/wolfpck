import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readIssueDescription } from '../ui/agent-apps/item-description.ts'

const url = 'https://github.com/owner/board/issues/7'

function host(body: string | null) {
  const reads: Record<string, unknown>[] = []
  const read = (link = url) =>
    readIssueDescription('pack', link, async (name, args) => {
      if (name === 'issueRemote') return { name: 'origin', repository: 'owner/Board' }
      reads.push(args)
      if (body === null) throw Error('offline')
      return { body }
    })
  return { read, reads }
}

test('the issue preview reads the whole description of a homebase issue', async () => {
  const body =
    'Classification: polish\n\n' + 'Long line of detail. '.repeat(300) + '\n\n## Acceptance checks\n\n- The last line'
  const { read, reads } = host(body)
  assert.deepEqual(await read(), { url, body })
  assert.deepEqual(reads, [{ pack: 'pack', repository: 'owner/Board', number: 7 }])
})

test('an empty issue body is reported as empty, including hidden markers only', async () => {
  for (const empty of ['', '  \n', '<!-- wolfpack:abc-123 -->'])
    assert.deepEqual(await host(empty).read(), { url, body: '' })
})

test('another repository or a failed read is unavailable, not empty', async () => {
  const other = 'https://github.com/owner/other/issues/7'
  const { read, reads } = host('text')
  assert.deepEqual(await read(other), { url: other, unavailable: true })
  assert.equal(reads.length, 0)
  assert.deepEqual(await host(null).read(), { url, unavailable: true })
})
