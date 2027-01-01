import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'

const dir = mkdtempSync(join(tmpdir(), 'wolfpack-window-pilot-'))
const bundle = 'app.wolfpack.window-pilot-fixture'
const appDir = join(dir, 'Window Pilot Fixture.app', 'Contents')
const fixturePath = join(appDir, 'MacOS', 'WindowPilotFixture')
const helper = resolve('.build/native/desktop-app')
const fixtureName = 'Wolfpack Window Pilot Fixture '
const checkStartup = process.argv.includes('--startup')
function launch(file: string, args: string[] = [], selected = bundle) {
  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, WOLFPACK_WINDOW_PILOT_BUNDLE: selected } })
  const lines = createInterface({ input: child.stdout })
  return { child, lines, next: lines[Symbol.asyncIterator]() }
}
let fixture: ReturnType<typeof launch> | undefined
let pilot: ReturnType<typeof launch> | undefined
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let model: ReturnType<typeof createServer> | undefined
proof: try {
  const permissions = JSON.parse(execFileSync(helper, ['access'], { encoding: 'utf8' }))
  assert.equal(permissions.allowed, true,
    'Grant Accessibility to the process running the proof')
  mkdirSync(join(appDir,'MacOS'), {recursive:true})
  writeFileSync(join(appDir,'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundle}</string>
<key>CFBundleExecutable</key><string>WindowPilotFixture</string>
<key>CFBundleName</key><string>Window Pilot Fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`)
  execFileSync('xcrun', ['swiftc', 'tests/fixtures/window-pilot.swift', '-o', fixturePath])
  fixture = launch(fixturePath)
  const saves: string[] = []
  assert.equal((await fixture.next.next()).value, 'Ready')
  const collect = (async () => {
    for (let line = await fixture!.next.next(); !line.done; line = await fixture!.next.next()) saves.push(line.value)
  })()
  await delay(350)
  pilot = launch(helper, ['window-pilot'])

  function send(input: object) {
    pilot!.child.stdin.write(JSON.stringify(input) + '\n')
  }
  async function reply() {
    const line = await pilot!.next.next()
    assert.ok(!line.done, 'Native helper exited before its reply')
    return JSON.parse(line.value)
  }
  async function review(button: string, mode = 'press', helperPid = () => pilot!.child.pid!) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      try {
        execFileSync(fixturePath, ['review', String(helperPid()), fixtureName + 'A', button, mode], {stdio: 'ignore'})
        return
      } catch {
        await delay(100)
      }
    }
    assert.fail('The pilot did not show a matching local review: ' + button)
  }

  if (checkStartup) {
    fixture.child.stdin.write('hide windows\n')
    await delay(300)
    assert.deepEqual(saves,['Foreground without a window'])
    let earlyObservation: unknown
    send({action:'observe'})
    const observation = reply().then(value => {
      earlyObservation = value
      return value
    })
    await delay(600)
    assert.equal(earlyObservation,undefined,'Observation ended before the foreground app opened its window')
    fixture.child.stdin.write('A\n')
    await review('Share window')
    const opened = await observation
    assert.equal(opened.outcome,'ok',JSON.stringify(opened))
    assert.ok(opened.text.includes('Unsaved in A'),JSON.stringify(opened))
    fixture.child.stdin.write('B\n')
    await delay(250)
    send({action:'observe'})
    assert.equal((await reply()).outcome,'stale')
    console.log('The Mac pilot waited for the foreground app to open a window, shared it after approval, and rejected a switch to B.')
    break proof
  }

  send({action:'observe'})
  await review('Share window')
  const first = await reply()
  assert.equal(first.outcome, 'ok')
  assert.ok(first.buttons.includes('Save'))
  assert.ok(first.text.includes('Unsaved in A'))
  assert.doesNotMatch(JSON.stringify(first), /Unsaved in B|fixture-password-should-stay-private/)

  const press = {action:'press', label:'Save', observation:first.observation}
  send({...press, action:'point'})
  const point = await reply()
  assert.equal(point.outcome, 'ok')
  assert.ok(point.frame[1][0] > 0 && point.frame[1][1] > 0)
  send(press)
  await review('Press once')
  assert.equal((await reply()).outcome, 'dispatched')
  send(press)
  assert.equal((await reply()).outcome, 'stale')
  send({action:'observe'})
  const saved = await reply()
  assert.ok(saved.text.includes('Saved in A: 1'), JSON.stringify(saved))
  assert.deepEqual(saves, ['Saved in A: 1'])

  send({action:'wait_for',label:'Old save status'})
  const missed = await reply()
  assert.equal(missed.outcome,'not_found',JSON.stringify(missed))
  assert.equal(missed.target,saved.target)
  assert.ok(missed.observation && missed.observation!==saved.observation)
  assert.ok(missed.text.includes('Saved in A: 1'))
  send({...press, observation:missed.observation})
  await review('Press once', 'inspect')
  fixture.child.stdin.write('B\n')
  assert.equal((await reply()).outcome, 'stale')
  send({action:'observe'})
  assert.equal((await reply()).outcome, 'stale')
  assert.deepEqual(saves, ['Saved in A: 1'])
  pilot.child.kill()
  console.log('The Mac pilot shared window A, targeted and approved Save, read back its result, and rejected replay and a focus switch to window B.')

  if (process.argv.includes('--desktop')) {
    const asChief = process.argv.includes('--chief')
    const base = join(dir,'profile','packs')
    const pack = asChief ? setupCommandCenter(base,new Set()) : new Pack(base,randomUUID(),'Window pilot proof')
    const binding = {provider:'ollama' as const,model:'fixture'}
    if (asChief) {
      const chief = chiefChat(pack)!
      pack.run('update agents set binding=? where id=?',JSON.stringify(binding),chief.member)
      pack.run('update threads set binding=? where id=?',JSON.stringify(binding),chief.thread)
    } else {
      pack.agent('Scout','Use the approved native window and verify the outcome.','S',binding)
    }
    const database = join(pack.dir,'state.sqlite')
    pack.db.close()
    const finished = 'Verified in the shared Mac window that Save finished.'
    const tool = 'pack_computer_window'
    let ref = ''
    let modelError: unknown
    model = createServer(async (req,res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({models:[{name:'fixture'}]}))
      if (req.url === '/api/show')
        return res.end(JSON.stringify({capabilities:['completion','tools','vision'],details:{parameter_size:'1B'}}))
      if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
      try {
        let body = ''
        for await (const chunk of req) body += chunk
        const request = JSON.parse(body)
        const allResults = request.messages.filter((row: {role:string})=>row.role==='tool')
        const results = asChief ? allResults.slice(1) : allResults
        assert.ok(request.tools?.some((spec: {function:{name:string}})=>spec.function.name===tool), 'Pilot tool missing')
        const last = JSON.stringify(results.at(-1) ?? {})
        const toolData = (index:number) => JSON.parse(String(results[index].content)).data
        const resultId = (index:number) => JSON.parse(String(results[index].content)).id
        let input: object | undefined
        let operation=tool
        if (results.length===0) input={action:'observe',app:'frontmost'}
        if (results.length===1) {
          assert.match(last,/Saved in A: 1/)
          assert.doesNotMatch(last,/Unsaved in B|fixture-password-should-stay-private/)
          ref = /"observation"\s*:\s*"([\da-f-]{36})"/i.exec(String(results.at(-1).content))?.[1] ?? ''
          assert.ok(ref, last)
          input={action:'point', observation:ref,label:'Save'}
        }
        if (results.length===2) {
          assert.match(last,/pointed/)
          input={action:'press',observation:ref,label:'Save',expect:'Saved in A: 2'}
        }
        if (results.length===3) {
          assert.match(last,/dispatched/)
          assert.ok(toolData(2).after.text.includes('Saved in A: 2'))
          input={action:'wait_for',label:'Old save status'}
        }
        if (results.length===4) {
          assert.equal(JSON.parse(results[3].content).outcome,'failed',last)
          assert.equal(toolData(3).readback,'expected_missing')
          assert.ok(toolData(3).after.text.includes('Saved in A: 2'))
          assert.notEqual(toolData(3).after.observation,toolData(2).after.observation)
          operation='pack_work_proof'
          input={target:'Fixture form in window A',attempt:resultId(2),status:'confirmed',
            observation:'The shared window shows Saved in A: 2.',evidence:[toolData(3).after.id]}
        }
        if (results.length===5) {
          assert.match(last,/confirmed/)
          if (permissions.screenRecording) input={action:'capture',observation:toolData(3).after.observation}
        }
        if (results.length===6) {
          assert.match(last,/Captured the approved Mac window/)
          const pixels = body.match(/data:image\/jpeg;base64,[A-Za-z0-9+/=]+/)?.[0]
          assert.ok(pixels,'The model did not receive the window image')
          const point = await app!.evaluate(({nativeImage},url)=>{
            const image = nativeImage.createFromDataURL(url)
            const {width,height} = image.getSize()
            const pixels = image.toBitmap()
            let count=0,x=0,y=0
            for (let offset=0;offset<pixels.length;offset+=4) {
              if (pixels[offset]>120 && pixels[offset+1]<65 && pixels[offset+2]>180) {
                const index=offset/4
                x+=index%width
                y+=Math.floor(index/width)
                count++
              }
            }
            return {x:Math.round(x/count),y:Math.round(y/count),count,width,height}
          },pixels)
          const image = toolData(5).image
          assert.ok(point.count>100)
          assert.deepEqual([point.width,point.height],[image.width,image.height])
          input={action:'click',observation:toolData(3).after.observation,imageRef:image.ref,x:point.x,y:point.y,
            expect:'Saved in A: 3'}
        }
        if (results.length===7) {
          assert.match(last,/dispatched/)
          assert.ok(toolData(6).after.text.includes('Saved in A: 3'))
          input={action:'capture',observation:toolData(6).after.observation}
        }
        if (results.length===8) {
          assert.match(last,/Captured the approved Mac window/)
          operation='pack_work_proof'
          input={target:'Painted target in window A',attempt:resultId(6),status:'confirmed',
            observation:'The shared window shows Saved in A: 3 after clicking the painted target.',evidence:[resultId(7)]}
        }
        if (results.length===9) assert.match(last,/confirmed/)
        if (asChief && allResults.length === 0) {
          operation = 'pack_toolkit_check'
          input = {tool:'computer.chrome',input:{action:'observe'}}
        }
        if (asChief && allResults.length === 1) {
          assert.equal(JSON.parse(allResults[0].content).data.status,'setup_required',
            'A Chief Mac window request must not authorize a Chrome session')
        }
        const delta = input ? {role:'assistant',tool_calls:[{index:0,id:'window-'+allResults.length,type:'function',
          function:{name:operation,arguments:JSON.stringify(input)}}]} : {role:'assistant',content:finished}
        const event = (part: object, reason: string|null) => 'data: '+JSON.stringify({
          id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:part,finish_reason:reason}],
        })+'\n\n'
        res.writeHead(200,{'content-type':'text/event-stream'})
        res.end(event(delta,null)+event({},input?'tool_calls':'stop')+'data: [DONE]\n\n')
      } catch (error) {
        modelError = error
        res.writeHead(422).end('Pilot proof failed')
      }
    })
    await new Promise<void>(ok=>model!.listen(0,'127.0.0.1',ok))
    const port=(model.address() as {port:number}).port
    app = await _electron.launch({args:[resolve('.')],env:{
      ...process.env, WOLFPACK_PROFILE:join(dir,'profile'), WOLFPACK_NODE:process.execPath, WOLFPACK_TEST_WINDOW:'hidden',
      WOLFPACK_WINDOW_FIXTURE:'1', WOLFPACK_OLLAMA_URL:'http://127.0.0.1:'+port, WOLFPACK_FAST_CONVERSATION:'1',
    }})
    const page = await app.firstWindow()
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].showInactive())
    if (asChief) await expect(page.getByPlaceholder('Message Chief…')).toBeVisible({timeout:20_000})
    else {
      const chat = page.getByRole('complementary',{name:'Pack sidebar'}).getByRole('button',{name:'Chat with Scout',exact:true})
      const openPack = page.getByRole('region',{name:'Packs',exact:true}).getByRole('button',{name:/Window pilot proof/})
      await expect(chat.or(openPack).first()).toBeVisible()
      if (await openPack.isVisible()) await openPack.click()
      await chat.click()
    }
    await page.getByRole('button',{name:'Attach and chat actions'}).click()
    await page.getByRole('button',{name:'Use a Mac window…'}).click()
    await page.getByRole('dialog',{name:'Use a Mac window'}).getByRole('button',{name:'Use the frontmost app',exact:true}).click()
    const composer = page.getByRole('textbox',{name:'Message',exact:true})
    await expect(composer).toHaveValue('Use a Mac window to ')
    const prompt = 'Use a Mac window to point to Save, press it with approval, and verify the form saved.'
    await composer.fill(asChief ? prompt : '/goal ' + prompt)
    const sentAt = Date.now()
    await composer.press('Enter')
    fixture.child.stdin.write('A\n')
    const brokerPid = () => Number(execFileSync('/usr/bin/pgrep',['-P',String(app!.process().pid),'-f','desktop-app window-pilot'],{encoding:'utf8'}).trim())
    try {
      await review('Share window','press',brokerPid)
      await review('Press once','press',brokerPid)
      if (permissions.screenRecording) {
        await review('Share screenshot','press',brokerPid)
        await review('Click once','press',brokerPid)
        await review('Share screenshot','press',brokerPid)
      }
      await expect(page.getByText(finished,{exact:true})).toBeVisible({timeout:15000})
    } catch (error) { throw modelError ?? error }
    assert.deepEqual(saves,permissions.screenRecording ? ['Saved in A: 1','Saved in A: 2','Saved in A: 3'] : ['Saved in A: 1','Saved in A: 2'])
    const db = new DatabaseSync(database,{readOnly:true})
    try {
      const activity = db.prepare(`select outcome,run,finished-at as elapsed
        from kit_activity where tool='computer.window' order by rowid`).all()
      assert.deepEqual(activity.map(row=>row.outcome),['ok','ok','ok','ok','failed','ok',
        ...(permissions.screenRecording ? ['ok','ok','ok','ok'] : [])])
      console.log(JSON.stringify({role:asChief ? 'Chief' : 'Scout',elapsedMs:Date.now()-sentAt,
        toolMs:activity.map(row=>row.elapsed),localReviews:permissions.screenRecording ? 5 : 2}))
      assert.equal(new Set(activity.map(row=>row.run)).size,1)
      const proof=db.prepare("select id from live_messages where source like 'work-proof/%' and json_extract(body,'$.status')='succeeded'").all()
      assert.equal(proof.length,permissions.screenRecording ? 2 : 1)
    } finally { db.close() }
    console.log(`Electron ${asChief ? 'Chief' : 'Scout'} chat → agent tool → Mac approvals → fresh readback passed in one tracked run.`)
  }

  fixture.child.stdin.write('reset A\n')
  await delay(350)
  pilot = launch(helper,['window-pilot'],'frontmost')
  send({action:'observe'})
  await review('Share window')
  let accessible = await reply()
  assert.equal(accessible.outcome,'ok')
  assert.ok(accessible.text.includes('Empty editor'),JSON.stringify(accessible.text))
  const editor = (view: {controls:{label:string;editor:boolean;number:number}[]}) =>
    view.controls.find(control=>control.editor && control.label==='Fixture editor')?.number
  assert.ok(editor(accessible), JSON.stringify(accessible.controls))
  send({action:'show_controls',observation:accessible.observation})
  assert.equal((await reply()).outcome,'ok')
  send({action:'type',observation:accessible.observation,control:editor(accessible),text:'Wolpack'})
  await review('Type text')
  assert.equal((await reply()).outcome,'dispatched')
  send({action:'observe'})
  accessible=await reply()
  assert.ok(accessible.text.includes('Editor: Wolpack'),JSON.stringify(accessible.text))
  for (let index=0;index<4;index++) {
    send({action:'key',observation:accessible.observation,key:'ArrowLeft'})
    await review('Send key')
    assert.equal((await reply()).outcome,'dispatched')
    send({action:'observe'})
    accessible=await reply()
  }
  send({action:'type',observation:accessible.observation,control:editor(accessible),text:'f'})
  await review('Type text')
  assert.equal((await reply()).outcome,'dispatched')
  send({action:'observe'})
  accessible=await reply()
  assert.ok(accessible.text.includes('Editor: Wolfpack'),JSON.stringify(accessible.text))
  send({action:'scroll',observation:accessible.observation,delta:420})
  await review('Scroll window')
  assert.equal((await reply()).outcome,'dispatched')
  await delay(300)
  send({action:'wait_for',label:'Scrolled in A'})
  accessible=await reply()
  assert.ok(accessible.text.includes('Scrolled in A'),JSON.stringify(accessible.text))
  assert.doesNotMatch(JSON.stringify(accessible),/fixture-password-should-stay-private/)
  console.log('A user-selected app accepted reviewed literal text, keys, and scrolling with receiving-window readback.')

  if (permissions.screenRecording) {
    send({action:'point',observation:accessible.observation,label:'Save'})
    const position = await reply()
    assert.equal(position.outcome,'ok')
    send({action:'capture',observation:accessible.observation})
    await review('Share screenshot')
    const capture = await reply()
    assert.equal(capture.outcome,'ok')
    execFileSync('/usr/sbin/screencapture',['-x','-o','-l',String(capture.windowNumber),join(dir,'fixture.png')])
    const [[left,top],[width,height]] = capture.frame
    send({action:'check_capture',observation:accessible.observation,windowNumber:capture.windowNumber,width,height})
    const image = await reply()
    assert.equal(image.outcome,'ok')
    const [[buttonX,buttonY],[buttonWidth,buttonHeight]] = position.frame
    const click = {action:'click',observation:accessible.observation,imageRef:image.imageRef,
      x:Math.floor(buttonX-left+buttonWidth/2),y:Math.floor(buttonY-top+buttonHeight/2)}
    send(click)
    await review('Click once')
    assert.equal((await reply()).outcome,'ok')
    send({action:'dispatch_click',imageRef:image.imageRef})
    assert.equal((await reply()).outcome,'dispatched')
    send({action:'dispatch_click',imageRef:image.imageRef})
    assert.equal((await reply()).outcome,'stale')
    send(click)
    assert.equal((await reply()).outcome,'stale')
    const savedCount = process.argv.includes('--desktop') ? 4 : 2
    send({action:'wait_for',label:`Saved in A: ${savedCount}`})
    const readback = await reply()
    assert.equal(readback.outcome,'ok',JSON.stringify({readback,saves,click,frame:capture.frame,position:position.frame}))
    assert.ok(readback.text.includes(`Saved in A: ${savedCount}`))
    send({action:'capture',observation:readback.observation})
    await review('Share screenshot')
    const nextCapture = await reply()
    assert.equal(nextCapture.outcome,'ok')
    send({action:'check_capture',observation:readback.observation,windowNumber:nextCapture.windowNumber,width,height})
    const nextImage = await reply()
    assert.equal(nextImage.outcome,'ok')
    send({...click,observation:readback.observation,imageRef:nextImage.imageRef})
    await review('Click once')
    assert.equal((await reply()).outcome,'ok')
    fixture.child.stdin.write('B\n')
    await delay(350)
    send({action:'dispatch_click',imageRef:nextImage.imageRef})
    const switched = await reply()
    assert.ok(['stale','image_focus_changed'].includes(switched.outcome),JSON.stringify(switched))
    assert.equal(saves.length,savedCount)
    assert.doesNotMatch(saves.join('\n'),/Saved in B/)
    console.log('A reviewed screenshot click saved the visible form. Replay and a window switch before dispatch were rejected.')
  }

  fixture.child.kill()
  await collect
} finally {
  pilot?.child.kill()
  fixture?.child.kill()
  await app?.close()
  if (model) await new Promise<void>(ok=>{model!.closeAllConnections();model!.close(()=>ok())})
  rmSync(dir, {recursive:true, force:true})
}
