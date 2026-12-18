import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import test from 'node:test'
import type { Row } from '../runtime/toolkit/contracts.ts'

const require = createRequire(import.meta.url)

test('Chrome chains verified readbacks without recapturing or renewing approval', async t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  let view = {window:12, frame:{x:0,y:0,width:4,height:4}, page:{x:0,y:0,width:4,height:4},
    identity:'a'.repeat(64), tab:'c'.repeat(64), target:'b'.repeat(64), document:'document-1',focus:'editor-1'}
  const inputs: Row[] = []
  let afterClick = () => {}
  let onCapture = () => {}
  let onForegroundRead = () => {}
  let captureFailed = false
  let inputReply: Row = {ok:true}
  let captures = 0
  let foreground = true
  let takeover: Promise<unknown> | undefined
  const execFile = () => { throw Error('Expected the promisified execFile') }
  Object.assign(execFile, {[promisify.custom](executable:string,args:string[]) {
    if (executable === '/usr/sbin/screencapture') {
      ++captures
      onCapture()
      return captureFailed ? Promise.reject(Error('Fixture capture failed')) : Promise.resolve({stdout:''})
    }
    if (args[0] === 'access') return Promise.resolve({stdout:JSON.stringify({allowed:true,screenRecording:false})})
    const reply = Promise.withResolvers<{stdout:string}>()
    return Object.assign(reply.promise, {child:{stdin:{
      on() {},
      end(json:string) {
        const input = JSON.parse(json)
        if (['click','type','key'].includes(input.action)) {
          inputs.push(input)
          afterClick()
        }
        if (input.action === 'readback') onForegroundRead()
        const result = input.action === 'observe' ? view : input.action === 'readback' || input.action === 'validate_image'
          ? foreground ? view : {outcome:'stale'} : input.action === 'activate' ? {ok:true} : inputReply
        reply.resolve({stdout:JSON.stringify(result)})
      },
    }}})
  }})
  const childProcess = require('node:child_process')
  const original = childProcess.execFile
  childProcess.execFile = execFile
  let chromeControl
  try { ({chromeControl} = require('../desktop/chrome-control.cjs')) }
  finally { childProcess.execFile = original }
  const window = {}
  let approvals = 0
  let approve = true
  const image = {
    createFromPath: () => ({
      isEmpty: () => false,
      getSize: () => ({width:4,height:4}),
      crop: () => ({getSize: () => ({width:3,height:3}),toJPEG: () => Buffer.from([255,216,255,0])}),
    }),
  }
  let revoked = false
  const browser = chromeControl({executable:'fixture',ensureAccessibility:async()=>{},windowFor:()=>revoked ? null : window,
    confirm:async()=>{ ++approvals;return approve },image,revokeRequest:()=>{ revoked = true }})
  const channel = {pack:'pack',thread:'thread',run:'run',origin:'owner-request'}
  const signal = new AbortController().signal
  assert.deepEqual(await browser.use({...channel,action:'preflight'},signal),{outcome:'ok',accessibility:true,screenRecording:false})
  assert.equal(approvals,0)
  const observation = await browser.use({...channel,action:'observe'},signal)
  assert.equal(approvals,1)
  assert.equal(observation.target,view.target)
  const validate = (ref=observation.observation.ref,target=observation.target) =>
    browser.use({...channel,action:'validate_image',ref,target},signal)
  assert.deepEqual(await validate(),{outcome:'ok'})
  assert.equal((await validate(observation.observation.ref,'f'.repeat(64))).outcome,'stale')
  const firstView = view
  for (const changed of [{document:'reloaded'},{document:''},{tab:'f'.repeat(64)},{window:13}]) {
    view = {...firstView,...changed}
    assert.equal((await validate()).outcome,'stale')
  }
  view = firstView
  foreground = false
  assert.equal((await validate()).outcome,'stale')
  foreground = true
  now += 60_001
  assert.equal((await validate()).outcome,'stale')
  now -= 60_001
  assert.equal(captures,1,'Validation does not capture another screenshot')
  assert.equal(inputs.length,0,'Validation does not send input')
  const click = { ...channel, action:'click', ref:observation.observation.ref, x:1, y:1 }
  const visual = await browser.use(click,signal)
  assert.equal(visual.performed,true)
  assert.equal(visual.image,observation.image)
  assert.notEqual(visual.after.ref,observation.observation.ref)
  assert.equal(visual.observation,undefined)
  assert.equal(captures,2,'One initial screenshot and one screenshot for the action')
  assert.equal((await browser.use(click,signal)).outcome,'stale')
  const type = {...channel, action:'type', ref:visual.after.ref, text:'fixture'}
  for (const otherScope of [{run:'elsewhere'},{origin:'another-request'},{resume:'another-resume'}]) {
    assert.equal((await browser.use({...type,...otherScope},signal)).outcome,'stale')
  }
  inputReply = {keyboardDelivery:'unverified'}
  const typed = await browser.use(type,signal)
  assert.equal(typed.keyboardDelivery,'unverified')
  assert.equal(inputs.at(-1)?.view.focus,'editor-1')
  assert.equal(inputs.at(-1)?.approvalExpires,now+600_000)
  assert.equal(typed.performed,true)
  assert.notEqual(typed.after.ref,visual.after.ref)
  assert.equal(captures,3,'Chained input only takes its own readback screenshot')
  assert.equal((await browser.use(type,signal)).outcome,'stale')
  assert.equal(inputs.length,2)
  const maxUnicode = 'A\u0301🙂'.repeat(500)
  assert.equal(maxUnicode.length,2000)
  const partialInput = {...type,ref:typed.after.ref,text:maxUnicode}
  inputReply = {keyboardDelivery:'possibly_partial'}
  const partial = await browser.use(partialInput,signal)
  assert.equal(partial.outcome,'unknown')
  assert.equal(partial.keyboardDelivery,'possibly_partial')
  assert.equal(partial.performed,undefined)
  assert.ok(partial.after.ref)
  assert.equal(partial.image,observation.image)
  assert.equal((await browser.use(partialInput,signal)).outcome,'stale')
  assert.equal(inputs.length,3,'Partial input is not automatically replayed')
  assert.equal(inputs.at(-1)?.text,maxUnicode,'One native request carries the entire UTF-16 payload')
  const staleFocus = {outcome:'stale',message:'Focus changed before posting.'}
  inputReply = staleFocus
  assert.deepEqual(await browser.use({...type,ref:partial.after.ref},signal),staleFocus)
  assert.equal(captures,4,'A refused input does not capture another screenshot')
  onCapture = () => { view = {...view,focus:'editor-2'} }
  const changingFocus = await browser.use({...channel,action:'observe'},signal)
  assert.equal(changingFocus.outcome,'ok','Focus changes do not discard a verified image of the same page')
  assert.deepEqual(await browser.use({...type,ref:changingFocus.observation.ref},signal),staleFocus)
  assert.equal(inputs.at(-1)?.view.focus,undefined,'The screenshot does not authorize either editor after an ambiguous capture')
  onCapture = () => {}
  inputReply = {ok:true}
  assert.equal(approvals,1)
  const observe = () => browser.use({...channel,action:'observe'},signal)
  const beforeFocusLoss = captures
  foreground = false
  assert.equal((await observe()).outcome,'stale')
  assert.equal(captures,beforeFocusLoss,'A background window does not produce an image')
  assert.equal((await validate(changingFocus.observation.ref,view.target)).outcome,'stale')
  foreground = true
  onCapture = () => { foreground = false }
  assert.equal((await observe()).outcome,'stale')
  assert.equal(captures,beforeFocusLoss+1,'Focus can be lost during capture')
  assert.equal(browser.ownerFrame({...channel,id:browser.ownerSessions(channel)[0].id}).frame,undefined)
  foreground = true
  onCapture = () => {}
  const beforeReload = view
  onForegroundRead = () => { view = {...view,document:'same-url-reload'} }
  assert.equal((await observe()).outcome,'stale')
  assert.equal(captures,beforeFocusLoss+1,'A same-URL reload does not produce a new image from the old observation')
  onForegroundRead = () => {}
  view = beforeReload
  const act = async () => {
    const fresh = await observe()
    return browser.use({...click,ref:fresh.observation.ref,target:view.target},signal)
  }
  afterClick = () => { captureFailed = true }
  assert.deepEqual(await act(),{outcome:'ok',performed:true})
  captureFailed = false
  afterClick = () => { foreground = false }
  assert.deepEqual(await act(),{outcome:'ok',performed:true})
  foreground = true
  afterClick = () => { onCapture = () => { foreground = false } }
  assert.deepEqual(await act(),{outcome:'ok',performed:true})
  foreground = true
  onCapture = () => {}
  afterClick = () => { view = {...view,document:'document-2'} }
  assert.deepEqual(await act(),{outcome:'ok',performed:true})
  afterClick = () => { view = {...view,target:'c'.repeat(64)} }
  assert.deepEqual(await act(),{outcome:'ok',performed:true})
  assert.equal((await observe()).outcome,'ok')
  assert.equal(approvals,1)
  afterClick = () => { onCapture = () => { view = {...view,target:'d'.repeat(64)} } }
  assert.deepEqual(await act(),{outcome:'ok',performed:true})
  onCapture = () => {}
  assert.equal(approvals,1)
  afterClick = () => { view = {...view,tab:'d'.repeat(64)} }
  assert.deepEqual(await act(),{outcome:'ok',performed:true}, 'Reject another tab even if a target were reused')
  afterClick = () => {}
  approve = false
  assert.equal((await observe()).outcome,'cancelled')
  assert.equal(approvals,2)
  approve = true
  view = {...view,tab:'',target:''}
  assert.equal((await observe()).outcome,'stale')
  assert.equal(approvals,2,'Ambiguous tabs must not produce an approval or observation')
  view = {...view,tab:'d'.repeat(64),target:'e'.repeat(64)}
  const approved = await observe()
  assert.equal(approved.outcome,'ok')
  assert.equal(approvals,3)
  const [session] = browser.ownerSessions(channel)
  const owner = {...channel,id:session.id}
  const other = {...owner,thread:'other'}
  assert.deepEqual(browser.ownerSessions(other),[])
  assert.equal(browser.ownerFrame(other),null)
  assert.equal(await browser.ownerControl(other,true),null)
  assert.equal(await browser.ownerRevoke(other),false)
  assert.equal(browser.ownerFrame(owner).frame,approved.image)
  const action = await browser.use({...click,ref:approved.observation.ref},signal)
  assert.equal(browser.ownerFrame(owner).frame,action.image)
  const before = inputs.length
  const exact = view
  assert.equal((await browser.ownerControl(owner,true)).ownerControl,true)
  assert.equal(browser.ownerFrame(owner).frame,undefined)
  assert.equal((await browser.use({...click,ref:action.after.ref},signal)).outcome,'limited')
  assert.equal((await validate(action.after.ref,view.target)).outcome,'limited')
  assert.equal((await browser.use({...channel,run:'another-run',action:'observe'},signal)).outcome,'limited')
  view = {...exact,tab:'a'.repeat(64)}
  await assert.rejects(browser.ownerControl(owner,false),/originally approved/)
  view = {...exact,window:13}
  await assert.rejects(browser.ownerControl(owner,false),/originally approved/)
  view = exact
  assert.equal((await browser.ownerControl(owner,false)).ownerControl,false)
  assert.equal((await browser.use({...click,ref:action.after.ref},signal)).outcome,'stale')
  assert.equal((await validate(action.after.ref,exact.target)).outcome,'stale')
  view = {...exact,target:'f'.repeat(64)}
  assert.equal((await observe()).outcome,'stale')
  view = exact
  assert.equal((await observe()).outcome,'ok')
  assert.equal(approvals,3,'Handback must not replace the original approval')
  assert.equal(inputs.length,before)
  afterClick = () => { now += 600_001 }
  assert.deepEqual(await act(),{outcome:'ok',performed:true}, 'Readback must not extend expired approval')
  const renewed = await observe()
  assert.equal(renewed.outcome,'ok')
  assert.equal(approvals,4)
  owner.id = browser.ownerSessions(channel)[0].id
  afterClick = () => { onCapture = () => { takeover = browser.ownerControl(owner,true) } }
  const interrupted = await act()
  assert.equal(interrupted.outcome,'unknown')
  assert.equal(interrupted.after,undefined)
  assert.deepEqual(await takeover,{id:owner.id,ownerControl:true,native:true})
  assert.equal((await browser.ownerControl(owner,false)).ownerControl,false)
  let revocation: Promise<boolean> | undefined
  afterClick = () => { onCapture = () => { revocation = browser.ownerRevoke(owner) } }
  onCapture = () => {}
  const revokedResult = await act()
  assert.equal(revokedResult.outcome,'unknown')
  assert.equal(revokedResult.after,undefined)
  assert.equal(await revocation,true)
  assert.deepEqual(browser.ownerSessions(channel),[])
  assert.equal((await observe()).outcome,'setup_required')
  assert.equal(inputs.length,before+3)
})
