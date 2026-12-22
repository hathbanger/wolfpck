import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { hostPermissionCommand, hostPermissions, type HostPermissions, registerHostPermissions, settingsUrl } from '../runtime/host-permissions.ts'
import { installLaunchAgent, requestSupervisedRestart } from '../server/launch-agent.ts'
import { installServerHelper, serverHelperApp } from '../server/server-helper.ts'
import { tempDir } from './fixtures/pack.ts'

const probe = (over: Record<string, unknown> = {}) => JSON.stringify({
  accessibility: 'denied',
  automation: { 'System Events': 'undetermined', Finder: 'granted' },
  folders: { Desktop: 'unchecked', Documents: 'unchecked', Downloads: 'unchecked' },
  fullDisk: 'denied',
  bundle: 'com.wolfpack.server',
  ...over,
})

function fixture(t: { after: (fn: () => void) => void }) {
  const dir = tempDir(t, 'wolfpack-permissions-')
  return join(dir, 'permissions.json')
}

test('wolfpackd asks macOS on start for missing permissions at most once a day and keeps folder answers', async (t) => {
  const file = fixture(t)
  const calls: string[][] = []
  let clock = Date.parse('2026-12-14T10:00:00Z')
  let answer = probe()
  const service = () => hostPermissions({
    helper: '/Apps/Wolfpack Server.app/Contents/MacOS/wolfpack-server', file, platform: 'darwin',
    exec: async (_f, args) => { calls.push(args); return answer },
    now: () => new Date(clock),
  })
  const first = await service().start()
  assert.deepEqual(calls, [['--permissions'], ['--permissions', '--prompt']])
  assert.ok(first.supported)
  assert.deepEqual(first.missing, ['accessibility', 'automation', 'folders', 'fullDisk'])
  assert.equal(first.items.find((i) => i.id === 'automation')!.status, 'undetermined')
  assert.equal(first.items.find((i) => i.id === 'fullDisk')!.prompts, false)

  calls.length = 0
  clock += 60 * 60_000
  answer = probe({ folders: { Desktop: 'granted', Documents: 'granted', Downloads: 'denied' } })
  await service().check(true)
  answer = probe()
  const restarted = await service().start()
  assert.deepEqual(calls, [['--permissions', '--prompt'], ['--permissions']], 'a restart within a day does not prompt again')
  assert.ok(restarted.supported)
  assert.deepEqual(restarted.items.find((i) => i.id === 'folders')!.parts, { Desktop: 'granted', Documents: 'granted', Downloads: 'denied' })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).probe.folders.Downloads, 'denied')

  calls.length = 0
  clock += 25 * 60 * 60_000
  await service().start()
  assert.deepEqual(calls, [['--permissions'], ['--permissions', '--prompt']])

  calls.length = 0
  answer = probe({ accessibility: 'granted', automation: { 'System Events': 'granted', Finder: 'granted' }, folders: { Desktop: 'granted', Documents: 'granted', Downloads: 'granted' }, fullDisk: 'denied' })
  clock += 25 * 60 * 60_000
  const onlyFullDisk = await service().start()
  assert.deepEqual(calls, [['--permissions']], 'Full Disk Access cannot be prompted, so it never triggers a prompt')
  assert.ok(onlyFullDisk.supported && onlyFullDisk.missing.join() === 'fullDisk')
})

