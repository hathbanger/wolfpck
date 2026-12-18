import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { nativeXDirectMessage } = createRequire(import.meta.url)('../desktop/native-x-dm.cjs')

test('native X sends to the exact recipient without a prompt, rejects cross-run refs, and verifies readback', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-native-x-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const logfile = join(dir,'calls')
  const executable = join(dir,'helper')
  const tab = 'a'.repeat(64), conversation = 'b'.repeat(64)
  writeFileSync(executable,'#!'+process.execPath+'\n'+`
    const fs = require('node:fs')
    const args = JSON.parse(fs.readFileSync(0,'utf8'))
    fs.appendFileSync(${JSON.stringify(logfile)},JSON.stringify(args)+'\\n')
    const reply = {outcome:'ok',tab:${JSON.stringify(tab)},conversation:${JSON.stringify(conversation)}}
    if (args.action === 'stage') reply.count = 1
    if (args.action === 'readback') { reply.empty = true; reply.count = 2 }
    console.log(JSON.stringify(reply))
  `,{mode:0o700})
  const window = {}
  let ownerRequest = true
  const receipts = new Set<string>()
  const args = {app:'x-browser',browser:'native',account:'joinwidgets',pack:'widgets',
    thread:'personal',run:'turn',origin:'owner',target:'@taggaOyl'}
  const text = 'Test the receiving conversation.'
  const signal = AbortSignal.timeout(10_000)
  const call = nativeXDirectMessage({
    executable,
    windowFor:() => ownerRequest ? window : null,
    ensureAccessibility:async () => {},
    reserve:(id:string) => {
      if (receipts.has(id)) return false
      receipts.add(id)
      return true
    },
  })
  const events = () => readFileSync(logfile,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const open = async () => {
    const result = await call({...args,action:'open_dm'},signal)
    assert.equal(result.outcome,'ok')
    return result.snapshot.elements[0].ref
  }
  const send = (ref:string, override = {}) => call({...args,action:'send',ref,text,...override},signal)

  ownerRequest = false
  assert.equal((await call({...args,action:'open_dm'},signal)).outcome,'denied')
  ownerRequest = true
  const ref = await open()
  assert.equal((await send(ref,{run:'other'})).outcome,'stale')
  assert.equal((await send(ref,{target:'@other'})).outcome,'stale')
  assert.equal((await call({...args,action:'send',ref,text},AbortSignal.abort())).outcome,'cancelled')
  assert.deepEqual(events().map(row=>row.action),['observe','open'])
  assert.equal(receipts.size,0)

  const ready = await open()
  ownerRequest = false
  assert.equal((await send(ready)).outcome,'denied')
  ownerRequest = true
  assert.deepEqual(await send(ready),{outcome:'ok',submitted:true})
  assert.equal((await send(ready)).outcome,'stale')
  assert.equal((await send(await open())).outcome,'conflict')
  const sent = events().filter(row=>row.action==='send')
  assert.equal(sent.length,1)
  assert.deepEqual(sent[0],{action:'send',account:'joinwidgets',recipient:'taggaoyl',text,tab,conversation})
})

const resetRequest = {app:'x-browser',browser:'native',account:'fixture_account',pack:'fixture-pack',
  thread:'fixture-thread',run:'fixture-run',origin:'owner-event',target:'@fixture_target'}

function resetFixture(hold?: 'stage' | 'send') {
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const calls: string[] = []
  const reservations = new Set<string>()
  const window = {}
  const current = new AbortController().signal
  const driver = nativeXDirectMessage({
    executable:'fixture', windowFor:()=>window, ensureAccessibility:async()=>{},
    reserve: (receipt: string) => {
      if (reservations.has(receipt)) return false
      reservations.add(receipt)
      return true
    },
    nativeRequest: async ({action}: {action:string}, signal: AbortSignal) => {
      calls.push(action)
      if (action===hold) {
        entered.resolve(signal)
        await release.promise
      }
      return {outcome:'ok',tab:'a'.repeat(64),conversation:'b'.repeat(64),count:Number(action==='readback'),empty:true}
    },
  })
  async function open() {
    const result = await driver({...resetRequest,action:'open_dm'},current)
    assert.equal(result.outcome,'ok')
    return result.snapshot.elements[0].ref
  }
  const send = (ref: string) => driver({...resetRequest,action:'send',ref,text:'Local fixture only.'},current)
  return {entered,release,calls,reservations,open,send,clear:driver.clear}
}

test('forgetting native X access discards a pending composer reference', async () => {
  const fixture = resetFixture()
  const ref = await fixture.open()
  fixture.clear()
  assert.equal((await fixture.send(ref)).outcome,'stale')
  assert.deepEqual(fixture.calls,['observe','open'])
  assert.equal(fixture.reservations.size,0)
})

for (const stage of ['stage','send'] as const) test(`native X reset interrupts ${stage} without replaying Send`, async () => {
  const fixture = resetFixture(stage)
  const ref = await fixture.open()
  const sending = fixture.send(ref)
  const signal = await fixture.entered.promise
  fixture.clear()
  assert.equal(signal.aborted,true)
  fixture.release.resolve()
  const result = await sending
  const submitted = stage==='send'
  assert.equal(result.outcome,submitted ? 'unknown' : 'cancelled')
  assert.equal((await fixture.send(ref)).outcome,'stale')
  assert.deepEqual(fixture.calls,submitted ? ['observe','open','stage','send'] : ['observe','open','stage'])
  assert.equal(fixture.reservations.size,Number(submitted))
})

