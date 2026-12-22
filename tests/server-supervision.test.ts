import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { backups } from '../server/backup.ts'
import { devices } from '../server/devices.ts'
import { installLaunchAgent, isLaunchAgentRoot, requestSupervisedRestart } from '../server/launch-agent.ts'
import { checkForWake } from '../server/wake.ts'
import { fileURLToPath } from 'node:url'
import { deviceLogin, serverCodexHome } from '../server/codex-device-login.ts'
import { tempDir } from './fixtures/pack.ts'

const fakeCodex = fileURLToPath(new URL('./fixtures/server-device-codex.mjs', import.meta.url))

function deviceFixture(t: TestContext) {
  const directory = tempDir(t, 'wolfpack-device-login-')
  const root = join(directory, 'daemon')
  const home = join(root, 'server', 'codex-account')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  return { root, home, ambient: join(directory, '.codex'), auth: join(home, 'auth.json') }
}

test('device enrollment returns only status and a new fake Codex process resumes server-only refresh state', async (t) => {
  const { root, home, ambient, auth } = deviceFixture(t)
  const result = await deviceLogin(root, async ({ args, env }) => {
    assert.deepEqual(env, { CODEX_HOME: home, HOME: home })
    const child = spawnSync(process.execPath, [fakeCodex, 'login', ...args], { env, encoding: 'utf8' })
    assert.match(child.stdout, /device\.example\.invalid\/enroll SYNTHETIC_USER_CODE/)
    return child
  })
  assert.equal(result, 'enrolled')
  assert.equal(statSync(auth).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(auth, 'utf8')), { refresh: 'SYNTHETIC_REFRESH_1' })
  assert.equal(existsSync(ambient), false)
  const reopened = serverCodexHome(root)
  const resume = spawnSync(process.execPath, [fakeCodex, 'resume'], {
    env: { CODEX_HOME: reopened, HOME: reopened },
    encoding: 'utf8',
  })
  assert.equal(resume.status, 0)
  assert.equal(resume.stdout + resume.stderr, '')
  assert.deepEqual(JSON.parse(readFileSync(auth, 'utf8')), { refresh: 'SYNTHETIC_REFRESH_2' })
  assert.equal(existsSync(ambient), false)
})

test('cancelled or failed fake device login creates no account and drops provider output and launch diagnostics', async (t) => {
  const { root, auth } = deviceFixture(t)
  for (const [scenario, expected] of [['cancel', 'cancelled'], ['error', 'failed']]) {
    let output = ''
    const result = await deviceLogin(root, async ({ args, env }) => {
      const child = spawnSync(process.execPath, [fakeCodex, scenario, ...args], { env, encoding: 'utf8' })
      output = child.stdout + child.stderr
      return child
    })
    assert.equal(result, expected)
    assert.match(output, /SYNTHETIC_USER_CODE/)
    if (scenario === 'error') assert.match(output, /SYNTHETIC_PROVIDER_SECRET/)
    assert.equal(existsSync(auth), false)
  }
  assert.equal(await deviceLogin(root, async () => {
    throw Object.assign(Error('SYNTHETIC_PROVIDER_SECRET'), { stderr: 'SYNTHETIC_USER_CODE' })
  }), 'failed')
  assert.equal(existsSync(auth), false)
})

test('install configures and bootstraps a per-user KeepAlive job without replacing a different install', (t) => {
  const home = tempDir(t, 'wolfpack-launch-agent-')
  const root = join(home, 'Pack & <server>')
  let loaded = false
  const calls: string[][] = []
  const options = { home, platform: 'darwin' as const, uid: 501, run(args: string[]) {
    calls.push(args)
    if (args[0] === 'bootstrap') loaded = true
    return { ok: loaded, error: '' }
  } }
  const { plist, service, stdout, stderr } = installLaunchAgent(root, options)
  assert.equal(plist, join(home, 'Library/LaunchAgents/com.wolfpack.wolfpackd.plist'))
  assert.deepEqual(calls, [['print', service], ['bootstrap', 'gui/501', plist]])
  const config = readFileSync(plist, 'utf8')
  assert.equal(statSync(plist).mode & 0o777, 0o600)
  assert.match(config, /<key>RunAtLoad<\/key><true\/>/)
  assert.match(config, /<key>KeepAlive<\/key><true\/>/)
  assert.match(config, /<key>ProcessType<\/key><string>Interactive<\/string>/)
  assert.ok(config.includes('<string>--root</string>'))
  assert.ok(config.includes('Pack &amp; &lt;server&gt;</string>'))
  assert.equal(stdout, join(root, 'server/wolfpackd.stdout.log'))
  assert.equal(stderr, join(root, 'server/wolfpackd.stderr.log'))
  installLaunchAgent(root, options)
  assert.throws(() => installLaunchAgent(join(home, 'other'), options), /different Wolfpack LaunchAgent/)
  assert.deepEqual(calls.slice(2), [['print', service]])
  assert.equal(readFileSync(plist, 'utf8'), config)
})