test('a first probe can be absent, pending, failed or recovered without inventing a report', async (t) => {
  const file = fixture(t)
  writeFileSync(file, '{"checkedAt":"not a report"}')
  let reject!: (error: Error) => void
  let attempt = 0
  const granted = probe({ accessibility: 'granted', automation: { 'System Events': 'granted' }, folders: { Desktop: 'granted', Documents: 'granted', Downloads: 'granted' }, fullDisk: 'granted' })
  const service = hostPermissions({ file, helper: '/fixture', platform: 'darwin', exec: () => {
    if (++attempt === 1) return new Promise((_resolve, fail) => { reject = fail })
    if (attempt === 2) return Promise.resolve(granted)
    if (attempt === 3) return Promise.resolve('{invalid report')
    return Promise.resolve(probe())
  } })
  const initial = service.view()
  assert.ok(initial.supported && !initial.checking && !initial.checkFailed)
  assert.equal(initial.checkedAt, null)
  assert.deepEqual(initial.items, [])
  const first = service.start()
  assert.deepEqual(service.view(), { ...initial, checking: true })
  await Promise.resolve()
  reject(new Error('synthetic per-host path must not enter the report'))
  await assert.rejects(first)
  assert.deepEqual(service.view(), { ...initial, checkFailed: true })
  assert.equal(readFileSync(file, 'utf8'), '{"checkedAt":"not a report"}')

  const recovered = await service.check(true)
  assert.ok(recovered.supported && !recovered.checking && !recovered.checkFailed && recovered.checkedAt)
  assert.equal(recovered.items.length, 4)
  assert.deepEqual(recovered.missing, [])
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).checkedAt, recovered.checkedAt)
  await assert.rejects(service.check(true))
  assert.deepEqual(service.view(), { ...recovered, checkFailed: true }, 'a failed refresh preserves the last successful report')
  const needsAttention = await service.check(true)
  assert.ok(needsAttention.supported && !needsAttention.checkFailed)
  assert.deepEqual(needsAttention.missing, ['accessibility', 'automation', 'folders', 'fullDisk'])
})

