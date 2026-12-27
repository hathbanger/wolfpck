import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { slackConversation, slackDMReplies } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { slackReplyParts } from '../server/slack-format.ts'

test('one brief renders in Slack, updates its Wolfpack card in place, and quiet scheduled repeats stay silent',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-brief-'))
  const pack=new Pack(dir,randomUUID(),'Brief proof')
  t.after(()=>{pack.db.close();rmSync(dir,{force:true,recursive:true})})
  const home=pack.agent('DomBot','Release operations','D',{provider:'ollama',model:'fixture'})
  const slack=slackConversation(pack,'T123',home)
  const intro='Use work.brief to report changes since yesterday.'
  const initial=pack.message(slack,intro,true)
  trackConversationWork(pack,slack,initial,intro)
  const origin=pack.one("select id from events where task=? and author='owner'",initial).id
  const evidence='https://github.com/example/wolfpack/pull/42'
  const brief={stream:'release',title:'Release status',changes:[
    {key:'promotion',change:'Promotion is ready',impact:'Staging CI passed',owner:'Tally',evidence},
    {key:'smoke',change:'Smoke check is green',impact:'Can continue the rollout'},
  ],decision:{question:'Start rollout?',owner:'Andrew'}}
  let submissions=0
  let steps=0
  const engine=new Engine(new Set([pack]),async (_op,args)=>{
    const request=JSON.parse(args.body)
    const reading=request.messages.at(-1)?.role==='tool'
    if (!reading) {
      const offered=request.tools.find((tool:any)=>tool.function.name==='pack_work_brief')
      assert(offered)
      const fields=JSON.stringify(offered.function.parameters)
      for (const rule of [/supported link only\. Otherwise omit/,/Under 140 characters/,/Under 220 characters/])
        assert.match(fields,rule,'the model sees each limit before its first report')
      submissions++
    }
    const delta=reading ? {role:'assistant',content:'Generic reply from the model'} : {
      role:'assistant',tool_calls:[{index:0,id:'brief-'+(++steps),type:'function',function:{name:'pack_work_brief',arguments:JSON.stringify(brief)}}],
    }
    const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk(delta,null)+chunk({},reading?'stop':'tool_calls')+'data: [DONE]\n\n'}
  })
  await engine.run(pack,pack.claim()!,new AbortController())
  const [delivery]=slackDMReplies(pack,home,[origin],'T123')
  assert.match(delivery.text,/Promotion is ready/)
  assert.doesNotMatch(delivery.text,/Generic reply/)
  const [part]=slackReplyParts(delivery.text)
  assert.match(JSON.stringify(part.blocks),/rich_text_list/)
  assert.match(JSON.stringify(part.blocks),/https:\/\/github.com\/example\/wolfpack\/pull\/42/)
  assert.deepEqual(slackDMReplies(pack,home,[origin],'T999'),[])
  const sent=pack.one('select codex from work_brief_runs where task=?',initial)
  assert.match(sent.codex,/^\[Wolfpack report from DomBot\]/)
  assert.match(sent.codex,/Decision needed/)

  const ownerRequest=pack.message(home,'Send a release brief every minute.',true)
  const run=pack.claim()!
  const segment=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,home,run.id,'{}')
  const routine=await invoke(pack,agentPrincipal(pack,run,segment),'routine.chat',{action:'start',everyMinutes:1,instruction:'Write the release brief.'})
  assert.equal(routine.outcome,'ok',routine.summary)
  const nextAt=(routine.data as any).routines[0].nextAt
  pack.finish(pack.one('select * from tasks where id=?',ownerRequest),'completed')
  for (const n of [0,1,2]) {
    if(n===1) brief.changes.reverse()
    if(n===2) brief.changes[0].impact='Production checks passed'
    const task=dispatchChatRoutine(pack,nextAt+n*60_000)!
    await engine.run(pack,pack.claim()!,new AbortController())
    assert.equal(pack.one('select changed from work_brief_runs where task=?',task).changed,n===1?0:1)
    assert.equal(pack.rows("select 1 from events where task=? and kind='text' and author!='owner'",task).length,0)
  }
  const local=pack.one("select id,revision,body from live_messages where thread=? and app='Brief'",home)
  assert.equal(local.revision,2)
  assert.match(local.body,/Production checks passed/)
  assert.equal(submissions,4)
})
