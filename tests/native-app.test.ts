import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sessionAllows, type Principal } from '../runtime/toolkit/contracts.ts'
import { runTerminal, terminalPath } from '../runtime/toolkit/terminal.ts'

const { nativeApp } = createRequire(import.meta.url)('../desktop/native-app.cjs')
const { accessibilityGate } = createRequire(import.meta.url)('../desktop/accessibility.cjs')
const allowAccessibility = async () => {}

test('desktop app is only exposed in a private interactive agent assignment', () => {
  const personal: Principal = {
    actor: 'agent', privateAccess: true, member: 'member', session: 'thread',
    run: 'run', root: 'root', audience: ['member'], guard: () => {},
  }
  assert.equal(sessionAllows(personal, 'desktop.app'), true)
  assert.equal(sessionAllows(personal, 'computer.terminal'), true)
  assert.equal(sessionAllows({ ...personal, readOnlyTask: true }, 'computer.terminal'), false)
  assert.equal(sessionAllows(personal, 'computer.window'), false)
  assert.equal(sessionAllows({ ...personal, windowPilot: true }, 'computer.window'), true)
  assert.equal(sessionAllows({ ...personal, chiefStaff: true }, 'computer.window'), false)
  assert.equal(sessionAllows({ ...personal, windowPilot: true, chiefStaff: true }, 'computer.window'), true)
  assert.equal(sessionAllows({ ...personal, windowPilot: true, readOnlyTask: true }, 'computer.window'), false)
  for (const context of [
    { actor: 'owner' }, { privateAccess: false }, { scheduled: true },
    { externalConversation: true }, { council: true }, { reviewId: 'review' },
    { runbookTask: 'runbook' }, { workHandoff: true }, { monitorAssist: true },
  ] as Partial<Principal>[]) {
    assert.equal(sessionAllows({ ...personal, ...context }, 'desktop.app'), false, JSON.stringify(context))
    assert.equal(sessionAllows({ ...personal, ...context }, 'computer.terminal'), false, JSON.stringify(context))
    assert.equal(sessionAllows({ ...personal, windowPilot: true, ...context }, 'computer.window'), false, JSON.stringify(context))
  }
})

