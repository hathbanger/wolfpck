import assert from 'node:assert/strict'
import test from 'node:test'
import { readTherapyTriage } from '../runtime/therapy-triage.ts'
import { editablePath, inspectPath } from '../runtime/toolkit/github-repository.ts'

test('a restricted PR path explains the refused operation without reading data', async () => {
  let calls = 0
  const api = async () => {
    calls++
    throw new Error('unexpected read')
  }
  await assert.rejects(
    inspectPath(api, 'a'.repeat(40), '.env.local', 0, new AbortController().signal),
    /List the nearest readable parent/,
  )
  assert.equal(calls, 0)
  assert.throws(() => editablePath('.env.local'), /leave it unchanged and report the blocked edit/)
  assert.throws(() => editablePath('.github/workflows/test.yml'), /Workflows and actions cannot be edited here/)
  assert.equal(editablePath('src/feature.ts'), 'src/feature.ts')
})

test('the flag preview still recognizes the longer path refusal', () => {
  let detail = ''
  try {
    editablePath('.env.local')
  } catch (error) {
    detail = (error as Error).message
  }
  assert.match(detail, /leave it unchanged/)
  const evidence = JSON.stringify({
    tool: 'github.pull_request',
    tasks: ['task'],
    reasons: [{ kind: 'permission', detail }],
  })
  const rows = (sql: string) =>
    sql.includes('sqlite_master') ? [{ 1: 1 }] : [{ id: 'flag', member: 'wolf', evidence }]
  assert.equal(readTherapyTriage({ rows } as never).byLane.tool_contract, 1)
})
