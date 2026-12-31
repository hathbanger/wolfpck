import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const profile = mkdtempSync(join(tmpdir(),'wolfpack-watch-ui-'))
const id = randomUUID()
const title = 'Release 12 watch'
const condition = 'CI and release checks finish'
const observation = 'CI and release checks confirmed for release 12.'
const binding = {provider:'ollama',model:'fixture'} as const
const startWorker = (pack:Pack) => {
  const task = pack.claim()!
  const run = randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  return {task,agent:agentPrincipal(pack,task,run)}
}
let app:Awaited<ReturnType<typeof _electron.launch>>|undefined
async function openRoutines() {
  app = await _electron.launch({args:[resolve('.')],env:{
    ...process.env, WOLFPACK_PROFILE:profile, WOLFPACK_NODE:process.execPath, WOLFPACK_TEST_WINDOW:'hidden',
  }})
  const page = await app.firstWindow()
  await page.setViewportSize({width:1300,height:900})
  await page.getByRole('button',{name:'Work watch proof'}).first().click()
  await page.keyboard.press('Meta+k')
  await page.getByRole('combobox').fill('Routines')
  await page.getByRole('option',{name:/Routines/}).first().click({timeout:12000}).catch(async error=>{
    if (process.env.PROOF_SHOT) await page.screenshot({path:process.env.PROOF_SHOT})
    throw error
  })
  await expect(page.getByRole('article',{name:'Pack routines'})).toBeVisible()
  return page
}

try {
  let next:number
  const initial = new Pack(join(profile,'packs'),id,'Work watch proof')
  try {
    const thread = initial.agent('Tally','Watch operations','T',binding)
    initial.message(thread,'Watch release 12 until CI and release checks finish.')
    const {task,agent} = startWorker(initial)
    const result = await invoke(initial,agent,'work.watch',{action:'start',title,condition,everyMinutes:10})
    assert.equal(result.outcome,'ok',result.summary)
    next = (result.data as Row).watches[0].nextAt
    initial.finish(task,'completed')
  } finally { initial.db.close() }

  const first = await openRoutines()
  await first.getByRole('button',{name:/^Routines 0$/}).click()
  await expect(first.getByText('No current routines')).toBeVisible()
  await first.getByRole('button',{name:/^Watches 1$/}).click()
  if (process.env.PROOF_SHOT) await first.screenshot({path:process.env.PROOF_SHOT})
  await first.getByRole('button',{name:title,exact:true}).click()
  await expect(first.getByRole('region',{name:title+' details'})).toContainText('Finish when '+condition)
  await app!.close()
  app = undefined

  const restarted = new Pack(join(profile,'packs'),id)
  try {
    assert.ok(dispatchChatRoutine(restarted,next))
    const {task,agent} = startWorker(restarted)
    const evidence = await invoke(restarted,agent,'pack.query',{sql:'select 12 as release, 1 as ci, 1 as release_check'})
    assert.equal(evidence.outcome,'ok')
    const report = await invoke(restarted,agent,'work.watch',{action:'report',status:'done',observation,evidence:[evidence.id]})
    assert.equal(report.outcome,'ok',report.summary)
    const proof = await invoke(restarted,agent,'work.proof',{target:'Release 12 verification',status:'confirmed',observation,evidence:[evidence.id]})
    assert.equal(proof.outcome,'ok',proof.summary)
    const brief = await invoke(restarted,agent,'work.brief',{stream:'release',title:'Release 12 brief',changes:[
      {key:'checks',change:'Release checks passed',impact:'Release 12 can move forward',owner:'Tally'},
    ]})
    assert.equal(brief.outcome,'ok',brief.summary)
    restarted.finish(task,'completed')
  } finally { restarted.db.close() }

  const second = await openRoutines()
  await second.getByRole('button',{name:/^Past(?:\s|$)/}).click()
  const watch = second.getByRole('button',{name:title,exact:true})
  await expect(watch).toContainText('Verified')
  await watch.click()
  await expect(second.getByRole('region',{name:title+' details'})).toContainText(observation)
  await second.getByRole('button',{name:'Open chat',exact:true}).click()
  await expect(second.getByRole('region',{name:'Release 12 verification'})).toContainText(observation)
  await expect(second.getByRole('region',{name:'Release 12 brief'})).toContainText('Release 12 can move forward')
  console.log('PASS the assigned watch, verified completion, proof card and change brief were visible after restart.')
} finally {
  await app?.close()
  rmSync(profile,{recursive:true,force:true})
}