test('permission commands report, re-ask in the background and open System Settings on the server Mac', async (t) => {
  const file = fixture(t)
  const opened: string[] = []
  let release!: (value: string) => void
  const service = hostPermissions({
    helper: '/h', file, platform: 'darwin',
    exec: (_f, args) => args.includes('--prompt') ? new Promise((r) => { release = r }) : Promise.resolve(probe()),
    open: async (url) => { opened.push(url) },
  })
  registerHostPermissions(service)
  t.after(() => registerHostPermissions(undefined))
  const started = await hostPermissionCommand('hostPermissionsCheck', {}) as HostPermissions
  assert.ok(started.supported && started.checking, 'a check returns at once while macOS waits for the owner')
  release(probe({ accessibility: 'granted' }))
  await new Promise((r) => setTimeout(r, 10))
  const after = await hostPermissionCommand('hostPermissions', {}) as HostPermissions
  assert.ok(after.supported && !after.checking && after.items[0].status === 'granted')
  assert.deepEqual(await hostPermissionCommand('hostPermissionsOpen', { id: 'fullDisk' }), { opened: 'fullDisk' })
  assert.deepEqual(opened, [settingsUrl('fullDisk')])
  assert.equal(opened[0], 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')
  await assert.rejects(hostPermissionCommand('hostPermissionsOpen', { id: '../../etc' }))
  const legacy = hostPermissions({ file, platform: 'darwin' })
  assert.deepEqual(legacy.view(), { supported: false, reason: 'This server is not running under Wolfpack Server. Reinstall it with wolfpackctl install.' })
  assert.equal(hostPermissions({ helper: '/h', file, platform: 'linux' }).view().supported, false)
})

test('install runs wolfpackd through Wolfpack Server and upgrades an unloaded plain node LaunchAgent', (t) => {
  const home = tempDir(t, 'wolfpack-helper-agent-')
  const root = join(home, 'Pack')
  let loaded = false
  const options = { home, platform: 'darwin', uid: 501, run(args: string[]) {
    if (args[0] === 'bootstrap') loaded = true
    return { ok: loaded, error: '' }
  } }
  const { plist } = installLaunchAgent(root, options)
  assert.ok(!readFileSync(plist, 'utf8').includes('wolfpack-server'))
  const helper = join(serverHelperApp(home), 'Contents/MacOS/wolfpack-server')
  assert.throws(() => installLaunchAgent(root, { ...options, helper }), /Unload the existing Wolfpack LaunchAgent/)
  assert.throws(() => installLaunchAgent(root, { ...options, helper: 'relative' }), /absolute path/)
  loaded = false
  installLaunchAgent(root, { ...options, helper })
  const config = readFileSync(plist, 'utf8')
  assert.ok(config.includes(`<key>ProgramArguments</key><array><string>${helper.replaceAll('&', '&amp;')}</string><string>${process.execPath}</string>`))
  installLaunchAgent(root, { ...options, helper })
  assert.equal(readFileSync(plist, 'utf8'), config)

  const printed = { home, uid: 501, platform: 'darwin' as const, run: (args: string[]) => args[0] === 'print'
    ? { ok: true, error: '', output: `stdout path = ${join(root, 'server/wolfpackd.stdout.log')}\npid = 700` }
    : { ok: true, error: '' } }
  assert.throws(() => requestSupervisedRestart(root, 701, printed), /No running Wolfpack LaunchAgent/)
  assert.doesNotThrow(() => requestSupervisedRestart(root, 701, printed, 700))
})

test('Wolfpack Server is built outside the checkout and rebuilt only when its source or signing changes', (t) => {
  const home = tempDir(t, 'wolfpack-helper-build-')
  const runs: string[][] = []
  const run = (file: string, args: string[]) => {
    runs.push([file, ...args])
    if (args[0] === 'swiftc') execFileSync('/usr/bin/touch', [args.at(-1)!])
  }
  const first = installServerHelper({ home, run })
  assert.equal(first.app, join(home, 'Library/Application Support/Wolfpack/Wolfpack Server.app'))
  assert.ok(first.built && existsSync(first.executable))
  assert.match(readFileSync(join(first.app, 'Contents/Info.plist'), 'utf8'), /<string>com\.wolfpack\.server<\/string>[\s\S]*NSAppleEventsUsageDescription/)
  assert.deepEqual(runs.at(-1)!.slice(0, 6), ['/usr/bin/codesign', '--force', '--sign', '-', '--identifier', 'com.wolfpack.server'])
  assert.equal(installServerHelper({ home, run }).built, false)
  assert.equal(runs.length, 2)
  assert.equal(installServerHelper({ home, run, identity: 'Apple Development: Example' }).built, true)
  assert.equal(runs.at(-1)![3], 'Apple Development: Example')

  const signer = () => 'Apple Development: Example'
  assert.equal(installServerHelper({ home, run, signer }).built, false)
  assert.equal(installServerHelper({ home, run, signer, version: '2' }).built, true)
  assert.equal(runs.at(-1)![3], 'Apple Development: Example')
  assert.equal(installServerHelper({ home, run, signer, version: '2', identity: '-' }).built, true)
  assert.equal(runs.at(-1)![3], '-')
})

test('the Wolfpack Server launcher passes exit codes, signals and its own path to wolfpackd', { skip: process.platform !== 'darwin' || spawnSync('/usr/bin/xcrun', ['--find', 'swiftc']).status !== 0 }, (t) => {
  const dir = tempDir(t, 'wolfpack-launcher-')
  const bin = join(dir, 'wolfpack-server')
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', join(import.meta.dirname, '../native/wolfpack-server.swift'), '-o', bin], { stdio: 'pipe' })
  const exited = spawnSync(bin, ['/bin/sh', '-c', 'printf %s "$WOLFPACK_SERVER_HELPER"; exit 7'], { encoding: 'utf8' })
  assert.equal(exited.status, 7)
  assert.equal(exited.stdout, bin)
  const killed = spawnSync(bin, ['/bin/sh', '-c', 'kill -TERM $$'])
  assert.equal(killed.signal, 'SIGTERM')
  const forwarded = spawnSync('/bin/sh', ['-c', `"${bin}" /bin/sh -c 'trap "exit 42" TERM; sleep 5 & wait' & sleep 0.5; kill -TERM $!; wait $!`])
  assert.equal(forwarded.status, 42)
  const report = JSON.parse(execFileSync(bin, ['--permissions'], { encoding: 'utf8' }))
  assert.deepEqual(Object.keys(report.automation).sort(), ['Finder', 'System Events'])
  assert.equal(report.folders.Desktop, 'unchecked', 'a plain check never touches protected folders')
  assert.equal(spawnSync(bin, ['relative']).status, 64)
})
