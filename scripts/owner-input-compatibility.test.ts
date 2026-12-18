import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

test('a rebuilt window opens on an older host and migrates unsent edits on upgrade', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'wolfpack-owner-input-upgrade-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const pack = randomUUID()
  const p = new Pack(join(profile, 'packs'), pack, 'Upgrade fixture')
  const thread = p.agent('Scout', 'Test desktop changes', 'S', { provider: 'ollama', model: 'fixture' })
  p.db.close()

  // Run the normal desktop bridge with the command set from before Pack input storage.
  const olderHost = join(profile, 'older-host.cjs')
  writeFileSync(olderHost, `
    const { ipcMain } = require('electron')
    const handle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, handler) => handle(channel, (event, ...args) => {
      if (channel === 'wolfpack:command' && ['ownerInputState', 'importOwnerInputs', 'saveOwnerInput'].includes(args[0]))
        throw Error('Unavailable operation')
      return handler(event, ...args)
    })
    require(${JSON.stringify(resolve('desktop/main.cjs'))})
  `)
  const launch = (entry: string) => _electron.launch({
    args: [entry],
    env: { HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_NODE: process.execPath,
      WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden' },
  })
  const key = 'draft:' + thread
  let app = await launch(olderHost)
  try {
    let page = await app.firstWindow()
    await page.evaluate(key => localStorage.setItem(key, 'Earlier unsent draft'), key)
    await page.reload()
    const draft = page.getByPlaceholder('Message Scout…')
    await expect(draft).toHaveValue('Earlier unsent draft')
    await draft.fill('')
    await page.reload()
    await expect(draft).toHaveValue('')
    await draft.fill('Edited while the old host was running')
    await page.reload()
    await expect(draft).toHaveValue('Edited while the old host was running')
    await expect(page.getByText(/Unavailable operation/)).toHaveCount(0)

    await app.close()
    app = await launch(resolve('.'))
    page = await app.firstWindow()
    await expect(page.getByPlaceholder('Message Scout…')).toHaveValue('Edited while the old host was running')
    const saved = await page.evaluate(async ({pack, key}) => ({
      value: (await window.wolfpack.command('ownerInputState', {pack})).values[key],
      legacy: localStorage.getItem(key),
      pending: localStorage.getItem('pending-owner-input/' + pack + '/' + key),
    }), {pack, key})
    assert.deepEqual(saved, { value: 'Edited while the old host was running', legacy: null, pending: null })
  } finally {
    await app.close()
  }
})