test('the host terminal runs in wolfpackd with literal arguments as the signed-in user and reports output and exit status', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'wolfpack-host-terminal-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const marker = '$(not-a-command); two words'
  const result = await runTerminal({ command: process.execPath, cwd, args: ['-e',
    'process.stdin.pipe(process.stdout); console.error(JSON.stringify([process.getuid(), process.cwd(), process.argv[1]])); process.exitCode = 7',
    marker], stdin: 'terminal input' }, AbortSignal.timeout(3000), '/usr/bin:/bin')
  assert.equal(result.outcome, 'ok')
  assert.equal(result.exitCode, 7)
  assert.equal(result.stdout, 'terminal input')
  assert.deepEqual(JSON.parse(result.stderr), [process.getuid!(), realpathSync(cwd), marker])
  assert.equal(result.truncated, false)
  const big = await runTerminal({ command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(40000))'] }, AbortSignal.timeout(3000), '/usr/bin:/bin')
  assert.ok(big.outcome === 'ok' && big.truncated && big.stdout.length === 32 * 1024)
  const beyondCapture = await runTerminal({command:process.execPath,args:['-e',String.raw`
    process.stdout.write("start stdout\n" + "x".repeat(3 * 1024 * 1024) + "\nfinal stdout\n");
    process.stderr.write("start stderr\n" + "e".repeat(3 * 1024 * 1024) + "\nfinal stderr\n");
    process.exitCode = 7;
  `]},AbortSignal.timeout(5000),'/usr/bin:/bin')
  assert.equal(beyondCapture.outcome,'ok')
  assert.equal(beyondCapture.exitCode,7)
  assert.equal(beyondCapture.truncated,true)
  assert.match(beyondCapture.stdout,/^start stdout/)
  assert.match(beyondCapture.stdout,/final stdout\n$/)
  assert.match(beyondCapture.stderr,/^start stderr/)
  assert.match(beyondCapture.stderr,/final stderr\n$/)
  assert.ok(beyondCapture.stdout.length+beyondCapture.stderr.length <= 32*1024)
  const missing = await runTerminal({ command: 'wolfpack-no-such-command', cwd }, AbortSignal.timeout(3000), '/usr/bin:/bin')
  assert.deepEqual(missing, { outcome: 'failed', message: 'Could not launch the command (ENOENT). Check the command and working directory.' })
  const stopped = new AbortController()
  const slow = runTerminal({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 10000)'] }, stopped.signal, '/usr/bin:/bin')
  setTimeout(() => stopped.abort(), 100)
  assert.equal((await slow).outcome, 'unknown')
  assert.ok(terminalPath('/x/bin:relative').split(':').includes(join(homedir(), '.local', 'bin')))
  assert.ok(!terminalPath('/x/bin:relative').split(':').includes('relative'))
})

test('Mac window broker distinguishes review, highlight, focus, and image failures before input',
  { skip: process.platform !== 'darwin' }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-window-review-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    const executable = join(root, 'helper')
    const { windowPilot } = createRequire(import.meta.url)('../desktop/window-pilot.cjs')
    const window = {}
    const broker = windowPilot({ executable, ensureAccessibility:allowAccessibility, windowFor: () => window })
    t.after(() => broker.clear())
    const signal = new AbortController().signal
    for (const [action, helperOutcome, outcome, message] of [
      ['press', 'review_expired', 'review_expired', 'The native window review expired without a response.'],
      ['press', 'cancelled', 'cancelled', 'The owner cancelled the native window review.'],
      ['press', 'stale', 'stale', 'Bring the approved window to the front and get a fresh observation before using its controls.'],
      ['show_controls', 'not_found', 'failed',
        'No visible controls could be highlighted. Bring the approved window to the front, expose the controls, and get a fresh observation.'],
      ['capture', 'image_geometry_changed', 'stale',
        'No screenshot was shared. The shared window moved or changed size. Observe the shared window again, then capture a fresh image.'],
      ['capture', 'image_focus_changed', 'stale',
        'No screenshot was shared. Bring the approved window to the front. Observe the shared window again, then capture a fresh image.'],
      ['capture', 'stale', 'stale',
        'No screenshot was shared. The Mac could not verify the original window or image. Observe the shared window again, then capture a fresh image.'],
    ]) {
      writeFileSync(executable, `#!${process.execPath}
const readline = require('node:readline').createInterface({ input: process.stdin })
readline.on('line', line => {
  const { action } = JSON.parse(line)
  if (action !== 'observe' && action !== ${JSON.stringify(action)}) process.exit(1)
  console.log(JSON.stringify({ outcome: action === 'observe' ? 'ok' : ${JSON.stringify(helperOutcome)} }))
})
`, { mode: 0o700 })
      const args = { pack:'pack', thread:'thread', run:helperOutcome, origin:'request' }
      assert.equal((await broker.use({ ...args, action:'observe' }, signal)).outcome, 'ok')
      assert.deepEqual(await broker.use({ ...args, action, ...(action === 'press' && {label:'Save'}) }, signal), { outcome, message })
      broker.clear()
    }
  })

