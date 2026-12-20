import { _electron, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'

const profile=mkdtempSync(join(tmpdir(),'wolfpack-recovery-desktop-'))
const id=randomUUID()
const pack=new Pack(join(profile,'packs'),id,'Recovery proof')
const primary={provider:'vercel-token-pass' as const,model:'moonshotai/kimi-k3.1-pro'}
const thread=pack.agent('Scout','Synthetic proof agent','S',primary)
const member=pack.one('select owner from threads where id=?',thread).owner
pack.db.close()
const model=await scriptedOllama()
const app=await _electron.launch({args:[resolve('.')],env:{HOME:process.env.HOME!,PATH:process.env.PATH!,WOLFPACK_PROFILE:profile,WOLFPACK_TEST_WINDOW:'hidden',WOLFPACK_NODE:process.execPath,WOLFPACK_SERVER_URL:'',WOLFPACK_SERVER_TOKEN:'',WOLFPACK_OLLAMA_URL:model.url}})
try {
  const page=await app.firstWindow()
  const tile=page.getByRole('button',{name:'Recovery proof',exact:true})
  if(await tile.isVisible()) await tile.click()
  await page.getByRole('button',{name:'Chat with Scout',exact:true}).click()
  await page.getByRole('button',{name:'Agent details for Scout'}).click()
  await page.getByRole('button',{name:'Agent settings'}).click()
  await page.getByRole('tab',{name:'Setup',exact:true}).click()
  const summary=page.getByText('Quota recovery · Off',{exact:true})
  await summary.click()
  await page.getByRole('button',{name:'Add fallback',exact:true}).nth(0).click()
  const picker=page.getByRole('dialog',{name:'Choose a model'})
  await picker.getByRole('button',{name:'Ollama',exact:true}).click()
  await expect(picker.getByRole('button',{name:'OpenRouter',exact:true})).toHaveCount(0)
  await picker.getByRole('radio',{name:'fixture',exact:true}).check()
  await picker.getByRole('button',{name:'Use model',exact:true}).click()
  await expect(picker).toHaveCount(0)
  const snapshot=()=>page.evaluate(pack=>(window as any).wolfpack.command('snapshot',{pack}),id)
  await expect.poll(async()=> (await snapshot()).subscriptionRecovery?.[member]?.chat,{timeout:15000}).toEqual([{provider:'ollama',model:'fixture'}])
  await expect.poll(async()=> JSON.parse((await snapshot()).threads.find((t:any)=>t.id===thread).binding)).toEqual(primary)
  await expect(page.getByText('Quota recovery · On',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Remove fixture from chat recovery'}).click()
  await expect.poll(async()=>(await snapshot()).subscriptionRecovery?.[member]?.chat).toEqual([])
  console.log('Native Desktop selected, saved and removed a local quota recovery model with the primary binding preserved.')
} finally { await app.close(); await model.close();rmSync(profile,{recursive:true,force:true}) }
