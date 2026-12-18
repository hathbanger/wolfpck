import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

test('agent design can finish in the background and reopen in its original Pack', async t => {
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
    const builder = page.getByRole('form',{name:'Add agent',exact:true})
    const notice = page.getByRole('status').filter({hasText:'Product fixture'})
    const reopen = button('Reopen agent builder for Product fixture')
    const setPack = async (id: string) => {
      await button('Pack menu').click()
      await page.getByRole('button',{name:/^Switch Pack/}).click()
      await page.locator(`[data-pack-choice="${id}"]`).click()
    }
    await page.evaluate(id => localStorage.setItem('pack',id), first.id)
    await page.reload()
    await expect(button('Chat with Scout')).toBeVisible()
    await button('Create').click()
    await button('Add agent').click()
    await send.fill('Create a UI intake specialist.')
    await send.press('Enter')
    await expect(builder.getByText('Designing your agent')).toBeVisible()
    await button('Settings').first().click()
    await expect(reopen).toBeVisible()
    await expect(notice).toContainText('Designing an agent')
    await reopen.click()
    await expect(send).toHaveAttribute('readonly','')
    await button('Run in background').click()
    await expect(reopen).toBeVisible()

    await setPack(other.id)
    await button('Chat with Atlas').click()
    const otherComposer = page.getByRole('textbox',{name:'Message',exact:true})
    await otherComposer.fill('Keep my current place.')
    await app.evaluate(() => {
      const fixture = (globalThis as any).builderFixture
      fixture.complete({reply:'Here is a testable UI intake profile.',draft:{name:'UI Intake',role:'File clear issues.',description:'Turns UI feedback into issues.',ownership:'Issue intake',specialties:'UI',dayToDay:'Write acceptance checks.'},requiredTools:[],missingCapabilities:[]})
    })
    await expect(notice).toContainText('Agent profile ready to review')
    await expect(otherComposer).toBeFocused()
    await expect(otherComposer).toHaveValue('Keep my current place.')

    await reopen.click()
    await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',first.id)
    const log = page.getByRole('log',{name:'Builder conversation'})
    await expect(log).toContainText('Create a UI intake specialist.')
    await expect(log).toContainText('Here is a testable UI intake profile.')
    await expect(send).toBeFocused()
    const requests = await app.evaluate(() => (globalThis as any).builderFixture.requests.map((r: {pack:string}) => r.pack))
    assert.deepEqual(requests,[first.id])
    await builder.getByRole('button',{name:'Add agent',exact:true}).click()
    await expect(button('Chat with UI Intake')).toBeVisible()
    await expect(page.getByPlaceholder('Message UI Intake…')).toBeVisible()
    await expect(reopen).toHaveCount(0)

    await button('Create').click()
    await button('Add agent').click()
    await send.fill('Unsent follow-up draft')
    await button('Run in background').click()
    await expect(notice).toContainText('Profile draft in progress')
    await reopen.click()
    await expect(send).toHaveValue('Unsent follow-up draft')
    await builder.getByRole('button',{name:'Cancel',exact:true}).click()
    await expect(reopen).toHaveCount(0)
  } finally { await app.close() }
})