test('Mac window broker does not treat an unavailable wheel as dispatch or attempt readback',
  { skip: process.platform !== 'darwin' }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-window-wheel-'))
    const executable = join(root, 'helper')
    const actions = join(root, 'actions')
    const { windowPilot } = createRequire(import.meta.url)('../desktop/window-pilot.cjs')
    const window = {}
    const broker = windowPilot({ executable, ensureAccessibility:allowAccessibility, windowFor: () => window })
    t.after(() => { broker.clear(); rmSync(root, { force: true, recursive: true }) })
    writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs')
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { action } = JSON.parse(line)
  fs.appendFileSync(${JSON.stringify(actions)}, action + '\\n')
  console.log(JSON.stringify({ outcome: action === 'observe' ? 'ok' : 'wheel_unavailable' }))
})
`, { mode: 0o700 })
    const args = { pack:'pack', thread:'thread', run:'wheel', origin:'request' }
    const signal = AbortSignal.timeout(3000)
    assert.equal((await broker.use({ ...args, action:'observe' }, signal)).outcome, 'ok')
    const result = await broker.use({ ...args, action:'scroll', delta:420, expect:'Moved' }, signal)
    assert.deepEqual(result, { outcome:'setup_required',
      message:'The Mac could not prepare wheel input for this window. No wheel was posted. Check macOS Accessibility access for Wolfpack, then observe the window again.' })
    assert.equal(readFileSync(actions, 'utf8'), 'observe\nscroll\n')
  })

test('Mac window broker bounds readback separately from the original input',
  { skip: process.platform !== 'darwin' }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-window-post-input-'))
    const executable = join(root, 'helper')
    const requests = join(root, 'requests')
    const { windowPilot } = createRequire(import.meta.url)('../desktop/window-pilot.cjs')
    const window = {}
    const broker = windowPilot({ executable, ensureAccessibility:allowAccessibility, windowFor: () => window })
    t.after(() => { broker.clear(); rmSync(root, { force: true, recursive: true }) })
    writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs')
let dispatched = false
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line)
  fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify(request) + '\\n')
  if (request.action === 'press') {
    dispatched = true
    console.log(JSON.stringify({ outcome:'dispatched' }))
  } else console.log(JSON.stringify({ outcome: dispatched && request.label === 'Saved' ? 'stale' : 'ok' }))
})
`, { mode: 0o700 })
    const args = { pack:'pack', thread:'thread', run:'save', origin:'request' }
    const signal = AbortSignal.timeout(3000)
    assert.equal((await broker.use({ ...args, action:'observe' }, signal)).outcome, 'ok')
    assert.deepEqual(await broker.use({ ...args, action:'press', label:'Save', expect:'Saved', waitMs:7000 }, signal),
      { outcome:'dispatched', readback:'focus_changed' })
    assert.equal((await broker.use({ ...args, action:'wait_for', label:'Recovered', waitMs:500 }, signal)).outcome, 'ok')
    assert.deepEqual(readFileSync(requests, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
      { action:'observe' },
      { action:'press', label:'Save', waitMs:7000 },
      { action:'wait_for', label:'Saved', waitMs:7000 },
      { action:'wait_for', label:'Recovered', waitMs:500 },
    ])
  })

test('native approval scopes an observation and rechecks every press', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-native-app-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const executable = join(root, 'helper')
  const ref = 'a'.repeat(64)
  const control = { role: 'AXButton', label: 'Toggle compact sidebar', ref }
  const observation = (elements: object[]) => ({ window: 'Grok Bot', elements, truncated: false })
  const fixture = (elements: object[], outcome = 'ok') => {
    writeFileSync(executable, '#!' + process.execPath + '\n' +
      'console.log(JSON.stringify(process.argv[2] ? ' + JSON.stringify({ outcome }) +
      ' : ' + JSON.stringify(observation(elements)) + '))\n', { mode: 0o700 })
  }
  fixture([control])
  const prompts: string[] = []
  let visible = true
  let approve = false
  let onConfirm = () => {}
  const window = {}
  const call = nativeApp({
    ensureAccessibility:allowAccessibility,
    executable,
    windowFor: () => visible ? window : null,
    confirm: async (_window: object, request: { action: string }) => {
      prompts.push(request.action)
      onConfirm()
      return approve
    },
  })
  const signal = new AbortController().signal
  const args = { app: 'grok-bot', pack: 'pack', thread: 'thread', run: 'run' }
  const observe = (run = args.run) => call({ ...args, run, action: 'observe' }, signal)
  const press = (run = args.run) => call({ ...args, run, action: 'press', ref }, signal)

  assert.equal((await press()).outcome, 'stale')
  assert.equal((await observe()).outcome, 'cancelled')
  approve = true
  assert.deepEqual((await observe()).snapshot, observation([control]))
  assert.equal((await press('different-run')).outcome, 'stale')
  fixture([])
  assert.equal((await press()).outcome, 'stale')
  fixture([control])
  assert.equal((await observe()).outcome, 'ok')
  onConfirm = () => { visible = false }
  assert.equal((await press()).outcome, 'cancelled')
  assert.equal((await observe()).outcome, 'setup_required')
  visible = true
  onConfirm = () => {}
  assert.equal((await observe()).outcome, 'ok')
  assert.equal((await press()).pressed, true)
  assert.deepEqual(prompts, ['Share once', 'Share once', 'Share once', 'Press control', 'Share once', 'Press control'])
})

