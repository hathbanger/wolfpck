import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { commandPolicy, packageTestPolicy, serenaPolicy, testPolicy } from '../runtime/sandbox.ts'
import { browserMissing } from '../runtime/toolkit/browser.ts'
import { runCommand } from '../runtime/toolkit/computer.ts'
import { tempDir } from './fixtures/pack.ts'
import { needBrowser, playwrightCore, withoutBrowser } from './fixtures/shared-browser.ts'

// A sandboxed command that never answers must not hold up the whole run.
const options = { skip: process.platform !== 'darwin', timeout: 90_000 }
const node = realpathSync(process.execPath)
// CI keeps its Node in a folder where a sandboxed shell may not start programs. These tests are about processes, not that.
const nodeInstall = `(allow file-read* file-map-executable process-exec (subpath ${JSON.stringify(dirname(dirname(node)))}))`
const perl = '/usr/bin/perl'
// Asks macOS for the arguments and environment of one process, by number, and prints the entries that hold a marker.
const ask =
  'my($pid,$mark)=@ARGV;my $size=pack("Q",262144);my $all="\\0"x262144;my $name=pack("i3",1,49,$pid);my($n,$none)=(3,0);' +
  'my $r=syscall(202,$name,$n,$all,$size,$none,$none);print $r==0?"read:".join("|",grep{/$mark/}split(/\\0/,substr($all,0,unpack("Q",$size)))):"refused"'

