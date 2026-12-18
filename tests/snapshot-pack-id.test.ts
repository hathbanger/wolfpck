import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { forkRuntime } from './fixtures/headless.ts'
import { Pack } from '../runtime/store.ts'
import { currentPackCouncilSittings } from '../ui/sidebar-councils.ts'
import { sidebarGroupChats } from '../ui/sidebar-group-chats.ts'

test('a Pack snapshot names its Pack, so the sidebar shows that Pack\'s councils and group chats', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-snapshot-pack-id-'))
  const pack = randomUUID()
  new Pack(root, pack, 'Council Pack').db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready
  const snapshot = await runtime.call('snapshot', { pack })
  assert.equal(snapshot.pack.id, pack)
  assert.equal(snapshot.pack.name, 'Council Pack')
  const sitting = [{ id: 'sitting' }]
  assert.deepEqual(currentPackCouncilSittings(snapshot.pack.id, pack, sitting as never), sitting)
  assert.deepEqual(sidebarGroupChats(snapshot, pack, []), [])
})