test('delegated native X requires exact scope and consent and reserves only one send per origin', async () => {
  const events:string[] = []
  const attempts = new Set<string>()
  const delivered:string[] = []
  const window = {}
  const signal = AbortSignal.timeout(10_000)
  const tab = 'a'.repeat(64), conversation = 'b'.repeat(64)
  const args = {...resetRequest, delegation:{recipient:'Vox'},nativeHandoff:{
    leadThread:'nova',member:'vox',task:'child',account:'fixture_account',target:'@fixture_target',contact:'Demo Contact',
  }}
  let consent = false, switched = false
  const driver = nativeXDirectMessage({
    windowFor: (r:typeof args) => r.pack===args.pack && r.origin===args.origin && r.nativeHandoff.member==='vox' ? window : null,
    ensureAccessibility:async () => {},
    confirm:async (_:unknown,review:{detail:string}) => {
      assert.match(review.detail,/Vox.*@fixture_account.*Demo Contact.*@fixture_target/)
      events.push('review')
      return consent
    },
    reserve: (key:string) => !attempts.has(key) && !!attempts.add(key),
    nativeRequest:async (q:{action:string;text:string}) => {
      events.push(q.action)
      if (q.action==='stage' && switched) return {outcome:'stale'}
      if (q.action==='send') { delivered.push(q.text); return {outcome:'unknown'} }
      return {outcome:'ok',tab,conversation,count:0}
    },
  })
  const open = async () => (await driver({...args,action:'open_dm'},signal)).snapshot.elements[0].ref
  const send = (ref:string, more:object={}) => driver({...args,action:'send',text:'From Vox',ref,...more},signal)
  const ref = await open()
  for (const override of [{pack:'other'},{account:'owner'},{target:'@different'},
    {nativeHandoff:{...args.nativeHandoff,member:'other'}},{origin:'other'}])
    assert.equal((await send(ref,override)).outcome,'denied')
  for (const override of [{run:'other'},{nativeHandoff:{...args.nativeHandoff,task:'other'}}])
    assert.equal((await send(ref,override)).outcome,'stale')
  assert.equal((await send(ref)).outcome,'denied')
  assert.deepEqual(events,['observe','open','review'])
  assert.deepEqual(delivered,[])
  consent = true
  switched = true
  assert.equal((await send(await open())).outcome,'stale')
  assert.equal(delivered.length,0)
  switched = false
  assert.equal((await send(await open())).outcome,'unknown')
  assert.equal((await send(await open(),{text:'Changed prose'})).outcome,'conflict')
  assert.deepEqual(delivered,['From Vox'])
  assert.equal(attempts.size,1)
})

test('lost Send reply is recovered only by matching same-root outgoing readback', async () => {
  const tab = 'a'.repeat(64), conversation = 'b'.repeat(64)
  const window = {}, interrupted = new AbortController()
  const events:string[] = []
  let authoredCount = 1, count = 2, selected = conversation, sends = 0
  const driver = nativeXDirectMessage({
    windowFor: () => window, ensureAccessibility:async () => {}, reserve:() => true,
    nativeRequest: async (request:{action:string,tab?:string,conversation?:string}) => {
      events.push(request.action)
      if (request.action === 'stage') return {outcome:'ok',tab,conversation,count:1,authoredCount:1}
      if (request.action === 'send') {
        sends++
        interrupted.abort()
        throw Error('reply lost after dispatch')
      }
      if (request.action === 'readback') {
        assert.equal(request.tab,tab)
        assert.equal(request.conversation,conversation)
        return {outcome:'ok',tab,conversation:selected,count,authoredCount,empty:true}
      }
      return {outcome:'ok',tab,conversation}
    },
  })
  const original = {...resetRequest,root:'original-root'}
  const opened = await driver({...original,action:'open_dm'},interrupted.signal)
  assert.equal((await driver({...original,action:'send',ref:opened.snapshot.elements[0].ref,text:'Synthetic X only'},interrupted.signal)).outcome,'unknown')
  const observe = {...original,run:'resumed-run',action:'observe',target:undefined}
  const active = new AbortController().signal
  assert.notEqual((await driver({...observe,root:'different-root'},active)).submitted,true)
  assert.notEqual((await driver({...observe,account:'other_account'},active)).submitted,true)
  assert.equal(events.filter(action => action === 'readback').length,0)
  assert.notEqual((await driver(observe,active)).submitted,true, 'matching incoming text is not an outgoing receipt')
  authoredCount++
  selected = 'c'.repeat(64)
  assert.notEqual((await driver(observe,active)).submitted,true, 'wrong conversation cannot verify delivery')
  selected = conversation
  count++
  assert.notEqual((await driver(observe,active)).submitted,true, 'ambiguous extra exact match cannot verify delivery')
  count--
  assert.equal((await driver(observe,active)).submitted,true)
  assert.notEqual((await driver(observe,active)).submitted,true, 'receipt is consumed')
  assert.equal(sends,1)
})
