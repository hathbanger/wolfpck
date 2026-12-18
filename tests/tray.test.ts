import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { serverMenuInstalled } = createRequire(import.meta.url)('../desktop/tray.cjs')

test('the desktop leaves the menu bar wolf to the Wolfpack Server app when it is installed', { skip: process.platform !== 'darwin' }, (t) => {
  const home = mkdtempSync(join(tmpdir(), 'wp-tray-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const system = serverMenuInstalled(join(home, 'nowhere'))
  assert.equal(serverMenuInstalled(home), system)
  mkdirSync(join(home, 'Applications', 'Wolfpack Server.app'), { recursive: true })
  assert.equal(serverMenuInstalled(home), true)
})
