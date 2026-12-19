import assert from 'node:assert/strict'
import { _electron, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { createWorkshop } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'

const dir=mkdtempSync(join(tmpdir(),'workshop-impact-desktop-')), base=join(dir,'packs')
const p=new Pack(base,randomUUID(),'Impact fixture')
const alpha=p.agent('Rivet','Alpha','R',{provider:'ollama',model:'fixture'})
setPackAlpha(p,p.one('select owner from threads where id=?',alpha).owner)
const packs=new Set([p]), center=setupCommandCenter(base,packs), chief=chiefChat(center)!
const workshop=createWorkshop(base,packs,process.cwd());installSkillTables(workshop);installReviews(workshop)
setAutonomy(workshop,p,true)
for(const pack of packs)pack.db.close()
const app=await _electron.launch({args:[resolve('.')],env:{...process.env,WOLFPACK_PROFILE:dir,WOLFPACK_NODE:process.execPath,WOLFPACK_TEST_WINDOW:'hidden'}})
try {
  const page=await app.firstWindow()
  const cmd=(action:string,args:Record<string,unknown>)=>page.evaluate(([action,args])=>window.wolfpack.command(action,args),[action,args] as const)
  await page.getByRole('button',{name:'Workshop',exact:true}).click()
  await expect(page.getByRole('button',{name:'Improvements',exact:true})).toHaveAttribute('aria-pressed','true')
  const section=page.locator('details').filter({has:page.getByText(/^Weekly impact reports/)}).first()
  await section.locator('summary').click()
  const enable=section.getByRole('checkbox',{name:'Impact fixture'})
  await expect(enable).not.toBeChecked()
  await enable.check()
  await expect(enable).toBeChecked()
  await expect(section.getByText(/Alpha received · Chief received/)).toBeVisible({timeout:30000})
  for(const [pack,thread,role] of [[p.id,alpha,'alpha'],[center.id,chief.thread,'chief']]) {
    const snapshot=await cmd('snapshot',{pack})
    const received=snapshot.events.find((event:any)=>event.thread===thread&&event.body.workshopImpactReport?.sourcePack===p.id)
    assert.equal(received?.body.workshopImpactReport.role,role)
    assert.match(received.body.text,/Workshop impact · Impact fixture/)
  }
  if(process.env.WOLFPACK_IMPACT_SCREENSHOT)await page.screenshot({path:process.env.WOLFPACK_IMPACT_SCREENSHOT})
  console.log('Owner control enabled; Alpha and Chief receiving snapshots verified.')
} finally { await app.close();rmSync(dir,{recursive:true,force:true}) }
