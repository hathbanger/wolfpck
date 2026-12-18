import { codexServer } from '../runtime/codex.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const home = mkdtempSync(join(tmpdir(), 'wolfpack-codex-'))
let server = codexServer('codex', home, home)
try {
  await server.init()
  const { thread } = await server.rpc('thread/start', {
    cwd: home,
    approvalPolicy: 'never',
    sandbox: 'read-only',
    ephemeral: false,
  })
  await server.rpc('thread/inject_items', {
    threadId: thread.id,
    items: [
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Wolfpack native checkpoint' }],
      },
    ],
  })
  await server.close()
  server = codexServer('codex', home, home)
  await server.init()
  const resumed = await server.rpc('thread/resume', {
    threadId: thread.id,
    cwd: home,
    approvalPolicy: 'never',
    sandbox: 'read-only',
  })
  assert.equal(resumed.thread.id, thread.id)
  console.log('PASS explicit Codex app-server restart/resume', thread.id)
} finally {
  await server.close()
  rmSync(home, { recursive: true, force: true })
}
