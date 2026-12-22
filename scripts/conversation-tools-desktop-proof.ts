import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { setConversationModel } from '../runtime/fast-conversation.ts'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-conversation-tools-'))
const bin = mkdtempSync(join(tmpdir(), 'wolfpack-inspection-bin-'))
const pack = randomUUID()
const tool = 'local-proof-cli'
const execution = 'Check the project setup before preparing a change.'
const inspect = 'Is the proof CLI available on this machine?'
const server = await scriptedOllama(({ text }, structured) => {
  if (!structured) return text.includes(execution) ? 'The worker received the setup request.' : undefined
  if (text.includes('Inspection results (quoted data'))
    return JSON.stringify({ action:'reply',text: text.includes(tool) ? 'The command is available on PATH.' : 'The command was not found.' })
  if (text.includes(inspect))
    return JSON.stringify({ action:'inspect',calls:[{tool:'computer.tools',input:{query:tool}}] })
})
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  writeFileSync(join(bin,tool),'#!/bin/sh\nexit 42\n',{mode:0o755})
  const p = new Pack(join(profile,'packs'),pack,'Agent tools proof')
  const thread = p.agent('Release Checker','Maintain the local environment','W',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  setConversationModel(p,member,'fixture')
  p.db.close()
  app = await _electron.launch({args:[resolve('.')],env:{
    HOME:process.env.HOME!,
    PATH:bin+':'+process.env.PATH!,
    WOLFPACK_PROFILE:profile,
    WOLFPACK_NODE:process.execPath,
    WOLFPACK_TEST_WINDOW:'hidden',
    WOLFPACK_FAST_CONVERSATION:'1',
    WOLFPACK_OLLAMA_URL:server.url,
  }})
  const page = await app.firstWindow()
  await page.getByRole('button',{name:'Chat with Release Checker',exact:true}).click()
  const snapshot = () => page.evaluate(id=>(window as any).wolfpack.command('snapshot',{pack:id}),pack)
  await page.getByRole('button',{name:'Agent details for Release Checker'}).click()
  await page.getByRole('button',{name:'Agent settings',exact:true}).click()
  await page.getByRole('tab',{name:'Setup',exact:true}).click()
  const mode = page.getByLabel('Conversation tools')
  await expect(mode).toHaveValue('execute')
  await page.getByRole('button',{name:'Close agent details'}).click()
  const editor = page.getByRole('textbox',{name:'Message',exact:true})
  await editor.fill(execution)
  await editor.press('Enter')
  await expect.poll(async()=>(await snapshot()).conversationWork.length).toBe(1)
  await expect.poll(async()=>(await snapshot()).conversationTurns.find((turn:any)=>turn.member===member)?.diagnostics.modelCalls).toBe(0)
  await expect(page.locator('.entry-text:not(.mine) p').filter({hasText:'The worker received the setup request.'})).toBeVisible()

  await page.getByRole('button',{name:'Agent details for Release Checker'}).click()
  await page.getByRole('button',{name:'Agent settings',exact:true}).click()
  await page.getByRole('tab',{name:'Setup',exact:true}).click()
  await mode.selectOption('inspect')
  await expect.poll(async()=>(await snapshot()).conversationModes[member]).toBe('inspect')
  await expect(mode).toHaveValue('inspect')
  await page.getByRole('button',{name:'Close agent details'}).click()
  await editor.fill(inspect)
  await editor.press('Enter')
  await expect(page.locator('.entry-text:not(.mine) p').filter({hasText:'The command is available on PATH.'})).toBeVisible()
  const result = await snapshot()
  const inspected = result.conversationTurns.find((turn:any)=>turn.diagnostics?.inspectionCalls===1)
  assert.equal(inspected?.diagnostics.modelCalls,2)
  assert.equal(result.conversationWork.length,1)
  assert(server.requests.some(r=>r.text.includes('Inspection results') && r.text.includes(tool)))
  console.log('PASS Release Checker routing and fast local inspection from Agent details')
} finally {
  await app?.close()
  await server.close()
  rmSync(profile,{recursive:true,force:true})
  rmSync(bin,{recursive:true,force:true})
}