function place(t: TestContext) {
  const root = realpathSync(tempDir(t)),
    scratch = realpathSync(tempDir(t))
  const env = {
    HOME: scratch,
    TMPDIR: scratch,
    PATH: dirname(node) + ':/Library/Developer/CommandLineTools/usr/bin:/opt/homebrew/bin:/usr/bin:/bin',
  }
  const policy = (file: string) => commandPolicy(file, scratch, { root, excluded: [] }, true) + nodeInstall
  const run = (file: string, args: string[], rules = policy(file), more: NodeJS.ProcessEnv = {}) =>
    spawnSync('/usr/bin/sandbox-exec', ['-p', rules, file, ...args], {
      cwd: root,
      env: { ...env, ...more },
      encoding: 'utf8',
      timeout: 60_000,
    })
  return { root, scratch, env, policy, run }
}
async function started(t: TestContext, rules: string, env: NodeJS.ProcessEnv, mark: string, cwd: string) {
  const code = 'console.log("up");setTimeout(()=>{},60000)'
  const child: ChildProcess = spawn('/usr/bin/sandbox-exec', ['-p', rules, node, '-e', code, mark + '-argument'], {
    cwd,
    env: { ...env, MARKER: mark + '-environment' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => child.kill())
  let said = ''
  child.stderr!.on('data', (chunk) => (said += chunk))
  await new Promise<void>((up, fail) => {
    const late = setTimeout(() => fail(Error('The process did not start within 10 seconds. ' + said)), 10_000)
    t.after(() => clearTimeout(late))
    child.stdout!.once('data', () => up())
    child.once('error', fail)
    child.once('close', (code) => fail(Error(`The process ended with ${code} before it was up. ${said}`)))
  })
  return String(child.pid)
}

test('sandboxed code cannot read the arguments or environment of a process outside its command', options, async (t) => {
  const f = place(t)
  const mark = 'made-up-' + randomUUID()
  const readable = [f.root, f.scratch, '/System', '/usr/lib', '/usr/share', '/bin', '/usr/bin']
  const policies = {
    command: f.policy(perl),
    'read-only command': commandPolicy(perl, f.scratch, { root: f.root, excluded: [], readOnly: true }, true),
    'command without a workspace': commandPolicy(perl, f.scratch),
    'symbol search': serenaPolicy(f.scratch, [f.root, '/System', '/usr', '/dev']),
    test: testPolicy(node, '/usr/bin/python3', f.scratch, f.scratch, true),
    'package test': packageTestPolicy(node, f.root, readable, [f.scratch], false),
  }
  // One target runs under exactly the rules of the first reader, and one has no sandbox.
  const twin = await started(
    t,
    policies.command.replaceAll(JSON.stringify(perl), JSON.stringify(node)),
    f.env,
    mark,
    f.root,
  )
  const same = await started(t, policies.command, f.env, mark, f.root)
  const open = await started(t, '(version 1)(allow default)', f.env, mark, f.root)
  for (const pid of [twin, same, open]) {
    const outside = spawnSync(perl, ['-e', ask, pid, mark], { encoding: 'utf8' }).stdout
    assert.equal(outside, `read:${mark}-argument|MARKER=${mark}-environment`, 'the question itself works')
    for (const [name, rules] of Object.entries(policies)) {
      const { stdout, stderr } = f.run(perl, ['-e', ask, pid, mark], rules)
      assert.equal(stdout, 'refused', name + stderr)
    }
  }
})

test('a command still sees its own processes, and finds processes by name', options, (t) => {
  const f = place(t)
  const mark = 'made-up-' + randomUUID()
  const own = `my $m="${mark}";` + ask.replace('@ARGV', () => '($$,$m)')
  assert.match(f.run(perl, ['-e', own, 'x'], undefined, { MARKER: mark }).stdout, new RegExp('MARKER=' + mark))
  const child =
    `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},9000)','${mark}']);` +
    `setTimeout(()=>{console.log(require('child_process').execFileSync('${perl}',['-e',${JSON.stringify(ask)},String(c.pid),'${mark}'])+'');c.kill()},500)`
  assert.equal(f.run(node, ['-e', child]).stdout.trim(), 'read:' + mark)
  // The child carries bash's name until it becomes sleep, so look again for up to 5 seconds.
  const look =
    'for i in {1..20}; do pgrep -x sleep | grep -qx $! && echo found && break; perl -e "select undef,undef,undef,.25"; done'
  const named = f.run('/bin/bash', ['-c', `sleep 30 & ${look}; kill $!`])
  assert.equal(named.stdout.trim(), 'found', named.stderr)
})

test('node, npm, git and gh work as before', options, (t) => {
  const f = place(t)
  writeFileSync(
    join(f.root, 'package.json'),
    JSON.stringify({ name: 'made-up', version: '1.0.0', scripts: { test: 'node --test' } }),
  )
  writeFileSync(
    join(f.root, 'a.test.mjs'),
    "import test from 'node:test'\nimport { execFileSync } from 'node:child_process'\nimport { cpus, hostname, uptime } from 'node:os'\ntest('runs', () => { process.title = 'made-up'; process.memoryUsage(); process.resourceUsage(); if (!cpus().length || !hostname() || !uptime()) throw Error('no system facts'); execFileSync('/bin/sh', ['-c', 'true']) })\n",
  )
  const shell = (script: string) => f.run('/bin/bash', ['-c', script])
  const npm = shell('npm test')
  assert.equal(npm.status, 0, npm.stdout + npm.stderr)
  assert.match(npm.stdout, /pass 1/)
  const git = shell(
    'git init -q made && cd made && echo a > a && git add a && git -c user.name=A -c user.email=a@example.com commit -qm one && git gc -q && git log --oneline | wc -l',
  )
  assert.equal(git.stdout.trim(), '1', git.stderr)
  if (shell('command -v gh').status === 0) assert.match(shell('gh --version').stdout, /gh version/)
})

test(
  'Playwright opens a page, closes its browser and leaves none behind',
  { ...options, skip: options.skip || withoutBrowser },
  (t) => {
    const browser = needBrowser()
    const f = place(t)
    mkdirSync(join(f.root, 'node_modules'))
    spawnSync('/bin/cp', ['-cR', realpathSync(playwrightCore), join(f.root, 'node_modules', 'playwright-core')])
    writeFileSync(
      join(f.root, 'open.cjs'),
      `const { chromium } = require('playwright-core')
chromium.launchServer({ executablePath: process.env.BROWSER_FILE }).then(async (server) => {
  const { pid } = server.process()
  const browser = await chromium.connect(server.wsEndpoint())
  const page = await browser.newPage()
  await page.setContent('<title>Made up</title>')
  const title = await page.title()
  await browser.close()
  await server.close()
  // The browser leads a group with all its helpers.
  let left = true
  try { process.kill(-pid, 0) } catch (error) { left = error.code !== 'ESRCH' }
  console.log(JSON.stringify({ title, left }))
}).catch((error) => { console.error(error); process.exit(1) })
`,
    )
    const opened = f.run(node, ['open.cjs'], undefined, {
      BROWSER_FILE: browser,
      USER: userInfo().username,
    })
    assert.equal(opened.stdout.trim(), '{"title":"Made up","left":false}', opened.stderr)
  },
)

test('a project that installs its browser leaves the ones other projects use', options, async (t) => {
  for (const full of [false, true]) {
    const root = realpathSync(tempDir(t))
    mkdirSync(join(root, 'node_modules'))
    spawnSync('/bin/cp', ['-cR', realpathSync(playwrightCore), join(root, 'node_modules', 'playwright-core')])
    // A made-up cache. The other project's build is in it, and nothing on record says who uses it.
    const other = join(root, 'cache', 'chromium_headless_shell-1')
    mkdirSync(other, { recursive: true })
    // Nothing answers there, so the install stops right after the point where Playwright cleans up.
    const install = `process.env.PLAYWRIGHT_BROWSERS_PATH = process.cwd() + '/cache'
process.env.PLAYWRIGHT_DOWNLOAD_HOST = 'http://127.0.0.1:9'
process.argv.push('install', 'webkit')
require('./node_modules/playwright-core/cli.js')`
    writeFileSync(join(root, 'install.cjs'), install)
    const signal = AbortSignal.timeout(60_000)
    const ran = await runCommand('node', ['install.cjs'], '', signal, [], { root, excluded: [], full })
    assert.notEqual(ran.exitCode, 0)
    assert.match(ran.stdout + ran.stderr, /127\.0\.0\.1/, ran.stdout + ran.stderr)
    assert.equal(existsSync(other), true, full ? 'with full access' : 'in the sandbox')
  }
})

test('a missing browser is named together with the command that installs it', () => {
  const { version } = JSON.parse(readFileSync(join(playwrightCore, 'package.json'), 'utf8'))
  const missing = browserMissing()
  assert.match(missing, /neither Playwright’s chromium-\d+ nor Google Chrome/)
  assert.ok(missing.includes(`PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright-core@${version} install chromium`), missing)
  assert.match(browserMissing('/nowhere/chrome'), /set in Edit Pack is not at \/nowhere\/chrome/)
})