test('remembered Grok Bot access skips repeats in one chat and still checks unfamiliar controls', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-native-app-grant-'))
  const { openProfilePreferences } = createRequire(import.meta.url)('../desktop/profile-preferences.cjs')
  let preferences = openProfilePreferences(root)
  t.after(() => { preferences.close(); rmSync(root, { force: true, recursive: true }) })
  const executable = join(root, 'helper')
  const details = 'a'.repeat(64), unfamiliar = 'b'.repeat(64)
  const elements = [
    { role: 'AXButton', label: 'View conversation details', ref: details },
    { role: 'AXButton', label: 'Unfamiliar control', ref: unfamiliar },
  ]
  writeFileSync(executable, '#!' + process.execPath + '\n' +
    'console.log(JSON.stringify(process.argv[2] ? {outcome:"ok"} : ' +
    JSON.stringify({ window: 'Grok Bot', elements, truncated: false }) + '))\n', { mode: 0o700 })
  const window = {}
  const prompts: string[] = []
  const call = nativeApp({
    ensureAccessibility:allowAccessibility,
    executable, windowFor: () => window,
    remembered: (request: object) => preferences.desktopAccess(request),
    remember: (request: object) => preferences.rememberDesktopAccess(request),
    confirm: async (_window: object, request: { action: string }) => {
      prompts.push(request.action)
      return request.action === 'Share once' ? 'remember' : false
    },
  })
  const signal = new AbortController().signal
  const args = { app: 'grok-bot', pack: 'pack', thread: 'thread', run: 'first-run' }
  assert.equal((await call({ ...args, action: 'observe' }, signal)).outcome, 'ok')
  preferences.close()
  preferences = openProfilePreferences(root)
  assert.equal(preferences.desktopAccess({ ...args, thread: 'another-chat' }), false)
  const next = { ...args, run: 'next-run' }
  assert.equal((await call({ ...next, action: 'observe' }, signal)).outcome, 'ok')
  assert.equal((await call({ ...next, action: 'press', ref: details }, signal)).outcome, 'ok')
  assert.equal((await call({ ...next, action: 'press', ref: unfamiliar }, signal)).outcome, 'cancelled')
  preferences.clearDesktopAccess()
  assert.equal(preferences.desktopAccess(next), false)
  assert.deepEqual(prompts, ['Share once', 'Press control'])
})

test('draft and send use the observed composer without approval and hold uncertain sends', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-grok-compose-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const executable = join(root, 'helper')
  const composer = 'a'.repeat(64), sendButton = 'b'.repeat(64)
  const text = 'First line with “quotes”.\n\nSecond line — plus an emoji 🐺'
  const elements = [
    { role:'AXTextArea', label:'Message Nova', composer:true, ref:composer },
    { role:'AXButton', label:'Send message', ref:sendButton },
  ]
  writeFileSync(executable, '#!' + process.execPath + '\n' +
    'if (process.argv[2] === "compose") {\n' +
    ' const p = JSON.parse(require("node:fs").readFileSync(0,"utf8"))\n' +
    ' const valid = p.ref === '+JSON.stringify(composer)+' && p.text === '+JSON.stringify(text)+'\n' +
    ' console.log(JSON.stringify({outcome: !valid || process.argv.includes(p.text) ? "failed" : p.action === "fill" ? "ok" : "unknown"}))\n' +
    '} else console.log('+JSON.stringify(JSON.stringify({window:'Grok Bot',elements,truncated:false}))+')\n',
    {mode:0o700})
  const window = {}
  const call = nativeApp({
    executable, ensureAccessibility:allowAccessibility, windowFor: () => window, remembered: () => true,
    confirm: () => assert.fail('The observed Grok Bot composer needs no additional prompt'),
  })
  const signal = new AbortController().signal
  const args = {app:'grok-bot', pack:'pack', thread:'thread', run:'run', origin:'original-request'}
  const observe = () => call({...args,action:'observe'},signal)
  await observe()
  assert.equal((await call({...args,action:'press',ref:sendButton},signal)).outcome,'denied')
  await observe()
  assert.equal((await call({...args,action:'fill',ref:composer,text},signal)).drafted,true)
  assert.equal((await call({...args,action:'send',ref:composer,text},signal)).outcome,'unknown')
  await observe()
  assert.equal((await call({...args,action:'send',ref:composer,text},signal)).outcome,'conflict')
})

