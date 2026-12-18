import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

test('builder drop stages files and sends their bytes only on submit', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'wolfpack-builder-background-'))
  t.after(() => rmSync(profile, {recursive:true,force:true}))
  const base = join(profile, 'packs')
  const first = new Pack(base, randomUUID(), 'Product fixture')
  const other = new Pack(base, randomUUID(), 'Studio fixture')
  const binding = {provider:'ollama',model:'fixture'} as const
  first.agent('Scout','Product engineer','S',binding)
  other.agent('Atlas','Studio engineer','A',binding)
  first.db.close()
  other.db.close()

  // Hold only the model reply. Navigation and agent creation use the actual desktop bridge.
  const host = join(profile, 'fixture-host.cjs')
  writeFileSync(host, `
    const { ipcMain } = require('electron')
    const handle = ipcMain.handle.bind(ipcMain)
    globalThis.builderFixture = { requests: [], complete: null }
    ipcMain.handle = (channel, handler) => handle(channel, (event, ...values) => {
      const [action, args] = values
      if (channel === 'wolfpack:command' && action === 'agentDesign') {
        globalThis.builderFixture.requests.push(args)
        return new Promise(resolve => { globalThis.builderFixture.complete = resolve })
      }
      return handler(event, ...values)
    })
    require(${JSON.stringify(resolve('desktop/main.cjs'))})
  `)
  const app = await _electron.launch({
    args:[host], env:{HOME:process.env.HOME!,PATH:process.env.PATH!,WOLFPACK_NODE:process.execPath,
      WOLFPACK_PROFILE:profile,WOLFPACK_TEST_WINDOW:'hidden'},
  })
  try {
    const page = await app.firstWindow()
    const button = (name: string) => page.getByRole('button',{name,exact:true})
    const send = page.getByRole('textbox',{name:'Message the agent builder'})
    await page.evaluate(id => localStorage.setItem('pack',id), first.id)
    await page.reload()
    await expect(button('Chat with Scout')).toBeVisible()
    await button('Create').click()
    await button('Add agent').click()
    async function drop(name: string) {
      await send.evaluate((el, name) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File(['Review UI'], name))
        el.dispatchEvent(new DragEvent('drop', {bubbles:true,cancelable:true,dataTransfer:transfer}))
      }, name)
    }
    await drop('brief.md')
    await button('Remove brief.md').click()
    await expect(button('Send to builder')).toBeDisabled()
    await drop('brief.md')
    await expect(button('Remove brief.md')).toBeVisible()
    assert.equal(await app.evaluate(() => (globalThis as any).builderFixture.requests.length), 0)
    await button('Send to builder').click()
    await expect.poll(() => app.evaluate(() => (globalThis as any).builderFixture.requests[0]?.files)).toEqual([{name:'brief.md',bytes:Buffer.from('Review UI').toString('base64')}])
  } finally { await app.close() }
})
