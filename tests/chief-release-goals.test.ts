import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { join } from 'node:path'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'
import { chiefReleaseGoalCommand, syncChiefReleaseGoals } from '../runtime/chief-release-goals.ts'
import { checkReleaseGoal, dispatchReleaseGoal } from '../runtime/release-goals.ts'
import { Pack } from '../runtime/store.ts'
import { releaseHealth, releaseRepository, releaseSmoke, useReleaseExtension } from './fixtures/release-extension.ts'

const { evidence } = await useReleaseExtension()

const binding = {provider:'ollama',model:'fixture'} as const
const repo = releaseRepository, github = 'https://github.com/'+repo, sha = 'a'.repeat(40)
const syntax = `${github}/pull/1 2 ${github}/actions/runs/3 ${sha} ${releaseHealth} ${releaseSmoke}`

test('Chief routes only explicit or unique approved release goals, without a model, and replays watcher receipts', async t => {
  const dir = mkdtempSync(join(tmpdir(),'chief-release-'))
  let center = setupCommandCenter(dir,new Set()), work = new Pack(dir,randomUUID(),'Widgets'), other = new Pack(dir,randomUUID(),'Other Pack')
  t.after(() => { for (const p of [center,work,other]) p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = work.agent('Anvil','Watch release evidence','A',binding)
  const second = work.agent('Backup','Watch release evidence','B',binding)
  const wrong = other.agent('Not Widgets','No release evidence','N',binding)
  const chief = chiefChat(center)!.thread
  let probes = 0
  const repository = async (p: Pack) => { probes++; return p.id === work.id ? repo : 'another/repo' }
  const run = (suffix: string,key = randomUUID()) => chiefReleaseGoalCommand(center,()=>[work,other],chief,key,'/goal release: '+suffix,repository)
  const latest = () => center.one('select body from events where thread=? order by rowid desc limit 1',chief).body
  const selection = `in ${work.id}/${thread} `
  const goal = () => work.one('select * from release_goals')
  const count = (p: Pack,table: string) => p.one(`select count(*) n from ${table}`).n
  await run('help')
  assert.match(latest(),/Controls: .*pause/)
  assert.equal(probes,0)
  assert.equal(count(center,'roots'),0)
  await run(syntax)
  assert.match(latest(),/More than one approved/)
  assert.ok(latest().includes(second))
  assert.equal(count(work,'roots'),0)
  await run(`in ${other.id}/${wrong} ${syntax}`)
  assert.match(latest(),/No approved release personal chat/)
  assert.equal(count(other,'roots'),0)
  const key = randomUUID()
  const start = await run(selection+syntax,key)
  const root = goal().root
  assert.equal(await run(selection+syntax,key),start)
  await run(selection+syntax)
  assert.equal(count(work,'roots'),1)
  await run('pause')
  assert.equal(goal().state,'paused')
  const ids = [center.id,work.id]
  center.db.close(); work.db.close()
  center = setupCommandCenter(dir,new Set([new Pack(dir,ids[0])]))
  work = new Pack(dir,ids[1])
  assert.equal(await run(selection+syntax,key),start)
  // Simulate process loss after destination committed but before Chief's transcript write.
  const pauseKey = center.one(`select id from events where thread=? and author='owner' and json_extract(body,'$.text')='/goal release: pause'`,chief).id
  center.tx(() => { center.run('delete from commands where id=?',pauseKey); center.run('delete from events where id=?',pauseKey) })
  assert.equal(await run('pause',pauseKey),pauseKey)
  assert.equal(goal().generation,1)
  await run('status')
  assert.match(latest(),/paused/)
  work.run('insert into kit_disabled(tool) values(?)',evidence)
  await run('resume')
  assert.equal(goal().state,'paused')
  work.run('delete from kit_disabled where tool=?',evidence)
  await run('resume')
  assert.equal(goal().state,'watching')
  let smoke = 503
  const deps = {
    repository,
    githubRepositoryApi: async () => async(path: string) => path.startsWith('pulls/')
      ? {number:1,merged:true,merge_commit_sha:sha}
      : {id:3,workflow_id:2,head_sha:sha,repository:{full_name:repo},status:'completed',conclusion:'success'},
    request: async (url: string | URL | Request) => String(url).endsWith('/healthz')
      ? Response.json({ok:true,commit:sha}) : new Response('',{status:smoke}),
  }
  const check = async () => {
    const task = dispatchReleaseGoal(work,Math.max(Date.now(),goal().next_at))
    assert.ok(task)
    const claimed = work.claim()!
    assert.equal(claimed.id,task)
    await checkReleaseGoal(work,claimed,new AbortController().signal,deps)
    syncChiefReleaseGoals(center,[work,other])
    const result = latest()
    assert.ok(result.includes(task))
    syncChiefReleaseGoals(center,[work,other])
    assert.equal(latest(),result)
    assert.equal(center.one('select count(*) n from events where thread=? and body=?',chief,result).n,1)
    return JSON.parse(work.one('select receipt from release_goal_checks where task=?',task).receipt)
  }
  assert.equal((await check()).smoke.status,503)
  assert.match(latest(),/smoke: 503/)
  assert.equal(goal().state,'watching')
  smoke = 200
  const receipt = await check()
  assert.equal(receipt.pr.mergeCommit,sha)
  assert.equal(receipt.workflow.head,sha)
  assert.equal(receipt.health.commit,sha)
  assert.equal(receipt.smoke.status,200)
  assert.match(latest(),/Verified: exact workflow/)
  assert.equal(goal().state,'done')
  assert.equal(goal().root,root)
  await run(selection+syntax)
  assert.equal(count(work,'roots'),1)
  await run(selection+syntax.replace('/pull/1','/pull/4'))
  await run('cancel')
  assert.match(latest(),/cancelled/)
  assert.equal(count(work,'roots'),2)
  assert.equal(count(center,'tasks'),0)
  assert.equal(count(center,'roots'),0)
})

test('Chief excludes connector threads from candidates, destination replay and receiving status', async t => {
  const {slackConversation} = await import('../runtime/slack-dm.ts')
  const dir = mkdtempSync(join(tmpdir(),'chief-release-connectors-'))
  const work = new Pack(dir,randomUUID(),'Widgets'), center = setupCommandCenter(dir,new Set([work]))
  t.after(() => { work.db.close(); center.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = work.agent('Anvil','Watch release evidence','A',binding)
  const slack = slackConversation(work,'TFIXTURE',thread)
  const telegram = randomUUID()
  const owner = work.one('select owner,binding from app_threads where id=?',thread)
  work.run('insert into threads(id,owner,binding) values(?,?,?)',telegram,owner.owner,owner.binding)
  work.run('insert into telegram_owner_chats values(?,?,?,?)','telegram:123:456',owner.owner,repo,telegram)
  const {thread:chief} = chiefChat(center)!
  const run = (suffix: string,key = randomUUID()) => chiefReleaseGoalCommand(center,()=>[work],chief,key,'/goal release: '+suffix,async () => repo)
  const latest = () => JSON.parse(center.one('select body from events where thread=? order by rowid desc limit 1',chief).body)
  for (const connector of [slack,telegram]) {
    await run(`in ${work.id}/${connector} ${syntax}`)
    assert.match(latest().text,/No approved release personal chat/)
  }
  assert.equal(work.rows('select * from roots').length,0)
  const key = await run(syntax)
  const goal = work.one('select * from release_goals')
  assert.equal(goal.thread,thread)
  assert.equal(latest().chiefReleaseGoal.root,goal.root)
  assert.equal(await run(syntax,key),key)
  assert.ok(dispatchReleaseGoal(work))
  assert.equal(work.rows('select * from release_goal_checks').length,1)

  // Simulate a connector reclassification after the destination commit and before the Chief write.
  center.tx(() => { center.run('delete from commands where id=?',key); center.run('delete from events where id=?',key) })
  work.run('insert into slack_conversations(team,home,thread) values(?,?,?)','TRECLASSIFIED',slack,thread)
  assert.equal(await run(syntax,key),key)
  assert.match(latest().text,/original release destination is no longer/)
  assert.equal(latest().chiefReleaseGoal,undefined)
  await run(`in ${work.id}/${thread} status`)
  assert.match(latest().text,/No Chief-managed release goal/)
  const update = work.event(thread,null,goal.member,'text',{text:'Not a valid receiving status'})
  work.run('insert into release_goal_updates values(?,?)',update,goal.root)
  syncChiefReleaseGoals(center,[work])
  assert.equal(center.rows('select id from events where id=?',update).length,0)
  assert.equal(work.rows('select * from roots').length,1)
})
