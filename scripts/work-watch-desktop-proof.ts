import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
  let next:number, job = '', reacting = ''
  const initial = new Pack(join(profile,'packs'),id,'Work watch proof')
  try {
    const thread = initial.agent('Tally','Watch operations','T',binding)
    initial.message(thread,'Watch release 12 until CI and release checks finish.')
    const {task,agent} = startWorker(initial)
    const result = await invoke(initial,agent,'work.watch',{action:'start',title,condition,everyMinutes:10})
    assert.equal(result.outcome,'ok',result.summary)
    next = (result.data as Row).watches[0].nextAt
    initial.finish(task,'completed')

    // What else a watch can wait for: a pull request, a teammate's job, a time, and one with nothing left.
    const dibs = initial.agent('Dibs','Review','D',binding)
    const member = (name:string) => initial.one('select id from agents where name=?',name).id
    const pull = randomUUID()
    initial.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'example/repo',1905,'https://github.com/example/repo/pull/1905','[]',?,'watching',?,?)`,pull,member('Tally'),thread,
      JSON.stringify({kind:'pull_request',state:'OPEN',title:'Faster importer',head:'a',ci:'PENDING',checks:[],failed:[],
        labels:[],assignees:[],linked:[],comments:0,reviews:0,review:'',mergeable:'MERGEABLE',draft:false,threads:0}),Date.now(),Date.now()+86_400_000)
    initial.message(thread,'Keep an eye on the rest too.')
    const more = startWorker(initial)
    job = initial.task(more.task.root,member('Dibs'),dibs,'Review it','waiting_for_input',more.task.id)
    for (const [name,wakeOn] of [
      ['Checks on 1905',[{on:'pull_request',watch:pull,changes:['checks']}]],
      ['The review',[{on:'job',task:job}]],
      ['The afternoon',[{on:'time',minutes:60}]],
      ['Left over',[]],
    ] as const) {
      const started = await invoke(initial,more.agent,'work.watch',{action:'start',title:name,condition:name+' is done',wakeOn})
      assert.equal(started.outcome,'ok',started.summary)
      const watch = (started.data as Row).watches[0].id
      if (name === 'The review') reacting = watch
      if (name === 'Left over') initial.run('update chat_routines set next_at=null where id=?',watch)
    }
    initial.finish(more.task,'completed')
  } finally { initial.db.close() }

  const first = await openRoutines()
  await first.getByRole('button',{name:/^Routines 0$/}).click()
  await expect(first.getByText('No current routines')).toBeVisible()
  await first.getByRole('button',{name:/^Watches 5$/}).click()
  const row = (name:string) => first.getByRole('button',{name,exact:true})
  await expect(row('Checks on 1905')).toContainText('Wakes when #1905’s checks finish')
  await expect(row('The review')).toContainText('Wakes when Dibs’s job ends')
  await expect(row('The afternoon')).toContainText(/Wakes (at|on) /)
  await expect(row('Left over')).toContainText('Nothing can wake it now')
  if (process.env.PROOF_SHOT) await first.screenshot({path:process.env.PROOF_SHOT})
  await first.getByRole('button',{name:title,exact:true}).click()
  await expect(first.getByRole('region',{name:title+' details'})).toContainText('Finish when '+condition)

  // The running server notices by itself that the job ended. Nobody presses anything.
  const live = new DatabaseSync(join(profile,'packs',id,'state.sqlite'),{timeout:5000})
  try {
    const checks = () => (live.prepare('select count(*) n from chat_routine_ticks where routine=?').get(reacting) as {n:number}).n
    assert.equal(checks(),0)
    live.prepare("update tasks set state='completed' where id=?").run(job)
    await expect.poll(checks,{timeout:15_000}).toBe(1)
    await expect(row('The review')).not.toContainText('Wakes when Dibs’s job ends',{timeout:30_000})
  } finally { live.close() }
  await app!.close()
  app = undefined

  const restarted = new Pack(join(profile,'packs'),id)
  try {
    assert.ok(dispatchChatRoutine(restarted,next))
    // The check the server started has no model here. This proof answers the other one.
    restarted.run("update tasks set state='cancelled' where state='queued' and id in (select task from chat_routine_ticks where routine=?)",reacting)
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
  console.log('PASS each watch said what wakes it, the server started a check when a job ended, and the assigned watch, verified completion, proof card and change brief were visible after restart.')
} finally {
  await app?.close()
  rmSync(profile,{recursive:true,force:true})
}