test('X Chat reads a single explicitly shared inbox and rejects write actions', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-native-inbox-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const executable = join(root, 'helper')
  const inbox = { account: 'widgets', conversations: [{ name: 'Example', latest: '2h' }], truncated: false }
  writeFileSync(executable, '#!' + process.execPath + '\n' +
    'if (process.argv.slice(2).join(" ") === "x-chat widgets") console.log(' + JSON.stringify(JSON.stringify(inbox)) + ')\n',
    { mode: 0o700 })
  const window = {}
  let shared = true
  const call = nativeApp({
    ensureAccessibility:allowAccessibility,
    executable,
    windowFor: () => window,
    allowInbox: ({ account }: { account: string }) => {
      if (!shared || account.toLowerCase() !== inbox.account) return false
      shared = false
      return true
    },
  })
  const signal = new AbortController().signal
  const args = { app: 'x-chat', action: 'observe', account: 'Widgets' }
  assert.equal((await call({ ...args, action: 'send' }, signal)).outcome, 'denied')
  assert.equal((await call({ ...args, account: 'someone_else' }, signal)).outcome, 'denied')
  assert.deepEqual(await call(args, signal), { outcome: 'ok', inbox })
  assert.equal((await call(args, signal)).outcome, 'denied')
})

test('Grok Bot observation waits for macOS Accessibility and still requires window sharing', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-native-permission-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const executable = join(root, 'helper')
  const prompt = join(root, 'prompted')
  const grant = join(root, 'granted')
  const observed = join(root, 'observed')
  writeFileSync(executable, '#!' + process.execPath + '\n' + `
    const fs = require('node:fs')
    const action = process.argv[2]
    if (action === 'request-access') fs.writeFileSync(${JSON.stringify(prompt)}, '')
    if (action) console.log(JSON.stringify({ allowed: fs.existsSync(${JSON.stringify(grant)}) }))
    else {
      fs.writeFileSync(${JSON.stringify(observed)}, '')
      console.log(JSON.stringify({ window: 'Grok Bot', elements: [], truncated: false }))
    }
  `, { mode: 0o700 })
  const window = {}
  let visible = true, approve = false, reviews = 0
  const call = nativeApp({
    executable,
    ensureAccessibility:accessibilityGate(executable, { waitMs:3000, pollMs:30 }),
    windowFor:() => visible ? window : null,
    confirm:async () => { reviews++; return approve },
  })
  const args = { app:'grok-bot', action:'observe', pack:'pack', thread:'thread', run:'run' }
  const observe = () => call(args, AbortSignal.timeout(5000))
  const waitForPrompt = async () => {
    const signal = AbortSignal.timeout(2500)
    while (!existsSync(prompt)) await delay(20, undefined, { signal })
  }

  const abandoned = observe()
  await waitForPrompt()
  assert.equal(reviews, 0)
  visible = false
  assert.equal((await abandoned).outcome, 'cancelled')
  assert.equal(existsSync(observed), false)

  visible = true
  rmSync(prompt)
  const pending = observe()
  await waitForPrompt()
  assert.equal(reviews, 0)
  assert.equal(existsSync(observed), false)
  writeFileSync(grant, '')
  assert.equal((await pending).outcome, 'cancelled')
  assert.equal(reviews, 1)
  assert.equal(existsSync(observed), false)

  approve = true
  rmSync(prompt)
  assert.equal((await observe()).outcome, 'ok')
  assert.equal(reviews, 2)
  assert.equal(existsSync(observed), true)
  assert.equal(existsSync(prompt), false)
})