test('an unloaded legacy LaunchAgent can opt into an existing Codex account directory', (t) => {
  const home = tempDir(t, 'wolfpack-codex-launch-agent-')
  const root = join(home, 'Pack')
  const codexAccountHome = join(home, 'Account $& <Codex>')
  let loaded = false
  const options = { home, platform: 'darwin', uid: 501, run(args: string[]) {
    if (args[0] === 'bootstrap') loaded = true
    return { ok: loaded, error: '' }
  } }
  const { plist } = installLaunchAgent(root, options)
  const old = readFileSync(plist, 'utf8')
  assert.throws(() => installLaunchAgent(root, { ...options, codexAccountHome: 'relative' }), /absolute directory/)
  assert.throws(() => installLaunchAgent(root, { ...options, codexAccountHome }), /Unload the existing Wolfpack LaunchAgent/)
  assert.equal(readFileSync(plist, 'utf8'), old)
  loaded = false
  installLaunchAgent(root, { ...options, codexAccountHome })
  const updated = readFileSync(plist, 'utf8')
  assert.match(updated, /<key>WOLFPACK_CODEX_ACCOUNT_HOME<\/key><string>.*Account \$&amp; &lt;Codex&gt;<\/string>/)
  assert.equal(statSync(plist).mode & 0o777, 0o600)
  assert.doesNotThrow(() => installLaunchAgent(root, { ...options, codexAccountHome }))
  assert.throws(() => installLaunchAgent(join(home, 'unrelated'), { ...options, codexAccountHome }), /different Wolfpack LaunchAgent/)
  assert.equal(readFileSync(plist, 'utf8'), updated)
})

test('an unloaded LaunchAgent from before ProcessType is upgraded so macOS stops throttling the server', (t) => {
  const home = tempDir(t, 'wolfpack-launch-agent-type-')
  const root = join(home, 'root')
  let loaded = false
  const options = { home, uid: 501, platform: 'darwin', codexAccountHome: '/tmp/codex', run: (args: string[]) => ({ ok: args[0] === 'print' ? loaded : true, error: '' }) }
  const { plist } = installLaunchAgent(root, options)
  const current = readFileSync(plist, 'utf8')
  const old = current.replace('\n  <key>ProcessType</key><string>Interactive</string>', '')
  assert.notEqual(old, current)
  writeFileSync(plist, old)
  loaded = true
  assert.throws(() => installLaunchAgent(root, options), /Unload the existing Wolfpack LaunchAgent/)
  assert.equal(readFileSync(plist, 'utf8'), old)
  loaded = false
  installLaunchAgent(root, options)
  assert.equal(readFileSync(plist, 'utf8'), current)
})

test('install surfaces bootstrap failures and can retry the same plist', (t) => {
  const home = tempDir(t, 'wolfpack-launch-agent-')
  let allowed = false
  const options = { home, platform: 'darwin' as const, uid: 501, run: (args: string[]) => ({
    ok: allowed && args[0] === 'bootstrap', error: 'GUI session unavailable',
  }) }
  assert.throws(() => installLaunchAgent(home, { ...options, uid: 0 }), /Do not run it with sudo/)
  assert.throws(() => installLaunchAgent(home, options), /GUI session unavailable/)
  allowed = true
  assert.doesNotThrow(() => installLaunchAgent(home, options))
})

test('one forward wall-clock jump calls the catch-up handler once', () => {
  let wall = 100_000
  let catches = 0
  const tick = checkForWake(() => { catches++ }, () => wall)
  for (const delta of [5_000, 5_000, -30_000, 5_000, 30_000]) {
    wall += delta
    tick()
  }
  assert.equal(catches, 0)
  wall += 30_001
  tick()
  tick()
  wall += 5_000
  tick()
  assert.equal(catches, 1)
})

test('nightly backups run when due and keep the previous success on a failed attempt', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-backup-clock-'))
  const destination = mkdtempSync(join(tmpdir(), 'wolfpack-backup-clock-dest-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(destination, { recursive: true, force: true })
  })
  const dir = join(root, 'server')
  mkdirSync(dir)
  const db = devices(join(dir, 'server.sqlite'))
  t.after(() => db.close())
  let time = 1_000_000
  const clock = () => time
  const day = 86_400_000
  const config = join(dir, 'backup.json')
  const scheduled = backups(root, clock)
  assert.equal(await scheduled.run(), false)
  writeFileSync(config, JSON.stringify({ destination }))
  assert.equal(await scheduled.run(), true)
  const previous = scheduled.status().lastSuccess
  assert.ok(previous)
  assert.equal(JSON.parse(readFileSync(join(destination, previous.snapshot, 'manifest.json'), 'utf8')).at, time)
  time += day - 1
  assert.equal(await backups(root, clock).run(), false)
  time++
  writeFileSync(config, '{')
  assert.equal(await scheduled.run(), false)
  assert.deepEqual(scheduled.status().lastSuccess, previous)
  assert.equal(scheduled.status().ageSeconds, 86_400)
  assert.equal(scheduled.status().lastAttempt?.error, 'Invalid backup configuration')
  writeFileSync(config, JSON.stringify({ destination }))
  assert.equal(await backups(root, clock).run(), false)
  time += day
  assert.equal(await scheduled.run(), true)
  assert.equal(scheduled.status().ageSeconds, 0)
  assert.equal(scheduled.status().lastAttempt?.error, null)
})

test('a scheduled LaunchAgent owns exactly its configured root even before it has a PID', () => {
  const root = '/Users/fixture/Library/Application Support/Wolfpack'
  const options = { platform: 'darwin' as const, uid: 501, run(args: string[]) {
    assert.deepEqual(args, ['print', 'gui/501/com.wolfpack.wolfpackd'])
    return { ok: true, error: '', output: `state = spawn scheduled
      stdout path = ${root}/server/wolfpackd.stdout.log` }
  } }
  assert.equal(isLaunchAgentRoot(root, options), true)
  assert.equal(isLaunchAgentRoot(root + '-unrelated', options), false)
  assert.throws(() => requestSupervisedRestart(root, 3, options), /No running Wolfpack LaunchAgent/)
})
