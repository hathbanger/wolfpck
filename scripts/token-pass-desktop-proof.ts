import { _electron, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { tokenPassModels } from '../runtime/token-pass.ts'
import { Pack } from '../runtime/store.ts'
import { randomUUID } from 'node:crypto'

const profile=mkdtempSync(join(tmpdir(),'wolfpack-token-pass-desktop-'))
const pack=new Pack(join(profile,'packs'),randomUUID(),'Token Pass proof')
pack.agent('Scout','Synthetic proof agent','S',{provider:'ollama',model:'fixture'})
pack.db.close()
const app=await _electron.launch({args:[resolve('.')],env:{HOME:process.env.HOME!,PATH:process.env.PATH!,WOLFPACK_PROFILE:profile,WOLFPACK_TEST_WINDOW:'hidden',WOLFPACK_NODE:process.execPath}})
try {
  const page=await app.firstWindow()
  const tile=page.getByRole('button',{name:'Token Pass proof',exact:true})
  if(await tile.isVisible()) await tile.click()
  await page.getByRole('button',{name:'Chat with Scout',exact:true}).waitFor()
  await page.getByRole('button',{name:'Chat with Scout',exact:true}).click()
  await page.getByRole('heading',{name:'Chat with Scout'}).waitFor()
  await page.locator('header.titlebar').getByRole('button',{name:/ · /}).click()
  const picker=page.getByRole('dialog',{name:'Choose a model'})
  await picker.getByRole('button',{name:'Vercel Token Pass',exact:true}).click()
  for(const id of tokenPassModels) await expect(picker.getByRole('radio',{name:id,exact:true})).toBeVisible()
  await expect(picker.getByRole('radio')).toHaveCount(tokenPassModels.length)
  await picker.getByRole('radio',{name:'deepseek/deepseek-v4.1-flash-1214',exact:true}).check()
  await picker.getByRole('button',{name:'Connect Vercel Token Pass'}).click()
  await expect(page.getByText('Use an AI Gateway key restricted to Token Pass only.')).toBeVisible()
  await expect(page.getByLabel('Credential',{exact:true})).toBeVisible()
  console.log('Token Pass native desktop picker exposes exactly the eight subscription models and requests a pass-scoped credential.')
} finally { await app.close();rmSync(profile,{recursive:true,force:true}) }
