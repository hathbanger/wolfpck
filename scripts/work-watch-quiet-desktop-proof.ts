import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Page } from '@playwright/test'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const profile = mkdtempSync(join(tmpdir(),'wolfpack-watch-ui-'))
const pack = new Pack(join(profile,'packs'),randomUUID(),'Work watch proof')
const database = join(pack.dir,'state.sqlite')
const title = 'Release 12 watch'
const question = 'Which release should I check?'
const decision = 'Check release 12'
const replies = [
  '', 'Release 12 has a merge conflict.', 'A conflict still prevents the merge.',
  'CI is now the blocker.', 'CI is blocked on the new revision.',
  'I could not collect an observation.', 'The source read failed; the blocker could not be verified.',
  'The source is reachable again; CI is still blocked.', 'Owner selected release 12.',
]
const thread = pack.agent('Tally','Watch operations','T',{provider:'ollama',model:'fixture'})
const shots = process.argv[2]
if (shots) mkdirSync(shots,{recursive:true})

// Model traffic stays on loopback. The daemon runs the real tools and engine.
let phase = 1
const fixtureErrors: string[] = []
const model = createServer(async (req,res) => {
  try {
    if (req.url==='/api/tags') return res.end(JSON.stringify({models:[{name:'fixture'}]}))
    if (req.url==='/api/show') return res.end(JSON.stringify({capabilities:['completion','tools'],details:{parameter_size:'1B'}}))
    if (req.url!=='/v1/chat/completions') return res.writeHead(404).end()
    let body = ''
    for await (const chunk of req) body+=chunk
    const {messages,tools=[]} = JSON.parse(body)
    const user = messages.findLastIndex((message:Row)=>message.role==='user')
    const prompt = JSON.stringify(messages[user]?.content)
    const results = messages.slice(user+1).filter((m:Row)=>m.role==='tool').map((m:Row)=>JSON.parse(m.content))
    let call: {tool:string;input:Row}|undefined
    if (phase===8 && prompt.includes('Owner decisions for this assignment:') && prompt.includes(decision)) {
      // Resuming an actual assignment question delivers its result.
    } else if (phase===8 && results.length===2) {
      assert.equal(results[1].outcome,'ok')
      assert.equal(results[1].data.changed,false)
      call = {tool:'team.ask_owner',input:{question,answers:[decision,'Keep waiting']}}
    } else if (phase!==5 && !results.length) {
      call = {tool:'pack.query',input:{sql:phase===6 ? 'select * from missing_fixture_source' :
        `select 12 as release, ${phase} as sample, ${Date.now()} as observed_at`}}
    } else if (phase!==5 && results.length===1) {
      assert.equal(results[0].outcome,phase===6 ? 'failed' : 'ok')
      call = {tool:'work.watch',input:{action:'report',status:'blocked',
        observation:replies[phase],evidence:[results[0].id],
        facts:phase===2 ? {revision:'head-a',blocker:'merge-conflict'}
          : {blocker:phase===1?'merge-conflict':'ci-failure',revision:phase<=3?'head-a':'head-b'},
      }}
    } else if (phase!==5 && results.length===2) {
      assert.equal(results[1].outcome,phase===6?'failed':'ok')
      if (phase!==6) assert.equal(results[1].data.changed,phase!==2)
    }
    let delta: Row = {role:'assistant',content:replies[phase]}
    if (call) {
      const name = tools.find((tool:Row)=>tool.function.name==='pack_'+call!.tool.replaceAll('.','_'))?.function.name
      assert.ok(name || tools.some((tool:Row)=>tool.function.name==='pack_tools_call'), 'missing tool '+call.tool)
      delta = {role:'assistant',tool_calls:[{index:0,id:`watch-${phase}-${results.length}`,type:'function',
        function:{name:name??'pack_tools_call',arguments:JSON.stringify(name?call.input:call)}}]}
    }
    const event = (delta:object,finish_reason:string|null) => 'data: '+JSON.stringify({
      id:'watch-fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    res.writeHead(200,{'content-type':'text/event-stream'}).end(event(delta,null)+event({},call?'tool_calls':'stop')+'data: [DONE]\n\n')
  } catch (error) {
    fixtureErrors.push(String(error))
    res.writeHead(500).end(String(error))
  }
})

let app: Awaited<ReturnType<typeof _electron.launch>>|undefined
const read = (sql:string,...args:(string|number)[]) => {
  const db = new DatabaseSync(database,{readOnly:true})
  try { return db.prepare(sql).all(...args) } finally { db.close() }
}
const tick = (slot:number) => read(`select t.id,t.state from tasks t join chat_routine_ticks x on x.task=t.id where x.slot=?`,slot)[0]
const transcript = () => read(`select e.id,x.slot,json_extract(e.body,'$.text') text from events e
  join chat_routine_ticks x on x.task=e.task where e.thread=? and e.kind='text' and json_extract(e.body,'$.routineId')=x.routine order by e.rowid`,thread)
const checked = () => read('select checked,evidence from work_watches')[0]
async function openChat() {
  app = await _electron.launch({args:[resolve('.')],env:{
    ...process.env, WOLFPACK_SERVER_URL:'', WOLFPACK_SERVER_TOKEN:'',
    WOLFPACK_OLLAMA_URL:'http://127.0.0.1:'+(model.address() as {port:number}).port,
    WOLFPACK_PROFILE:profile, WOLFPACK_NODE:process.execPath, WOLFPACK_TEST_WINDOW:'hidden',
  }})
  const page = await app.firstWindow()
  const packButton = page.getByRole('navigation',{name:'Packs',exact:true}).getByRole('button',{name:/Work watch proof/})
  const chat = page.getByRole('complementary',{name:'Pack sidebar'}).getByRole('button',{name:'Chat with Tally',exact:true})
  await expect(packButton.or(chat).first()).toBeVisible({timeout:15000})
  if (await packButton.isVisible()) await packButton.click()
  await chat.click()
  return page
}
async function advance(page:Page,slot:number,state='completed') {
  phase = slot
  await page.getByRole('region',{name:title,exact:true}).getByRole('button',{name:'Check now'}).click()
  await expect.poll(()=>tick(slot)?.state,{timeout:15000}).toBe(state)
  assert.deepEqual(fixtureErrors,[])
}

try {
  try {
    pack.message(thread,'Watch release 12 until CI and release checks finish.')
    const task = pack.claim()!
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    const result = await invoke(pack,agentPrincipal(pack,task,run),'work.watch',{action:'start',title,condition:'CI and release checks finish',everyMinutes:10})
    assert.equal(result.outcome,'ok',result.summary)
    pack.finish(task,'completed')
  } finally { pack.db.close() }
  await new Promise<void>(ok=>model.listen(0,'127.0.0.1',ok))
  let page = await openChat()
  await advance(page,1)
  await expect(page.getByText(replies[1],{exact:true})).toBeVisible()
  const first = checked()
  const firstRows = transcript()
  assert.deepEqual(firstRows,[])
  if (shots) await page.screenshot({path:join(shots,'first-check.png')})
  await app!.close()
  app = undefined
  page = await openChat()
  assert.equal(tick(2),undefined,'reopening must not schedule another agent turn')
  assert.deepEqual(checked(),first)
  await advance(page,2)
  const repeat = checked()
  assert.ok(Number(repeat.checked)>Number(first.checked))
  assert.notEqual(repeat.evidence,first.evidence)
  assert.deepEqual(transcript(),firstRows)
  await expect(page.getByRole('region',{name:title,exact:true})).toContainText(replies[2])
  await page.getByRole('button',{name:'Workspace tools',exact:true}).click()
  await page.getByRole('button',{name:/^Routines/}).click()
  await page.getByRole('button',{name:title,exact:true}).click()
  const details = page.getByRole('region',{name:title+' details'})
  await expect(details).toContainText('Checked ')
  await expect(details).toContainText(replies[2])
  if (shots) await page.screenshot({path:join(shots,'fresh-quiet-check.png')})
  await details.getByRole('button',{name:'Open chat',exact:true}).click()
  console.log('PASS after daemon relaunch: no automatic turn; explicit retry updated one card',JSON.stringify({first,repeat,rows:firstRows}))
  for (const slot of [3,4,5,6,7]) {
    const before = checked()
    await advance(page,slot)
    await expect(page.getByRole('region',{name:title,exact:true})).toContainText(slot===5 || slot===6 ? 'The check ended without an evidence report.' : replies[slot])
    if (slot===5 || slot===6) assert.deepEqual(checked(),before,'missing/failed report is not a successful check')
  }
  assert.deepEqual(transcript(),[])
  await advance(page,8,'waiting_for_input')
  const handoff = page.getByRole('region',{name:'Handoff from Tally',exact:true}).filter({hasText:question})
  await expect(handoff).toBeVisible()
  if (shots) await page.screenshot({path:join(shots,'owner-decision.png')})
  await handoff.getByRole('button',{name:decision,exact:true}).click()
  await expect(page.getByText(replies[8],{exact:true})).toBeVisible()
  const cards = read(`select id,state,json_extract(answer,'$.answer') answer from cards
    where task=? and json_extract(scope,'$.assignmentQuestion')=1`,String(tick(8).id))
  assert.equal(cards.length,1)
  assert.equal(cards[0].state,'submitted')
  assert.equal(cards[0].answer,decision)
  assert.deepEqual(transcript().map(row=>row.slot),[8])
  console.log('Owner decision receipt',JSON.stringify(cards[0]))
  console.log('PASS blocker, revision, missing and failed observations and recovery visible; real owner decision delivered.',JSON.stringify(transcript()))
} finally {
  await app?.close()
  model.closeAllConnections()
  model.close()
  rmSync(profile,{recursive:true,force:true})
}
